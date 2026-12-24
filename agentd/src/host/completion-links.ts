import { randomUUID } from "node:crypto";
import { z } from "zod";
import { InboxAgentOperationSchema, type InboxAgentOperation, type InboxAgentResult } from "../domain/inbox.js";
import { VaultAgentOperationSchema, VaultRequestError, type VaultAgentOperation, type VaultAgentResult } from "../domain/vault.js";
import { GithubAgentOperationSchema, type GithubAgentOperation, type GithubAgentResult } from "../domain/github-follow.js";
import { CronSessionDelegateInfoSchema, type CronSessionDelegateInfo } from "../domain/cron-session-delegate.js";
import type { LogField } from "../local-log.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { PickleCompletion } from "./completion-router.js";
import { childDaemonId, PRIMARY_DAEMON, type DaemonId, type SessionTopology } from "./session-directory.js";
import { UpstreamLink, type BackoffOptions, type UpstreamConnector } from "./upstream-link.js";

/** The primary reads the completion, may start the main agent for it, and then answers. A local round trip with a model start inside it. */
export const DEFAULT_MAIN_DELIVERY_TIMEOUT_MS = 15_000;

/** How long the Host waits for a child to answer an approved idle release; then it stops the child, which may have fenced its session. */
export const IDLE_RELEASE_REPLY_TIMEOUT_MS = 10_000;

/** A reply that did not come: the link closed, or the daemon did not answer in time. */
class NoReply extends Error {
  constructor(readonly kind: "timeout" | "link", message: string) { super(message); }
}

/** An error reply from the daemon, with the code it sent. */
class ErrorReply extends Error {
  constructor(readonly code: string | undefined, message: string) { super(message); }
}

/** The code of a daemon's refusal before it changed anything (`ControlFailure`). Any other error code may come after the child fenced its session. */
const REFUSED_BEFORE_FENCE_CODE = "async_control_blocked";

/**
 * The Host's decision on a child's request to release itself, and what follows the child's answer. `ChildLifecycle` implements it:
 * the decision and its hold on the session's commands are one synchronous step.
 */
export interface IdleReleaseHost {
  /** Approve only when the requester is the session's live, ready child and nothing is moving. On approval the Host already holds the session's commands. */
  decideIdleRelease(request: { sessionId: string; generation: number; quietMs: number; viewedOnly: boolean }): { approved: true } | { approved: false; reason: string };
  /** The child acknowledged and exits: the Host waits for the exit and stops the process if it stays. */
  idleReleaseAcked(sessionId: string, generation: number): void;
  /** The child's link closed after the approval: it is most likely exiting. The hold ends if it is still there shortly after. */
  idleReleaseLinkLost(sessionId: string, generation: number): void;
  /** The child failed after it fenced its session, or did not answer: it may be leaving. The hold stays and the Host stops the child if it is still there after the grace. */
  idleReleaseUnconfirmed(sessionId: string, generation: number): void;
  /** The child refused before it fenced anything: it stays, and the commands held for it go to it. */
  idleReleaseEnded(sessionId: string, generation: number): void;
}

