import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import type { LogField } from "../local-log.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { commandClass, HOST_HANDLED_COMMAND_TYPES, HOST_ONLY_COMMAND_TYPES } from "./command-classes.js";
import { CliGroupError, type CliGroupRequest, type CreationPlacement, type DockLayoutClient, type DockLayoutService } from "./dock-layout-service.js";
import type { DockLayoutCommand } from "./dock-layout-protocol.js";
import { DOCK_LAYOUT_CAPABILITY, DOCK_LAYOUT_COMMAND_TYPES, DockLayoutCommandSchema } from "./dock-layout-protocol.js";
import { PICKLE_FOLDERS_CAPABILITY, PICKLE_FOLDERS_COMMAND_TYPES, PickleFoldersCommandSchema, type PickleFoldersCommand } from "./pickle-folders-protocol.js";
import { frequentFolders } from "./pickle-folders-policy.js";
import type { PickleFoldersClient, PickleFoldersService } from "./pickle-folders-service.js";
import { INBOX_CAPABILITY, INBOX_COMMAND_TYPES, InboxCommandSchema, type InboxCommand, type InboxSource } from "./inbox-protocol.js";
import { InboxError, type InboxClient, type InboxService } from "./inbox-service.js";
import { ClientPacing } from "./client-pacing.js";
import { FanoutDeadline } from "./fanout-deadline.js";
import { RepositoryClientQueries } from "./repository-queries.js";
import { REPOSITORY_CAPABILITY, REPOSITORY_COMMAND_TYPES, RepositoryCommandSchema, type RepositoryCommand } from "./repository-protocol.js";
import type { RepositoryQueryRunner } from "./repository/repository-worker-host.js";
import { DEFAULT_LEND_TIMEOUT_MS } from "./lease-client.js";
import { DEFAULT_SPAWN_TIMEOUT_MS } from "./supervisor.js";
import { FANOUT_COMMAND_TYPES, commandSessionId, routesToPrimary } from "./command-routing.js";
import { resolveClientProfile } from "../domain/client-profile.js";
import { compareByRecentActivity } from "../domain/pickle-list-summary.js";
import type { PickleCompletionNotice } from "./completion-router.js";
import { childDaemonId, ownerOf, PRIMARY_DAEMON, type DaemonId, type SessionDirectory, type SessionTopology } from "./session-directory.js";
import { UpstreamLink, type BackoffOptions, type UpstreamConnector } from "./upstream-link.js";

/** What the relay needs from one client connection. */
export interface RelayClient {
  send(text: string): void;
  close(code: number, reason: string): void;
  bufferedAmount(): number;
}

export interface RelayTiming {
  /** The upstream a command needs is between sockets while its daemon lives. */
  linkDownHoldMs: number;
  /**
   * A child for the command's session is still starting. It covers the whole handover: the primary's lend (bounded by
   * `DEFAULT_LEND_TIMEOUT_MS`) and the child's start (bounded by the supervisor's spawn deadline), plus a margin for the
   * child to report the session. The app's follow-up confirmation window is 45 s (30 s rejection window plus 15 s delivery
   * allowance, `PickyComposerSender`), so the hold ends before the app gives up on the message.
   */
  childStartingHoldMs: number;
  /** An upstream that has not completed a client's bootstrap by now no longer holds it up. */
  bootstrapTimeoutMs: number;
  /**
   * `bootstrapTimeoutMs` does not run while the Host is not reading its daemons for a slow client (`ClientPacing`): that wait is
   * the client's, not a daemon's. A client that stays slow this long since the bootstrap began gets the partial completion anyway.
   */
  bootstrapMaxMs: number;
  /**
   * The list of every Pickle waits at most this long for a view that is complete: no session mid-handover, every daemon
   * answering, the Host's own start-up reconciliation over. After it the list fails (retryable) instead of coming up short.
   */
  listConsistencyMs: number;
  /** How often a list that found the view incomplete looks again. */
  listRetryMs: number;
  /**
   * A child acked `commitRuntimeRelease` and exits by itself. The child's own shutdown after its ack is
   * bounded by its 2 s force-exit (`PARENT_EXIT_FORCE_SHUTDOWN_MS`), so a child still alive after this has
   * missed that bound: the Host sends SIGTERM.
   */
  releaseExitGraceMs: number;
  /** After that SIGTERM, the time before SIGKILL; the Host's own shutdown grace (`DEFAULT_SHUTDOWN_KILL_GRACE_MS`). */
  releaseKillGraceMs: number;
  backoff?: BackoffOptions;
}

/** A reload sent to every daemon counts as in flight until each answers, and at most this long. */
const FANOUT_COMMAND_BOUND_MS = 60_000;

export const DEFAULT_RELAY_TIMING: RelayTiming = {
  linkDownHoldMs: 10_000,
  childStartingHoldMs: DEFAULT_LEND_TIMEOUT_MS + DEFAULT_SPAWN_TIMEOUT_MS + 5_000,
  bootstrapTimeoutMs: 30_000,
  bootstrapMaxMs: 5 * 60_000,
  listConsistencyMs: 15_000,
  listRetryMs: 50,
  releaseExitGraceMs: 3_000,
  releaseKillGraceMs: 1_500,
};

/** The last resort for a client that stopped reading altogether: pacing (`ClientPacing`) bounds what the daemons add. */
export const MAX_CLIENT_BUFFERED_BYTES = 64 * 1024 * 1024;
export const MEMBERSHIP_CHANGED_CLOSE_CODE = 4000;
export const MEMBERSHIP_CHANGED_REASON = "membership-changed";
const BACKPRESSURE_CLOSE_CODE = 1013;
const MAX_REMEMBERED_REQUESTS = 1_024;
/** The commands that delete a session for good: `deletePickle` is the CLI's name for `deleteSession`, answered by the same daemon. */
const SESSION_DELETE_COMMANDS: ReadonlySet<string> = new Set(["deleteSession", "deletePickle"]);
/** The registered capability that says a client keeps a projection view of the sessions. */
const PROJECTION_V2_CAPABILITY = "sessionProjectionV2";
const RELEASE_COMMIT_COMMAND = "commitRuntimeRelease";
const WAIT_COMMAND = "awaitPickleSessionTerminal";
const WAIT_ANSWER_EVENT = "pickleSessionUpdated";
/** `picky pickle-list`: no daemon can answer it alone, so the Host asks each one for what it holds and merges (`collectOwnedSessions`). */
const LIST_PICKLES_COMMAND = "listPickles";
const LIST_OWNED_COMMAND = "listOwnedSessions";
const WHOAMI_COMMAND = "whoami";
/** `picky pickle-group-*`: the Host's dock layout answers them, and archives each member through its owner. */
const LIST_GROUPS_COMMAND = "listDockGroups";
const MANAGE_GROUPS_COMMAND = "manageDockGroups";
/** A member's archive can stop work and wait for the owner's cleanup, so the Host allows what the owner needs (the CLI's own wait is its call). */
const GROUP_MEMBER_ARCHIVE_MS = 120_000;
const IDENTITY_EVENT = "cliIdentity";
/** How long a `picky inbox-add` from inside a session waits for that session's daemon to vouch for the caller. */
const INBOX_CALLER_CHECK_MS = 10_000;
export const LIST_UNAVAILABLE_CODE = "pickleListUnavailable";
/** The error code of a lease command a client sent: only the Host moves a session's write lease. */
export const HOST_ONLY_COMMAND_CODE = "hostOnlyCommand";

export type MembershipRemovalOrigin = "fanout" | "rebootstrap";

export interface RelayHooks {
  /**
   * An accepted completion removed sessions clients know. `fanout`: it belongs to this relay's own
   * registration, so this client's completion reflects it. `rebootstrap`: it does not, so every
   * client must reconnect and bootstrap again.
   */
  onMembershipRemoved(origin: MembershipRemovalOrigin, relay: SessionRelay): void;
  /**
   * A daemon acknowledged this relay's client's command that deletes a session for good, and the
   * table dropped it. The client removes it itself; every other connection is told with a removal frame.
   */
  onSessionDeleted(relay: SessionRelay, sessionId: string): void;
  /** The relay sent its client the end of its bootstrap, so the client holds the sessions view. Optional: a relay without the hook serves the same. */
  onBootstrapComplete?(relay: SessionRelay): void;
}

