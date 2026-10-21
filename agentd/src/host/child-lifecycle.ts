import type { LogField } from "../local-log.js";
import { childDaemonId, type CommandPlacement, type DaemonId, type SessionTopology } from "./session-directory.js";
import { DEFAULT_CHILD_KILL_GRACE_MS, type ChildState, type SpawnPickleDaemonRequest } from "./supervisor.js";

/**
 * Commands that never start a child for a session without one. Reading a tool's stored output works from the file,
 * deleting a session must not bring its runtime back first, and a release commit only means something to the child
 * that issued the approval (a new child would reject it and then have nobody left to release it). They go where
 * they go without a child: to the primary.
 */
export const COMMANDS_THAT_NEVER_SPAWN_A_CHILD: ReadonlySet<string> = new Set(["getToolHistoryDetail", "deleteSession", "commitRuntimeRelease"]);

/** Creation commands name a session the child makes itself, so they go to a ready child before it has reported anything. */
export const CREATION_COMMANDS: ReadonlySet<string> = new Set(["createEmptyPickleSession", "createPickleFromHandoff"]);

/** What the lifecycle needs from the supervisor. */
export interface LifecycleSupervisor {
  primaryPort(): number | undefined;
  childFor(sessionId: string): { sessionId: string; generation: number; port: number } | undefined;
  liveChildren(): Array<{ sessionId: string; generation: number; port: number }>;
  childExited(sessionId: string, generation: number): Promise<void>;
  stopChild(sessionId: string, generation: number, killGraceMs: number): void;
  childState(sessionId: string): ChildState | undefined;
  respawnRequest(sessionId: string): SpawnPickleDaemonRequest | undefined;
  spawnPickleDaemon(request: SpawnPickleDaemonRequest): Promise<{ generation: number; port: number }>;
  forgetChildSession(sessionId: string): void;
}

export interface ChildLifecycleOptions {
  log?: (event: string, fields?: Record<string, LogField>) => void;
  /** SIGKILL delay for a child stopped because it never reported its session. */
  stopGraceMs?: number;
  /**
   * The folder the session is in now, read when a child is about to be started again. `recoverWorkingDirectory` moves
   * a Pickle by patching its cwd in the owner, so the folder the first child started in can be gone by then. Resolves
   * to nothing (or fails) when the session file has no folder, and the folder of the spawn record is used.
   */
  sessionCwd?: (sessionId: string) => Promise<string | undefined>;
}

/**
 * The Host's one state machine per Pickle session: no child, starting, running, releasing (docs/multi-platform-plan.md
 * 6.5, step 2c-2a). Every client connection asks it where a command goes, so a command from the app and one from a
 * phone for the same retired session cause one spawn and are released in the order they reached the Host.
 *
 * It decides on the same rule the app used to apply itself: a session whose child was spawned or adopted in this app
 * run gets a child again before any command except the ones in `COMMANDS_THAT_NEVER_SPAWN_A_CHILD`. A session from an
 * earlier app run keeps going to the primary. A command for a session with a child waits until that child has sent its
 * first projection frame for it (the creation commands do not wait), and a command that arrives while the child is
 * exiting waits for the exit and goes to the child that replaces it, never to the primary.
 *
 * It wraps the supervisor, which stays the only source of process facts: the child record lives there until the
 * process has exited, so "no record" means the earlier child is really gone and a spawn cannot overlap it.
 */
export class ChildLifecycle implements SessionTopology {
  /** The generation of each session's child that has reported the session. */
  private readonly reported = new Map<string, number>();
  /** The generation of each session's child that acknowledged its release and is exiting by itself. */
  private readonly releasing = new Map<string, number>();
  private readonly respawns = new Set<string>();
  /** A respawn or a report that failed. Cleared by the next command that arrives, so a failure is not retried in a loop. */
  private readonly failures = new Map<string, string>();
  private changeListener?: () => void;
  private readonly stopGraceMs: number;

  constructor(private readonly supervisor: LifecycleSupervisor, private readonly options: ChildLifecycleOptions = {}) {
    this.stopGraceMs = options.stopGraceMs ?? DEFAULT_CHILD_KILL_GRACE_MS;
  }

