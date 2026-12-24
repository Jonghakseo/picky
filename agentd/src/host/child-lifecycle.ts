import { homedir } from "node:os";
import type { LogField } from "../local-log.js";
import { processTiming } from "../platform/process-timing.js";
import { commandClass, type CommandClass } from "./command-classes.js";
import type { LeaseClient } from "./lease-client.js";
import { childDaemonId, PRIMARY_DAEMON, type CommandPlacement, type DaemonId, type SessionTopology } from "./session-directory.js";
import type { IdleReleaseHost } from "./completion-links.js";
import type { WakeOutcome } from "./scheduled-message-wake.js";
import { DEFAULT_CHILD_KILL_GRACE_MS, type ChildExitEvent, type ChildState, type SpawnPickleDaemonRequest } from "./supervisor.js";

/** The error code, and message, a creation command gets when its session id is already taken (a home, a running child, or a creation in progress). */
export const SESSION_ALREADY_EXISTS_CODE = "sessionAlreadyExists";

/** The code a copy of a Pickle whose folder is gone fails with: the one the daemon's input refusal uses (`SessionInputErrorCode`). */
const WORKING_DIRECTORY_MISSING_CODE = "workingDirectoryMissing";
export const SESSION_ALREADY_EXISTS_MESSAGE = "A session with this id already exists, so it cannot be created again.";

/** What a runtime command for a session that is gone gets, and what the Host does with the session: it forgets it. */
export const SESSION_NOT_FOUND_MESSAGE = "Session not found: its stored file is gone, so no daemon can be started for it.";

/** What the lifecycle needs from the supervisor. */
export interface LifecycleSupervisor {
  primaryPort(): number | undefined;
  childFor(sessionId: string): { sessionId: string; generation: number; port: number } | undefined;
  liveChildren(): Array<{ sessionId: string; generation: number; port: number }>;
  childExited(sessionId: string, generation: number): Promise<void>;
  stopChild(sessionId: string, generation: number, killGraceMs: number): void;
  childState(sessionId: string): ChildState | undefined;
  /** The folder the supervisor recorded for a child of this app run, used when the session file names none. */
  recordedFolder(sessionId: string): string | undefined;
  spawnPickleDaemon(request: SpawnPickleDaemonRequest): Promise<{ generation: number; port: number }>;
  forgetChildSession(sessionId: string): void;
}

export interface ChildLifecycleOptions {
  log?: (event: string, fields?: Record<string, LogField>) => void;
  /** SIGKILL delay for a child stopped because it never reported its session, or because its session was deleted. */
  stopGraceMs?: number;
  /**
   * The write-lease commands to the primary. Without it no session is ever handed to a child by this lifecycle (a test
   * of something else), and a runtime command for a session without a child goes to the primary.
   */
  lease?: LeaseClient;
  /** Whether the session has a child home (`sessions/<id>/`): only a child session gets a child. Synchronous: a command is placed in the turn it arrives. */
  isChildSession?: (sessionId: string) => boolean;
  /** Whether the session is a flat file of the primary (`sessions/<id>.json`). Not a child session, but its id is taken: a creation for it is refused. */
  hasFlatSession?: (sessionId: string) => boolean;
  /**
   * The session's own file, read right before a child is started. Resolves to nothing when it is missing or unreadable
   * (deleted or purged); otherwise to the working folder the file names, if it names one. `recoverWorkingDirectory`
   * moves a Pickle by patching its folder in the lease holder, so the file is the place to read it.
   */
  readSession?: (sessionId: string) => Promise<{ cwd?: string } | undefined>;
  /**
   * The stored file of a session in either home (a child home or the flat file), read to learn the folder a duplicate
   * starts in. Resolves to nothing when the session is gone or unreadable.
   */
  readSourceSession?: (sessionId: string) => Promise<{ cwd?: string } | undefined>;
  /** Whether a folder exists. A duplicate takes its source's folder, which is not a folder the request names, so a gone one fails the copy. */
  folderExists?: (cwd: string) => boolean;
  /** The folder a new Pickle's child starts in when its creation command names none. */
  defaultFolder?: () => string;
  /** The Host's session table: a session whose lease is moving is pinned, so no bootstrap completion removes it. */
  pins?: { pin(sessionId: string): void; unpin(sessionId: string): void };
  /**
   * Waits between attempts to give a lease back, then between attempts to read the primary's list of lent sessions. The last
   * entry is the cap and repeats: a lease the primary has not got back keeps every write for the session refused, so the Host
   * does not give up while the primary lives (the Host exits with it).
   */
  returnRetryDelaysMs?: readonly number[];
  /** A pin never outlives this: the primary may report nothing (no client connected). */
  pinSafetyMs?: number;
  /** Whether a plugin or authentication reload is going to every daemon: a child that left meanwhile would turn it into a partial one. */
  fanoutInFlight?: () => boolean;
  /** The Host's clock for the barrier after a command was placed on a child; tests move it. */
  now?: () => number;
  /** A command placed on a child within this long keeps it from being released: the child may not have parsed it yet. Default 5 s. */
  idleReleaseQuietMs?: number;
  /** After a child acked its idle release, how long the Host waits for it to exit before it sends SIGTERM. Default 3 s, as for the archive release. */
  idleReleaseExitGraceMs?: number;
}

