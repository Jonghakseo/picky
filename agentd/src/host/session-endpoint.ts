import type { AlarmService } from "../features/alarms/alarm-service.js";
import type { AppSettingsService } from "../features/app-settings/app-settings-service.js";
import type { InboxService } from "./inbox-service.js";
import type { MeetingService } from "./meeting-service.js";
import type { VaultService } from "./vault-service.js";
import { ActivityLedgerService } from "./activity-ledger-service.js";
import type { ActivityLedgerStore } from "./activity-ledger-store.js";
import type { GithubConnectorService } from "./github/connector-service.js";
import type { GithubFollowService } from "./github/follow-service.js";
import { randomUUID } from "node:crypto";
import type { LogField } from "../local-log.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { CreationWorktreeGit } from "./creation-worktrees.js";
import { DockLayoutService } from "./dock-layout-service.js";
import type { DockLayoutStore } from "./dock-layout-store.js";
import { PickleFoldersService } from "./pickle-folders-service.js";
import type { PickleFoldersStore } from "./pickle-folders-store.js";
import type { CronJobsService } from "./cron-jobs/cron-jobs-service.js";
import type { PluginCatalogService } from "./plugin-catalog-service.js";
import { SessionDirectory, type SessionTopology } from "./session-directory.js";
import type { PickleCompletionNotice } from "./completion-router.js";
import type { RepositoryQueryRunner } from "./repository/repository-worker-host.js";
import { SessionRelay, type RelayClient, type RelayTiming } from "./session-relay.js";
import { retiringRefusal, type AcceptedWork } from "./host-retirement.js";
import type { UpstreamConnector } from "./upstream-link.js";
import type { HostRemoteAccessService } from "./session-relay-remote-access.js";

/**
 * The Host's root path behaves like one agentd daemon, so anything that takes a daemon URL (the
 * gateway, the CLI connection file, picky-debug) can use the Host URL as is. The Host's own lifecycle
 * protocol lives on `HOST_CONTROL_PATH`.
 */
export const SESSION_ENDPOINT_PATH = "/";
/** Every command type `AcceptedWork` keeps contains one of these (the creations and `runScheduledJob`). */
const WORK_COMMAND_HINT = /"(create[A-Za-z]*|duplicatePickleSession|runScheduledJob)"/;
export const HOST_CONTROL_PATH = "/host";
const HOST_STOPPING_CLOSE_CODE = 1001;

