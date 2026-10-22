import type { LogField } from "../local-log.js";
import { commandClass, type CommandClass } from "./command-classes.js";
import type { LeaseClient } from "./lease-client.js";
import { childDaemonId, PRIMARY_DAEMON, type CommandPlacement, type DaemonId, type SessionTopology } from "./session-directory.js";
import { DEFAULT_CHILD_KILL_GRACE_MS, type ChildExitEvent, type ChildState, type SpawnPickleDaemonRequest } from "./supervisor.js";

/** Creation commands name a session the child makes itself, so they go to a ready child before it has reported anything. */
export const CREATION_COMMANDS: ReadonlySet<string> = new Set(["createEmptyPickleSession", "createPickleFromHandoff"]);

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
  /**
   * The session's own file, read right before a child is started. Resolves to nothing when it is missing or unreadable
   * (deleted or purged); otherwise to the working folder the file names, if it names one. `recoverWorkingDirectory`
   * moves a Pickle by patching its folder in the lease holder, so the file is the place to read it.
   */
  readSession?: (sessionId: string) => Promise<{ cwd?: string } | undefined>;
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
}

const DEFAULT_RETURN_RETRY_DELAYS_MS: readonly number[] = [250, 500, 1_000, 2_000, 5_000];
const DEFAULT_PIN_SAFETY_MS = 10_000;

type Handover = "lending" | "starting" | "returning";

class SessionGone extends Error {}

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
export class ChildLifecycle implements SessionTopology {
  /** The generation of each session's child that has reported the session. */
  private readonly reported = new Map<string, number>();
  /** The generation of each session's child that acknowledged its release and is exiting by itself. */
  private readonly releasing = new Map<string, number>();
  /** Sessions whose lease is moving while no child process holds them (a child that runs is in the supervisor). */
  private readonly handovers = new Map<string, Handover>();
  private readonly returns = new Map<string, Promise<void>>();
  /** Resolvers of the callers waiting for a session's handover to end (`spawnForApp`). */
  private readonly handoverWaiters = new Map<string, Array<() => void>>();
  /** The lease is back with the primary and its first frame for the session has not arrived: the pin lifts then. */
  private readonly awaitingPrimaryFrame = new Set<string>();
  private readonly primaryFrameWhileReturning = new Set<string>();
  /** A handover or a report that failed. Cleared by the next command that arrives, so a failure is not retried in a loop. */
  private readonly failures = new Map<string, string>();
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
    if (state) return this.placeWithChild(sessionId, kind, state);
    // First, because these never wait for a handover or fail with its error: a release commit would otherwise be held
    // for, and delivered to, a child that did not issue the approval.
    if (kind === "neverHeld") return { kind: "primary" };
    // The lease is moving (the primary is lending it, the child is about to exist, or it is coming back): nothing for
    // this session reaches the daemon that is giving it up, or one that does not hold it yet.
    if (this.handovers.has(sessionId)) return { kind: "wait" };
    if (kind !== "runtime") return { kind: "primary" };
    const failure = this.failures.get(sessionId);
    if (failure !== undefined) return { kind: "fail", message: failure };
    if (!this.canHandOver(sessionId)) return { kind: "primary" };
    this.startHandover(sessionId);
    return { kind: "wait" };
  }

  private placeWithChild(sessionId: string, kind: CommandClass, state: ChildState): CommandPlacement {
    const exiting = state.phase === "stopping" || this.releasing.get(sessionId) === state.generation;
    if (exiting && kind !== "neverHeld") return { kind: "wait" };
    if (state.port === undefined) return { kind: "wait" };
    const hasSession = this.reported.get(sessionId) === state.generation || kind === "creation";
    if (!exiting && !hasSession) return { kind: "wait" };
    return { kind: "child", child: { sessionId, generation: state.generation, port: state.port } };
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
      this.failures.set(sessionId, gone ? SESSION_NOT_FOUND_MESSAGE : `The daemon for this session could not be started: ${message}`);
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
    if (this.reported.get(sessionId) === generation) this.reported.delete(sessionId);
    if (this.releasing.get(sessionId) === generation) this.releasing.delete(sessionId);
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
    this.options.pins?.pin(sessionId);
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
    this.failures.delete(sessionId);
    this.options.pins?.unpin(sessionId);
    this.changeListener?.();
  }

  noteReleaseAcknowledged(sessionId: string, generation: number): void {
    this.releasing.set(sessionId, generation);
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
    const state = this.supervisor.childState(sessionId);
    if (!state || state.phase === "stopping" || this.reported.get(sessionId) === state.generation) return;
    this.failures.set(sessionId, "The daemon for this session did not become ready in time.");
    this.options.log?.("child never reported its session", { sessionId, generation: state.generation });
    this.supervisor.stopChild(sessionId, state.generation, this.stopGraceMs);
  }

  /**
   * A daemon acknowledged the deletion of this session. A child that still runs is stopped (its files are gone, so it has
   * nothing left to do); its exit sends the lease back, which makes the primary forget the session it remembered while the
   * child ran. Nothing is held and no handover starts for a deleted session.
   */
  noteSessionDeleted(sessionId: string): void {
    const state = this.supervisor.childState(sessionId);
    if (state && state.phase !== "stopping") this.supervisor.stopChild(sessionId, state.generation, this.stopGraceMs);
    this.supervisor.forgetChildSession(sessionId);
    this.reported.delete(sessionId);
    this.releasing.delete(sessionId);
    this.failures.delete(sessionId);
  }
}
