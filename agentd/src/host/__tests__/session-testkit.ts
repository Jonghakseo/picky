/**
 * In-memory fakes for the Host's session endpoint: a topology the test edits, daemons that accept
 * upstream connections, and a client socket. Frames travel on the microtask queue, as they would
 * over a socket (never inside the call that sent them), and `quiesce` waits until nothing is in flight.
 */
import type { LifecycleSupervisor } from "../child-lifecycle.js";
import type { CommandPlacement, DaemonId, SessionTopology } from "../session-directory.js";
import type { ChildState, SpawnPickleDaemonRequest } from "../supervisor.js";
import type { RelayClient } from "../session-relay.js";
import type { UpstreamConnector, UpstreamSocketHandlers } from "../upstream-link.js";

type Json = Record<string, unknown>;

export class FakeTopology implements SessionTopology {
  private primary?: number;
  private readonly children = new Map<string, { generation: number; port: number; phase: "starting" | "ready" }>();

  /** False while a restarted Host has not yet started the lease returns (`restartReconciled`). */
  reconciled = true;

  restartReconciled(): boolean {
    return this.reconciled;
  }

  primaryPort(): number | undefined {
    return this.primary;
  }

  childFor(sessionId: string): { sessionId: string; generation: number; port: number } | undefined {
    const child = this.children.get(sessionId);
    return child?.phase === "ready" ? { sessionId, generation: child.generation, port: child.port } : undefined;
  }

  liveChildren(): Array<{ sessionId: string; generation: number; port: number }> {
    return [...this.children].flatMap(([sessionId, child]) => (child.phase === "ready" ? [{ sessionId, generation: child.generation, port: child.port }] : []));
  }

  isChildStarting(sessionId: string): boolean {
    return this.children.get(sessionId)?.phase === "starting";
  }

  /** A ready child serves its session at once; the report wait and the handover belong to `ChildLifecycle`. */
  placeCommand(request: { sessionId: string; type: string; fresh: boolean; command?: Record<string, unknown> }): CommandPlacement {
    const child = this.childFor(request.sessionId);
    if (child) return { kind: "child", child };
    return this.isChildStarting(request.sessionId) ? { kind: "wait" } : { kind: "primary" };
  }

  /** Every `commandHoldExpired` the relay reported. */
  readonly expiredHolds: string[] = [];
  /** Every `noteSessionDeleted`. */
  readonly deletedSessions: string[] = [];

  noteProjectionFrame(_daemon: DaemonId, _sessionId: string): void {}

  noteReleaseCommitSent(_sessionId: string, _generation: number): void {}

  noteReleaseCommitEnded(_sessionId: string, _generation: number): void {}

  commandHoldExpired(sessionId: string): void {
    this.expiredHolds.push(sessionId);
  }

  noteSessionDeleted(sessionId: string): void {
    this.deletedSessions.push(sessionId);
  }

  noteSessionHeld(): void {}

  /** Every `noteCreationFailed` the relay reported. */
  readonly failedCreations: string[] = [];

  noteCreationFailed(sessionId: string): void {
    this.failedCreations.push(sessionId);
  }

  /** Per child generation: resolves when the test says its process exited. */
  private readonly exits = new Map<string, { promise: Promise<void>; resolve: () => void }>();
  /** Every `stopChild` the relay asked for. */
  readonly stops: Array<{ sessionId: string; generation: number; killGraceMs: number }> = [];

  childExited(sessionId: string, generation: number): Promise<void> {
    return this.exit(sessionId, generation).promise;
  }

  stopChild(sessionId: string, generation: number, killGraceMs: number): void {
    this.stops.push({ sessionId, generation, killGraceMs });
  }

  /** The child's process is really gone (the supervisor's `exited`). */
  processExited(sessionId: string, generation: number): void {
    this.exit(sessionId, generation).resolve();
  }