export interface SessionRelayOptions {
  client: RelayClient;
  directory: SessionDirectory;
  topology: SessionTopology;
  connector: UpstreamConnector;
  hooks: RelayHooks;
  /** The Host's dock layout keeper. Without it the relay serves no dock layout, whatever a client registers. */
  dockLayout?: DockLayoutService;
  /** The Host's keeper of the recent and pinned Pickle folders; likewise optional. */
  pickleFolders?: PickleFoldersService;
  /** The Host's repository worker: the relay serves repository queries to clients that register `repository` when it is given. */
  repository?: RepositoryQueryRunner;
  /** The Host's mailbox. Without it the relay answers no inbox command and sends no inbox snapshot. */
  inbox?: InboxService;
  timing?: Partial<RelayTiming>;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

type Frame = Record<string, unknown>;

/**
 * A protocol the Host answers itself (the dock layout and Pickle folders; step 3a-3 adds the repository queries). A command of
 * one of its types never reaches a daemon, and only a client that registered its capability may send it. A new Host protocol is
 * one more entry in `SessionRelay.hostProtocols`.
 */
interface HostProtocol {
  /** The name a client lists in `registerAppCapabilities`. The Host removes it before the registration goes to the daemons. */
  capability: string;
  types: ReadonlySet<string>;
  /** The error code of a command from a client that did not register the capability (or from a Host that does not serve it). */
  notRegisteredCode: string;
  schema: ZodType<unknown>;
  /** Whether this Host serves the protocol at all. */
  served: boolean;
  /** The client registered the capability (before the registration goes upstream) or no longer does (`detach`, also when the connection ends). */
  attach?: () => void;
  detach?: () => void;
  handle: (command: unknown) => void;
}

type HoldKind = "primaryLinkDown" | "ownerLinkDown" | "childStarting";

interface Bootstrap {
  /** The registration id this bootstrap answers; only a completion with this id counts. */
  id: string;
  epochs: Set<string>;
  completed: boolean;
  /** The client fan-out this bootstrap was registered for, if one was running then. */
  fanout?: Fanout;
}

interface Fanout {
  id: string;
  /** Upstreams the client's completion still waits for. */
  awaiting: Set<DaemonId>;
  /** Some daemon left `awaiting` without an accepted, authoritative completion: the client's list may omit sessions. */
  partial: boolean;
  done: boolean;
  deadline?: FanoutDeadline;
}

interface LinkEntry {
  link: UpstreamLink;
  bootstrap?: Bootstrap;
}

interface HeldCommand {
  frame: Frame;
  text: string;
  startedAt: number;
  /** When it reached the Host, among every held command of every connection: held commands are released in this order. */
  sequence: number;
  kind: HoldKind;
  timer?: NodeJS.Timeout;
}

/** A held command taken out of its relay's queue, to be tried again. */
export interface HeldCommandHandle {
  sequence: number;
  resume(): void;
}

let heldSequence = 0;

type Route =
  | { kind: "send"; entry: LinkEntry }
  | { kind: "fanout"; entries: LinkEntry[] }
  | { kind: "wait"; hold: HoldKind }
  | { kind: "fail"; code: string; message: string };

/** A command that deletes a session for good, waiting for the ack of the daemon it went to. */
interface PendingDeletion {
  sessionId: string;
  daemon: DaemonId;
}

/**
 * A client's `awaitPickleSessionTerminal`: the daemon that holds the session's lease answers once the session reaches a
 * final status. When the lease moves the relay sends the same command to the new holder and forwards only the first answer.
 */
interface PendingWait {
  frame: Frame;
  text: string;
  sessionId: string;
  /** The daemon the command was last sent to. */
  daemon: DaemonId;
  /** Acks seen for this command id: the first one is the client's, the re-sent copies' are swallowed. */
  acks: number;
  answered: boolean;
}

/** A command the Host sent on an upstream for itself, waiting for the daemon's answer. */
interface InternalRequest {
  daemon: DaemonId;
  /** The answer arrived; the ack that follows it is swallowed too. */
  answered: boolean;
  resolve(frame: Frame): void;
  reject(error: Error): void;
}

/**
 * A client's `commitRuntimeRelease` for a session whose owner is a child, waiting for that child. Its ack
 * is held until the child's process has exited, so the client learns of the release only once nothing of
 * the child can still write its session file.
 */
interface PendingCommit {
  sessionId: string;
  generation: number;
  daemon: DaemonId;
  /** The child acked: it is exiting, and the ack is held for the exit. */
  acked: boolean;
}

const HOLD_ERRORS: Record<HoldKind, { code: string; message: string }> = {
  primaryLinkDown: { code: "primaryUnavailable", message: "The primary daemon is not reachable." },
  ownerLinkDown: { code: "sessionOwnerUnavailable", message: "The daemon that owns this session is not reachable." },
  childStarting: { code: "sessionOwnerUnavailable", message: "The daemon for this session did not become ready in time." },
};

function isRecord(value: unknown): value is Frame {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The fields of a `manageDockGroups` frame the layout needs. */
function groupRequest(frame: Frame): CliGroupRequest {
  return {
    groupAction: frame.groupAction as CliGroupRequest["groupAction"],
    ...(typeof frame.groupId === "string" ? { groupId: frame.groupId } : {}),
    ...(typeof frame.name === "string" ? { name: frame.name } : {}),
    ...(Array.isArray(frame.sessionIds) ? { sessionIds: frame.sessionIds.filter((id): id is string => typeof id === "string") } : {}),
    ...(frame.archiveMode === "continue" || frame.archiveMode === "stopThenArchive" ? { archiveMode: frame.archiveMode } : {}),
  };
}

function hostEvent(body: Frame): string {
  return JSON.stringify({ id: `event-${randomUUID()}`, protocolVersion: PROTOCOL_VERSION, timestamp: new Date().toISOString(), ...body });
}

/**
 * One session connection's side of the Host's session endpoint (its root path) (docs/multi-platform-plan.md 6.3).
 * It owns one upstream per live daemon, so every daemon sees this client as its own subscriber with
 * its own capabilities. Frames pass through as the daemon sent them; only the listed fields of
 * projection frames are rewritten, and bootstrap completions are merged into one. It never folds.
 */
export class SessionRelay {
  private readonly links = new Map<DaemonId, LinkEntry>();
  private readonly timing: RelayTiming;
  private registration?: { id: string; frame: Frame; text: string };
  /** Every id the relay registered with on some upstream; a stray ack or error for one is swallowed. */
  private readonly registrationIds = new Set<string>();
  /** Registration ids the client still waits an ack for; the primary's ack (or error) answers them. */
  private readonly pendingAcks = new Set<string>();
  private fanout?: Fanout;
  private readonly requestOrigins = new Map<string, DaemonId>();
  private readonly pendingDeletions = new Map<string, PendingDeletion>();
  private readonly pendingCommits = new Map<string, PendingCommit>();
  /** Creation commands sent to a child that have not been answered yet: command id to the session it creates. */
  private readonly pendingCreations = new Map<string, { sessionId: string; daemon: DaemonId }>();
  private readonly waits = new Map<string, PendingWait>();
  /** `reloadPlugins` and `reloadPiAuthentication` sent to every daemon: command id to the daemons that have not answered it yet. */
  private readonly fanoutCommands = new Map<string, { awaiting: Set<DaemonId>; timer: NodeJS.Timeout }>();
  /** Requests the Host made on this relay's upstreams for its own use (the list of every Pickle): their replies never reach the client. */
  private readonly internalRequests = new Map<string, InternalRequest>();
  /** `whoami` commands in flight: the daemon that holds the caller describes it, and the Host adds the dock group to its answer. */
  private readonly whoamis = new Set<string>();
  /** Sessions this relay has forwarded a projection frame of, and the callers waiting for the first one. */
  private readonly projected = new Set<string>();
  private projectionWaiters = new Map<string, Array<() => void>>();
  private held: HeldCommand[] = [];
  private stopped = false;
  private readonly pacing: ClientPacing;
  /** The Host capabilities the client's latest registration named. */
  private readonly optedIn = new Set<string>();
  private readonly pickleFoldersClient: PickleFoldersClient = {
    sendPickleFoldersSnapshot: (snapshot, commandId) => this.sendToClient(hostEvent({
      type: "pickleFoldersSnapshot",
      ...(commandId ? { commandId } : {}),
      revision: snapshot.revision,
      seeded: snapshot.seeded,
      pinned: snapshot.folders.pinned,
      recent: snapshot.folders.recent,
      frequent: frequentFolders(snapshot.folders, Date.now()),
    })),
    ackPickleFoldersCommand: (commandId) => this.sendToClient(hostEvent({ type: "ack", commandId })),
    failPickleFoldersCommand: (commandId, code, message) => this.sendError(commandId, code, message),
  };
  private readonly dockClient: DockLayoutClient = {
    sendDockLayoutSnapshot: (snapshot, commandId) => this.sendToClient(hostEvent({
      type: "dockLayoutSnapshot",
      ...(commandId ? { commandId } : {}),
      revision: snapshot.revision,
      seeded: snapshot.seeded,
      layout: snapshot.layout,
    })),
    ackDockLayoutCommand: (commandId) => this.sendToClient(hostEvent({ type: "ack", commandId })),
    failDockLayoutCommand: (commandId, code, message) => this.sendError(commandId, code, message),
  };

  private readonly inboxClient: InboxClient = {
    sendInboxSnapshot: (snapshot) => this.sendToClient(hostEvent({ type: "inboxSnapshot", ...snapshot })),
    sendInboxArrival: (item) => this.sendToClient(hostEvent({ type: "inboxItemArrived", item })),
  };

  private readonly hostProtocols: readonly HostProtocol[];
  /** This client's repository queries; present when the Host serves them. */
  private readonly repositoryQueries?: RepositoryClientQueries;

  constructor(private readonly options: SessionRelayOptions) {
    this.timing = { ...DEFAULT_RELAY_TIMING, ...options.timing };
    this.pacing = new ClientPacing(() => options.client.bufferedAmount(), (paused) => {
      for (const entry of this.links.values()) entry.link.setPaused(paused);
      if (paused) this.fanout?.deadline?.pause();
      else this.fanout?.deadline?.resume();
    });
    if (options.repository) {
      this.repositoryQueries = new RepositoryClientQueries(
        options.repository,
        {
          sendEvent: (body) => this.sendToClient(hostEvent(body)),
          sendError: (commandId, code, message) => this.sendError(commandId, code, message),
          bufferedAmount: () => options.client.bufferedAmount(),
        },
        options.log ? { log: options.log } : {},
      );
    }
    this.hostProtocols = [
      {
        capability: DOCK_LAYOUT_CAPABILITY,
        types: DOCK_LAYOUT_COMMAND_TYPES,
        notRegisteredCode: "dockLayoutNotRegistered",
        schema: DockLayoutCommandSchema,
        served: options.dockLayout !== undefined,
        attach: () => options.dockLayout?.attach(this.dockClient),
        detach: () => options.dockLayout?.detach(this.dockClient),
        handle: (command) => void options.dockLayout?.handle(this.dockClient, command as DockLayoutCommand),
      },
      {
        capability: PICKLE_FOLDERS_CAPABILITY,
        types: PICKLE_FOLDERS_COMMAND_TYPES,
        notRegisteredCode: "pickleFoldersNotRegistered",
        schema: PickleFoldersCommandSchema,
        served: options.pickleFolders !== undefined,
        attach: () => options.pickleFolders?.attach(this.pickleFoldersClient),
        detach: () => options.pickleFolders?.detach(this.pickleFoldersClient),
        handle: (command) => void options.pickleFolders?.handle(this.pickleFoldersClient, command as PickleFoldersCommand),
      },
      {
        // Registering `inbox` only subscribes to the snapshot and arrivals. The commands are answered for any client (the CLI
        // connects once without registering), so none of them is listed here: `dispatch` sends them to `answerInbox`.
        capability: INBOX_CAPABILITY,
        types: new Set<string>(),
        notRegisteredCode: "inboxNotRegistered",
        schema: InboxCommandSchema,
        served: options.inbox !== undefined,
        attach: () => options.inbox?.attach(this.inboxClient),
        detach: () => options.inbox?.detach(this.inboxClient),
        handle: () => undefined,
      },
      {
        capability: REPOSITORY_CAPABILITY,
        types: REPOSITORY_COMMAND_TYPES,
        notRegisteredCode: "repositoryNotRegistered",
        schema: RepositoryCommandSchema,
        served: this.repositoryQueries !== undefined,
        // A client that stops registering the capability, or goes away, ends its queries (not a push or pull: those run to their end).
        detach: () => this.repositoryQueries?.stop(),
        handle: (command) => {
          const parsed = command as RepositoryCommand;
          if (parsed.type === "queryRepository") this.repositoryQueries?.query(parsed);
          else if (parsed.type === "runRepositoryRemote") this.repositoryQueries?.remote(parsed);
          else this.repositoryQueries?.cancel(parsed.commandId);
        },
      },
    ];
  }

  /** Opens an upstream to every live daemon. */
  start(): void {
    this.reconcile();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.pacing.stop();
    for (const protocol of this.hostProtocols) protocol.detach?.();
    for (const entry of this.links.values()) entry.link.stop();
    this.links.clear();
    const dropped = this.held;
    this.held = [];
    for (const item of dropped) if (item.timer) clearTimeout(item.timer);
    // A creation held for its child's start has nobody left to deliver it to, so it ends as a hold that expired: the child that
    // never reported is stopped and the id is free again. A creation that reached its child is not held and stays as it is.
    for (const item of dropped) {
      if (item.kind !== "childStarting" || commandClass(item.frame) !== "creation") continue;
      const sessionId = commandSessionId(item.frame);
      if (sessionId !== undefined) {
        this.options.topology.commandHoldExpired(sessionId);
        this.options.dockLayout?.cancelNewSessionPlacement(sessionId);
      }
    }
    this.fanout?.deadline?.stop();
    this.failInternalRequests(() => true, "The connection closed.");
    this.whoamis.clear();
    this.pendingAcks.clear();
    this.pendingDeletions.clear();
    this.pendingCommits.clear();
    this.pendingCreations.clear();
    this.waits.clear();
    for (const command of this.fanoutCommands.values()) clearTimeout(command.timer);
    this.fanoutCommands.clear();
    this.releaseProjectionWaiters();
  }

  /** Whether a reload this client sent to every daemon is still unanswered by one of them. A child that leaves meanwhile makes it partial. */
  fanoutCommandInFlight(): boolean {
    return this.fanoutCommands.size > 0;
  }

  private trackFanoutCommand(commandId: string, entries: readonly LinkEntry[]): void {
    const timer = setTimeout(() => this.fanoutCommands.delete(commandId), FANOUT_COMMAND_BOUND_MS);
    timer.unref?.();
    this.fanoutCommands.set(commandId, { awaiting: new Set(entries.map((entry) => entry.link.daemon)), timer });
  }

  private noteFanoutAnswer(daemon: DaemonId, commandId: unknown): void {
    if (typeof commandId !== "string") return;
    const command = this.fanoutCommands.get(commandId);
    if (command?.awaiting.delete(daemon) && command.awaiting.size === 0) this.endFanoutCommand(commandId);
  }

  private forgetFanoutDaemon(daemon: DaemonId): void {
    for (const [commandId, command] of this.fanoutCommands) if (command.awaiting.delete(daemon) && command.awaiting.size === 0) this.endFanoutCommand(commandId);
  }

  private endFanoutCommand(commandId: string): void {
    const command = this.fanoutCommands.get(commandId);
    if (command) clearTimeout(command.timer);
    this.fanoutCommands.delete(commandId);
  }

  /**
   * Resolves once this relay has forwarded a projection frame for the session to its client, and at once when the client holds
   * no projection view (it sees no frames) or the relay has stopped.
   */
  awaitProjected(sessionId: string): Promise<void> {
    if (this.stopped || !this.holdsProjectionView() || this.projected.has(sessionId)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const waiting = this.projectionWaiters.get(sessionId) ?? [];
      waiting.push(resolve);
      this.projectionWaiters.set(sessionId, waiting);
    });
  }

  private holdsProjectionView(): boolean {
    const capabilities = this.registration?.frame.capabilities;
    return Array.isArray(capabilities) && capabilities.includes(PROJECTION_V2_CAPABILITY);
  }

  private releaseProjectionWaiters(sessionId?: string): void {
    const settled = sessionId === undefined ? [...this.projectionWaiters.values()].flat() : this.projectionWaiters.get(sessionId) ?? [];
    if (sessionId === undefined) this.projectionWaiters.clear();
    else this.projectionWaiters.delete(sessionId);
    for (const resolve of settled) resolve();
  }

  /**
   * Tells the client that another client deleted the session for good, if it holds a projection view. It keeps its
   * connection: only this session leaves its view.
   */
  notifySessionRemoved(sessionId: string): void {
    const capabilities = this.registration?.frame.capabilities;
    if (!Array.isArray(capabilities) || !capabilities.includes(PROJECTION_V2_CAPABILITY)) return;
    this.sendToClient(hostEvent({ type: "sessionProjectionRemoved", sessionId }));
  }

  /**
   * Sends the macOS banner notice to this client when it registered as a desktop client (a phone, the CLI, and a client that never
   * registered are core clients and get none). Returns whether it was sent.
   */
  sendCompletionNotice(notice: PickleCompletionNotice): boolean {
    const frame = this.registration?.frame;
    if (!frame || this.stopped) return false;
    const capabilities = Array.isArray(frame.capabilities) ? (frame.capabilities as string[]) : [];
    const declaredProfile = frame.profile === "core" || frame.profile === "desktop" ? frame.profile : undefined;
    if (resolveClientProfile({ ...(declaredProfile ? { declaredProfile } : {}), capabilities }) !== "desktop") return false;
    this.sendToClient(hostEvent({ type: "pickleCompletionNotice", ...notice }));
    return true;
  }

  /** Closes the client's connection with the membership-changed code, so it bootstraps again. */
  closeForMembershipChange(): void {
    this.close(MEMBERSHIP_CHANGED_CLOSE_CODE, MEMBERSHIP_CHANGED_REASON);
  }

  /** Stops the relay and closes the client's connection. A relay that already stopped does nothing. */
  close(code: number, reason: string): void {
    if (this.stopped) return;
    this.stop();
    this.options.client.close(code, reason);
  }

  /** The supervisor's view changed (a daemon became ready or exited): match the upstreams to it. */
  topologyChanged(): void {
    if (this.stopped) return;
    this.reconcile();
  }

  /** Like `topologyChanged` without trying the held commands again: the endpoint does that for every connection at once. */
  syncUpstreams(): void {
    if (this.stopped) return;
    this.reconcile(false);
  }

  // MARK: Commands from the client

  handleClientMessage(text: string): void {
    if (this.stopped) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.sendError(undefined, "bad_message", "Message is not valid JSON.");
      return;
    }
    if (!isRecord(parsed) || typeof parsed.type !== "string") {
      this.sendError(typeof (parsed as Frame | null)?.id === "string" ? String((parsed as Frame).id) : undefined, "bad_message", "Message has no command type.");
      return;
    }
    if (parsed.type === "registerAppCapabilities" && typeof parsed.id !== "string") {
      this.sendError(undefined, "bad_message", "registerAppCapabilities needs an id.");
      return;
    }
    this.dispatch(parsed, text);
  }

