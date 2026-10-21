import { buildChildEnvironment, type PickleDaemonLaunch } from "./environment.js";
import type { LogField } from "../local-log.js";
import { READY_FD, type DaemonProcess, type DaemonProcessLauncher, type ProcessExit } from "./process.js";
import type { RegistryEntry, RegistryState } from "./registry.js";
import type { HostErrorCode } from "./protocol.js";

export const DEFAULT_SPAWN_TIMEOUT_MS = 30_000;
export const DEFAULT_CHILD_KILL_GRACE_MS = 10_000;
export const DEFAULT_PRIMARY_KILL_GRACE_MS = 15_000;
/**
 * Host shutdown (SIGTERM, SIGINT, or the app pid going away). Swift gives a terminated Host 2 s
 * before SIGKILL and the Sparkle update must find no daemon left from the old bundle, so every
 * daemon is signalled at once and whatever is still alive after this is killed.
 */
export const DEFAULT_SHUTDOWN_KILL_GRACE_MS = 1_500;

/** Machine-readable details of a spawn failure, sent on the error event next to the message. */
export interface HostErrorDetails {
  /** The child exited before it was ready, with this exit code. */
  exitCode?: number;
  /** The Host gave up waiting for the child after this many seconds. */
  timeoutSeconds?: number;
}

export class HostError extends Error {
  constructor(readonly code: HostErrorCode, message: string, readonly details: HostErrorDetails = {}) {
    super(message);
    this.name = "HostError";
  }
}

export interface ChildExitEvent {
  sessionId: string;
  generation: number;
  exitCode?: number;
  signal?: string;
  /** True when the Host asked for this exit (release, shutdown, or a spawn it gave up on). */
  requested: boolean;
}

export interface SpawnPickleDaemonRequest {
  sessionId: string;
  cwd: string;
  launch: PickleDaemonLaunch;
}

/** A child the supervisor holds with a port: ready or adopted, including one that is stopping. */
export interface LiveChild {
  sessionId: string;
  generation: number;
  port: number;
}

export interface PickleDaemonList {
  primary?: { pid: number; port: number };
  children: Array<{ sessionId: string; generation: number; port: number; adopted: boolean }>;
}

export interface HostSupervisorOptions {
  launcher: DaemonProcessLauncher;
  /** The environment the Host was launched with: the primary's as is, every child's by derivation. */
  baseEnvironment: NodeJS.ProcessEnv;
  persist: (state: RegistryState) => void;
  /**
   * Prints the ready line for a primary that was adopted. A freshly started primary prints its own
   * (its stdout is the Host's), and no daemon's output passes through the Host.
   */
  announcePrimaryReady: (port: number) => void;
  log?: (event: string, fields?: Record<string, LogField>) => void;
  hostPid: number;
  parentPid?: number | undefined;
  initialGenerations?: Record<string, number>;
  spawnTimeoutMs?: number;
  childKillGraceMs?: number;
  primaryKillGraceMs?: number;
  shutdownKillGraceMs?: number;
  onChildExited: (event: ChildExitEvent) => void;
  /** The primary reported ready, or was adopted. Session connections open their upstream to it. */
  onPrimaryReady?: (port: number) => void;
  /** A child reported ready, or was adopted. Not called for a child whose spawn failed. */
  onChildReady?: (child: LiveChild & { adopted: boolean }) => void;
  /** The primary went away without the Host asking. Children are left running. */
  onPrimaryExited: (exit: ProcessExit) => void;
}

type Phase = "starting" | "ready" | "stopping";