export interface SessionEndpointOptions {
  topology: SessionTopology;
  connector: UpstreamConnector;
  /** One table per Host process; a test may inject its own to pick the epoch. */
  directory?: SessionDirectory;
  /** Settles once the Host knows which daemons are running: before that, ownership is not known. */
  ready?: Promise<void>;
  /**
   * The Host's dock layout file. The endpoint serves the dock layout protocol to clients that register `dockLayout`
   * when it is given. The store must be loaded before the first connection is served: fold `store.ready` into `ready`.
   */
  dockLayoutStore?: DockLayoutStore;
  /** The Host's recent and pinned Pickle folders, served the same way to clients that register `pickleFolders`. */
  pickleFoldersStore?: PickleFoldersStore;
  /** What people do with Picky, counted for the Statistics page, and the medals: served to clients that register `hubActivity`. */
  activityLedgerStore?: ActivityLedgerStore;
  /** The settings the Mac app keeps on macOS, when this Host owns them: served to clients that register `appSettings`, and to `picky settings`. Fold its `ready` into `ready`. */
  appSettings?: AppSettingsService;
  /** The Host's repository worker, served to clients that register `repository` (docs/multi-platform-plan.md step 3a-3). */
  repository?: RepositoryQueryRunner;
  /** Makes the worktree of a creation that asks for one; see `creation-worktrees.ts`. */
  creationWorktrees?: CreationWorktreeGit;
  /** The Host's mailbox (docs/inbox-plan.md): its commands are answered for any client, its snapshots go to clients that register `inbox`. */
  inbox?: InboxService;
  /** The Host's alarms (moved from the primary): every client that registers is sent the list, and any client may send the commands. */
  alarms?: AlarmService;
  /** The Host's meetings (docs/meeting-mode-implementation.md): its commands are answered for any client, its snapshot goes to clients that register `meetings`, and the app that registers `meetingWorker` is sent the capture and transcription work. */
  meetings?: MeetingService;
  /** The Host's Vault (docs/vault-implementation.md): its commands are answered for a client that registers `vault`, and the app that registers `vaultValues` is asked for credential values. */
  vault?: VaultService;
  /** The Host's GitHub connector (docs/github-connector-plan.md): its commands are answered for any client, its state goes to clients that register `github`. */
  github?: GithubConnectorService;
  /** The Host's following of pull requests (docs/github-connector-plan.md 11.3): served with the connector's commands and events. */
  githubFollow?: GithubFollowService;
  /** Remote access, when this Host drives it itself: served to desktop clients that register `remoteAccess`, and to `picky telegram-*`. */
  remoteAccess?: HostRemoteAccessService;
  /** The Host's plugin catalog, served to clients that register `pluginCatalog`. Fold its `ready` into `ready` (`plugin-catalog-wiring.ts`). */
  pluginCatalog?: PluginCatalogService;
  /** The scheduled jobs, served to clients that register `cronJobs`. */
  cronJobs?: CronJobsService;
  /**
   * A client registered and was sent the end of its bootstrap. `send` sends it a completion's macOS notice and returns whether it took it (only a desktop client does).
   * The Host uses this to give a desktop client the banners that had nobody to go to when their Pickle finished.
   */
  onClientBootstrapped?: (send: (notice: PickleCompletionNotice) => boolean) => void;
  timing?: Partial<RelayTiming>;
  log?: (event: string, fields?: Record<string, LogField>) => void;
  /**
   * A client marked a session read (`markSessionRead`, from the Mac or the phone), whatever its owner then answers. A background Host
   * settles that Pickle's completions it kept in the inbox while no app was connected (docs/host-background-mode.md).
   */
  onSessionRead?: (sessionId: string) => void;
  /** The Host is retiring: every connection refuses commands that start new work (`host-retirement.ts`). */
  retiring?: () => boolean;
  /** Where the commands that start work are kept until they are answered (`AcceptedWork`). */
  acceptedWork?: AcceptedWork;
}

export interface SessionConnection {
  /** One text frame from the client. */
  receive(text: string): void;
  /** The client's socket is gone. */
  closed(): void;
}

/**
 * The Host's client-facing session endpoint: every connection behaves like one agentd daemon, with
 * the sessions of all daemons behind it (docs/multi-platform-plan.md 6.3). It owns the one session
 * table of the Host process and one relay per connection.
 */
export class SessionEndpoint {
  readonly directory: SessionDirectory;
  readonly dockLayout?: DockLayoutService;
  readonly pickleFolders?: PickleFoldersService;
  readonly activityLedger?: ActivityLedgerService;
  private readonly relays = new Set<SessionRelay>();
  /** The Host knows which daemons are running (adoption is over, or there is nothing to adopt). */
  private adopted: boolean;
  private refusing = false;

  constructor(private readonly options: SessionEndpointOptions) {
    this.directory = options.directory ?? new SessionDirectory();
    if (options.pickleFoldersStore) {
      this.pickleFolders = new PickleFoldersService({ store: options.pickleFoldersStore, ...(options.log ? { log: options.log } : {}) });
    }
    if (options.activityLedgerStore) {
      this.activityLedger = new ActivityLedgerService({ store: options.activityLedgerStore, ...(options.alarms ? { alarms: options.alarms } : {}), ...(options.log ? { log: options.log } : {}) });
    }
    if (options.dockLayoutStore) {
      this.dockLayout = new DockLayoutService({
        store: options.dockLayoutStore,
        directory: this.directory,
        topology: options.topology,
        ...(options.log ? { log: options.log } : {}),
      });
    }
    this.adopted = options.ready === undefined;
    if (options.ready) void options.ready.then(() => { this.adopted = true; }, () => { this.adopted = true; });
  }