  private exit(sessionId: string, generation: number): { promise: Promise<void>; resolve: () => void } {
    const key = `${sessionId}#${generation}`;
    let entry = this.exits.get(key);
    if (!entry) {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => { resolve = done; });
      entry = { promise, resolve };
      this.exits.set(key, entry);
    }
    return entry;
  }

  setPrimary(port: number | undefined): void {
    this.primary = port;
  }

  startChild(sessionId: string, generation: number, port: number): void {
    this.children.set(sessionId, { generation, port, phase: "starting" });
  }

  readyChild(sessionId: string, generation: number, port: number): void {
    this.children.set(sessionId, { generation, port, phase: "ready" });
  }

  /** The supervisor forgets the child: it has exited (or its spawn failed). */
  removeChild(sessionId: string): void {
    this.children.delete(sessionId);
  }
}

export class FakeConnection {
  /** Every frame the Host sent, as text. */
  readonly received: string[] = [];
  closed = false;
  /** The Host stopped reading: frames the daemon sends wait, as TCP flow control would hold them, until it reads again. */
  paused = false;
  private held: string[] = [];

  constructor(readonly daemon: FakeDaemon, private readonly handlers: UpstreamSocketHandlers, private readonly network: FakeNetwork) {}

  get frames(): Json[] {
    return this.received.map((text) => JSON.parse(text) as Json);
  }

  /** The daemon sends a frame to the Host. */
  emit(frame: Json | string): void {
    const text = typeof frame === "string" ? frame : JSON.stringify(frame);
    if (this.paused) {
      this.held.push(text);
      return;
    }
    this.network.later(() => {
      if (!this.closed) this.handlers.onMessage(text);
    });
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) return;
    const held = this.held;
    this.held = [];
    for (const text of held) this.emit(text);
  }

  /** The daemon's side closes the socket while the process lives. */
  drop(): void {
    if (this.closed) return;
    this.closed = true;
    this.network.later(() => this.handlers.onClose());
  }
}

export class FakeDaemon {
  readonly connections: FakeConnection[] = [];
  /** False: a connection attempt fails at once. */
  accepting = true;
  /** Runs for every frame the Host sends, after it is recorded. */
  onReceive?: (connection: FakeConnection, frame: Json, text: string) => void;
  /** Runs when a connection opens, right before its `hello`. */
  onConnect?: (connection: FakeConnection) => void;

  constructor(readonly port: number) {}

  get open(): FakeConnection[] {
    return this.connections.filter((connection) => !connection.closed);
  }

  /** The newest open connection. */
  get current(): FakeConnection {
    const connection = this.open.at(-1);
    if (!connection) throw new Error(`daemon ${this.port} has no open connection`);
    return connection;
  }
}

export class FakeNetwork {
  readonly daemons = new Map<number, FakeDaemon>();
  private inFlight = 0;
  private activity = 0;

  addDaemon(port: number): FakeDaemon {
    const daemon = new FakeDaemon(port);
    this.daemons.set(port, daemon);
    return daemon;
  }

  readonly connector: UpstreamConnector = ({ port }, handlers) => {
    const daemon = this.daemons.get(port);
    if (!daemon?.accepting) {
      this.later(() => handlers.onClose());
      return { send: () => {}, close: () => {} };
    }
    const connection = new FakeConnection(daemon, handlers, this);
    daemon.connections.push(connection);
    this.later(() => {
      daemon.onConnect?.(connection);
      connection.emit({ type: "hello", serverName: "picky-agentd", supportedProtocolVersions: ["x"] });
    });
    return {
      send: (text) => {
        this.later(() => {
          if (connection.closed) return;
          connection.received.push(text);
          daemon.onReceive?.(connection, JSON.parse(text) as Json, text);
        });
      },
      close: () => {
        connection.closed = true;
      },
      pause: () => connection.setPaused(true),
      resume: () => connection.setPaused(false),
    };
  };