/** Who put a session's child on the way out: the relay's archive release commit, or the Host's idle release approval. */
type ReleaseHoldOwner = "release-commit" | "idle-release";

const DEFAULT_RETURN_RETRY_DELAYS_MS: readonly number[] = [250, 500, 1_000, 2_000, 5_000];
const DEFAULT_PIN_SAFETY_MS = 10_000;
/** A child that was just sent a command may have it in a socket buffer its idle check has not seen. */
export const DEFAULT_IDLE_RELEASE_QUIET_MS = 5_000;
/** The child's own shutdown after its ack is bounded by its force-exit (2 s on a Mac); one alive after this has missed that bound. */
export const DEFAULT_IDLE_RELEASE_EXIT_GRACE_MS = processTiming().releaseExitGraceMs;
/** How many deleted session ids the lifecycle remembers (their children may still be exiting). */
const MAX_REMEMBERED_DELETED_SESSIONS = 1_024;

type Handover = "lending" | "starting" | "returning";

class SessionGone extends Error {}

/** A duplicate's source folder is gone: the copy would start in it, and a child only makes a folder for a folder the request names. */
class FolderGone extends Error {}

/** The creation command that waited for the child is gone, so the start ends without a session (`startCreationChild`). */
class CreationAbandoned extends Error {}

/** `createForHost` found the id taken. */
export class SessionAlreadyExists extends Error {
  constructor() {
    super(SESSION_ALREADY_EXISTS_MESSAGE);
    this.name = "SessionAlreadyExists";
  }
}

/**
 * The Host's one state machine per Pickle session (docs/multi-platform-plan.md 6.5, step 2c-2b-2): who holds the session's
 * write lease, and what a command for it does about that. The lease is the child's while one runs, the primary's
 * otherwise. Every client connection asks it where a command goes, so a command from the app and one from a phone for the
 * same session cause one handover and are released in the order they reached the Host.
 *
 * - A `runtime` command (see `command-classes.ts`) for a child session without a running child lends the lease (the primary
 *   finishes its writes and stops writing), starts the child in the folder the session file names, holds the command until
 *   the child reports the session, and delivers it there.
 * - A `record` command goes to the lease holder, never starts a child, and waits while a handover is in flight.
 * - When a child exits for any reason, the lease goes back once the process is gone: the primary reloads the session from
 *   its file. Whatever was held for the session is delivered after that.
 *
 * It wraps the supervisor, which stays the only source of process facts: the child record lives there until the process
 * has exited, so "no record" means the earlier child is really gone and a spawn cannot overlap it.
 */
export class ChildLifecycle implements SessionTopology, IdleReleaseHost {
  /** The generation of each session's child that has reported the session. */
  private readonly reported = new Map<string, number>();
  /**
   * The generation of each session's child that told the Host itself that it has the session, on the Host's own link or by answering
   * the creation. Commands may go to it. The pin still waits for the frame that a client with a view needs (`reported`).
   */
  private readonly confirmed = new Map<string, number>();
  /**
   * The generation of each session's child that is releasing itself, and who asked for it: the relay's archive release commit, the
   * Host's own idle release approval, or both. Each ends only its own mark, so one ending never lifts the other's hold.
   */
  private readonly releasing = new Map<string, { generation: number; owners: Set<ReleaseHoldOwner> }>();
  /** When a command was last placed on each session's child: an idle release is not approved right after one. */
  private readonly placedAt = new Map<string, number>();
  /** Sessions whose lease is moving while no child process holds them (a child that runs is in the supervisor). */
  private readonly handovers = new Map<string, Handover>();
  private readonly returns = new Map<string, Promise<void>>();
  /** Sessions a daemon deleted: their child's exit sends the lease back to clean up, but there is no session left to wait for. */
  private readonly deleted = new Set<string>();
  /** Resolvers of the callers waiting for a session's handover to end (`spawnForApp`). */
  private readonly handoverWaiters = new Map<string, Array<() => void>>();
  /** The lease is back with the primary and its first frame for the session has not arrived: the pin lifts then. */
  private readonly awaitingPrimaryFrame = new Set<string>();
  private readonly primaryFrameWhileReturning = new Set<string>();
  /** A handover or a report that failed. Cleared by the next command that arrives, so a failure is not retried in a loop. */
  private readonly failures = new Map<string, { message: string; code?: string }>();
  /**
   * Sessions being created: from the creation command's arrival (or `createForHost`) until the child reports the session or
   * the creation fails. A second creation for the id is refused, and every other command for it waits. `abandoned`: the command
   * that waited for the child is gone (its client left) while the child was still being started, so the start ends it.
   */
  private readonly creations = new Map<string, { spawning: boolean; abandoned?: boolean }>();
  private changeListener?: () => void;
  /** False from the start of `reconcileAfterRestart` until it has started a return for every session the primary still has lent. */
  private restartReconciliationDone = true;
  private readonly stopGraceMs: number;
  private stopping = false;