export interface CompletionLinksOptions {
  connector: UpstreamConnector;
  topology: Pick<SessionTopology, "primaryPort" | "liveChildren" | "childFor">;
  /** Decides where a completion goes and delivers it. Rejects with the reason it was not delivered. */
  route(completion: PickleCompletion): Promise<void>;
  /** A child said on the Host's own link that it holds its session. */
  onSessionHeld?: (daemon: DaemonId, sessionId: string) => void;
  mainDeliveryTimeoutMs?: number;
  /**
   * Answers an agent's mailbox request (`inboxRequested`). Rejects with an error that may carry the mailbox's `code`. Without it every
   * request is refused.
   */
  inbox?: (sessionId: string, operation: InboxAgentOperation) => Promise<InboxAgentResult>;
  /**
   * Answers an agent's Vault request (`vaultRequested`). Rejects with an error that may carry the Vault's `code`. Without it every
   * request is refused. Nothing it returns holds a credential. `linkId` names the link the request came in on (unique per link entry).
   */
  vault?: (sessionId: string, operation: VaultAgentOperation, linkId: string) => Promise<VaultAgentResult>;
  /**
   * A link that carried Vault requests closed (its socket closed, before any reconnect; or the link was removed or the Host stopped):
   * whoever asked on it can no longer be answered. May be called more than once for the same link.
   */
  vaultLinkClosed?: (linkId: string) => void;
  /** Answers a Pickle's pull request tool (`githubRequested`). Rejects with an error that may carry the Host's `code`. Without it every request is refused. */
  github?: (sessionId: string, operation: GithubAgentOperation) => Promise<GithubAgentResult>;
  /** Decides the idle releases the children ask for. Without it every request is denied. */
  idleRelease?: IdleReleaseHost;
  /** An approved release: where the cron extension's delegate for the child's Pi session is, or nothing without one (`cron-session-delegates.ts`). */
  onIdleReleaseApproved?: (sessionId: string, cronSessionDelegate: CronSessionDelegateInfo | undefined) => void;
  idleReleaseReplyTimeoutMs?: number;
  backoff?: BackoffOptions;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

interface PendingCommand {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface LinkEntry {
  /** Opaque and unique to this entry; the Vault tells the requests of a link apart by it. */
  id: string;
  link: UpstreamLink;
  /** Set on a child's link: the child this link is for. */
  child?: { sessionId: string; generation: number };
  /** The question to a child whether it has its session, until it is answered. */
  sessionQueryId?: string | undefined;
  pending: Map<string, PendingCommand>;
  readyWaiters: Array<() => void>;
  commandCount: number;
}

/**
 * The Host's own connection to every live daemon, the primary and each child (docs/multi-platform-plan.md 6.7, step 2g). Each
 * registers as a core client holding `pickleCompletion` (and, on a child's link, `pickleIdleRelease`) and nothing else (no projection), so a daemon always has a place to send a
 * finished Pickle's completion, whether or not any app or phone is connected. The daemon asks (`pickleCompletionRequested`), the
 * Host routes the completion (`CompletionRouter`), and the link answers with `completePickleCompletion`. These links are
 * independent of the clients' relays: a link opens when its daemon is ready or adopted, reconnects while the daemon lives, and
 * closes when it exits. A daemon that finds no holder waits for one, which is what makes a Host restart around a daemon that
 * stayed up lose nothing.
 *
 * The primary's link is also how the Host delivers a completion to the main agent: it sends `notifyMainOfPickleCompletion` there.
 */
export class CompletionLinks {
  private readonly links = new Map<DaemonId, LinkEntry>();
  private stopped = false;

  constructor(private readonly options: CompletionLinksOptions) {}

  /** Opens a link to every live daemon that has none and closes the links of daemons that are gone. Call when a daemon became ready or exited. */
  sync(): void {
    if (this.stopped) return;
    const wanted = new Map<DaemonId, () => number | undefined>();
    const children = new Map<DaemonId, { sessionId: string; generation: number }>();
    const { topology } = this.options;
    if (topology.primaryPort() !== undefined) wanted.set(PRIMARY_DAEMON, () => topology.primaryPort());
    for (const child of topology.liveChildren()) {
      const daemon = childDaemonId(child.sessionId, child.generation);
      children.set(daemon, { sessionId: child.sessionId, generation: child.generation });
      wanted.set(daemon, () => {
        const current = topology.childFor(child.sessionId);
        return current?.generation === child.generation ? current.port : undefined;
      });
    }
    for (const [daemon, entry] of this.links) {
      if (wanted.has(daemon)) continue;
      this.close(entry);
      this.links.delete(daemon);
    }
    for (const [daemon, resolvePort] of wanted) if (!this.links.has(daemon)) this.open(daemon, resolvePort, children.get(daemon));
  }

  stop(): void {
    this.stopped = true;
    for (const entry of this.links.values()) this.close(entry);
    this.links.clear();
  }