  private dispatch(frame: Frame, text: string): void {
    if (HOST_HANDLED_COMMAND_TYPES.has(frame.type as string)) {
      this.handleHostCommand(frame);
      return;
    }
    if (HOST_ONLY_COMMAND_TYPES.has(frame.type as string)) {
      // Lease commands are the Host's own. A client that could send them could make the primary stop writing a session.
      this.sendError(typeof frame.id === "string" ? frame.id : undefined, HOST_ONLY_COMMAND_CODE, `${String(frame.type)} is sent by the Host only.`);
      return;
    }
    if (frame.type === LIST_PICKLES_COMMAND) {
      void this.answerListPickles(frame);
      return;
    }
    if (frame.type === LIST_GROUPS_COMMAND || frame.type === MANAGE_GROUPS_COMMAND) {
      void this.answerGroups(frame);
      return;
    }
    if (INBOX_COMMAND_TYPES.has(frame.type as string)) {
      void this.answerInbox(frame);
      return;
    }
    if (commandClass(frame) === "creation" && this.placeCreationInDock(frame, text)) return;
    if (frame.type === WHOAMI_COMMAND && typeof frame.id === "string") this.rememberWhoami(frame.id);
    this.place({ frame, text, startedAt: Date.now(), sequence: (heldSequence += 1), kind: "ownerLinkDown" }, true);
  }