  constructor(private readonly supervisor: LifecycleSupervisor, private readonly options: ChildLifecycleOptions = {}) {
    this.stopGraceMs = options.stopGraceMs ?? DEFAULT_CHILD_KILL_GRACE_MS;
  }

  /** Called when something a held command waits for may have happened (a handover step finished, a child reported or failed). */
  onChange(listener: () => void): void {
    this.changeListener = listener;
  }

  /** The Host is shutting down: no lease is handed back or lent any more (the primary is going away too). */
  beginShutdown(): void {
    this.stopping = true;
  }

  // MARK: SessionTopology, delegated

  primaryPort(): number | undefined {
    return this.supervisor.primaryPort();
  }

  childFor(sessionId: string): { sessionId: string; generation: number; port: number } | undefined {
    return this.supervisor.childFor(sessionId);
  }

  liveChildren(): Array<{ sessionId: string; generation: number; port: number }> {
    return this.supervisor.liveChildren();
  }

  childExited(sessionId: string, generation: number): Promise<void> {
    return this.supervisor.childExited(sessionId, generation);
  }

  stopChild(sessionId: string, generation: number, killGraceMs: number): void {
    this.supervisor.stopChild(sessionId, generation, killGraceMs);
  }

  // MARK: Placement

  placeCommand(request: { sessionId: string; type: string; fresh: boolean; command?: Record<string, unknown> }): CommandPlacement {
    const { sessionId } = request;
    const kind = commandClass(request.command ?? { type: request.type });
    if (request.fresh) this.failures.delete(sessionId);
    const state = this.supervisor.childState(sessionId);
    if (kind === "creation") return this.placeCreation(request, state);
    if (state) return this.placeWithChild(sessionId, kind, state);
    // First, because these never wait for a handover or fail with its error: a release commit would otherwise be held
    // for, and delivered to, a child that did not issue the approval.
    if (kind === "neverHeld") return { kind: "primary" };
    // The session is being created and its child does not exist yet: nothing can reach it, and the primary does not know it.
    if (this.creations.has(sessionId)) return { kind: "wait" };
    // The lease is moving (the primary is lending it, the child is about to exist, or it is coming back): nothing for
    // this session reaches the daemon that is giving it up, or one that does not hold it yet.
    if (this.handovers.has(sessionId)) return { kind: "wait" };
    if (kind !== "runtime") return { kind: "primary" };
    const failure = this.failures.get(sessionId);
    if (failure !== undefined) return { kind: "fail", ...failure };
    if (!this.canHandOver(sessionId)) return { kind: "primary" };
    this.startHandover(sessionId);
    return { kind: "wait" };
  }

  private placeWithChild(sessionId: string, kind: CommandClass, state: ChildState): CommandPlacement {
    const exiting = state.phase === "stopping" || this.releasing.get(sessionId)?.generation === state.generation;
    if (exiting && kind !== "neverHeld") return { kind: "wait" };
    if (state.port === undefined) return { kind: "wait" };
    const hasSession = this.hasReported(sessionId, state.generation) || kind === "creation";
    if (!exiting && !hasSession) return { kind: "wait" };
    this.placedAt.set(sessionId, this.clock());
    return { kind: "child", child: { sessionId, generation: state.generation, port: state.port } };
  }

  /**
   * A creation names a session that does not exist yet, so it never goes to the primary: the Host starts the session's child,
   * holds the command until that child is ready, and delivers it there. An id that is already taken is refused (nothing is
   * overwritten); a held creation that is tried again goes on to the child it started, or fails with what went wrong.
   */
  private placeCreation(request: { sessionId: string; fresh: boolean; command?: Record<string, unknown> }, state: ChildState | undefined): CommandPlacement {
    const { sessionId } = request;
    if (request.fresh && (state !== undefined || this.creations.has(sessionId) || this.handovers.has(sessionId) || this.hasHome(sessionId))) {
      return { kind: "fail", code: SESSION_ALREADY_EXISTS_CODE, message: SESSION_ALREADY_EXISTS_MESSAGE };
    }
    if (request.fresh) this.deleted.delete(sessionId);
    if (state) return this.placeWithChild(sessionId, "creation", state);
    const failure = this.failures.get(sessionId);
    if (failure !== undefined) return { kind: "fail", ...failure };
    if (this.creations.has(sessionId)) return { kind: "wait" };
    // A held creation whose child is gone without a record of why: it is not started a second time.
    if (!request.fresh) return { kind: "fail", message: "The daemon for this session is gone." };
    const command = request.command ?? {};
    this.creations.set(sessionId, { spawning: true });
    void this.startCreationChild(sessionId, () => this.creationFolder(command)).catch(() => {});
    return { kind: "wait" };
  }

