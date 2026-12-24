import { homedir } from "node:os";
import path from "node:path";
import { buildChildEnvironment, buildPrimaryEnvironment, type PickleDaemonLaunch } from "./environment.js";
import type { PickleAgentSettingsSource } from "./primary-client-link.js";
import type { LogField } from "../local-log.js";
import { processTiming } from "../platform/process-timing.js";
import { READY_FD, type DaemonProcess, type DaemonProcessLauncher, type ProcessExit } from "./process.js";
import type { RegistryEntry, RegistryState } from "./registry.js";
import type { HostErrorCode } from "./protocol.js";
import { HOST_BUILD_ID_ENV, HOST_PID_ENV, type HostLifetime } from "./lifetime.js";

const TIMING = processTiming();
export const DEFAULT_SPAWN_TIMEOUT_MS = TIMING.spawnTimeoutMs;
export const DEFAULT_CHILD_KILL_GRACE_MS = TIMING.childKillGraceMs;
export const DEFAULT_PRIMARY_KILL_GRACE_MS = TIMING.primaryKillGraceMs;
/**
 * Host shutdown (SIGTERM, SIGINT, or the app pid going away). Swift gives a terminated Host 2 s
 * before SIGKILL and the Sparkle update must find no daemon left from the old bundle, so every
 * daemon is signalled at once and whatever is still alive after this is killed.
 */
export const DEFAULT_SHUTDOWN_KILL_GRACE_MS = TIMING.shutdownKillGraceMs;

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
  /**
   * The session already has a Pi session that this child resumes. Its model and thinking level come from there, so
   * the child gets neither from the core settings; only a new Pickle does. The wire command never says so: the Host
   * sets it for a session that has a child home.
   */
  resume?: boolean;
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

/** What the supervisor knows of the child it holds for a session. */
export interface ChildState {
  generation: number;
  phase: "starting" | "ready" | "stopping";
  /** Unset until the child reports ready. */
  port?: number;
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
  /**
   * `background`: the daemons get `PICKY_AGENTD_HOST_PID` instead of the app pid and outlive this Host (docs/host-background-mode.md).
   * Default `app`.
   */
  lifetime?: HostLifetime | undefined;
  /** This Host's build (`host/lifetime.ts`), recorded with every daemon it starts. */
  buildId?: string | undefined;
  /**
   * The id the app made once for this launch. It is recorded with `childSessions` so a restarted Host of the same run
   * can tell them from an earlier run's (a restarted Host returns the write leases of this run's children).
   */
  appRunId?: string | undefined;
  initialGenerations?: Record<string, number>;
  /**
   * What an earlier Host of this same app run recorded (`RegistryState.childSessions`). The caller passes it
   * only when the registry was written for this app run id.
   */
  initialChildSessions?: Record<string, { cwd: string }> | undefined;
  /** The Host's own session URL, told to a primary this Host starts (`HOST_URL_ENV`). Read at that moment: the Host listens before it starts the primary. */
  hostUrl?: (() => string | undefined) | undefined;
  /** The Pickle model and thinking level of the user's core settings, for a new Pickle's child. Without it the launch environment decides. */
  pickleAgentSettings?: PickleAgentSettingsSource | undefined;
  spawnTimeoutMs?: number;
  childKillGraceMs?: number;
  primaryKillGraceMs?: number;
  shutdownKillGraceMs?: number;
  /**
   * Extra environment for a child that resumes an existing session, read right before it is spawned: the cron session lease the Host
   * held while the Pickle slept (`cron-session-delegates.ts`). Never fails; nothing to add resolves to `{}`.
   */
  childStartEnvironment?: ((sessionId: string) => Promise<Record<string, string>>) | undefined;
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
  /** The build the daemon runs: this Host's for one it started, the recorded one for one it adopted. */
  buildId?: string | undefined;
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
  buildId?: string | undefined;
  /** The port it bound, known once it reports ready. */
  port?: number;
  ready: boolean;
  stopping: boolean;
  killTimer?: NodeJS.Timeout;
  exited: Promise<void>;
  markExited: () => void;
  /** Settles when the primary reports ready (its sessions are loaded by then) or exits, whichever comes first. */
  settled: Promise<void>;
  markSettled: () => void;
}