  /**
   * Delivers a completion to the main agent: the primary accepted it, or it refused and says why. It waits for the primary's link
   * while it is not connected, within the delivery bound; the caller does not try again.
   */
  async deliverMain(completion: PickleCompletion): Promise<void> {
    const deadline = Date.now() + (this.options.mainDeliveryTimeoutMs ?? DEFAULT_MAIN_DELIVERY_TIMEOUT_MS);
    const entry = await this.primaryEntryWhenReady(deadline);
    await this.sendCommand(entry, {
      type: "notifyMainOfPickleCompletion",
      sessionId: completion.sessionId,
      prompt: completion.prompt,
      ...(completion.cwd !== undefined ? { cwd: completion.cwd } : {}),
      completionId: completion.completionId,
      title: completion.title,
      status: completion.status,
      ...(completion.summary !== undefined ? { summary: completion.summary } : {}),
      notifyMainOnCompletion: completion.notifyMainOnCompletion,
      notifyMacOSOnCompletion: completion.notifyMacOSOnCompletion,
    }, Math.max(deadline - Date.now(), 1));
  }

  /**
   * Sends one command on the Host's own link to a daemon (a follow-up the GitHub follow hands over, a system note) and resolves when the
   * daemon acks it. It waits for the link while the daemon starts, within `timeoutMs` in all, and rejects with the daemon's refusal.
   */
  async sendToDaemon(target: { kind: "primary" } | { kind: "child"; sessionId: string; generation: number }, body: Record<string, unknown>, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const daemon = target.kind === "primary" ? PRIMARY_DAEMON : childDaemonId(target.sessionId, target.generation);
    for (;;) {
      const entry = this.links.get(daemon);
      if (entry?.link.ready) return this.sendCommand(entry, body, Math.max(deadline - Date.now(), 1));
      const remaining = deadline - Date.now();
      if (this.stopped || remaining <= 0) throw new Error("The Host is not connected to the daemon.");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(remaining, 250));
        timer.unref?.();
        entry?.readyWaiters.push(() => { clearTimeout(timer); resolve(); });
      });
    }
  }

  private open(daemon: DaemonId, resolvePort: () => number | undefined, child?: { sessionId: string; generation: number }): void {
    const entry: LinkEntry = {
      id: `link-${randomUUID()}`,
      ...(child ? { child } : {}),
      link: new UpstreamLink({
        daemon,
        connector: this.options.connector,
        resolvePort,
        ...(this.options.backoff ? { backoff: this.options.backoff } : {}),
        onReady: () => {
          this.write(entry, { type: "registerAppCapabilities", capabilities: entry.child ? ["pickleCompletion", "pickleIdleRelease", "inboxRequests", "githubRequests", "vaultRequests"] : ["pickleCompletion", "inboxRequests", "githubRequests", "vaultRequests"], profile: "core" });
          if (entry.child && this.options.onSessionHeld) entry.sessionQueryId = this.write(entry, { type: "listOwnedSessions" });
          for (const resolve of entry.readyWaiters.splice(0)) resolve();
        },
        onMessage: (text) => this.read(entry, text),
        onDown: () => {
          this.options.vaultLinkClosed?.(entry.id);
          this.failPending(entry, "The Host's connection to the daemon closed.");
        },
      }),
      pending: new Map(),
      readyWaiters: [],
      commandCount: 0,
    };
    this.links.set(daemon, entry);
    entry.link.start();
  }

  private close(entry: LinkEntry): void {
    entry.link.stop();
    // `stop` closes the socket without telling `onDown`, so this is the other way a link ends.
    this.options.vaultLinkClosed?.(entry.id);
    this.failPending(entry, "The daemon exited.");
    for (const resolve of entry.readyWaiters.splice(0)) resolve();
  }

  private failPending(entry: LinkEntry, message: string): void {
    for (const [id, pending] of entry.pending) {
      clearTimeout(pending.timer);
      pending.reject(new NoReply("link", message));
      entry.pending.delete(id);
    }
  }

  private write(entry: LinkEntry, body: Record<string, unknown>): string {
    entry.commandCount += 1;
    const id = `host-completion-${entry.link.daemon}-${entry.commandCount}`;
    entry.link.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...body }));
    return id;
  }

  private sendCommand(entry: LinkEntry, body: Record<string, unknown>, timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const toPrimary = entry.link.daemon === PRIMARY_DAEMON;
      if (!entry.link.ready) {
        reject(new Error(toPrimary ? "The Host is not connected to the primary." : "The Host is not connected to this Pickle's daemon."));
        return;
      }
      const id = this.write(entry, body);
      const timer = setTimeout(() => {
        entry.pending.delete(id);
        reject(new NoReply("timeout", toPrimary ? "The primary did not answer in time." : "This Pickle's daemon did not answer in time."));
      }, timeoutMs);
      timer.unref?.();
      entry.pending.set(id, { resolve, reject, timer });
    });
  }

  private async primaryEntryWhenReady(deadline: number): Promise<LinkEntry> {
    for (;;) {
      const entry = this.links.get(PRIMARY_DAEMON);
      if (entry?.link.ready) return entry;
      const remaining = deadline - Date.now();
      if (this.stopped || remaining <= 0) throw new Error("The Host is not connected to the primary.");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(remaining, 250));
        timer.unref?.();
        entry?.readyWaiters.push(() => { clearTimeout(timer); resolve(); });
      });
    }
  }

  private read(entry: LinkEntry, text: string): void {
    if (entry.sessionQueryId !== undefined && text.includes('"type":"pickleSessionsSnapshot"')) this.readOwnedSessions(entry, text);
    else if (text.includes('"type":"pickleCompletionRequested"')) this.readRequest(entry, text);
    else if (text.includes('"type":"pickleIdleReleaseRequested"')) this.readIdleReleaseRequest(entry, text);
    else if (text.includes('"type":"inboxRequested"')) this.readInboxRequest(entry, text);
    else if (text.includes('"type":"githubRequested"')) this.readGithubRequest(entry, text);
    else if (text.includes('"type":"vaultRequested"')) this.readVaultRequest(entry, text);
    else if (entry.pending.size > 0 && (text.includes('"type":"ack"') || text.includes('"type":"error"'))) this.readReply(entry, text);
  }

  private readOwnedSessions(entry: LinkEntry, text: string): void {
    let frame: { commandId?: unknown; sessions?: unknown };
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    const { child } = entry;
    if (!child || frame.commandId !== entry.sessionQueryId || !Array.isArray(frame.sessions)) return;
    entry.sessionQueryId = undefined;
    if (frame.sessions.some((session: { id?: unknown } | null) => session?.id === child.sessionId)) this.options.onSessionHeld?.(entry.link.daemon, child.sessionId);
  }

  private readReply(entry: LinkEntry, text: string): void {
    let frame: { type?: unknown; commandId?: unknown; code?: unknown; message?: unknown };
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    if (typeof frame.commandId !== "string") return;
    const pending = entry.pending.get(frame.commandId);
    if (!pending) return;
    entry.pending.delete(frame.commandId);
    clearTimeout(pending.timer);
    if (frame.type === "ack") pending.resolve();
    else pending.reject(new ErrorReply(typeof frame.code === "string" ? frame.code : undefined, typeof frame.message === "string" && frame.message ? frame.message : "The primary refused the completion."));
  }

  /**
   * A child asks to release itself. The decision is the lifecycle's, in this turn. A denial is final and the child stays. An approval
   * is also the commit: the child checks again, answers (an ack, then it exits, or an error) and the Host follows what it says.
   */
  private readIdleReleaseRequest(entry: LinkEntry, text: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    if (frame.type !== "pickleIdleReleaseRequested" || typeof frame.requestId !== "string") return;
    const requestId = frame.requestId;
    const { child } = entry;
    const { sessionId, quietMs } = frame;
    const decision = child && sessionId === child.sessionId && typeof quietMs === "number" && typeof frame.viewedOnly === "boolean"
      ? this.options.idleRelease?.decideIdleRelease({ sessionId: child.sessionId, generation: child.generation, quietMs, viewedOnly: frame.viewedOnly })
      : undefined;
    if (!child || !decision?.approved) {
      this.options.log?.("idle release denied", { sessionId: typeof sessionId === "string" ? sessionId : "", reason: decision && !decision.approved ? decision.reason : "the request does not match this child" });
      this.write(entry, { type: "completePickleIdleRelease", requestId, approved: false });
      return;
    }
    this.options.log?.("idle release approved", { sessionId: child.sessionId, generation: child.generation, quietMs: quietMs as number });
    this.noteIdleReleaseApproved(child.sessionId, frame);
    const host = this.options.idleRelease!;
    void this.sendCommand(entry, { type: "completePickleIdleRelease", requestId, approved: true }, this.options.idleReleaseReplyTimeoutMs ?? IDLE_RELEASE_REPLY_TIMEOUT_MS).then(
      () => host.idleReleaseAcked(child.sessionId, child.generation),
      (error: unknown) => {
        if (error instanceof NoReply && error.kind === "link") {
          this.options.log?.("idle release ended", { sessionId: child.sessionId, generation: child.generation, outcome: "link" });
          host.idleReleaseLinkLost(child.sessionId, child.generation);
          return;
        }
        // Only a refusal before the fence lets the child stay. A failure after it (the child exits once it wrote the error) and a
        // missing answer (the Host cannot tell whether the child fenced) both follow the ack path: the hold stays until it is gone.
        const refused = error instanceof ErrorReply && error.code === REFUSED_BEFORE_FENCE_CODE;
        const outcome = refused ? "refused" : error instanceof NoReply ? "timeout" : "failed";
        this.options.log?.("idle release ended", { sessionId: child.sessionId, generation: child.generation, outcome, error: error instanceof Error ? error.message : String(error) });
        if (refused) host.idleReleaseEnded(child.sessionId, child.generation);
        else host.idleReleaseUnconfirmed(child.sessionId, child.generation);
      },
    );
  }

  private noteIdleReleaseApproved(sessionId: string, frame: Record<string, unknown>): void {
    this.options.onIdleReleaseApproved?.(sessionId, cronSessionDelegateFrom(frame));
  }

  /**
   * An agent's mailbox tool. A child hosts one Pickle, so it may only speak for that one; the primary hosts the main agent and the
   * Pickles it runs itself. The answer carries the mailbox's result, or its error code and message.
   */
  private readInboxRequest(entry: LinkEntry, text: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    const requestId = typeof (raw as { requestId?: unknown }).requestId === "string" ? (raw as { requestId: string }).requestId : undefined;
    if (!requestId) return;
    const parsed = InboxRequestedFrameSchema.safeParse(raw);
    const refuse = (errorCode: string, errorMessage: string) => { this.write(entry, { type: "completeInboxRequest", requestId, errorCode, errorMessage }); };
    if (!parsed.success) return refuse("inboxInvalid", "The inbox request is not valid.");
    const { sessionId, operation } = parsed.data;
    if (entry.child && entry.child.sessionId !== sessionId) return refuse("inboxCallerRejected", "A Pickle's daemon can only use the inbox for its own Pickle.");
    // Scheduled jobs run in the primary's Task workers; a Pickle's daemon cannot speak for one.
    if (entry.child && operation.op === "post" && operation.cronJobId !== undefined) return refuse("inboxCallerRejected", "Only the primary can post for a scheduled job.");
    if (!this.options.inbox) return refuse("inboxUnavailable", "The inbox is not available.");
    void this.options.inbox(sessionId, operation).then(
      (result) => { this.write(entry, { type: "completeInboxRequest", requestId, result }); },
      (error: unknown) => {
        const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "inboxFailed";
        refuse(code, error instanceof Error && error.message ? error.message : "The inbox could not answer.");
      },
    );
  }

  /**
   * An agent's Vault tool. Like the mailbox: a child may only speak for its own Pickle, and the answer carries the result or the Vault's
   * error code. Only the Vault's own refusals (`VaultRequestError`) pass their text on; any other failure gets a fixed sentence.
   */
  private readVaultRequest(entry: LinkEntry, text: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    const requestId = typeof (raw as { requestId?: unknown }).requestId === "string" ? (raw as { requestId: string }).requestId : undefined;
    if (!requestId) return;
    const refuse = (errorCode: string, errorMessage: string) => { this.write(entry, { type: "completeVaultRequest", requestId, errorCode, errorMessage }); };
    const parsed = VaultRequestedFrameSchema.safeParse(raw);
    if (!parsed.success) return refuse("vaultInvalid", "The Vault request is not valid.");
    const { sessionId, operation } = parsed.data;
    if (entry.child && entry.child.sessionId !== sessionId) return refuse("vaultInvalid", "A Pickle's daemon can only use the Vault for its own Pickle.");
    if (!this.options.vault) return refuse("vaultUnavailable", "The Vault is not available.");
    void this.options.vault(sessionId, operation, entry.id).then(
      (result) => { this.write(entry, { type: "completeVaultRequest", requestId, result }); },
      (error: unknown) => {
        if (error instanceof VaultRequestError) refuse(error.code, error.message);
        else refuse("vaultRequestFailed", "The Vault could not answer.");
      },
    );
  }

  /** A Pickle's pull request tool. Like the mailbox: a child may only speak for its own Pickle, and the answer carries the result or the Host's error code. */
  private readGithubRequest(entry: LinkEntry, text: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    const requestId = typeof (raw as { requestId?: unknown }).requestId === "string" ? (raw as { requestId: string }).requestId : undefined;
    if (!requestId) return;
    const refuse = (errorCode: string, errorMessage: string) => { this.write(entry, { type: "completeGithubRequest", requestId, errorCode, errorMessage }); };
    const parsed = GithubRequestedFrameSchema.safeParse(raw);
    if (!parsed.success) return refuse("githubInvalid", "The GitHub request is not valid.");
    const { sessionId, operation } = parsed.data;
    if (entry.child && entry.child.sessionId !== sessionId) return refuse("githubInvalid", "A Pickle's daemon can only watch pull requests for its own Pickle.");
    if (!this.options.github) return refuse("githubUnavailable", "Watching pull requests is not available.");
    void this.options.github(sessionId, operation).then(
      (result) => { this.write(entry, { type: "completeGithubRequest", requestId, result }); },
      (error: unknown) => {
        const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "githubUnavailable";
        refuse(code, error instanceof Error && error.message ? error.message : "GitHub could not answer.");
      },
    );
  }

  private readRequest(entry: LinkEntry, text: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    if (frame.type !== "pickleCompletionRequested" || typeof frame.requestId !== "string") return;
    const requestId = frame.requestId;
    const completion = completionFrom(frame);
    if (!completion) {
      this.write(entry, { type: "completePickleCompletion", requestId, errorMessage: "The completion request is not complete." });
      return;
    }
    void this.options.route(completion).then(
      () => { this.write(entry, { type: "completePickleCompletion", requestId }); },
      (error: unknown) => { this.write(entry, { type: "completePickleCompletion", requestId, errorMessage: error instanceof Error && error.message ? error.message : "The completion could not be delivered." }); },
    );
  }
}