  /**
   * Whether a new session connection is served. Before the primary is ready a connection would only
   * wait, and a client's own command timeout fires first; a daemon does not listen until it is
   * ready and its clients already retry a refused connection, so the Host refuses the same way.
   * It also refuses once shutdown has begun.
   */
  accepting(): boolean {
    return this.adopted && !this.refusing && this.options.topology.primaryPort() !== undefined;
  }

  /** Shutdown began: no new connection is served, and the ones open stay until `stop`. */
  refuseConnections(): void {
    this.refusing = true;
  }

  /** Accepts a client: it gets the daemon `hello` at once, and its relay opens once the Host is ready. */
  connect(rawClient: RelayClient): SessionConnection {
    const accepted = this.options.acceptedWork;
    const key = {};
    const client: RelayClient = accepted ? {
      send: (text) => { accepted.noteSent(key, text); rawClient.send(text); },
      close: (code, reason) => rawClient.close(code, reason),
      bufferedAmount: () => rawClient.bufferedAmount(),
    } : rawClient;
    client.send(JSON.stringify({
      id: `event-${randomUUID()}`,
      protocolVersion: PROTOCOL_VERSION,
      timestamp: new Date().toISOString(),
      type: "hello",
      serverName: "picky-agentd",
      supportedProtocolVersions: [PROTOCOL_VERSION],
    }));
    let relay: SessionRelay | undefined;
    let closed = false;
    const early: string[] = [];
    const open = (): void => {
      if (closed) return;
      relay = this.createRelay(client);
      this.relays.add(relay);
      relay.start();
      for (const text of early.splice(0)) relay.handleClientMessage(text);
    };
    if (this.options.ready) void this.options.ready.then(open, open);
    else open();
    return {
      receive: (text) => {
        if (this.refuseWhileRetiring(client, text, key)) return;
        this.noteSessionRead(text);
        if (relay) relay.handleClientMessage(text);
        else early.push(text);
      },
      closed: () => {
        closed = true;
        accepted?.closed(key);
        if (!relay) return;
        relay.stop();
        this.relays.delete(relay);
      },
    };
  }

  private noteSessionRead(text: string): void {
    const listener = this.options.onSessionRead;
    // Only frames that can be one are parsed here.
    if (!listener || !text.includes("markSessionRead")) return;
    try {
      const frame: unknown = JSON.parse(text);
      if (typeof frame !== "object" || frame === null) return;
      const { type, sessionId } = frame as Record<string, unknown>;
      if (type === "markSessionRead" && typeof sessionId === "string" && sessionId) listener(sessionId);
    } catch {
      // The relay answers a frame it cannot read.
    }
  }