/**
 * Starts, tracks, and stops the daemons: the primary and one child per Pickle session. Knows
 * nothing about sockets or the Pi SDK; processes come from the injected launcher.
 */
export class HostSupervisor {
  private readonly children = new Map<string, ChildRecord>();
  private primary?: PrimaryRecord;
  private readonly generations: Record<string, number>;
  /** Sessions a child was spawned or adopted for in this app run, with the folder it started in. */
  private readonly childSessions = new Map<string, { cwd: string }>();
  private gateway: RegistryState["gateway"];
  /** Recorded daemons nothing is decided about yet; they stay in the registry whatever else is written. */
  private undecided: RegistryEntry[] = [];
  private shuttingDown = false;
  private shutdownPromise?: Promise<void>;
  /** When whatever is still alive is killed, once the Host stops. */
  private shutdownKillAt = 0;
  private readonly spawnTimeoutMs: number;
  private readonly childKillGraceMs: number;
  private readonly primaryKillGraceMs: number;
  private readonly shutdownKillGraceMs: number;
  /** Daemons of an earlier Host that `terminateUnadopted` is still stopping. */
  private readonly unadopted = new Map<DaemonProcess, { exited: Promise<void>; killTimer: NodeJS.Timeout }>();

  constructor(private readonly options: HostSupervisorOptions) {
    this.generations = { ...options.initialGenerations };
    for (const [sessionId, entry] of Object.entries(options.initialChildSessions ?? {})) this.childSessions.set(sessionId, { ...entry });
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
   *
   * It is told which children are alive (`LIVE_CHILD_SESSION_IDS_ENV`) and leaves their sessions alone. A child
   * spawned after this call is not in that list, so `spawnPickleDaemon` holds its requests until the primary
   * has loaded its sessions: no child starts between computing the list and the primary's load.
   */
  startPrimary(): void {
    if (this.primary) return;
    const processHandle = this.options.launcher.spawn({
      env: this.daemonEnvironment(buildPrimaryEnvironment(this.options.baseEnvironment, [...this.children.keys()], this.options.hostUrl?.())),
    });
    const record = this.trackPrimary(processHandle, this.options.buildId);
    processHandle.onReady((port) => {
      record.port = port;
      record.ready = true;
      record.markSettled();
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
  adoptPrimary(entry: { pid: number; port: number; buildId?: string | undefined; controlId?: string | undefined }): void {
    const record = this.trackPrimary(this.options.launcher.attach({ pid: entry.pid, role: "primary", controlId: entry.controlId }), entry.buildId);
    record.port = entry.port;
    record.ready = true;
    this.persist();
    this.options.log?.("primary adopted", { pid: entry.pid, port: entry.port });
    this.options.announcePrimaryReady(entry.port);
    this.options.onPrimaryReady?.(entry.port);
  }

  private trackPrimary(processHandle: DaemonProcess, buildId: string | undefined): PrimaryRecord {
    let markExited!: () => void;
    const exited = new Promise<void>((resolve) => { markExited = resolve; });
    let markSettled!: () => void;
    const settled = new Promise<void>((resolve) => { markSettled = resolve; });
    const record: PrimaryRecord = { process: processHandle, buildId, ready: false, stopping: false, exited, markExited, settled, markSettled };
    this.primary = record;
    processHandle.onExit((exit) => {
      record.markSettled();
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
  adoptChild(entry: { sessionId: string; cwd: string; pid: number; port: number; generation: number; buildId?: string | undefined; controlId?: string | undefined }): void {
    if (this.children.has(entry.sessionId)) return;
    const record = this.makeChild(entry.sessionId, entry.cwd, entry.generation, this.options.launcher.attach({ pid: entry.pid, role: "child", controlId: entry.controlId }), entry.buildId);
    record.phase = "ready";
    record.port = entry.port;
    this.generations[entry.sessionId] = Math.max(this.generations[entry.sessionId] ?? 0, entry.generation);
    this.childSessions.set(entry.sessionId, { cwd: entry.cwd });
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
    const processHandle = this.options.launcher.attach({ pid: entry.pid, role: entry.role, controlId: entry.controlId });
    const exited = new Promise<void>((resolve) => processHandle.onExit(() => resolve()));
    processHandle.signal("SIGTERM");
    // One that is handed over while the Host stops has what is left of the common grace.
    const grace = this.shuttingDown ? Math.max(this.shutdownKillAt - Date.now(), 0) : entry.role === "primary" ? this.primaryKillGraceMs : this.childKillGraceMs;
    const killTimer = setTimeout(() => processHandle.signal("SIGKILL"), grace);
    this.unadopted.set(processHandle, { exited, killTimer });
    this.options.log?.("unready daemon terminating", { role: entry.role, pid: entry.pid });
    await exited;
    clearTimeout(this.unadopted.get(processHandle)?.killTimer ?? killTimer);
    this.unadopted.delete(processHandle);
    this.options.log?.("unready daemon terminated", { role: entry.role, pid: entry.pid });
  }

  /**
   * Resolves when the child reports ready. At most one live child per session id. While a primary the Host started
   * has not reported ready it is still loading sessions without knowing this child, so the request is held and then
   * served, not failed. An adopted primary, or none, holds nothing.
   *
   * A request has one deadline, `spawnTimeoutMs` from its arrival, shared by the wait for that primary and the
   * child's own start. It therefore always ends before the app's spawn timeout (40 s,
   * `PickyHostClient.Configuration.spawnTimeout`), so a child is never started after the app has stopped waiting for
   * it, and a request made while the primary loads at launch (about 12 to 15 s) still leaves the child time to start.
   */
  spawnPickleDaemon(request: SpawnPickleDaemonRequest): Promise<{ generation: number; port: number }> {
    const deadline = Date.now() + this.spawnTimeoutMs;
    const primary = this.primary;
    // A new Pickle starts with the settings as they are now: a change made just before is in the primary, and the
    // broadcast that carries it to the Host may still be on its way (and right after launch the Host has not asked yet).
    const source = request.resume === true ? undefined : this.options.pickleAgentSettings;
    const start = async (): Promise<{ generation: number; port: number }> => {
      if (source) await source.refresh();
      const extra = request.resume === true && !this.shuttingDown ? await this.options.childStartEnvironment?.(request.sessionId) : undefined;
      return this.startChild(request, deadline, extra);
    };
    if (!this.shuttingDown && primary && !primary.ready) return this.holdForPrimaryLoad(primary, deadline).then(start);
    return start();
  }

  private async holdForPrimaryLoad(primary: PrimaryRecord, deadline: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<"expired">((resolve) => { timer = setTimeout(() => resolve("expired"), Math.max(0, deadline - Date.now())); });
    const outcome = await Promise.race([primary.settled.then(() => "settled" as const), expired]);
    clearTimeout(timer);
    if (outcome === "expired") {
      const seconds = this.spawnTimeoutMs / 1000;
      throw new HostError("pickleDaemonSpawnTimeout", `The primary daemon was not ready within ${Math.round(seconds)}s, so no child daemon was started.`, { timeoutSeconds: seconds });
    }
    if (!primary.ready && !this.shuttingDown) throw new HostError("pickleDaemonSpawnFailed", "The primary daemon exited before it was ready, so no child daemon was started.");
  }

  private startChild(request: SpawnPickleDaemonRequest, deadline: number, extraEnvironment: Record<string, string> = {}): Promise<{ generation: number; port: number }> {
    if (this.shuttingDown) return Promise.reject(new HostError("hostShuttingDown", "The Host is shutting down."));
    if (this.children.has(request.sessionId)) {
      return Promise.reject(new HostError("pickleDaemonAlreadyRunning", `Child daemon for ${request.sessionId} is already running.`));
    }
    const generation = (this.generations[request.sessionId] ?? 0) + 1;
    this.generations[request.sessionId] = generation;
    const env = this.daemonEnvironment({ ...buildChildEnvironment(this.options.baseEnvironment, { sessionId: request.sessionId, cwd: request.cwd, resume: request.resume === true, launch: this.launchValues(request.resume === true) }), ...extraEnvironment });
    const record = this.makeChild(request.sessionId, request.cwd, generation, this.options.launcher.spawn({ env }), this.options.buildId);
    this.persist();
    this.options.log?.("child spawned", { sessionId: request.sessionId, generation, pid: record.process.pid });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        record.failure = new HostError("pickleDaemonSpawnTimeout", `Child daemon for ${request.sessionId} was not ready within ${Math.round(this.spawnTimeoutMs / 1000)}s.`, { timeoutSeconds: this.spawnTimeoutMs / 1000 });
        this.requestStop(record);
      }, Math.max(0, deadline - Date.now()));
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

  /** Children spawned and not ready yet. */
  startingChildCount(): number {
    let starting = 0;
    for (const record of this.children.values()) if (record.phase === "starting") starting += 1;
    return starting;
  }

  /** Every child `childFor` would answer for. */
  liveChildren(): LiveChild[] {
    return [...this.children.values()].flatMap((record) => (record.port !== undefined ? [{ sessionId: record.sessionId, generation: record.generation, port: record.port }] : []));
  }

  /** The child held for this session in any phase (it stays held until its process has exited), if there is one. */
  childState(sessionId: string): ChildState | undefined {
    const record = this.children.get(sessionId);
    return record ? { generation: record.generation, phase: record.phase, ...(record.port !== undefined ? { port: record.port } : {}) } : undefined;
  }

  /**
   * What the Host starts a child with, decided here and never taken from a request. The Pi folder and binary come from
   * the environment the Host was launched with (design item 8). A child never purges archived Pickles on its own
   * authority, so that flag is not a launch value. A new Pickle takes its model and thinking level from the user's core
   * settings, the newest the primary reported, or from the launch environment while it has reported none; a child that
   * resumes a session takes them from the Pi session, so they are left out.
   */
  private launchValues(resume: boolean): PickleDaemonLaunch {
    const environment = this.options.baseEnvironment;
    const piBinaryPath = environment.PICKY_PI_BINARY_PATH?.trim();
    const launch: PickleDaemonLaunch = {
      piCodingAgentDir: environment.PI_CODING_AGENT_DIR?.trim() || path.join(homedir(), ".pi", "agent"),
      ...(piBinaryPath ? { piBinaryPath } : {}),
    };
    if (resume) return launch;
    const settings = this.options.pickleAgentSettings?.current();
    const model = settings ? settings.model : environment.PICKY_PICKLE_MODEL?.trim();
    const thinking = settings ? settings.thinkingLevel : environment.PICKY_PICKLE_THINKING_LEVEL?.trim();
    return {
      ...launch,
      ...(model ? { pickleModel: model } : {}),
      ...(thinking ? { pickleThinkingLevel: thinking } : {}),
      newPickleNotifyMainOnCompletion: settings?.notifyMainOnCompletion,
      newPickleNotifyMacOSOnCompletion: settings?.notifyMacOSOnCompletion,
    };
  }

  /** The folder the supervisor's own record has for a session a child ran for in this app run, if there is one. */
  recordedFolder(sessionId: string): string | undefined {
    return this.childSessions.get(sessionId)?.cwd;
  }

  /** The sessions a child ran for in this app run (spawned or adopted), by id. */
  childSessionIds(): string[] {
    return [...this.childSessions.keys()];
  }

  /** The session was deleted for good: no child is started for it again. */
  forgetChildSession(sessionId: string): void {
    if (this.childSessions.delete(sessionId)) this.persist();
  }

  /**
   * Signals every child and the primary at once and kills whatever is still alive after the
   * shutdown grace, then waits until all of them are gone and leaves the registry empty. Unlike an
   * explicit release it does not wait for the primary to see its children leave first: the app is
   * already going away, and the daemons would exit on their own when they see its pid vanish.
   *
   * `handedOver` settles once every other daemon this shutdown has to stop was given to `terminateUnadopted`. The daemons the
   * supervisor has do not wait for it.
   */
  shutdown(handedOver: Promise<void> = Promise.resolve()): Promise<void> {
    this.shutdownPromise ??= this.runShutdown(handedOver);
    return this.shutdownPromise;
  }

  private async runShutdown(handedOver: Promise<void>): Promise<void> {
    this.shuttingDown = true;
    this.shutdownKillAt = Date.now() + this.shutdownKillGraceMs;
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
    await Promise.all([...pending, handedOver]);
    await Promise.all([...this.unadopted.values()].map((entry) => entry.exited));
    // A clean shutdown ends the app run these records were valid for: nothing that survives it may qualify again.
    this.childSessions.clear();
    this.persist();
  }

  /**
   * What a starting Host has not decided about, replaced as it decides. Not written by itself: the file still holds these entries until
   * something else is written.
   */
  keepUndecided(entries: RegistryEntry[]): void {
    this.undecided = entries;
  }

  /** The remote gateway this Host runs, or none: written down so that whoever waits for a stopped Host's processes can find it. */
  recordGateway(gateway: RegistryState["gateway"]): void {
    if (this.gateway?.pid === gateway?.pid && this.gateway?.controlId === gateway?.controlId) return;
    this.gateway = gateway;
    this.persist();
  }

  // MARK: Internals

  /**
   * Every daemon the Host spawns reports ready over the extra pipe, never through its stdout. A background Host's daemons watch no app:
   * they get the Host's pid for their orphan rule instead.
   */
  private daemonEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const next: NodeJS.ProcessEnv = { ...env, PICKY_AGENTD_READY_FD: String(READY_FD) };
    if (this.options.lifetime === "background") {
      delete next.PICKY_AGENTD_PARENT_PID;
      next[HOST_PID_ENV] = String(this.options.hostPid);
      if (this.options.buildId !== undefined) next[HOST_BUILD_ID_ENV] = this.options.buildId;
    } else {
      delete next[HOST_PID_ENV];
      delete next[HOST_BUILD_ID_ENV];
    }
    return next;
  }

  private makeChild(sessionId: string, cwd: string, generation: number, processHandle: DaemonProcess, buildId: string | undefined): ChildRecord {
    let markExited!: () => void;
    const exited = new Promise<void>((resolve) => { markExited = resolve; });
    const record: ChildRecord = { sessionId, cwd, generation, buildId, process: processHandle, phase: "starting", releaseRequested: false, exited, markExited };
    this.children.set(sessionId, record);
    processHandle.onExit((exit) => this.handleChildExit(record, exit));
    return record;
  }

  private markReady(record: ChildRecord, port: number): void {
    record.phase = "ready";
    record.port = port;
    this.childSessions.set(record.sessionId, { cwd: record.cwd });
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
      ...(this.options.appRunId !== undefined ? { appRunId: this.options.appRunId } : {}),
      ...(this.options.lifetime !== undefined ? { hostLifetime: this.options.lifetime } : {}),
      ...(this.options.buildId !== undefined ? { hostBuildId: this.options.buildId } : {}),
      ...(this.primary ? { primary: { pid: this.primary.process.pid, ...(this.primary.port !== undefined ? { port: this.primary.port } : {}), ready: this.primary.ready, ...(this.primary.buildId !== undefined ? { buildId: this.primary.buildId } : {}), ...(this.primary.process.controlId !== undefined ? { controlId: this.primary.process.controlId } : {}) } } : {}),
      // A child is recorded from the moment its process exists, and stays recorded while it is being
      // stopped, until it is really gone: if the Host dies meanwhile, the next one can still find it.
      children: [...this.children.values()].map((record) => ({
        sessionId: record.sessionId,
        cwd: record.cwd,
        pid: record.process.pid,
        generation: record.generation,
        ...(record.port !== undefined ? { port: record.port } : {}),
        ...(record.buildId !== undefined ? { buildId: record.buildId } : {}),
        ...(record.process.controlId !== undefined ? { controlId: record.process.controlId } : {}),
      })),
      ...(this.undecided.length > 0 ? { undecided: this.undecided } : {}),
      ...(this.gateway ? { gateway: this.gateway } : {}),
      generations: { ...this.generations },
      childSessions: Object.fromEntries(this.childSessions),
    };
    try {
      this.options.persist(state);
    } catch (error) {
      this.options.log?.("registry write failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }
}