  /**
   * A command the Host answers itself (a protocol of `hostProtocols`): it never reaches a daemon. Only a client that registered the
   * matching capability may send one, and that client has been given the current snapshot by then.
   */
  private handleHostCommand(frame: Frame): void {
    const commandId = typeof frame.id === "string" ? frame.id : undefined;
    const type = String(frame.type);
    const protocol = this.hostProtocols.find((entry) => entry.types.has(type));
    if (!protocol) return;
    if (!protocol.served || !this.optedIn.has(protocol.capability)) {
      this.sendError(commandId, protocol.notRegisteredCode, `${type} needs a registration with the ${protocol.capability} capability.`);
      return;
    }
    const parsed = protocol.schema.safeParse(frame);
    if (!parsed.success) {
      this.sendError(commandId, "invalidCommand", `${type} is not a valid command: ${parsed.error.issues[0]?.message ?? "invalid"}.`);
      return;
    }
    protocol.handle(parsed.data);
  }

  /** Resolves where a command goes and delivers it, holds it, or fails it. */
  private place(item: HeldCommand, fresh: boolean): void {
    const route = this.resolveRoute(item.frame, fresh);
    if (route.kind === "wait") {
      this.hold({ ...item, kind: route.hold, timer: undefined });
      return;
    }
    if (route.kind === "fail") {
      const sessionId = commandClass(item.frame) === "creation" ? commandSessionId(item.frame) : undefined;
      if (sessionId !== undefined) this.options.dockLayout?.cancelNewSessionPlacement(sessionId);
      this.sendError(typeof item.frame.id === "string" ? item.frame.id : undefined, route.code, route.message);
      return;
    }
    this.deliver(item.frame, item.text, route);
  }

  private deliver(frame: Frame, text: string, route: Exclude<Route, { kind: "wait" } | { kind: "fail" }>): void {
    if (route.kind === "fanout") {
      // The client counts the replies: tell it how many daemons it is about to hear from before the first one can answer.
      if (typeof frame.id === "string") this.sendToClient(hostEvent({ type: "commandFanout", commandId: frame.id, daemonCount: route.entries.length }));
      if (typeof frame.id === "string") this.trackFanoutCommand(frame.id, route.entries);
      for (const entry of route.entries) entry.link.send(text);
      return;
    }
    if (frame.type === "registerAppCapabilities") {
      this.register(frame as Frame & { id: string }, text);
      return;
    }
    // Creating a session under an id the Host remembers as deleted makes it a live session again.
    const created = commandClass(frame) === "creation" ? commandSessionId(frame) : undefined;
    if (created !== undefined) {
      this.options.directory.noteSessionCreated(created);
      this.rememberCreation(frame, created, route.entry);
    }
    this.rememberDeletion(frame, route.entry);
    this.rememberCommit(frame, route.entry);
    this.rememberWait(frame, text, route.entry);
    route.entry.link.send(text);
  }

  /**
   * 1. `registerAppCapabilities` fans out. 2. A `complete*` command with a `requestId` goes to the
   * upstream that delivered that request, before the `sessionId` rule because such a completion may carry a session
   * id whose owner is another daemon. 3. `reloadPlugins` and `reloadPiAuthentication` go to every live
   * daemon. 4. A session id goes to `owner(S)`, unless `SESSION_COMMAND_ROUTES` sends that command
   * type to the primary. It is the top-level `sessionId`, or the nested one `NESTED_SESSION_COMMAND_ROUTES`
   * names for the type. 5. Everything else, the primary.
   */
  private resolveRoute(frame: Frame, fresh: boolean): Route {
    const type = frame.type as string;
    if (type.startsWith("complete") && typeof frame.requestId === "string") {
      const origin = this.requestOrigins.get(frame.requestId);
      const entry = origin === undefined ? undefined : this.links.get(origin);
      if (entry) return entry.link.ready ? { kind: "send", entry } : { kind: "wait", hold: "ownerLinkDown" };
      return this.primaryRoute(false);
    }
    if (FANOUT_COMMAND_TYPES.has(type)) return this.fanoutRoute();
    const sessionId = commandSessionId(frame);
    if (sessionId !== undefined && !routesToPrimary(type)) return this.sessionRoute(sessionId, type, fresh, frame);
    return this.primaryRoute(false);
  }

  /** Every live daemon, once each of them has a socket. A daemon that is between sockets is waited for like any owner. */
  private fanoutRoute(): Route {
    if (!this.links.has(PRIMARY_DAEMON)) return { kind: "wait", hold: "primaryLinkDown" };
    for (const entry of this.links.values()) {
      if (!entry.link.ready) return { kind: "wait", hold: entry.link.daemon === PRIMARY_DAEMON ? "primaryLinkDown" : "ownerLinkDown" };
    }
    return { kind: "fanout", entries: [...this.links.values()] };
  }

  private sessionRoute(sessionId: string, type: string, fresh: boolean, command?: Frame): Route {
    const placement = this.options.topology.placeCommand({ sessionId, type, fresh, ...(command ? { command } : {}) });
    switch (placement.kind) {
      case "child": {
        const entry = this.links.get(childDaemonId(placement.child.sessionId, placement.child.generation));
        return entry?.link.ready ? { kind: "send", entry } : { kind: "wait", hold: "ownerLinkDown" };
      }
      // A child that is starting, or has not reported the session yet, or is exiting and will be started again: the
      // session's commands must not reach the primary meanwhile.
      case "wait": return { kind: "wait", hold: "childStarting" };
      case "fail": return { kind: "fail", code: placement.code ?? HOLD_ERRORS.childStarting.code, message: placement.message };
      case "primary": return this.primaryRoute(true);
    }
  }

  private primaryRoute(sessionScoped: boolean): Route {
    const entry = this.links.get(PRIMARY_DAEMON);
    if (entry?.link.ready) return { kind: "send", entry };
    return { kind: "wait", hold: sessionScoped ? "ownerLinkDown" : "primaryLinkDown" };
  }

  // MARK: Held commands

  private holdLimit(kind: HoldKind): number {
    switch (kind) {
      case "childStarting": return this.timing.childStartingHoldMs;
      case "primaryLinkDown":
      case "ownerLinkDown": return this.timing.linkDownHoldMs;
    }
  }

  private hold(item: HeldCommand): void {
    const remaining = item.startedAt + this.holdLimit(item.kind) - Date.now();
    if (remaining <= 0) {
      this.failHeld(item);
      return;
    }
    item.timer = setTimeout(() => this.failHeld(item), remaining);
    item.timer.unref?.();
    this.held.push(item);
  }

  private failHeld(item: HeldCommand): void {
    this.held = this.held.filter((candidate) => candidate !== item);
    if (item.timer) clearTimeout(item.timer);
    if (item.kind === "childStarting") {
      const sessionId = commandSessionId(item.frame);
      if (sessionId !== undefined) this.options.topology.commandHoldExpired(sessionId);
      if (sessionId !== undefined && commandClass(item.frame) === "creation") this.options.dockLayout?.cancelNewSessionPlacement(sessionId);
    }
    const { code, message } = HOLD_ERRORS[item.kind];
    this.sendError(typeof item.frame.id === "string" ? item.frame.id : undefined, code, message);
  }

  /** Re-resolves every held command in arrival order; the owner may have changed since it was held. */
  private drainHeld(): void {
    for (const item of this.takeHeld()) item.resume();
  }

  /**
   * Takes the held commands out of the queue, oldest first. The Host's endpoint takes them from every connection and
   * resumes them in the order they reached the Host, not connection by connection. Resuming one resolves it again.
   */
  takeHeld(): HeldCommandHandle[] {
    const queue = this.held;
    this.held = [];
    return queue.map((item) => {
      if (item.timer) clearTimeout(item.timer);
      return { sequence: item.sequence, resume: () => { if (!this.stopped) this.place(item, false); } };
    });
  }

  // MARK: Upstreams

  private reconcile(drain = true): void {
    const wanted = new Map<DaemonId, () => number | undefined>();
    const { topology } = this.options;
    if (topology.primaryPort() !== undefined) wanted.set(PRIMARY_DAEMON, () => topology.primaryPort());
    for (const child of topology.liveChildren()) {
      wanted.set(childDaemonId(child.sessionId, child.generation), () => {
        const current = topology.childFor(child.sessionId);
        return current?.generation === child.generation ? current.port : undefined;
      });
    }
    for (const [daemon, entry] of this.links) {
      if (wanted.has(daemon)) continue;
      // A child that exits after acking its release closes its socket itself, and its ack may still be
      // unread when the supervisor reports the exit. Stopping the link now would drop it; the link goes
      // when the commit settles (`settleCommit`) or when the socket closes (`linkDown`).
      if (this.commitUsesLink(daemon)) continue;
      entry.link.stop();
      this.links.delete(daemon);
      this.linkRemoved(daemon);
      this.linkDown(entry);
    }
    for (const [daemon, resolvePort] of wanted) {
      if (!this.links.has(daemon)) this.openLink(daemon, resolvePort);
    }
    this.moveWaits();
    if (drain) this.drainHeld();
  }