  later(task: () => void): void {
    this.inFlight += 1;
    queueMicrotask(() => {
      this.inFlight -= 1;
      this.activity += 1;
      task();
    });
  }

  /** Real time passes (reconnect backoff runs); then every frame in flight is delivered. */
  async elapse(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await this.quiesce();
  }

  /** Waits until no frame is in flight. `timers` also lets zero-delay timers (reconnect backoff) fire. */
  async quiesce(options: { timers?: boolean } = {}): Promise<void> {
    let quiet = 0;
    let seen = -1;
    while (quiet < (options.timers ? 3 : 2)) {
      if (options.timers) await new Promise((resolve) => setTimeout(resolve, 2));
      else await Promise.resolve();
      if (this.inFlight === 0 && this.activity === seen) quiet += 1;
      else quiet = 0;
      seen = this.activity;
    }
  }
}

export class FakeClient implements RelayClient {
  readonly sent: string[] = [];
  closedWith?: { code: number; reason: string };
  buffered = 0;

  send(text: string): void {
    this.sent.push(text);
  }

  close(code: number, reason: string): void {
    this.closedWith ??= { code, reason };
  }

  bufferedAmount(): number {
    return this.buffered;
  }

  get frames(): Json[] {
    return this.sent.map((text) => JSON.parse(text) as Json);
  }

  framesOfType(type: string): Json[] {
    return this.frames.filter((frame) => frame.type === type);
  }
}

export function snapshotFrame(sessionId: string, fields: { epoch: string; revision: number; title?: string; requestId?: string }): Json {
  return {
    type: "sessionProjectionSnapshot",
    ...(fields.requestId ? { requestId: fields.requestId } : {}),
    sessionId,
    epoch: fields.epoch,
    revision: fields.revision,
    complete: true,
    omittedFields: [],
    projection: { id: sessionId, title: fields.title ?? sessionId, status: "running" },
  };
}

export function transactionFrame(sessionId: string, fields: { epoch: string; baseRevision: number; revision: number; title?: string }): Json {
  return {
    type: "sessionProjectionTransaction",
    sessionId,
    epoch: fields.epoch,
    baseRevision: fields.baseRevision,
    revision: fields.revision,
    mutations: [{ type: "metaPatch", patch: { title: fields.title ?? "updated" } }],
  };
}

export function completionFrame(bootstrapId: string, epoch: string, sessionIds: string[]): Json {
  return { type: "sessionProjectionBootstrapComplete", epoch, bootstrapId, sessionIds };
}

export function registrationCommand(id: string, profile: "core" | "desktop" = "core"): Json {
  return { id, protocolVersion: "x", type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile };
}

/**
 * A supervisor the tests drive: children are spawned and exit when the test says so. It records what the real one
 * records for a respawn (the folder of a child spawned in this app run) and
 * starts a child on `spawnPickleDaemon` through `onSpawn`, which makes the daemon and says when it is ready.
 */
export class FakeSupervisor implements LifecycleSupervisor {
  private primary?: number;
  private readonly children = new Map<string, { generation: number; port?: number; phase: ChildState["phase"] }>();
  private readonly generations = new Map<string, number>();
  private readonly spawned = new Map<string, { cwd: string }>();
  private readonly exits = new Map<string, { promise: Promise<void>; resolve: () => void }>();
  /** Every spawn the lifecycle asked for (not the ones the test made with `startReady`). */
  readonly spawnRequests: SpawnPickleDaemonRequest[] = [];
  readonly stops: Array<{ sessionId: string; generation: number; killGraceMs: number }> = [];
  readonly forgotten: string[] = [];
  /** Makes the daemon for a spawn the lifecycle asked for and returns its port; the child is ready after that. */
  onSpawn?: (request: SpawnPickleDaemonRequest, generation: number) => number | Promise<number>;
  /** Called when a child became ready or exited, as the real supervisor's callbacks are. */
  onChanged?: () => void;
  /** Called first when a child's process is gone (before `onChanged`), as the Host's `onChildExited` is. */
  onExited?: (sessionId: string, generation: number) => void;