  /** The folder the child of a new session starts in: the one the command names, the source's for a duplicate, otherwise the default. */
  private async creationFolder(command: Record<string, unknown>): Promise<string> {
    if (command.type === "duplicatePickleSession") {
      const sourceId = typeof command.sourceSessionId === "string" ? command.sourceSessionId : undefined;
      const source = sourceId === undefined ? undefined : await this.options.readSourceSession?.(sourceId);
      if (!source) throw new SessionGone();
      const folder = source.cwd ?? (sourceId === undefined ? undefined : this.supervisor.recordedFolder(sourceId)) ?? this.defaultFolder();
      if (this.options.folderExists?.(folder) === false) throw new FolderGone(`Working folder does not exist: ${folder}`);
      return folder;
    }
    const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);
    return text(command.cwd) ?? text((command.context as { cwd?: unknown } | undefined)?.cwd) ?? this.defaultFolder();
  }

  private defaultFolder(): string {
    return this.options.defaultFolder?.() ?? homedir();
  }

  /**
   * Starts the child of a session being created and resolves when it is ready. A failure leaves the creation marker gone and the
   * reason recorded for the creation command that waits; the child's exit sends the lease back, which makes the primary delete
   * whatever home the child had made without a session file.
   */
  private async startCreationChild(sessionId: string, folder: () => Promise<string> | string): Promise<{ generation: number; port: number }> {
    try {
      const cwd = await folder();
      if (this.creations.get(sessionId)?.abandoned) throw new CreationAbandoned();
      this.options.log?.("child start for creation", { sessionId, cwd });
      const spawned = await this.supervisor.spawnPickleDaemon({ sessionId, cwd });
      const creation = this.creations.get(sessionId);
      if (creation?.abandoned) {
        // Nobody is left to send the creation command: the child that starts for it would run with no session.
        this.options.log?.("creation abandoned while its child started", { sessionId, generation: spawned.generation });
        this.creations.delete(sessionId);
        this.supervisor.stopChild(sessionId, spawned.generation, this.stopGraceMs);
        throw new CreationAbandoned();
      }
      if (creation) creation.spawning = false;
      return spawned;
    } catch (error) {
      if (error instanceof CreationAbandoned) {
        // Nothing failed: the creation is dropped, and any child that was started is already being stopped.
        this.creations.delete(sessionId);
        throw error;
      }
      const gone = error instanceof SessionGone;
      const message = error instanceof Error ? error.message : String(error);
      this.options.log?.(gone ? "creation source session gone" : "child start for creation failed", { sessionId, ...(gone ? {} : { error: message }) });
      this.creations.delete(sessionId);
      this.failures.set(sessionId, gone ? { message: SESSION_NOT_FOUND_MESSAGE } : error instanceof FolderGone ? { message, code: WORKING_DIRECTORY_MISSING_CODE } : { message: `The daemon for this session could not be started: ${message}` });
      this.supervisor.forgetChildSession(sessionId);
      throw error;
    } finally {
      this.changeListener?.();
    }
  }

  /**
   * The Host creates a session on its own behalf (a Pickle the primary asked for): starts its child, as a creation command from
   * a client does, and resolves when the child is ready. The caller sends the command itself and then calls `noteCreated`.
   * Rejects when the id is taken.
   */
  async createForHost(sessionId: string, cwd: string | undefined): Promise<{ generation: number; port: number }> {
    if (this.supervisor.childState(sessionId) || this.creations.has(sessionId) || this.handovers.has(sessionId) || this.hasHome(sessionId)) {
      throw new SessionAlreadyExists();
    }
    this.failures.delete(sessionId);
    this.deleted.delete(sessionId);
    this.creations.set(sessionId, { spawning: true });
    return this.startCreationChild(sessionId, () => cwd ?? this.defaultFolder());
  }

  /**
   * The Host wakes a child session on its own behalf (a scheduled message falls due, `ScheduledMessageWake`): it starts the child
   * the way a client's `warmSession` hint does, with no command to deliver. A failure an earlier start left is tried again.
   */
  wakeForHost(sessionId: string): WakeOutcome {
    if (this.stopping) return "unavailable";
    if (this.supervisor.childState(sessionId)) return "awake";
    if (this.creations.has(sessionId) || this.handovers.has(sessionId)) return "retry";
    if (!this.canHandOver(sessionId)) return "unavailable";
    this.failures.delete(sessionId);
    this.startHandover(sessionId);
    return "starting";
  }

  /** The child answered the creation command the Host sent: it has the session, so commands for it need not wait for a report. */
  noteCreated(sessionId: string, generation: number): void {
    const state = this.supervisor.childState(sessionId);
    if (!state || state.generation !== generation) return;
    this.creations.delete(sessionId);
    this.reported.set(sessionId, generation);
    this.failures.delete(sessionId);
    this.options.pins?.unpin(sessionId);
    this.changeListener?.();
  }

  /** The id already names a stored session, in a child home or as the primary's flat file. */
  private hasHome(sessionId: string): boolean {
    return this.options.isChildSession?.(sessionId) === true || this.options.hasFlatSession?.(sessionId) === true;
  }

  private canHandOver(sessionId: string): boolean {
    return this.options.lease !== undefined && !this.stopping && this.options.isChildSession?.(sessionId) === true;
  }

  // MARK: Handing the lease to a child

  private startHandover(sessionId: string): void {
    this.handovers.set(sessionId, "lending");
    this.options.pins?.pin(sessionId);
    void this.runHandover(sessionId);
  }

  private async runHandover(sessionId: string): Promise<void> {
    let lendAttempted = false;
    try {
      // Before the primary stops writing: a session that is gone (deleted, purged) needs no child, and nothing to lend.
      if (!(await this.readSession(sessionId))) throw new SessionGone();
      lendAttempted = true;
      await this.lease().lend(sessionId);
      // After the primary's last write: the file is final, and a folder change `recoverWorkingDirectory` made is in it.
      const file = await this.readSession(sessionId);
      if (!file) throw new SessionGone();
      const cwd = file.cwd ?? this.supervisor.recordedFolder(sessionId);
      if (!cwd) throw new Error("the session file names no working folder");
      this.handovers.set(sessionId, "starting");
      this.options.log?.("child start for lease", { sessionId, cwd });
      await this.supervisor.spawnPickleDaemon({ sessionId, cwd, resume: true });
      // The child exists and the supervisor holds its state; the pin lifts when it reports the session.
      if (this.handovers.get(sessionId) === "starting") this.clearHandover(sessionId);
    } catch (error) {
      const gone = error instanceof SessionGone;
      const message = error instanceof Error ? error.message : String(error);
      this.options.log?.(gone ? "session gone before its child started" : "child start for lease failed", { sessionId, ...(gone ? {} : { error: message }) });
      if (gone) this.forget(sessionId);
      this.failures.set(sessionId, gone ? { message: SESSION_NOT_FOUND_MESSAGE } : error instanceof FolderGone ? { message, code: WORKING_DIRECTORY_MISSING_CODE } : { message: `The daemon for this session could not be started: ${message}` });
      if (lendAttempted) await this.settleFailedHandover(sessionId);
      else this.endHandover(sessionId);
    } finally {
      this.changeListener?.();
    }
  }

  /**
   * The app spawns a child (`spawnPickleDaemon` on the control socket): the session is usually new (no home, nothing to
   * lend), but one that already has a home gets the same lend-first handover.
   */
  async spawnForApp(request: SpawnPickleDaemonRequest): Promise<{ generation: number; port: number }> {
    const { sessionId } = request;
    // A handover in flight (a lend, another start, a return) finishes first: a child started beside it would run without a
    // lend, and a return would then write blocked state over that child's file.
    while (this.handovers.has(sessionId)) await this.handoverEnded(sessionId);
    // No await between the last check and the marker below, so two waiting requests never both lend.
    if (!this.canHandOver(sessionId) || this.supervisor.childState(sessionId)) return this.supervisor.spawnPickleDaemon(this.withResume(request));
    this.handovers.set(sessionId, "lending");
    this.options.pins?.pin(sessionId);
    try {
      await this.lease().lend(sessionId);
      this.handovers.set(sessionId, "starting");
      const spawned = await this.supervisor.spawnPickleDaemon({ ...request, resume: true });
      if (this.handovers.get(sessionId) === "starting") this.clearHandover(sessionId);
      return spawned;
    } catch (error) {
      await this.settleFailedHandover(sessionId);
      throw error;
    } finally {
      this.changeListener?.();
    }
  }

  /** A session that already has a home is resumed, not new: its model and thinking level come from its Pi session. */
  private withResume(request: SpawnPickleDaemonRequest): SpawnPickleDaemonRequest {
    return this.options.isChildSession?.(request.sessionId) === true ? { ...request, resume: true } : request;
  }

  /** Resolves when the session's current handover ends (or at once when none runs). */
  private handoverEnded(sessionId: string): Promise<void> {
    if (!this.handovers.has(sessionId)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const waiting = this.handoverWaiters.get(sessionId) ?? [];
      waiting.push(resolve);
      this.handoverWaiters.set(sessionId, waiting);
    });
  }

  private clearHandover(sessionId: string): void {
    this.handovers.delete(sessionId);
    const waiting = this.handoverWaiters.get(sessionId);
    this.handoverWaiters.delete(sessionId);
    for (const resolve of waiting ?? []) resolve();
  }

  /**
   * A handover that lent the lease ended without a child holding it: the lease goes back. A child that exists anyway (it
   * was already running, or is exiting) leaves the lease to its exit, which returns it.
   */
  private async settleFailedHandover(sessionId: string): Promise<void> {
    if (this.supervisor.childState(sessionId)) this.endHandover(sessionId);
    else await this.returnLease(sessionId);
  }

  // MARK: Giving the lease back

  /**
   * A child's process is gone, for whatever reason (its release, a crash, a stop). The lease goes back to the primary, which
   * reloads the session from its file; what was held for the session goes out after that.
   */
  noteChildExited(event: Pick<ChildExitEvent, "sessionId" | "generation">): void {
    const { sessionId, generation } = event;
    // A child that exits after it was ready and before it reported its session never created one: the command that waits for it
    // fails. A child that exits while it is still starting is the start's own failure, which says why.
    const creation = this.creations.get(sessionId);
    if (creation && !creation.spawning && !this.hasReported(sessionId, generation)) {
      this.creations.delete(sessionId);
      this.failures.set(sessionId, { message: "The daemon for this session exited before it created the session." });
    }
    if (this.reported.get(sessionId) === generation) this.reported.delete(sessionId);
    if (this.confirmed.get(sessionId) === generation) this.confirmed.delete(sessionId);
    if (this.releasing.get(sessionId)?.generation === generation) this.releasing.delete(sessionId);
    this.placedAt.delete(sessionId);
    if (this.options.lease === undefined || this.stopping) return;
    void this.returnLease(sessionId);
  }

  /**
   * After a Host restart within the app run, once adoption is done: the lease goes back for every session whose child is not
   * alive and that either ran a child in this run (the registry's list, which also holds sessions a child created that the
   * primary never knew) or that the primary still has lent (its own list, which also holds sessions whose child never became
   * ready, so the registry never recorded them). Returning a session that is not lent is a cheap success in the primary.
   * Resolves once the returns have been started; the primary's list is asked again, with backoff, until it answers.
   */
  async reconcileAfterRestart(ranAChild: Iterable<string>): Promise<void> {
    if (this.options.lease === undefined) return;
    this.restartReconciliationDone = false;
    try {
      await this.startRestartReturns(ranAChild);
    } finally {
      this.restartReconciliationDone = true;
      this.changeListener?.();
    }
  }

  /**
   * Whether the Host knows which sessions are in flight between daemons. After a Host restart that adopted the primary, a session
   * whose child died while no Host ran is in no daemon's list and not yet pinned until its return starts; a view of the sessions
   * taken before that is not complete. True when the Host started the primary itself.
   */
  restartReconciled(): boolean {
    return this.restartReconciliationDone;
  }

  private async startRestartReturns(ranAChild: Iterable<string>): Promise<void> {
    const startReturn = (sessionId: string): void => {
      if (!this.supervisor.childState(sessionId) && !this.handovers.has(sessionId)) void this.returnLease(sessionId);
    };
    for (const sessionId of ranAChild) startReturn(sessionId);
    for (let attempt = 0; !this.stopping; attempt += 1) {
      try {
        const lent = await this.lease().lentSessions();
        this.options.log?.("lent sessions after restart", { count: lent.length });
        for (const sessionId of lent) startReturn(sessionId);
        return;
      } catch (error) {
        this.options.log?.("lent session list failed", { error: error instanceof Error ? error.message : String(error) });
        await this.backoff(attempt);
      }
    }
  }

  private returnLease(sessionId: string): Promise<void> {
    const running = this.returns.get(sessionId);
    if (running) return running;
    this.handovers.set(sessionId, "returning");
    // A deleted session has nothing to report once the primary forgets it, so nothing waits for it: a list of every Pickle taken now is complete.
    if (!this.deleted.has(sessionId)) this.options.pins?.pin(sessionId);
    const run = this.giveBackWithRetries(sessionId).finally(() => {
      this.returns.delete(sessionId);
      this.endHandover(sessionId);
      this.changeListener?.();
    });
    this.returns.set(sessionId, run);
    return run;
  }

  /**
   * Retries until the primary takes the lease back: while it has not, it refuses every write for the session. The wait
   * between attempts grows to a cap. Only the Host's shutdown ends it (the primary goes away with the Host).
   */
  private async giveBackWithRetries(sessionId: string): Promise<void> {
    for (let attempt = 0; !this.stopping; attempt += 1) {
      try {
        await this.lease().giveBack(sessionId);
        this.options.log?.("session lease returned", { sessionId });
        return;
      } catch (error) {
        this.options.log?.("session lease return failed, trying again", { sessionId, attempt: attempt + 1, error: error instanceof Error ? error.message : String(error) });
        await this.backoff(attempt);
      }
    }
  }

  private backoff(attempt: number): Promise<void> {
    const delays = this.options.returnRetryDelaysMs ?? DEFAULT_RETURN_RETRY_DELAYS_MS;
    const delay = delays[Math.min(attempt, delays.length - 1)] ?? 0;
    return new Promise<void>((resolve) => { setTimeout(resolve, delay).unref?.(); });
  }

  /** The lease is with the primary (or the handover failed): commands for the session are placed afresh. */
  private endHandover(sessionId: string): void {
    this.clearHandover(sessionId);
    if (this.deleted.has(sessionId)) return;
    if (this.primaryFrameWhileReturning.delete(sessionId)) {
      this.options.pins?.unpin(sessionId);
      return;
    }
    // The pin lifts at the primary's first frame for the session, or after a safety bound when none comes.
    this.awaitingPrimaryFrame.add(sessionId);
    const timer = setTimeout(() => this.liftPin(sessionId), this.options.pinSafetyMs ?? DEFAULT_PIN_SAFETY_MS);
    timer.unref?.();
  }

  private liftPin(sessionId: string): void {
    this.awaitingPrimaryFrame.delete(sessionId);
    // A newer handover owns the pin now.
    if (!this.handovers.has(sessionId) && !this.supervisor.childState(sessionId)) this.options.pins?.unpin(sessionId);
  }

  private lease(): LeaseClient {
    if (!this.options.lease) throw new Error("No write-lease client");
    return this.options.lease;
  }

  private async readSession(sessionId: string): Promise<{ cwd?: string } | undefined> {
    return this.options.readSession ? this.options.readSession(sessionId) : {};
  }

  /** A session whose file is gone: the Host forgets it (no child is started for it again). */
  private forget(sessionId: string): void {
    this.supervisor.forgetChildSession(sessionId);
    this.reported.delete(sessionId);
    this.confirmed.delete(sessionId);
    this.releasing.delete(sessionId);
  }

  // MARK: Facts from the relays

  noteProjectionFrame(daemon: DaemonId, sessionId: string): void {
    if (daemon === PRIMARY_DAEMON) {
      if (this.awaitingPrimaryFrame.delete(sessionId)) this.liftPin(sessionId);
      else if (this.handovers.get(sessionId) === "returning") this.primaryFrameWhileReturning.add(sessionId);
      return;
    }
    const state = this.supervisor.childState(sessionId);
    if (!state || daemon !== childDaemonId(sessionId, state.generation)) return;
    if (this.reported.get(sessionId) === state.generation) return;
    this.reported.set(sessionId, state.generation);
    this.creations.delete(sessionId);
    this.failures.delete(sessionId);
    this.options.pins?.unpin(sessionId);
    this.changeListener?.();
  }

  /** The child said on a connection of the Host's that it has the session: with no client that keeps a view, nobody else learns it. */
  noteSessionHeld(daemon: DaemonId, sessionId: string): void {
    const state = this.supervisor.childState(sessionId);
    if (!state || daemon !== childDaemonId(sessionId, state.generation) || this.hasReported(sessionId, state.generation)) return;
    this.confirmed.set(sessionId, state.generation);
    this.creations.delete(sessionId);
    this.failures.delete(sessionId);
    this.changeListener?.();
  }

  private hasReported(sessionId: string, generation: number): boolean {
    return this.reported.get(sessionId) === generation || this.confirmed.get(sessionId) === generation;
  }

  noteReleaseCommitSent(sessionId: string, generation: number): void {
    this.holdForRelease(sessionId, generation, "release-commit");
  }

  noteReleaseCommitEnded(sessionId: string, generation: number): void {
    this.endReleaseHold(sessionId, generation, "release-commit");
  }

  private holdForRelease(sessionId: string, generation: number, owner: ReleaseHoldOwner): void {
    const current = this.releasing.get(sessionId);
    if (current?.generation === generation) current.owners.add(owner);
    else this.releasing.set(sessionId, { generation, owners: new Set([owner]) });
  }

  private endReleaseHold(sessionId: string, generation: number, owner: ReleaseHoldOwner): void {
    const current = this.releasing.get(sessionId);
    if (current?.generation !== generation) return;
    current.owners.delete(owner);
    if (current.owners.size > 0) return;
    this.releasing.delete(sessionId);
    // Commands held while the child was leaving go to it now.
    this.changeListener?.();
  }

  // MARK: Idle release (docs/per-pickle-daemon-topology.md)

  private clock(): number {
    return this.options.now?.() ?? Date.now();
  }

  /**
   * A child asks to release itself because its Pickle has been quiet. One synchronous decision, so the hold starts in the turn that
   * approves: approved only for the session's live child of that generation, ready, with nothing about the session moving (a
   * release, a stop, a creation, a handover), the Host and its daemons not changing (no shutdown, no reload fan-out), and no command
   * placed on the child within the last few seconds, since a frame in a socket buffer is invisible to the child's own check.
   * Approval does what sending `commitRuntimeRelease` does: every new command for the session waits for the next generation.
   */
  decideIdleRelease(request: { sessionId: string; generation: number; quietMs: number; viewedOnly: boolean }): { approved: true } | { approved: false; reason: string } {
    const { sessionId, generation } = request;
    const state = this.supervisor.childState(sessionId);
    const denial = this.idleReleaseDenial(sessionId, generation, state);
    if (denial !== undefined) return { approved: false, reason: denial };
    this.holdForRelease(sessionId, generation, "idle-release");
    return { approved: true };
  }

  private idleReleaseDenial(sessionId: string, generation: number, state: ChildState | undefined): string | undefined {
    if (this.stopping) return "the Host is shutting down";
    if (!state || state.generation !== generation) return "not the session's live child";
    if (state.phase !== "ready") return `the child is ${state.phase}`;
    if (this.releasing.has(sessionId)) return "a release is in progress";
    if (this.creations.has(sessionId)) return "the session is being created";
    if (this.handovers.has(sessionId)) return "the lease is moving";
    if (this.options.fanoutInFlight?.()) return "a reload is going to every daemon";
    const placed = this.placedAt.get(sessionId);
    if (placed !== undefined && this.clock() - placed < (this.options.idleReleaseQuietMs ?? DEFAULT_IDLE_RELEASE_QUIET_MS)) return "a command was just placed on the child";
    return undefined;
  }

  /** The child acked its idle release and exits by itself. A child still alive after the grace missed its own bound: SIGTERM, then SIGKILL. */
  idleReleaseAcked(sessionId: string, generation: number): void {
    this.enforceIdleReleaseExit(sessionId, generation);
  }

  /**
   * The child's answer does not say it stayed: it failed after it fenced its session (it exits once it has written the error), or it
   * said nothing within the bound (the Host cannot know whether it fenced, and a child that asked was quiet). The hold stays and the
   * exit is enforced as after an ack, so a client's command never reaches a fenced child.
   */
  idleReleaseUnconfirmed(sessionId: string, generation: number): void {
    this.enforceIdleReleaseExit(sessionId, generation);
  }

  private enforceIdleReleaseExit(sessionId: string, generation: number): void {
    const enforce = setTimeout(() => this.supervisor.stopChild(sessionId, generation, this.stopGraceMs), this.options.idleReleaseExitGraceMs ?? DEFAULT_IDLE_RELEASE_EXIT_GRACE_MS);
    enforce.unref?.();
    void this.supervisor.childExited(sessionId, generation).then(() => clearTimeout(enforce));
  }

  /**
   * The child's link closed after the approval, before its answer was read. A child that is leaving closes its socket as it exits,
   * so the hold stays for the grace; a child still there after it was not leaving, and takes its commands again.
   */
  idleReleaseLinkLost(sessionId: string, generation: number): void {
    const wait = setTimeout(() => this.idleReleaseEnded(sessionId, generation), this.options.idleReleaseExitGraceMs ?? DEFAULT_IDLE_RELEASE_EXIT_GRACE_MS);
    wait.unref?.();
    void this.supervisor.childExited(sessionId, generation).then(() => clearTimeout(wait));
  }

  /** The child refused before it fenced anything and stays: the commands held while it might leave go to it now. Only this approval's hold ends. */
  idleReleaseEnded(sessionId: string, generation: number): void {
    this.endReleaseHold(sessionId, generation, "idle-release");
  }

  /**
   * A command waited its whole bound for this session's child. A child that never reported the session is stopped
   * and the commands still waiting for it fail (a later command starts it again); one that is exiting or already
   * reported is left alone.
   */
  commandHoldExpired(sessionId: string): void {
    // A handover still in flight (the lend, the child's own start with its deadline, a return) ends on its own terms:
    // nothing is stopped for a command that gave up waiting for it.
    if (this.handovers.has(sessionId)) return;
    const creation = this.creations.get(sessionId);
    if (creation?.spawning) {
      // The child is still being started, so there is nothing to stop yet: the start stops it when it is done.
      creation.abandoned = true;
      return;
    }
    this.creations.delete(sessionId);
    const state = this.supervisor.childState(sessionId);
    if (!state || state.phase === "stopping" || this.hasReported(sessionId, state.generation)) return;
    this.failures.set(sessionId, { message: "The daemon for this session did not become ready in time." });
    this.options.log?.("child never reported its session", { sessionId, generation: state.generation });
    this.supervisor.stopChild(sessionId, state.generation, this.stopGraceMs);
  }

  /**
   * The child answered a creation command with an error. A child that never reported the session is stopped: its exit sends the
   * lease back, and the primary deletes the home it may have made without a session file. A child that did report it created the
   * session and then marked it failed (a failed prewarm): the session stays, visible as failed, and so does its child.
   */
  noteCreationFailed(sessionId: string): void {
    this.creations.delete(sessionId);
    const state = this.supervisor.childState(sessionId);
    if (!state || state.phase === "stopping" || this.hasReported(sessionId, state.generation)) return;
    this.failures.set(sessionId, { message: "The session could not be created." });
    this.options.log?.("creation failed before the child reported the session", { sessionId, generation: state.generation });
    this.supervisor.stopChild(sessionId, state.generation, this.stopGraceMs);
  }

  /**
   * A daemon acknowledged the deletion of this session. A child that still runs is stopped (its files are gone, so it has
   * nothing left to do); its exit sends the lease back, which makes the primary forget the session it remembered while the
   * child ran. Nothing is held and no handover starts for a deleted session.
   */
  noteSessionDeleted(sessionId: string): void {
    this.deleted.add(sessionId);
    if (this.deleted.size > MAX_REMEMBERED_DELETED_SESSIONS) {
      const oldest = this.deleted.values().next().value;
      if (oldest !== undefined) this.deleted.delete(oldest);
    }
    const state = this.supervisor.childState(sessionId);
    if (state && state.phase !== "stopping") this.supervisor.stopChild(sessionId, state.generation, this.stopGraceMs);
    this.supervisor.forgetChildSession(sessionId);
    this.reported.delete(sessionId);
    this.confirmed.delete(sessionId);
    this.releasing.delete(sessionId);
    this.placedAt.delete(sessionId);
    this.failures.delete(sessionId);
  }
}