interface ChildRecord {
  sessionId: string;
  cwd: string;
  generation: number;
  process: DaemonProcess;
  phase: Phase;
  /** Unset until the child reports ready. */
  port?: number;
  releaseRequested: boolean;
  failure?: HostError;
  pendingSpawn?: { resolve: (value: { generation: number; port: number }) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
  killTimer?: NodeJS.Timeout;
  exited: Promise<void>;
  markExited: () => void;
}

interface PrimaryRecord {
  process: DaemonProcess;
  /** The port it bound, known once it reports ready. */
  port?: number;
  ready: boolean;
  stopping: boolean;
  killTimer?: NodeJS.Timeout;
  exited: Promise<void>;
  markExited: () => void;
}

/**
 * Starts, tracks, and stops the daemons: the primary and one child per Pickle session. Knows
 * nothing about sockets or the Pi SDK; processes come from the injected launcher.
 */
export class HostSupervisor {
  private readonly children = new Map<string, ChildRecord>();
  private primary?: PrimaryRecord;
  private readonly generations: Record<string, number>;
  private shuttingDown = false;
  private shutdownPromise?: Promise<void>;
  private readonly spawnTimeoutMs: number;
  private readonly childKillGraceMs: number;
  private readonly primaryKillGraceMs: number;
  private readonly shutdownKillGraceMs: number;
  /** Daemons of an earlier Host that `terminateUnadopted` is still stopping. */
  private readonly unadopted = new Map<DaemonProcess, { exited: Promise<void>; killTimer: NodeJS.Timeout }>();

  constructor(private readonly options: HostSupervisorOptions) {
    this.generations = { ...options.initialGenerations };
    this.spawnTimeoutMs = options.spawnTimeoutMs ?? DEFAULT_SPAWN_TIMEOUT_MS;
    this.childKillGraceMs = options.childKillGraceMs ?? DEFAULT_CHILD_KILL_GRACE_MS;
    this.primaryKillGraceMs = options.primaryKillGraceMs ?? DEFAULT_PRIMARY_KILL_GRACE_MS;
    this.shutdownKillGraceMs = options.shutdownKillGraceMs ?? DEFAULT_SHUTDOWN_KILL_GRACE_MS;
  }

  // MARK: Primary

  /**
   * Spawns the primary with the Host's own environment (plus the ready fd), except that it binds a
   * free port: the port the app configured belongs to the Host, which is what clients connect to.
   * It is recorded at once, without a port until it reports ready, and prints its own ready line to
   * the Host's stdout.
   */
  startPrimary(): void {
    if (this.primary) return;
    const processHandle = this.options.launcher.spawn({ env: this.daemonEnvironment({ ...this.options.baseEnvironment, PICKY_AGENTD_PORT: "0" }) });
    const record = this.trackPrimary(processHandle);
    processHandle.onReady((port) => {
      record.port = port;
      record.ready = true;
      this.persist();
      this.options.log?.("primary ready", { pid: processHandle.pid, port });
      this.options.onPrimaryReady?.(port);
    });
    this.persist();
    this.options.log?.("primary started", { pid: processHandle.pid });
  }

  hasPrimary(): boolean {
    return this.primary !== undefined;
  }

  /** Takes over a primary found still running, and announces it the way a fresh one would. */
  adoptPrimary(entry: { pid: number; port: number }): void {
    const record = this.trackPrimary(this.options.launcher.attach(entry.pid));
    record.port = entry.port;
    record.ready = true;
    this.persist();
    this.options.log?.("primary adopted", { pid: entry.pid, port: entry.port });
    this.options.announcePrimaryReady(entry.port);
    this.options.onPrimaryReady?.(entry.port);
  }

  private trackPrimary(processHandle: DaemonProcess): PrimaryRecord {
    let markExited!: () => void;
    const exited = new Promise<void>((resolve) => { markExited = resolve; });
    const record: PrimaryRecord = { process: processHandle, ready: false, stopping: false, exited, markExited };
    this.primary = record;
    processHandle.onExit((exit) => {
      if (record.killTimer) clearTimeout(record.killTimer);
      if (this.primary === record) this.primary = undefined;
      this.persist();
      this.options.log?.("primary exited", { pid: processHandle.pid, exitCode: exit.code, signal: exit.signal, requested: record.stopping });
      record.markExited();
      if (!record.stopping && !this.shuttingDown) this.options.onPrimaryExited(exit);
    });
    return record;
  }

  // MARK: Children