/** Parsed here, not trusted: the daemon is the Host's own, but a frame that does not match is answered as refused, never applied. */
const GithubRequestedFrameSchema = z.object({ type: z.literal("githubRequested"), requestId: z.string().min(1), sessionId: z.string().min(1), operation: GithubAgentOperationSchema });
const VaultRequestedFrameSchema = z.object({ type: z.literal("vaultRequested"), requestId: z.string().min(1), sessionId: z.string().min(1), operation: VaultAgentOperationSchema });
const InboxRequestedFrameSchema = z.object({ type: z.literal("inboxRequested"), requestId: z.string().min(1), sessionId: z.string().min(1), operation: InboxAgentOperationSchema });

function cronSessionDelegateFrom(frame: Record<string, unknown>): CronSessionDelegateInfo | undefined {
  const parsed = CronSessionDelegateInfoSchema.safeParse(frame.cronSessionDelegate);
  return parsed.success ? parsed.data : undefined;
}

function completionFrom(frame: Record<string, unknown>): PickleCompletion | undefined {
  const { sessionId, prompt, completionId, title, cwd, summary } = frame;
  if (typeof sessionId !== "string" || typeof prompt !== "string" || typeof completionId !== "string" || typeof title !== "string") return undefined;
  if (frame.status !== "completed") return undefined;
  return {
    sessionId,
    prompt,
    completionId,
    title,
    status: "completed",
    ...(typeof cwd === "string" ? { cwd } : {}),
    ...(typeof summary === "string" ? { summary } : {}),
    notifyMainOnCompletion: frame.notifyMainOnCompletion === true,
    notifyMacOSOnCompletion: frame.notifyMacOSOnCompletion === true,
  };
}