  /** Called when something a held command waits for may have happened (a child reported its session or failed to start). */
  onChange(listener: () => void): void {
    this.changeListener = listener;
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

  placeCommand(request: { sessionId: string; type: string; fresh: boolean }): CommandPlacement {
    const { sessionId, type } = request;
    if (request.fresh) this.failures.delete(sessionId);
    const state = this.supervisor.childState(sessionId);
    if (state) return this.placeWithChild(sessionId, type, state);
    // First, because these never wait for a respawn that is under way or fail with its error: a release commit would
    // otherwise be held for, and delivered to, a child that did not issue the approval.
    if (COMMANDS_THAT_NEVER_SPAWN_A_CHILD.has(type)) return { kind: "primary" };
    // The earlier child's process is gone (its record stays until it has exited), so a new one cannot overlap it.
    if (this.respawns.has(sessionId)) return { kind: "wait" };
    const failure = this.failures.get(sessionId);
    if (failure !== undefined) return { kind: "fail", message: failure };
    const target = this.supervisor.respawnRequest(sessionId);
    if (!target) return { kind: "primary" };
    this.startRespawn(target);
    return { kind: "wait" };
  }

  private placeWithChild(sessionId: string, type: string, state: ChildState): CommandPlacement {
    const exiting = state.phase === "stopping" || this.releasing.get(sessionId) === state.generation;
    if (exiting && !COMMANDS_THAT_NEVER_SPAWN_A_CHILD.has(type)) return { kind: "wait" };
    if (state.port === undefined) return { kind: "wait" };
    const hasSession = this.reported.get(sessionId) === state.generation || CREATION_COMMANDS.has(type);
    if (!exiting && !hasSession) return { kind: "wait" };
    return { kind: "child", child: { sessionId, generation: state.generation, port: state.port } };
  }

  private startRespawn(target: SpawnPickleDaemonRequest): void {
    const { sessionId } = target;
    this.respawns.add(sessionId);
    void this.currentFolder(target).then((request) => {
      this.options.log?.("child respawn", { sessionId, cwd: request.cwd });
      return this.supervisor.spawnPickleDaemon(request);
    }).then(
      () => undefined,
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.failures.set(sessionId, `The daemon for this session could not be started: ${message}`);
        this.options.log?.("child respawn failed", { sessionId, error: message });
      },
    ).finally(() => {
      this.respawns.delete(sessionId);
      this.changeListener?.();
    });
  }

  /** The request with the session's current folder, when its file names one. */
  private async currentFolder(target: SpawnPickleDaemonRequest): Promise<SpawnPickleDaemonRequest> {
    try {
      const cwd = await this.options.sessionCwd?.(target.sessionId);
      return cwd ? { ...target, cwd } : target;
    } catch {
      return target;
    }
  }

  // MARK: Facts from the relays

  noteProjectionFrame(daemon: DaemonId, sessionId: string): void {
    const state = this.supervisor.childState(sessionId);
    if (!state || daemon !== childDaemonId(sessionId, state.generation)) return;
    if (this.reported.get(sessionId) === state.generation) return;
    this.reported.set(sessionId, state.generation);
    this.failures.delete(sessionId);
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
    const state = this.supervisor.childState(sessionId);
    if (!state || state.phase === "stopping" || this.reported.get(sessionId) === state.generation) return;
    this.failures.set(sessionId, "The daemon for this session did not become ready in time.");
    this.options.log?.("child never reported its session", { sessionId, generation: state.generation });
    this.supervisor.stopChild(sessionId, state.generation, this.stopGraceMs);
  }

  noteSessionDeleted(sessionId: string): void {
    this.supervisor.forgetChildSession(sessionId);
    this.reported.delete(sessionId);
    this.releasing.delete(sessionId);
    this.failures.delete(sessionId);
  }

  hasChildRuntime(sessionId: string): boolean {
    return this.supervisor.childState(sessionId) !== undefined || this.respawns.has(sessionId);
  }
}