  private openLink(daemon: DaemonId, resolvePort: () => number | undefined): void {
    const entry: LinkEntry = {
      link: new UpstreamLink({
        daemon,
        connector: this.options.connector,
        resolvePort,
        ...(this.timing.backoff ? { backoff: this.timing.backoff } : {}),
        onReady: () => this.linkReady(entry),
        onMessage: (text) => this.handleUpstreamMessage(entry, text),
        onDown: () => this.linkDown(entry),
      }),
    };
    this.links.set(daemon, entry);
    if (this.pacing.paused) entry.link.setPaused(true);
    entry.link.start();
    if (this.registration && entry.link.hasSocket) this.registerOn(entry);
  }

  private linkReady(entry: LinkEntry): void {
    if (this.registration && !entry.link.registeredOnSocket) this.registerOn(entry);
    this.moveWaits();
    this.drainHeld();
  }

  /**
   * The upstream's socket closed. The daemon may be back within a moment, so a fan-out keeps
   * waiting for it: its next socket registers again and that completion counts.
   */
  private linkDown(entry: LinkEntry): void {
    entry.bootstrap = undefined;
    this.forgetFanoutDaemon(entry.link.daemon);
    // The Host's own requests to a daemon whose socket closed can never be answered on it.
    this.failInternalRequests((request) => request.daemon === entry.link.daemon, "The daemon's connection closed.");
    // An ack for a command sent on the socket that just closed can never come: the deletion is unconfirmed.
    for (const [commandId, deletion] of this.pendingDeletions) if (deletion.daemon === entry.link.daemon) this.pendingDeletions.delete(commandId);
    // The same for a release commit: the daemon went away before it acked, so the client is told. An acked
    // commit is only waiting for the process to exit, which does not need the socket.
    for (const [commandId, commit] of this.pendingCommits) {
      if (commit.daemon !== entry.link.daemon || commit.acked) continue;
      this.pendingCommits.delete(commandId);
      this.endUnackedCommit(commit);
      this.sendError(commandId, "sessionOwnerUnavailable", "The daemon that owns this session exited before it acknowledged the release.");
    }
    // A registration the primary never answered on this socket is settled; its re-registration is acked under a derived id, which nobody awaits.
    if (entry.link.daemon === PRIMARY_DAEMON) this.ackPending();
  }

  /** The daemon is no longer live: the client's fan-out cannot hear from it, so its completion is partial. */
  private linkRemoved(daemon: DaemonId): void {
    const fanout = this.fanout;
    if (fanout && !fanout.done && fanout.awaiting.delete(daemon)) {
      fanout.partial = true;
      this.checkFanout(fanout);
    }
  }

  // MARK: Registration and bootstrap merge

  private register(clientFrame: Frame & { id: string }, clientText: string): void {
    // The Host protocols' capabilities are the Host's own: a daemon rejects a name it does not know, so the daemons never see them.
    const requested = Array.isArray(clientFrame.capabilities) ? (clientFrame.capabilities as unknown[]) : [];
    const hostCapabilities = new Set(this.hostProtocols.map((protocol) => protocol.capability));
    const optsIn = requested.some((capability) => typeof capability === "string" && hostCapabilities.has(capability));
    let frame = clientFrame;
    let text = clientText;
    if (optsIn) {
      const capabilities = requested.filter((capability) => typeof capability !== "string" || !hostCapabilities.has(capability));
      if (capabilities.length === 0) {
        this.sendError(clientFrame.id, "bad_message", `${[...hostCapabilities].join(", ")} must be registered together with another capability.`);
        return;
      }
      frame = { ...clientFrame, capabilities };
      text = JSON.stringify(frame);
    }
    this.optedIn.clear();
    // Before the registration goes upstream, so the Host's snapshots precede every session frame of this bootstrap.
    for (const protocol of this.hostProtocols) {
      if (requested.includes(protocol.capability) && protocol.served) {
        this.optedIn.add(protocol.capability);
        protocol.attach?.();
      } else {
        protocol.detach?.();
      }
    }
    const first = this.registration === undefined;
    this.registration = { id: frame.id, frame, text };
    this.registrationIds.add(frame.id);
    if (first) {
      this.startFanout(frame.id);
    } else {
      // A second registration on a subscribed socket starts no bootstrap: forward it to the subscribed upstreams.
      for (const [, entry] of this.links) if (entry.link.registeredOnSocket) entry.link.send(text);
    }
    // Every daemon runs the same registration code, so the primary's answer stands for all. A child's ack never holds the client up.
    if (this.links.get(PRIMARY_DAEMON)?.link.registeredOnSocket) {
      this.pendingAcks.add(frame.id);
    } else {
      this.sendToClient(hostEvent({ type: "ack", commandId: frame.id }));
    }
  }

  private startFanout(id: string): void {
    // Every daemon that is live now, whether or not its link has a socket at the moment.
    const fanout: Fanout = { id, awaiting: new Set(this.links.keys()), partial: false, done: false };
    this.fanout = fanout;
    fanout.deadline = new FanoutDeadline(this.timing.bootstrapTimeoutMs, this.timing.bootstrapMaxMs, () => this.expireFanout(fanout), this.pacing.paused);
    for (const [, entry] of this.links) if (entry.link.hasSocket) this.registerOn(entry);
    this.checkFanout(fanout);
  }

  /** The daemons that have not completed no longer hold the client up: its completion goes out as partial. */
  private expireFanout(fanout: Fanout): void {
    if (fanout.awaiting.size > 0) fanout.partial = true;
    fanout.awaiting.clear();
    this.checkFanout(fanout);
  }

  /**
   * Registers on one upstream with the client's latest registration: its own id the first time,
   * `<id>~<n>` after that, so the daemon bootstraps the new socket afresh.
   */
  private registerOn(entry: LinkEntry): void {
    const registration = this.registration;
    if (!registration) return;
    const { link } = entry;
    const count = link.registrationCount++;
    const id = count === 0 ? registration.id : `${registration.id}~${count}`;
    link.registeredOnSocket = true;
    const fanout = this.fanout && !this.fanout.done ? this.fanout : undefined;
    entry.bootstrap = { id, epochs: new Set(), completed: false, ...(fanout ? { fanout } : {}) };
    this.registrationIds.add(id);
    link.send(count === 0 ? registration.text : JSON.stringify({ ...registration.frame, id }));
  }

  private checkFanout(fanout: Fanout): void {
    if (fanout.done || fanout.awaiting.size > 0) return;
    fanout.done = true;
    fanout.deadline?.stop();
    this.sendToClient(hostEvent({
      type: "sessionProjectionBootstrapComplete",
      epoch: this.options.directory.hostEpoch,
      bootstrapId: fanout.id,
      sessionIds: this.options.directory.presentSessionIds(),
      ...(fanout.partial ? { partial: true } : {}),
    }));
    this.options.hooks.onBootstrapComplete?.(this);
  }

  /** Acks one pending registration, or every one when no id is given. */
  private ackPending(commandId?: string): void {
    const ids = commandId === undefined ? [...this.pendingAcks] : this.pendingAcks.has(commandId) ? [commandId] : [];
    for (const id of ids) {
      this.pendingAcks.delete(id);
      this.sendToClient(hostEvent({ type: "ack", commandId: id }));
    }
  }

  // MARK: Frames from a daemon