  /** Takes over a child that was ready when the last Host died and still answers as itself. */
  adoptChild(entry: { sessionId: string; cwd: string; pid: number; port: number; generation: number }): void {
    if (this.children.has(entry.sessionId)) return;
    const record = this.makeChild(entry.sessionId, entry.cwd, entry.generation, this.options.launcher.attach(entry.pid));
    record.phase = "ready";
    record.port = entry.port;
    this.generations[entry.sessionId] = Math.max(this.generations[entry.sessionId] ?? 0, entry.generation);
    this.persist();
    this.options.log?.("child adopted", { sessionId: entry.sessionId, generation: entry.generation, pid: entry.pid, port: entry.port });
    this.options.onChildReady?.({ sessionId: entry.sessionId, generation: entry.generation, port: entry.port, adopted: true });
  }

  /**
   * Stops a daemon that was still starting when the last Host died, and waits for it to be gone.
   * It is never adopted: no client knows it, and a second daemon for its session must not appear
   * beside it. The caller has already checked that the pid really is one of our daemons.
   */
  async terminateUnadopted(entry: RegistryEntry): Promise<void> {
    const processHandle = this.options.launcher.attach(entry.pid);
    const exited = new Promise<void>((resolve) => processHandle.onExit(() => resolve()));
    processHandle.signal("SIGTERM");
    const grace = this.shuttingDown ? this.shutdownKillGraceMs : entry.role === "primary" ? this.primaryKillGraceMs : this.childKillGraceMs;
    const killTimer = setTimeout(() => processHandle.signal("SIGKILL"), grace);
    this.unadopted.set(processHandle, { exited, killTimer });
    this.options.log?.("unready daemon terminating", { role: entry.role, pid: entry.pid });
    await exited;
    clearTimeout(this.unadopted.get(processHandle)?.killTimer ?? killTimer);
    this.unadopted.delete(processHandle);
    this.options.log?.("unready daemon terminated", { role: entry.role, pid: entry.pid });
  }