  /**
   * A retiring Host answers a command that starts new work itself (`host-retirement.ts`); any other command goes on, and one
   * that starts work is kept in `acceptedWork` until it is answered. Returns whether the command was answered here.
   */
  private refuseWhileRetiring(client: RelayClient, text: string, key: object): boolean {
    // Most frames are neither refused nor kept: only those are parsed here (the relay parses every frame itself).
    if (!this.options.retiring?.() && !(this.options.acceptedWork && WORK_COMMAND_HINT.test(text))) return false;
    let frame: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
      frame = parsed as Record<string, unknown>;
    } catch {
      return false;
    }
    const refusal = retiringRefusal(frame, this.options.retiring);
    if (!refusal) {
      this.options.acceptedWork?.noteCommand(key, frame);
      return false;
    }
    client.send(JSON.stringify({
      id: `event-${randomUUID()}`, protocolVersion: PROTOCOL_VERSION, timestamp: new Date().toISOString(),
      type: "error", code: refusal.code, message: refusal.message, ...(typeof frame.id === "string" ? { commandId: frame.id } : {}),
    }));
    return true;
  }

  /** Whether any client's reload to every daemon is still waiting for one of them. The lifecycle does not let a child leave meanwhile. */
  fanoutInFlight(): boolean {
    return [...this.relays].some((relay) => relay.fanoutCommandInFlight());
  }

  /**
   * The supervisor or the child lifecycle changed: every relay matches its upstreams to it, then the held commands of
   * every connection are tried again in the order they reached the Host (a command from the phone that came first goes
   * out before the app's later one, whichever connection is older).
   */
  topologyChanged(): void {
    const relays = [...this.relays];
    for (const relay of relays) relay.syncUpstreams();
    const held = relays.flatMap((relay) => relay.takeHeld()).sort((a, b) => a.sequence - b.sequence);
    for (const item of held) item.resume();
    this.dockLayout?.reevaluate();
  }

  /**
   * Resolves once every connection that keeps a projection view has been sent a frame for the session, or after `timeoutMs`
   * (a client that cannot be reached does not hold the answer up). A session whose frames reached the clients before it is
   * announced elsewhere cannot be overtaken by that announcement.
   */
  async awaitSessionProjected(sessionId: string, timeoutMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); timer.unref?.(); });
    await Promise.race([Promise.all([...this.relays].map((relay) => relay.awaitProjected(sessionId))), expired]);
    if (timer) clearTimeout(timer);
  }

  /** Sends the completion's macOS banner notice to every connected desktop client, and returns how many it reached. */
  notifyDesktopClients(notice: PickleCompletionNotice): number {
    let sent = 0;
    for (const relay of [...this.relays]) if (relay.sendCompletionNotice(notice)) sent += 1;
    return sent;
  }

  stop(): void {
    this.refusing = true;
    for (const relay of [...this.relays]) relay.close(HOST_STOPPING_CLOSE_CODE, "host-stopping");
    this.relays.clear();
  }

  private createRelay(client: RelayClient): SessionRelay {
    return new SessionRelay({
      client,
      directory: this.directory,
      topology: this.options.topology,
      connector: this.options.connector,
      ...(this.dockLayout ? { dockLayout: this.dockLayout } : {}),
      ...(this.pickleFolders ? { pickleFolders: this.pickleFolders } : {}),
      ...(this.options.appSettings ? { appSettings: this.options.appSettings } : {}),
      ...(this.options.repository ? { repository: this.options.repository } : {}),
      ...(this.options.creationWorktrees ? { creationWorktrees: this.options.creationWorktrees } : {}),
      ...(this.options.inbox ? { inbox: this.options.inbox } : {}),
      ...(this.options.alarms ? { alarms: this.options.alarms } : {}),
      ...(this.options.meetings ? { meetings: this.options.meetings } : {}),
      ...(this.options.vault ? { vault: this.options.vault } : {}),
      ...(this.options.github ? { github: this.options.github } : {}),
      ...(this.options.githubFollow ? { githubFollow: this.options.githubFollow } : {}),
      ...(this.activityLedger ? { activityLedger: this.activityLedger } : {}),
      ...(this.options.remoteAccess ? { remoteAccess: this.options.remoteAccess } : {}),
      ...(this.options.pluginCatalog ? { pluginCatalog: this.options.pluginCatalog } : {}),
      ...(this.options.cronJobs ? { cronJobs: this.options.cronJobs } : {}),
      ...(this.options.timing ? { timing: this.options.timing } : {}),
      ...(this.options.log ? { log: this.options.log } : {}),
      hooks: {
        // A removal that came from a later re-bootstrap (or from another client's registration)
        // is in nobody's completion: every affected client reconnects and bootstraps again.
        onMembershipRemoved: (origin, source) => {
          let closed = 0;
          for (const relay of [...this.relays]) {
            if (origin !== "rebootstrap" && relay === source) continue;
            relay.closeForMembershipChange();
            closed += 1;
          }
          this.options.log?.("session connections closed for membership change", { origin, closed });
        },
        // A deleted session left the table at the daemon's ack: the other connections drop it from their view and stay connected.
        onSessionDeleted: (source, sessionId) => {
          for (const relay of [...this.relays]) if (relay !== source) relay.notifySessionRemoved(sessionId);
        },
        onBootstrapComplete: (relay) => this.options.onClientBootstrapped?.((notice) => relay.sendCompletionNotice(notice)),
      },
    });
  }
}
