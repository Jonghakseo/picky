/**
 * client-core: the one process of the desktop client that holds the Host connection and the client's state. It folds what the
 * Host sends, answers pages through the page protocol (`page/protocol.ts`), and is the only writer of every store.
 */
import { MAIN_DRAFT_ID, runCommand, SESSION_COMMAND_TIMEOUT_MS, type CommandContext } from "./commands";
import { Dock } from "./fold/dock";
import { MainConversation } from "./fold/main-conversation";
import { sessionView } from "./fold/session-view";
import { metaOf, Sessions, type RemovalReason } from "./fold/sessions";
import { UnreadMarks } from "./fold/unread";
import { WarmHints } from "./fold/warm-hints";
import type { HostEndpoint, VerifyHost } from "./host/connection-info";
import { HostCommandError } from "./host/errors";
import { HostClient, type HostClientTiming, type HostFrame } from "./host/host-client";
import { HostControl } from "./host/host-control";
import { registrationFor } from "./host/registration";
import { errorMessage, silentLog, type Log } from "./log";
import { NoticeDesk, type Presenter } from "./notices";
import type { ConnectionState, DraftState, HostConnectionStatus, SessionState, SettingsState, Topic } from "./page/protocol";
import { memoryStores, type ClientStores } from "./stores";
import { PageConnection, type PageTransport } from "./topics/page-connection";
import { TopicHub } from "./topics/topic-hub";
import { UiSelection } from "./ui-state";

/** One stuck session must not make its neighbours reconnect again and again. */
const STALL_RECONNECT_INTERVAL_MS = 30_000;
/** How long a presenter has to say that it took a notice. */
const NOTICE_ACKNOWLEDGE_MS = 10_000;

export interface ClientCoreOptions {
  supportDir: string;
  /** See `HostClientOptions.expectedBuildId`. */
  expectedBuildId?: string;
  /** See `HostClientOptions.verifyHost`. */
  verifyHost?: VerifyHost;
  stores?: ClientStores;
  /**
   * Whoever shows this client's notices: the shell. With one, client-core registers as a desktop client and takes a finished
   * Pickle's notice away from every other route the Host has for it. See `host/registration.ts` for what is limited without.
   */
  presenter?: Presenter;
  /**
   * Hand an empty dock layout and folder list to a Host that has none, without which it refuses every change. The Host takes
   * only the first copy it is offered, so this is off unless the embedder knows that no Picky.app has a real one to hand over: the
   * Windows shell, the demo, and tests on their own Host.
   */
  seedHostStores?: boolean;
  timing?: Partial<HostClientTiming> & { recoveryDeadlineMs?: number; sessionCommandMs?: number; noticeAcknowledgeMs?: number };
  log?: Log;
}

const EMPTY_DRAFT: DraftState = { text: "", attachments: [], replyTo: null, editorRevision: 0 };

export class ClientCore {
  /** The Host's lifecycle, for the shell. No page command reaches it. */
  readonly hostControl: HostControl;
  private readonly log: Log;
  private readonly host: HostClient;
  private readonly stores: ClientStores;
  private readonly sessions: Sessions;
  private readonly dock: Dock;
  private readonly main = new MainConversation();
  private readonly ui: UiSelection;
  private readonly notices: NoticeDesk;
  private readonly unread = new UnreadMarks();
  private readonly warmHints: WarmHints;
  private readonly hub: TopicHub;
  private readonly pages = new Set<PageConnection>();
  private readonly active = new Set<string>();
  /** Pickles this client is creating that have no snapshot yet. */
  private readonly expected = new Set<string>();
  /** The ones asked for before this connection: its complete list has them, or they never were. */
  private expectedBefore: string[] = [];
  private readonly sessionWaiters = new Set<() => void>();
  private readonly context: CommandContext;
  private connection: ConnectionState = { status: "stopped", sessions: "pending", everLoaded: false, host: null };
  private settings: SettingsState = { core: null };
  private seeded = { layout: false, folders: false };
  private lastStallReconnect = -Infinity;