  private handleUpstreamMessage(entry: LinkEntry, text: string): void {
    if (this.stopped) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.sendToClient(text);
      return;
    }
    if (!isRecord(parsed)) {
      this.sendToClient(text);
      return;
    }
    if (this.handleInternalReply(entry, parsed)) return;
    switch (parsed.type) {
      case "sessionProjectionSnapshot":
      case "sessionProjectionTransaction":
        this.forwardProjection(entry, parsed);
        return;
      case "sessionProjectionBootstrapComplete":
        this.handleCompletion(entry, parsed);
        return;
      case "ack":
      case "error":
        this.noteFanoutAnswer(entry.link.daemon, parsed.commandId);
        this.endWhoamiOnError(parsed);
        if (this.handleCommitReply(entry, parsed, text)) return;
        if (this.handleReply(entry, parsed, text)) return;
        if (this.handleWaitReply(entry, parsed)) return;
        break;
      case WAIT_ANSWER_EVENT:
        if (this.handleWaitAnswer(parsed)) return;
        break;
      case IDENTITY_EVENT:
        if (this.forwardIdentity(parsed)) return;
        break;
    }
    this.rememberRequestOrigin(entry, parsed);
    this.sendToClient(text);
    this.settleDeletion(entry, parsed);
    this.settleCreation(entry, parsed);
  }

  private forwardProjection(entry: LinkEntry, frame: Frame): void {
    const { sessionId, epoch, revision, baseRevision } = frame;
    const isTransaction = frame.type === "sessionProjectionTransaction";
    if (typeof sessionId !== "string" || typeof epoch !== "string" || typeof revision !== "number" || (isTransaction && typeof baseRevision !== "number")) {
      this.options.log?.("malformed projection frame dropped", { daemon: entry.link.daemon });
      return;
    }
    if (entry.bootstrap && !entry.bootstrap.completed && !isTransaction) entry.bootstrap.epochs.add(epoch);
    const { directory, topology } = this.options;
    const admitted = directory.admit({
      daemon: entry.link.daemon,
      owner: ownerOf(topology, sessionId),
      sessionId,
      epoch,
      revision,
      ...(isTransaction ? { baseRevision: baseRevision as number } : {}),
    });
    if (!admitted) return;
    frame.epoch = directory.hostEpoch;
    frame.revision = admitted.revision;
    if (admitted.baseRevision !== undefined) frame.baseRevision = admitted.baseRevision;
    this.sendToClient(JSON.stringify(frame));
    this.noteProjected(sessionId);
    // After the client has the frame: a command held until the child has the session goes out behind it, and a
    // session whose lease moved is no longer pinned once its new holder (the child, or the primary again) reports it.
    topology.noteProjectionFrame(entry.link.daemon, sessionId);
  }

  /**
   * A completion counts only for its upstream's pending registration id, once. It is authoritative
   * only if its bootstrap's snapshots carried one epoch and the completion has the same: then it
   * may remove sessions. Any other matching completion still settles the client's fan-out.
   */
  private handleCompletion(entry: LinkEntry, frame: Frame): void {
    const bootstrap = entry.bootstrap;
    if (!bootstrap || bootstrap.completed || frame.bootstrapId !== bootstrap.id) return;
    bootstrap.completed = true;
    const daemon = entry.link.daemon;
    const fanout = this.fanout;
    const ownFanout = fanout !== undefined && !fanout.done && bootstrap.fanout === fanout && fanout.awaiting.has(daemon);
    const epoch = frame.epoch;
    const sessionIds = Array.isArray(frame.sessionIds) ? frame.sessionIds.filter((id): id is string => typeof id === "string") : [];
    const authoritative = typeof epoch === "string" && bootstrap.epochs.size <= 1 && (bootstrap.epochs.size === 0 || bootstrap.epochs.has(epoch));
    if (authoritative) {
      const { directory, topology } = this.options;
      const removed = directory.applyCompletion({ daemon, epoch, sessionIds, ownerOf: (sessionId) => ownerOf(topology, sessionId) });
      if (removed.length > 0) this.options.hooks.onMembershipRemoved(ownFanout ? "fanout" : "rebootstrap", this);
      if (this.stopped) return;
    }
    this.noteBootstrapForDockLayout(daemon, authoritative);
    if (ownFanout && fanout) {
      if (!authoritative) fanout.partial = true;
      fanout.awaiting.delete(daemon);
      this.checkFanout(fanout);
    }
  }

  /** The dock layout prunes only on a view in which every live daemon completed an authoritative bootstrap. */
  private noteBootstrapForDockLayout(daemon: DaemonId, authoritative: boolean): void {
    this.options.dockLayout?.noteBootstrapCompleted(daemon, authoritative);
  }

  /**
   * The primary's ack or error answers the client's registration. Replies to registrations from
   * any other daemon, and to derived ids, are consumed. Returns true when the frame was consumed.
   */
  private handleReply(entry: LinkEntry, frame: Frame, text: string): boolean {
    const commandId = frame.commandId;
    if (typeof commandId !== "string") return false;
    if (this.pendingAcks.has(commandId) && entry.link.daemon === PRIMARY_DAEMON) {
      if (frame.type === "error") {
        this.pendingAcks.delete(commandId);
        this.sendToClient(text);
      } else {
        this.ackPending(commandId);
      }
      return true;
    }
    return this.registrationIds.has(commandId);
  }

  private rememberRequestOrigin(entry: LinkEntry, frame: Frame): void {
    if (typeof frame.type !== "string" || !frame.type.endsWith("Requested") || typeof frame.requestId !== "string") return;
    this.requestOrigins.set(frame.requestId, entry.link.daemon);
    if (this.requestOrigins.size > MAX_REMEMBERED_REQUESTS) {
      const oldest = this.requestOrigins.keys().next().value;
      if (oldest !== undefined) this.requestOrigins.delete(oldest);
    }
  }

  // MARK: Waits across a handover

  private rememberWait(frame: Frame, text: string, entry: LinkEntry): void {
    if (frame.type !== WAIT_COMMAND || typeof frame.id !== "string" || typeof frame.sessionId !== "string") return;
    // An answered wait stays (until evicted) so a copy of the answer from another daemon is recognised and dropped.
    this.waits.set(frame.id, { frame, text, sessionId: frame.sessionId, daemon: entry.link.daemon, acks: 0, answered: false });
    if (this.waits.size > MAX_REMEMBERED_REQUESTS) {
      const oldest = this.waits.keys().next().value;
      if (oldest !== undefined) this.waits.delete(oldest);
    }
  }

  /**
   * The lease moved (a child started, or exited and the primary took the session back): every wait that has not been
   * answered goes to the daemon that holds the session now, by the same placement a record command gets. A wait whose
   * session is mid-handover stays where it is until the handover settles.
   */
  private moveWaits(): void {
    for (const wait of this.waits.values()) {
      if (wait.answered) continue;
      const route = this.resolveRoute(wait.frame, false);
      if (route.kind !== "send" || route.entry.link.daemon === wait.daemon) continue;
      wait.daemon = route.entry.link.daemon;
      route.entry.link.send(wait.text);
    }
  }

  /** The ack and error of a wait: the first ack and the first answer reach the client, and nothing after an answer does. Returns true when consumed. */
  private handleWaitReply(entry: LinkEntry, frame: Frame): boolean {
    const commandId = frame.commandId;
    if (typeof commandId !== "string") return false;
    const wait = this.waits.get(commandId);
    if (!wait) return false;
    if (frame.type === "ack") {
      wait.acks += 1;
      return wait.acks > 1 || wait.answered;
    }
    // An error ends the wait, but one from a daemon that was left behind says nothing about the daemon that holds the session now.
    if (wait.answered || wait.daemon !== entry.link.daemon) return true;
    wait.answered = true;
    return false;
  }

  private handleWaitAnswer(frame: Frame): boolean {
    const commandId = frame.commandId;
    if (typeof commandId !== "string") return false;
    const wait = this.waits.get(commandId);
    if (!wait) return false;
    if (wait.answered) return true;
    wait.answered = true;
    return false;
  }

  // MARK: Release commits

  private rememberCommit(frame: Frame, entry: LinkEntry): void {
    if (frame.type !== RELEASE_COMMIT_COMMAND || typeof frame.id !== "string" || typeof frame.sessionId !== "string") return;
    const child = this.options.topology.childFor(frame.sessionId);
    // Only a child commits a release. A command that reached the primary is rejected there, and answered as usual.
    if (!child || childDaemonId(child.sessionId, child.generation) !== entry.link.daemon) return;
    this.pendingCommits.set(frame.id, { sessionId: child.sessionId, generation: child.generation, daemon: entry.link.daemon, acked: false });
    // The child is leaving from here on, not from its ack: it acks only after it disposed its runtime and drained its writes, and
    // refuses every command meanwhile.
    this.options.topology.noteReleaseCommitSent(child.sessionId, child.generation);
    if (this.pendingCommits.size > MAX_REMEMBERED_REQUESTS) {
      const oldest = this.pendingCommits.keys().next().value;
      if (oldest !== undefined) {
        const evicted = this.pendingCommits.get(oldest);
        this.pendingCommits.delete(oldest);
        // An acked commit is waiting for its exit; its ack would now never be forwarded, so say so instead of
        // leaving the client to its own timeout. An unacked one still gets the child's own answer.
        if (evicted?.acked) this.sendError(oldest, "releaseCommitUntracked", "The Host stopped tracking this release before the daemon exited.");
        else if (evicted) this.endUnackedCommit(evicted);
      }
    }
  }

  /**
   * A commit that ended without an ack: the child stays and takes commands again, unless another commit for it is still on its way
   * (a rejected one must not undo the mark of a valid one sent before it).
   */
  private endUnackedCommit(commit: PendingCommit): void {
    for (const other of this.pendingCommits.values()) {
      if (other.sessionId === commit.sessionId && other.generation === commit.generation) return;
    }
    this.options.topology.noteReleaseCommitEnded(commit.sessionId, commit.generation);
  }

  private commitUsesLink(daemon: DaemonId): boolean {
    for (const commit of this.pendingCommits.values()) if (commit.daemon === daemon) return true;
    return false;
  }

  /**
   * The child's answer to a commit. An error is final and goes to the client at once: the child rejected
   * it (and lives on), or failed after its fence (and exits). An ack is held until the child's process
   * has exited; if the child does not exit by itself in time, the Host stops it (SIGTERM, then SIGKILL).
   * Returns true when the frame was consumed.
   */
  private handleCommitReply(entry: LinkEntry, frame: Frame, text: string): boolean {
    const commandId = frame.commandId;
    if (typeof commandId !== "string") return false;
    const commit = this.pendingCommits.get(commandId);
    if (!commit || commit.daemon !== entry.link.daemon) return false;
    if (frame.type === "error") {
      this.settleCommit(commandId, text);
      return true;
    }
    if (commit.acked) return true;
    commit.acked = true;
    void this.holdAckUntilExit(commandId, commit, text);
    return true;
  }

  private async holdAckUntilExit(commandId: string, commit: PendingCommit, ackText: string): Promise<void> {
    const { topology } = this.options;
    // Not tied to this client: the child must go even if the client that asked has disconnected.
    const enforce = setTimeout(() => topology.stopChild(commit.sessionId, commit.generation, this.timing.releaseKillGraceMs), this.timing.releaseExitGraceMs);
    enforce.unref?.();
    try {
      await topology.childExited(commit.sessionId, commit.generation);
    } finally {
      clearTimeout(enforce);
    }
    this.settleCommit(commandId, ackText);
  }

  /** Answers a commit and lets go of its link if the daemon is no longer live. */
  private settleCommit(commandId: string, replyText: string): void {
    if (this.stopped) return;
    const commit = this.pendingCommits.get(commandId);
    if (!commit) return;
    this.pendingCommits.delete(commandId);
    // An acked commit ends with the child's exit, which the topology notes itself; an error before the ack is a child that stays.
    if (!commit.acked) this.endUnackedCommit(commit);
    this.sendToClient(replyText);
    this.reconcile();
  }

  // MARK: Created sessions

  private rememberCreation(frame: Frame, sessionId: string, entry: LinkEntry): void {
    if (typeof frame.id !== "string") return;
    this.pendingCreations.set(frame.id, { sessionId, daemon: entry.link.daemon });
    if (this.pendingCreations.size > MAX_REMEMBERED_REQUESTS) {
      const oldest = this.pendingCreations.keys().next().value;
      if (oldest !== undefined) this.pendingCreations.delete(oldest);
    }
  }

  /** The child's answer to a creation command. An error tells the topology, which stops a child that never had the session. */
  private settleCreation(entry: LinkEntry, frame: Frame): void {
    if ((frame.type !== "ack" && frame.type !== "error") || typeof frame.commandId !== "string") return;
    const creation = this.pendingCreations.get(frame.commandId);
    if (!creation || creation.daemon !== entry.link.daemon) return;
    this.pendingCreations.delete(frame.commandId);
    if (frame.type === "error" && !this.stopped) {
      this.options.topology.noteCreationFailed(creation.sessionId);
      this.options.dockLayout?.cancelNewSessionPlacement(creation.sessionId);
    }
  }

  private noteProjected(sessionId: string): void {
    this.projected.add(sessionId);
    this.releaseProjectionWaiters(sessionId);
  }

  // MARK: Deleted sessions

  private rememberDeletion(frame: Frame, entry: LinkEntry): void {
    if (typeof frame.type !== "string" || !SESSION_DELETE_COMMANDS.has(frame.type) || typeof frame.id !== "string" || typeof frame.sessionId !== "string") return;
    this.pendingDeletions.set(frame.id, { sessionId: frame.sessionId, daemon: entry.link.daemon });
    if (this.pendingDeletions.size > MAX_REMEMBERED_REQUESTS) {
      const oldest = this.pendingDeletions.keys().next().value;
      if (oldest !== undefined) this.pendingDeletions.delete(oldest);
    }
  }

  /**
   * The daemon the deletion went to answered it. An ack means the session is gone for good: the
   * table forgets it now rather than at some later bootstrap, which would close every other client
   * after the fact. Those clients are told to bootstrap again, without it.
   */
  private settleDeletion(entry: LinkEntry, frame: Frame): void {
    if ((frame.type !== "ack" && frame.type !== "error") || typeof frame.commandId !== "string") return;
    const deletion = this.pendingDeletions.get(frame.commandId);
    if (!deletion || deletion.daemon !== entry.link.daemon) return;
    this.pendingDeletions.delete(frame.commandId);
    if (frame.type !== "ack" || this.stopped) return;
    for (const [commandId, wait] of this.waits) if (wait.sessionId === deletion.sessionId) this.waits.delete(commandId);
    this.projected.delete(deletion.sessionId);
    this.options.topology.noteSessionDeleted(deletion.sessionId);
    this.options.dockLayout?.noteSessionDeleted(deletion.sessionId);
    if (this.options.directory.removeSession(deletion.sessionId)) this.options.hooks.onSessionDeleted(this, deletion.sessionId);
  }

  // MARK: Commands the Host composes

  /**
   * `listPickles`: each daemon answers `listOwnedSessions` with the Pickles whose write lease it holds, and the Host merges them,
   * recent activity first. The merge is only as complete as the Host's picture of who holds what, so it is taken in a quiet view:
   * no session mid-handover that no answer holds (its lease is in neither daemon's answer for a moment), every live daemon connected, and the Host's
   * own start-up reconciliation over. A view that never quiets within `listConsistencyMs` fails with a retryable error: a list
   * that silently misses a Pickle would be believed.
   */
  private async collectOwnedSessions(): Promise<Frame[]> {
    const { directory, topology } = this.options;
    const deadline = Date.now() + this.timing.listConsistencyMs;
    let problem = "the sessions are changing hands";
    while (!this.stopped) {
      const view = this.quietView();
      if (typeof view === "string") {
        problem = view;
      } else {
        const handovers = directory.handoverCount;
        try {
          const answers = await Promise.all(view.map((entry) => this.requestDaemon(entry, { type: LIST_OWNED_COMMAND }, Math.max(deadline - Date.now(), 1))));
          const after = this.quietView();
          if (typeof after !== "string" && directory.handoverCount === handovers && after.map((entry) => entry.link.daemon).join() === view.map((entry) => entry.link.daemon).join()) {
            const merged = new Map<string, Frame>();
            answers.forEach((answer, index) => {
              const daemon = view[index]!.link.daemon;
              for (const session of Array.isArray(answer.sessions) ? (answer.sessions as unknown[]) : []) {
                // A session another daemon holds now is that daemon's to report; an older copy here is not the truth.
                if (isRecord(session) && typeof session.id === "string" && ownerOf(topology, session.id) === daemon) merged.set(session.id, session);
              }
            });
            // A session whose lease is moving is settled once some daemon's answer holds it: its pin lifts later, at the primary's
            // first projection frame, and that frame only comes while a client keeps a projection. One no answer holds is in
            // neither daemon's list yet, so the list waits for it.
            if (directory.pinnedSessionIds().every((sessionId) => merged.has(sessionId))) {
              return [...merged.values()].sort((left, right) => compareByRecentActivity(left as { updatedAt: string }, right as { updatedAt: string }));
            }
            problem = "a session is changing hands";
          } else {
            problem = "the sessions changed hands while they were listed";
          }
        } catch (error) {
          problem = error instanceof Error ? error.message : String(error);
        }
      }
      if (Date.now() >= deadline) break;
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, this.timing.listRetryMs); timer.unref?.(); });
    }
    throw new Error(`The list of Pickles is not ready (${problem}). Try again in a moment.`);
  }

  /** The upstream of every live daemon, when the Host's picture of who holds each session is complete; otherwise why it is not. */
  private quietView(): LinkEntry[] | string {
    const { directory, topology } = this.options;
    if (topology.restartReconciled?.() === false) return "the Host is still reconciling sessions after a restart";
    const daemons = [PRIMARY_DAEMON, ...topology.liveChildren().map((child) => childDaemonId(child.sessionId, child.generation))];
    const entries: LinkEntry[] = [];
    for (const daemon of daemons) {
      const entry = this.links.get(daemon);
      if (!entry?.link.ready) return "a daemon is not reachable yet";
      entries.push(entry);
    }
    return entries;
  }

  private async answerListPickles(frame: Frame): Promise<void> {
    const commandId = typeof frame.id === "string" ? frame.id : undefined;
    try {
      const sessions = await this.collectOwnedSessions();
      if (this.stopped) return;
      this.sendToClient(hostEvent({ type: "pickleSessionsSnapshot", ...(commandId ? { commandId } : {}), sessions }));
      if (commandId) this.sendToClient(hostEvent({ type: "ack", commandId }));
    } catch (error) {
      if (!this.stopped) this.sendError(commandId, LIST_UNAVAILABLE_CODE, error instanceof Error ? error.message : String(error));
    }
  }

  /** Sends a command of the Host's own on one upstream and resolves with the daemon's answer (the first frame that is not an ack). */
  private requestDaemon(entry: LinkEntry, body: Frame, timeoutMs: number): Promise<Frame> {
    const id = `host-${randomUUID()}`;
    return new Promise<Frame>((resolve, reject) => {
      const timer = setTimeout(() => {
        // A late reply is swallowed with the registrations' stray acks, not forwarded to the client.
        this.internalRequests.delete(id);
        this.registrationIds.add(id);
        reject(new Error("a daemon did not answer in time"));
      }, timeoutMs);
      timer.unref?.();
      this.internalRequests.set(id, {
        daemon: entry.link.daemon,
        answered: false,
        resolve: (frame) => { clearTimeout(timer); resolve(frame); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      entry.link.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...body }));
    });
  }

  /** The daemon's answer to one of the Host's own requests. Returns true when the frame was one: the client never sees it. */
  private handleInternalReply(entry: LinkEntry, frame: Frame): boolean {
    const commandId = frame.commandId;
    if (typeof commandId !== "string") return false;
    const request = this.internalRequests.get(commandId);
    if (!request || request.daemon !== entry.link.daemon) return false;
    if (frame.type === "error") {
      this.internalRequests.delete(commandId);
      request.reject(new Error(typeof frame.message === "string" ? frame.message : "The daemon refused the request."));
    } else if (frame.type === "ack") {
      this.internalRequests.delete(commandId);
      if (!request.answered) request.reject(new Error("The daemon acknowledged the request without answering it."));
    } else if (!request.answered) {
      request.answered = true;
      request.resolve(frame);
    }
    return true;
  }

  private failInternalRequests(matches: (request: InternalRequest) => boolean, message: string): void {
    for (const [id, request] of [...this.internalRequests]) {
      if (!matches(request)) continue;
      this.internalRequests.delete(id);
      if (!request.answered) request.reject(new Error(message));
    }
  }

  private rememberWhoami(commandId: string): void {
    this.whoamis.add(commandId);
    if (this.whoamis.size > MAX_REMEMBERED_REQUESTS) {
      const oldest = this.whoamis.values().next().value;
      if (oldest !== undefined) this.whoamis.delete(oldest);
    }
  }

  /** A refusal ends the `whoami` it answers: no identity will follow. */
  private endWhoamiOnError(frame: Frame): void {
    if (frame.type === "error" && typeof frame.commandId === "string") this.whoamis.delete(frame.commandId);
  }

  /**
   * The daemon that holds the caller described it, with no group: the dock layout is the Host's. A caller in more than one group
   * stays an error, as it always was. Returns true when the frame was answered here.
   */
  private forwardIdentity(frame: Frame): boolean {
    const commandId = frame.commandId;
    if (typeof commandId !== "string" || !this.whoamis.delete(commandId) || !isRecord(frame.identity) || typeof frame.identity.id !== "string") return false;
    const memberships = frame.identity.kind === "pickle" ? this.options.dockLayout?.groupsOfSession(frame.identity.id) ?? [] : [];
    if (memberships.length > 1) {
      this.sendError(commandId, "groupMembershipAmbiguous", "Pickle group membership is ambiguous");
      return true;
    }
    const group = memberships[0];
    this.sendToClient(JSON.stringify({ ...frame, identity: { ...frame.identity, group: group ? { id: group.id, name: group.name } : null } }));
    return true;
  }

  // MARK: Mailbox

  /** An inbox command, from the app or `picky inbox-*`: answered with `inboxCommandResult` and then the ack, to this client alone. */
  private async answerInbox(frame: Frame): Promise<void> {
    const commandId = typeof frame.id === "string" ? frame.id : undefined;
    const inbox = this.options.inbox;
    if (!inbox) {
      this.sendError(commandId, "inboxUnavailable", "The inbox is not available from this connection.");
      return;
    }
    const parsed = InboxCommandSchema.safeParse(frame);
    if (!parsed.success) {
      this.sendError(commandId, "inboxInvalid", `${String(frame.type)} is not a valid command: ${parsed.error.issues[0]?.message ?? "invalid"}.`);
      return;
    }
    const command: InboxCommand = parsed.data;
    try {
      const result = await this.runInboxCommand(inbox, command);
      if (this.stopped) return;
      this.sendToClient(hostEvent({ type: "inboxCommandResult", commandId: command.id, ...result }));
      this.sendToClient(hostEvent({ type: "ack", commandId: command.id }));
    } catch (error) {
      if (this.stopped) return;
      if (error instanceof InboxError) this.sendError(command.id, error.code, error.message);
      else this.sendError(command.id, "inboxWriteFailed", error instanceof Error ? error.message : String(error));
    }
  }

  private async runInboxCommand(inbox: InboxService, command: InboxCommand): Promise<Frame> {
    switch (command.type) {
      case "addInboxItem": {
        const source = await this.inboxCallerSource(command);
        const { item, replaced } = await inbox.post({
          title: command.title,
          ...(command.body !== undefined ? { body: command.body } : {}),
          ...(command.deliverAt !== undefined ? { deliverAt: Date.parse(command.deliverAt) } : {}),
          ...(command.attachments ? { attachments: command.attachments } : {}),
          ...(command.key !== undefined ? { key: command.key } : {}),
          source,
        });
        return { item, replaced };
      }
      case "listInboxItems": return { items: await inbox.list(command.state) };
      case "getInboxItem": return { item: await inbox.get(command.itemId) };
      case "markInboxItemOpened": return { item: await inbox.markOpened(command.itemId) };
      case "setInboxItemDone": return { item: await inbox.setDone(command.itemId, command.done) };
      case "rescheduleInboxItem": {
        const target = command.now ? { now: true } : command.deliverAt !== undefined ? { deliverAt: Date.parse(command.deliverAt) } : undefined;
        if (!target) throw new InboxError("inboxInvalid", "Give a new delivery time or now.");
        return { item: await inbox.reschedule(command.itemId, target) };
      }
      case "removeInboxItem": {
        await inbox.remove(command.itemId);
        return {};
      }
    }
  }

  /**
   * Who posted through the CLI. With a caller context the daemon that owns that session vouches for it (`whoami`): the main agent
   * or that Pickle. Without one the caller is external, and its label is only a name it chose.
   */
  private async inboxCallerSource(command: Extract<InboxCommand, { type: "addInboxItem" }>): Promise<InboxSource> {
    const caller = command.callerContext;
    if (!caller) return { kind: "cli", ...(command.sourceLabel ? { label: command.sourceLabel } : {}) };
    let reply: Frame;
    try {
      reply = await this.requestOwner(caller.sessionId, { type: "whoami", callerContext: caller }, INBOX_CALLER_CHECK_MS);
    } catch (error) {
      throw new InboxError("inboxCallerRejected", `The caller could not be verified: ${error instanceof Error ? error.message : String(error)}`);
    }
    const identity = isRecord(reply.identity) ? reply.identity : undefined;
    if (reply.type !== IDENTITY_EVENT || !identity || identity.id !== caller.sessionId) {
      throw new InboxError("inboxCallerRejected", "The caller could not be verified.");
    }
    const name = typeof identity.name === "string" && identity.name ? identity.name : undefined;
    return identity.kind === "picky"
      ? { kind: "main", sessionId: caller.sessionId, ...(name ? { label: name } : {}) }
      : { kind: "pickle", sessionId: caller.sessionId, ...(name ? { label: name } : {}) };
  }

  // MARK: Dock groups and creation placement

  /** `listDockGroups` and `manageDockGroups`: answered from the Host's layout, to this client alone, as a `dockGroupsSnapshot` and then the ack. */
  private async answerGroups(frame: Frame): Promise<void> {
    const commandId = typeof frame.id === "string" ? frame.id : undefined;
    const layout = this.options.dockLayout;
    try {
      if (!layout) throw new CliGroupError("The Pickle dock is not available from this connection.");
      const groups = frame.type === LIST_GROUPS_COMMAND ? layout.cliGroups() : await layout.manageGroups(groupRequest(frame), (sessionId, mode) => this.archiveMemberThroughOwner(sessionId, mode));
      if (this.stopped) return;
      this.sendToClient(hostEvent({ type: "dockGroupsSnapshot", groups }));
      if (commandId) this.sendToClient(hostEvent({ type: "ack", commandId }));
    } catch (error) {
      if (!this.stopped) this.sendError(commandId, "bad_message", error instanceof Error ? error.message : String(error));
    }
  }

  /** One member of `archiveGroup`, archived the way `picky pickle-archive` archives it: by the daemon that holds the Pickle, which says why when it cannot. */
  private async archiveMemberThroughOwner(sessionId: string, mode: "continue" | "stopThenArchive" | undefined): Promise<void> {
    await this.requestOwner(sessionId, { type: "setPickleArchived", sessionId, archived: true, ...(mode ? { archiveMode: mode } : {}) }, GROUP_MEMBER_ARCHIVE_MS);
  }

  /**
   * Sends a command of the Host's own to the daemon that holds the session, waiting while a handover moves its lease, and resolves
   * with the daemon's answer. It starts no child: only `record` commands go through here.
   */
  private async requestOwner(sessionId: string, body: Frame, timeoutMs: number): Promise<Frame> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const route = this.resolveRoute({ id: "host-owner-request", ...body }, true);
      if (route.kind === "send") return await this.requestDaemon(route.entry, body, Math.max(deadline - Date.now(), 1));
      if (route.kind === "fail") throw new Error(route.message);
      if (this.stopped || Date.now() >= deadline) throw new Error(HOLD_ERRORS[route.kind === "wait" ? route.hold : "ownerLinkDown"].message);
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, this.timing.listRetryMs); timer.unref?.(); });
      if (!this.options.directory.isPresent(sessionId)) throw new Error(`Pickle session not found: ${sessionId}`);
    }
  }

  /**
   * A creation that names a dock group (`dockGroupId` on the command, the HUD's "new Pickle in this group") is placed in the layout
   * first, and goes on to its child once the layout, and every client's snapshot of it, is written. Returns true when the command
   * was taken here and will be placed afterwards.
   */
  private placeCreationInDock(frame: Frame, text: string): boolean {
    const layout = this.options.dockLayout;
    const sessionId = commandSessionId(frame);
    const groupId = typeof frame.dockGroupId === "string" && frame.dockGroupId !== "" ? frame.dockGroupId : undefined;
    if (!layout || sessionId === undefined || groupId === undefined) return false;
    const placement: CreationPlacement = { groupId };
    const item: HeldCommand = { frame, text, startedAt: Date.now(), sequence: (heldSequence += 1), kind: "ownerLinkDown" };
    void layout.placeNewSession(sessionId, placement).then(() => {
      if (this.stopped) layout.cancelNewSessionPlacement(sessionId);
      else this.place(item, true);
    });
    return true;
  }

  // MARK: To the client

  private sendError(commandId: string | undefined, code: string, message: string): void {
    this.sendToClient(hostEvent({ type: "error", code, message, ...(commandId ? { commandId } : {}) }));
  }

  private sendToClient(text: string): void {
    if (this.stopped) return;
    if (this.options.client.bufferedAmount() > MAX_CLIENT_BUFFERED_BYTES) {
      this.close(BACKPRESSURE_CLOSE_CODE, "backpressure");
      return;
    }
    this.options.client.send(text);
    this.pacing.noteSent();
  }
}