  /** Resolves when the child reports ready. At most one live child per session id. */
  spawnPickleDaemon(request: SpawnPickleDaemonRequest): Promise<{ generation: number; port: number }> {
    if (this.shuttingDown) return Promise.reject(new HostError("hostShuttingDown", "The Host is shutting down."));
    if (this.children.has(request.sessionId)) {
      return Promise.reject(new HostError("pickleDaemonAlreadyRunning", `Child daemon for ${request.sessionId} is already running.`));
    }
    const generation = (this.generations[request.sessionId] ?? 0) + 1;
    this.generations[request.sessionId] = generation;
    const env = this.daemonEnvironment(buildChildEnvironment(this.options.baseEnvironment, request));
    const record = this.makeChild(request.sessionId, request.cwd, generation, this.options.launcher.spawn({ env }));
    this.persist();
    this.options.log?.("child spawned", { sessionId: request.sessionId, generation, pid: record.process.pid });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        record.failure = new HostError("pickleDaemonSpawnTimeout", `Child daemon for ${request.sessionId} was not ready within ${Math.round(this.spawnTimeoutMs / 1000)}s.`, { timeoutSeconds: this.spawnTimeoutMs / 1000 });
        this.requestStop(record);
      }, this.spawnTimeoutMs);
      record.pendingSpawn = { resolve, reject, timer };
      record.process.onReady((port) => {
        if (record.phase === "starting") this.markReady(record, port);
      });
    });
  }

  /**
   * Compare-and-kill. The generation check and the SIGTERM happen in one synchronous turn, so a
   * request for an old spawn can never signal the daemon that replaced it. The answer waits for the
   * process to be really gone: a terminating daemon is still writing its session file. A generation
   * that has already exited is answered at once.
   */
  async releasePickleDaemon(sessionId: string, generation: number): Promise<void> {
    const record = this.children.get(sessionId);
    // A generation that already exited, on its own (a self-release, a crash) or because a newer one
    // replaced it, is released: the app still asks for bookkeeping, and there is nothing left to wait for.
    if (generation >= 1 && generation <= (this.generations[sessionId] ?? 0) && (!record || record.generation > generation)) return;
    if (!record) throw new HostError("pickleDaemonNotRunning", `No child daemon is running for ${sessionId}.`);
    if (record.generation !== generation) {
      throw new HostError("pickleDaemonGenerationMismatch", `Child daemon for ${sessionId} is generation ${record.generation}, not ${generation}.`);
    }
    this.requestStop(record);
    await record.exited;
  }

  /** Resolves when this child generation's process is gone, and at once when it already is. */
  childExited(sessionId: string, generation: number): Promise<void> {
    const record = this.children.get(sessionId);
    return record?.generation === generation ? record.exited : Promise.resolve();
  }

  /**
   * SIGTERM now, SIGKILL after `killGraceMs`, for exactly this generation: a request for an older
   * spawn never signals the daemon that replaced it. A generation that is not running is left alone.
   */
  stopChild(sessionId: string, generation: number, killGraceMs: number): void {
    const record = this.children.get(sessionId);
    if (record?.generation === generation) this.requestStop(record, killGraceMs);
  }

  /** Answers once every child present at the call has exited. */
  async releaseAllPickleDaemons(): Promise<Array<{ sessionId: string; generation: number }>> {
    const records = [...this.children.values()];
    for (const record of records) this.requestStop(record);
    await Promise.all(records.map((record) => record.exited));
    return records.map((record) => ({ sessionId: record.sessionId, generation: record.generation }));
  }

  list(): PickleDaemonList {
    const primary = this.primary?.ready && this.primary.port !== undefined ? { pid: this.primary.process.pid, port: this.primary.port } : undefined;
    return {
      ...(primary ? { primary } : {}),
      children: [...this.children.values()]
        .filter((record) => record.port !== undefined && record.phase !== "stopping")
        .map((record) => ({ sessionId: record.sessionId, generation: record.generation, port: record.port as number, adopted: record.process.adopted })),
    };
  }

  // MARK: Session routing input (the Host's session endpoint reads these; docs/multi-platform-plan.md 6.3)

  /** The primary's port once it is ready or adopted. */
  primaryPort(): number | undefined {
    return this.primary?.ready ? this.primary.port : undefined;
  }

  /**
   * The child that owns this session: ready or adopted, and still held, including while it is
   * stopping, until it has really exited. A child that is still starting owns nothing.
   */
  childFor(sessionId: string): LiveChild | undefined {
    const record = this.children.get(sessionId);
    return record?.port !== undefined ? { sessionId, generation: record.generation, port: record.port } : undefined;
  }

  /** Every child `childFor` would answer for. */
  liveChildren(): LiveChild[] {
    return [...this.children.values()].flatMap((record) => (record.port !== undefined ? [{ sessionId: record.sessionId, generation: record.generation, port: record.port }] : []));
  }

  /** A child for this session exists but has not reported ready (or failed) yet. */
  isChildStarting(sessionId: string): boolean {
    return this.children.get(sessionId)?.phase === "starting";
  }

  /**
   * Signals every child and the primary at once and kills whatever is still alive after the
   * shutdown grace, then waits until all of them are gone and leaves the registry empty. Unlike an
   * explicit release it does not wait for the primary to see its children leave first: the app is
   * already going away, and the daemons would exit on their own when they see its pid vanish.
   */
  shutdown(): Promise<void> {
    this.shutdownPromise ??= this.runShutdown();
    return this.shutdownPromise;
  }

  private async runShutdown(): Promise<void> {
    this.shuttingDown = true;
    const pending: Promise<void>[] = [];
    for (const record of [...this.children.values()]) {
      this.requestStop(record, this.shutdownKillGraceMs);
      pending.push(record.exited);
    }
    const primary = this.primary;
    if (primary) {
      primary.stopping = true;
      primary.process.signal("SIGTERM");
      if (primary.killTimer) clearTimeout(primary.killTimer);
      primary.killTimer = setTimeout(() => primary.process.signal("SIGKILL"), this.shutdownKillGraceMs);
      pending.push(primary.exited);
    }
    // A daemon of an earlier Host that is still being stopped has its own, longer grace: the Host
    // must neither exit before it is gone nor leave it that long.
    for (const [processHandle, entry] of this.unadopted) {
      clearTimeout(entry.killTimer);
      entry.killTimer = setTimeout(() => processHandle.signal("SIGKILL"), this.shutdownKillGraceMs);
      pending.push(entry.exited);
    }
    await Promise.all(pending);
    this.persist();
  }

  // MARK: Internals

  /** Every daemon the Host spawns reports ready over the extra pipe, never through its stdout. */
  private daemonEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return { ...env, PICKY_AGENTD_READY_FD: String(READY_FD) };
  }

  private makeChild(sessionId: string, cwd: string, generation: number, processHandle: DaemonProcess): ChildRecord {
    let markExited!: () => void;
    const exited = new Promise<void>((resolve) => { markExited = resolve; });
    const record: ChildRecord = { sessionId, cwd, generation, process: processHandle, phase: "starting", releaseRequested: false, exited, markExited };
    this.children.set(sessionId, record);
    processHandle.onExit((exit) => this.handleChildExit(record, exit));
    return record;
  }

  private markReady(record: ChildRecord, port: number): void {
    record.phase = "ready";
    record.port = port;
    const pending = record.pendingSpawn;
    record.pendingSpawn = undefined;
    if (pending) clearTimeout(pending.timer);
    this.persist();
    this.options.log?.("child ready", { sessionId: record.sessionId, generation: record.generation, port });
    pending?.resolve({ generation: record.generation, port });
    this.options.onChildReady?.({ sessionId: record.sessionId, generation: record.generation, port, adopted: record.process.adopted });
  }

  /**
   * `graceMs` is how long the daemon has before SIGKILL. A child that is already stopping keeps its
   * SIGTERM, but a shorter grace (shutdown) replaces the longer one.
   */
  private requestStop(record: ChildRecord, graceMs: number = this.childKillGraceMs): void {
    record.releaseRequested = true;
    if (record.phase === "stopping") {
      if (graceMs < this.childKillGraceMs && record.killTimer) {
        clearTimeout(record.killTimer);
        record.killTimer = setTimeout(() => record.process.signal("SIGKILL"), graceMs);
      }
      return;
    }
    const wasStarting = record.phase === "starting";
    record.phase = "stopping";
    if (wasStarting) record.failure ??= new HostError("pickleDaemonSpawnFailed", `Child daemon for ${record.sessionId} was released before it was ready.`);
    record.process.signal("SIGTERM");
    record.killTimer = setTimeout(() => record.process.signal("SIGKILL"), graceMs);
  }

  private handleChildExit(record: ChildRecord, exit: ProcessExit): void {
    if (record.killTimer) clearTimeout(record.killTimer);
    if (this.children.get(record.sessionId) === record) this.children.delete(record.sessionId);
    this.persist();
    const pending = record.pendingSpawn;
    record.pendingSpawn = undefined;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(record.failure ?? new HostError("pickleDaemonSpawnFailed", `Child daemon for ${record.sessionId} exited before it was ready${exit.code === null ? "" : ` (code ${exit.code})`}.`, exit.code === null ? {} : { exitCode: exit.code }));
    }
    this.options.log?.("child exited", {
      sessionId: record.sessionId,
      generation: record.generation,
      exitCode: exit.code,
      signal: exit.signal,
      requested: record.releaseRequested,
    });
    this.options.onChildExited({
      sessionId: record.sessionId,
      generation: record.generation,
      ...(exit.code !== null ? { exitCode: exit.code } : {}),
      ...(exit.signal !== null ? { signal: exit.signal } : {}),
      requested: record.releaseRequested,
    });
    record.markExited();
  }

  private persist(): void {
    const state: RegistryState = {
      hostPid: this.options.hostPid,
      parentPid: this.options.parentPid,
      ...(this.primary ? { primary: { pid: this.primary.process.pid, ...(this.primary.port !== undefined ? { port: this.primary.port } : {}), ready: this.primary.ready } } : {}),
      // A child is recorded from the moment its process exists, and stays recorded while it is being
      // stopped, until it is really gone: if the Host dies meanwhile, the next one can still find it.
      children: [...this.children.values()].map((record) => ({
        sessionId: record.sessionId,
        cwd: record.cwd,
        pid: record.process.pid,
        generation: record.generation,
        ...(record.port !== undefined ? { port: record.port } : {}),
      })),
      generations: { ...this.generations },
    };
    try {
      this.options.persist(state);
    } catch (error) {
      this.options.log?.("registry write failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }
}