  setPrimary(port: number | undefined): void {
    this.primary = port;
  }

  primaryPort(): number | undefined {
    return this.primary;
  }

  childFor(sessionId: string): { sessionId: string; generation: number; port: number } | undefined {
    const child = this.children.get(sessionId);
    return child?.port !== undefined ? { sessionId, generation: child.generation, port: child.port } : undefined;
  }

  liveChildren(): Array<{ sessionId: string; generation: number; port: number }> {
    return [...this.children.keys()].flatMap((sessionId) => this.childFor(sessionId) ?? []);
  }

  childState(sessionId: string): ChildState | undefined {
    const child = this.children.get(sessionId);
    return child ? { generation: child.generation, phase: child.phase, ...(child.port !== undefined ? { port: child.port } : {}) } : undefined;
  }

  recordedFolder(sessionId: string): string | undefined {
    return this.spawned.get(sessionId)?.cwd;
  }

  forgetChildSession(sessionId: string): void {
    this.forgotten.push(sessionId);
    this.spawned.delete(sessionId);
  }

  childExited(sessionId: string, generation: number): Promise<void> {
    return this.exit(sessionId, generation).promise;
  }

  stopChild(sessionId: string, generation: number, killGraceMs: number): void {
    this.stops.push({ sessionId, generation, killGraceMs });
    const child = this.children.get(sessionId);
    if (child?.generation === generation) child.phase = "stopping";
  }

  async spawnPickleDaemon(request: SpawnPickleDaemonRequest): Promise<{ generation: number; port: number }> {
    if (this.children.has(request.sessionId)) throw new Error(`Child daemon for ${request.sessionId} is already running.`);
    this.spawnRequests.push(request);
    const generation = this.nextGeneration(request.sessionId);
    this.children.set(request.sessionId, { generation, phase: "starting" });
    let port: number;
    try {
      port = await (this.onSpawn ?? (() => { throw new Error("no daemon to start"); }))(request, generation);
    } catch (error) {
      this.children.delete(request.sessionId);
      this.exit(request.sessionId, generation).resolve();
      this.onExited?.(request.sessionId, generation);
      this.onChanged?.();
      throw error;
    }
    this.markReady(request, generation, port);
    return { generation, port };
  }

  /** The app spawned a child that is ready at once (the Host's `spawnPickleDaemon` command): the session now qualifies for a respawn. */
  startReady(request: SpawnPickleDaemonRequest, port: number): number {
    const generation = this.nextGeneration(request.sessionId);
    this.children.set(request.sessionId, { generation, phase: "starting" });
    this.markReady(request, generation, port);
    return generation;
  }

  /** The child's process is gone, however it went: the record leaves and the exit promise settles. */
  exitChild(sessionId: string): void {
    const child = this.children.get(sessionId);
    if (!child) return;
    this.children.delete(sessionId);
    this.exit(sessionId, child.generation).resolve();
    this.onExited?.(sessionId, child.generation);
    this.onChanged?.();
  }

  private markReady(request: SpawnPickleDaemonRequest, generation: number, port: number): void {
    const child = this.children.get(request.sessionId);
    if (child?.generation !== generation) return;
    child.port = port;
    child.phase = "ready";
    this.spawned.set(request.sessionId, { cwd: request.cwd });
    this.onChanged?.();
  }

  private nextGeneration(sessionId: string): number {
    const generation = (this.generations.get(sessionId) ?? 0) + 1;
    this.generations.set(sessionId, generation);
    return generation;
  }

  private exit(sessionId: string, generation: number): { promise: Promise<void>; resolve: () => void } {
    const key = `${sessionId}#${generation}`;
    let entry = this.exits.get(key);
    if (!entry) {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => { resolve = done; });
      entry = { promise, resolve };
      this.exits.set(key, entry);
    }
    return entry;
  }
}