  constructor(private readonly options: ClientCoreOptions) {
    this.log = options.log ?? silentLog;
    this.stores = options.stores ?? memoryStores();
    this.hostControl = new HostControl(options.supportDir, options.verifyHost);
    this.ui = new UiSelection(this.stores.selection);
    this.hub = new TopicHub((topic) => this.read(topic));
    const { recoveryDeadlineMs, sessionCommandMs = SESSION_COMMAND_TIMEOUT_MS, noticeAcknowledgeMs = NOTICE_ACKNOWLEDGE_MS, ...hostTiming } = options.timing ?? {};
    this.notices = new NoticeDesk(options.presenter, noticeAcknowledgeMs, this.log);
    this.sessions = new Sessions({
      requestSnapshot: (sessionId, requestId) => this.requestSnapshot(sessionId, requestId),
      onChanged: (sessionId) => this.sessionChanged(sessionId),
      onRemoved: (sessionIds, reason) => this.sessionsRemoved(sessionIds, reason),
      onListed: (outcome) => this.sessionsListed(outcome),
      onStalled: (sessionId) => this.sessionStalled(sessionId),
    }, this.log, recoveryDeadlineMs);
    this.dock = new Dock(this.sessions, (sessionId) => this.isUnread(sessionId));
    this.host = new HostClient({
      supportDir: options.supportDir,
      registration: registrationFor({ presenter: options.presenter !== undefined }),
      ...(options.expectedBuildId === undefined ? {} : { expectedBuildId: options.expectedBuildId }),
      ...(options.verifyHost ? { verifyHost: options.verifyHost } : {}),
      timing: hostTiming,
      log: this.log,
      handlers: {
        onStatus: (status, endpoint) => this.statusChanged(status, endpoint),
        onRegistering: (bootstrapId) => this.registering(bootstrapId),
        onFrame: (frame) => this.receive(frame),
      },
    });
    this.warmHints = new WarmHints((sessionId) => this.sendQuietly({ type: "warmSession", sessionId }));
    this.context = {
      host: this.host,
      sessions: this.sessions,
      dock: this.dock,
      main: this.main,
      ui: this.ui,
      notices: this.notices,
      isUnread: (sessionId) => this.isUnread(sessionId),
      markRead: (sessionId) => this.markRead(sessionId),
      warm: (sessionId) => this.warm(sessionId),
      draft: (draftId) => this.stores.drafts.get(draftId) ?? EMPTY_DRAFT,
      setDraft: (draftId, draft) => {
        this.stores.drafts.set(draftId, draft);
        this.hub.touch(`draft/${draftId}`);
      },
      sessionCommandMs,
      expectSession: (sessionId) => {
        this.expected.add(sessionId);
        this.hub.touch(`session/${sessionId}`);
      },
      isExpected: (sessionId) => this.expected.has(sessionId),
      dropExpected: (sessionId) => this.dropExpected(sessionId),
      waitForSession: (sessionId, timeoutMs) => this.waitForSession(sessionId, timeoutMs),
      touch: (topic) => this.hub.touch(topic),
      log: this.log,
    };
  }

  start(): void {
    this.host.start();
  }

  /** Ends the Host connection and every page. The Host and its Pickles go on. */
  async stop(): Promise<void> {
    this.host.stop();
    this.notices.stop();
    for (const page of this.pages) page.close();
    this.pages.clear();
    this.hub.stop();
    await this.stores.flush();
  }

  /** Looks for the Host now instead of at the next retry: the shell just started one. */
  reconnectHost(): void {
    this.host.reconnect("requested");
  }

  connectPage(transport: PageTransport): { receive(text: string): void; close(): void } {
    const page = new PageConnection(this.hub, (name, args, signal) => runCommand(this.context, name, args, signal), transport);
    this.pages.add(page);
    return {
      receive: (text) => page.receive(text),
      close: () => {
        page.close();
        this.pages.delete(page);
      },
    };
  }

  // MARK: Topics

  private read(topic: Topic): unknown {
    switch (topic) {
      case "connection": return this.connection;
      case "dock": return this.dock.state();
      case "main": return this.main.state();
      case "ui": return { ...this.ui.state(), notices: this.notices.list() };
      case "settings": return this.settings;
    }
    const id = topic.slice(topic.indexOf("/") + 1);
    return topic.startsWith("draft/") ? this.context.draft(id) : this.sessionState(id);
  }

  private sessionState(sessionId: string): SessionState {
    const session = this.sessions.get(sessionId);
    if (!session) return { availability: this.connection.sessions === "complete" && !this.expected.has(sessionId) ? "missing" : "loading" };
    // Reading it means a page has it open.
    this.sessions.complete(sessionId);
    const view = sessionView(session, this.isUnread(sessionId), this.sessions.presence(sessionId));
    return view ? { availability: "ready", session: view } : { availability: "loading" };
  }

  // MARK: The Host connection

  private statusChanged(status: HostConnectionStatus, endpoint?: HostEndpoint): void {
    if (status !== this.connection.status) this.log("host status", { status });
    const live = status === "connected";
    this.connection = {
      ...this.connection,
      status,
      ...(live ? {} : { sessions: "pending" }),
      host: endpoint
        ? {
          protocolVersion: endpoint.protocolVersion,
          ...(endpoint.hostBuildId ? { buildId: endpoint.hostBuildId } : {}),
          ...(endpoint.hostRunId ? { runId: endpoint.hostRunId } : {}),
          ...(endpoint.hostLifetime ? { lifetime: endpoint.hostLifetime } : {}),
        }
        : this.connection.host,
    };
    this.hub.touch("connection");
    if (live) {
      this.sendQuietly({ type: "listMainMessages" });
      this.sendQuietly({ type: "getCoreSettings" });
      return;
    }
    this.sessions.disconnected();
    this.main.disconnected();
    this.dock.setLive(false);
    this.hub.touch("main");
    this.hub.touch("dock");
  }

  private registering(bootstrapId: string): void {
    this.sessions.registering(bootstrapId);
    this.expectedBefore = [...this.expected];
    this.seeded = { layout: false, folders: false };
    this.dock.setLive(true);
  }

  private receive(frame: HostFrame): void {
    if (this.sessions.receive(frame)) return;
    if (this.main.receive(frame)) return this.hub.touch("main");
    if (this.dock.receive(frame)) {
      this.seedHost();
      return this.hub.touch("dock");
    }
    if (frame.type === "coreSettingsSnapshot") {
      this.settings = { core: { revision: frame.revision as number, values: frame.settings as Record<string, unknown>, unsetKeys: frame.unsetKeys as string[] } };
      this.hub.touch("settings");
    } else if (frame.type === "pickleCompletionNotice") {
      const { completionId, sessionId, title, summary } = frame as HostFrame & { completionId: string; sessionId: string; title: string; summary?: string };
      this.notices.add({ completionId, sessionId, title, ...(summary ? { summary } : {}) });
      this.hub.touch("ui");
    }
    // Overlay, narration, and device events reach every desktop client; nothing here serves them yet.
  }

  private requestSnapshot(sessionId: string, requestId: string): void {
    this.host.send({ type: "getSessionProjectionSnapshot", requestId, sessionId }, { id: requestId }).catch((error: unknown) => {
      // A missing answer is the recovery's own deadline to judge.
      if (error instanceof HostCommandError) this.sessions.requestRefused(sessionId, requestId);
    });
  }

  private sendQuietly(command: HostFrame): void {
    this.host.send(command).catch((error: unknown) => this.log("host command failed", { type: command.type, error: errorMessage(error) }));
  }

  /** Once per connection, after the sessions are known: the Host puts the ones its layout lacks in this order. */
  private seedHost(): void {
    if (this.options.seedHostStores !== true || this.connection.sessions !== "complete") return;
    const wanted = this.dock.unseeded();
    if (wanted.layout && !this.seeded.layout) {
      this.seeded.layout = true;
      this.sendQuietly({ type: "seedDockLayout", layout: { entries: [] }, appendOrder: this.dock.creationOrder() });
    }
    if (wanted.folders && !this.seeded.folders) {
      this.seeded.folders = true;
      this.sendQuietly({ type: "seedPickleFolders", pinned: [], recent: [] });
    }
  }

  // MARK: Sessions

  private sessionChanged(sessionId: string): void {
    this.expected.delete(sessionId);
    const mark = this.mark(sessionId);
    this.unread.noteMark(sessionId, mark);
    if (this.active.has(sessionId) === mark.archived) {
      if (mark.archived) this.active.delete(sessionId);
      else this.active.add(sessionId);
      this.syncSelection();
    }
    this.hub.touch(`session/${sessionId}`);
    this.hub.touch("dock");
    for (const check of [...this.sessionWaiters]) check();
  }

  private sessionsRemoved(sessionIds: string[], reason: RemovalReason): void {
    this.warmHints.forget(sessionIds);
    for (const sessionId of sessionIds) {
      this.active.delete(sessionId);
      this.unread.dropRead(sessionId);
      // What a list left out is `pruneDrafts`' to judge.
      if (reason === "deleted") this.stores.drafts.delete(sessionId);
      this.hub.touch(`session/${sessionId}`);
      this.hub.touch(`draft/${sessionId}`);
    }
    this.syncSelection();
    this.hub.touch("dock");
  }

  private sessionsListed(outcome: "partial" | "complete"): void {
    this.connection = { ...this.connection, sessions: outcome, everLoaded: true };
    this.hub.touch("connection");
    this.hub.touchSessions();
    this.syncSelection();
    if (outcome === "complete") {
      for (const sessionId of this.expectedBefore) this.dropExpected(sessionId);
      this.pruneDrafts();
      this.seedHost();
    }
  }

  /** Drafts kept from an earlier run for Pickles that are gone. An empty list is too weak a reason to delete what a user typed (P22-099). */
  private pruneDrafts(): void {
    if (this.sessions.entries().size === 0) return;
    for (const draftId of this.stores.drafts.ids()) {
      if (draftId === MAIN_DRAFT_ID || this.sessions.get(draftId) || this.expected.has(draftId)) continue;
      this.stores.drafts.delete(draftId);
      this.hub.touch(`draft/${draftId}`);
    }
  }

  private sessionStalled(sessionId: string): void {
    const now = Date.now();
    if (now - this.lastStallReconnect < STALL_RECONNECT_INTERVAL_MS) return this.log("session stalled again", { sessionId });
    this.lastStallReconnect = now;
    this.host.reconnect("session stalled");
  }

  private syncSelection(): void {
    const active = [...this.active].map((id) => ({ id, updatedAt: metaOf(this.sessions.get(id)!)?.updatedAt ?? "" }));
    this.ui.sync(active, { listed: this.connection.sessions === "complete", archived: (sessionId) => this.mark(sessionId).archived });
    this.hub.touch("ui");
  }

  private dropExpected(sessionId: string): void {
    if (this.expected.delete(sessionId)) this.hub.touch(`session/${sessionId}`);
  }

  private waitForSession(sessionId: string, timeoutMs: number): Promise<boolean> {
    if (this.sessions.get(sessionId)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const end = (found: boolean): void => {
        clearTimeout(timer);
        this.sessionWaiters.delete(check);
        resolve(found);
      };
      const check = (): void => { if (this.sessions.get(sessionId)) end(true); };
      const timer = setTimeout(() => end(false), timeoutMs);
      this.sessionWaiters.add(check);
    });
  }

  private warm(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session && metaOf(session)?.archived !== true) this.warmHints.hint(sessionId);
  }

  // MARK: Unread

  private mark(sessionId: string): { unread: boolean; archived: boolean } {
    const session = this.sessions.get(sessionId);
    const meta = session ? metaOf(session) : undefined;
    return { unread: meta?.unread === true, archived: meta?.archived === true };
  }

  private isUnread(sessionId: string): boolean {
    return this.unread.isShown(sessionId, this.mark(sessionId));
  }

  private async markRead(sessionId: string): Promise<void> {
    if (!this.unread.beginRead(sessionId, this.mark(sessionId))) return;
    this.touchMark(sessionId);
    try {
      await this.host.send({ type: "markSessionRead", sessionId });
    } catch (error) {
      this.unread.dropRead(sessionId);
      this.touchMark(sessionId);
      throw error;
    }
  }

  private touchMark(sessionId: string): void {
    this.hub.touch("dock");
    this.hub.touch(`session/${sessionId}`);
  }
}
