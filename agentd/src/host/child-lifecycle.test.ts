/**
 * The Host moves a Pickle's write lease between the primary and its child (step 2c-2b-2): through the session endpoint, with
 * the real `ChildLifecycle` and `SessionDirectory`, fake daemons, a fake supervisor that records the spawns it is asked for,
 * and a fake primary lease that records the order of lend, spawn, exit, and return.
 */
import { homedir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeClient, FakeNetwork, FakeSupervisor, registrationCommand, snapshotFrame, completionFrame, type FakeConnection, type FakeDaemon } from "./__tests__/session-testkit.js";
import { SESSION_NOT_FOUND_MESSAGE, ChildLifecycle, type ChildLifecycleOptions } from "./child-lifecycle.js";
import { ScheduledMessageWake } from "./scheduled-message-wake.js";
import { DEFAULT_LEND_TIMEOUT_MS, type LeaseClient } from "./lease-client.js";
import { DEFAULT_SPAWN_TIMEOUT_MS } from "./supervisor.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";
import { DEFAULT_RELAY_TIMING, type RelayTiming } from "./session-relay.js";


interface ChildProcess {
  daemon: FakeDaemon;
  generation: number;
  /** Frames the Host sent it, in arrival order, across every connection. */
  arrivals: string[];
}

/** The primary's side of the lease, as the Host sees it. Every step goes into the world's event log. */
class FakeLease implements LeaseClient {
  readonly calls: Array<{ op: "lend" | "giveBack"; sessionId: string }> = [];
  /** While set, the answer to a lend does not come. */
  lendGate?: Promise<void>;
  giveBackGate?: Promise<void>;
  failLend?: Error;
  /** How many of the next `giveBack` calls fail. */
  failGiveBacks = 0;
  /** What the primary answers when asked which sessions it has lent. */
  lent: string[] = [];
  /** How many of the next `lentSessions` calls fail. */
  failLists = 0;
  listCalls = 0;

  constructor(private readonly log: (event: string) => void) {}

  async lend(sessionId: string): Promise<void> {
    this.calls.push({ op: "lend", sessionId });
    this.log(`lend:${sessionId}`);
    await this.lendGate;
    if (this.failLend) throw this.failLend;
    this.log(`lent:${sessionId}`);
  }

  async lentSessions(): Promise<string[]> {
    this.listCalls += 1;
    if (this.failLists > 0) {
      this.failLists -= 1;
      throw new Error("primary busy");
    }
    return [...this.lent];
  }

  async giveBack(sessionId: string): Promise<void> {
    this.calls.push({ op: "giveBack", sessionId });
    this.log(`giveBack:${sessionId}`);
    await this.giveBackGate;
    if (this.failGiveBacks > 0) {
      this.failGiveBacks -= 1;
      throw new Error("primary busy");
    }
    this.log(`returned:${sessionId}`);
  }
}

class World {
  readonly events: string[] = [];
  readonly supervisor = new FakeSupervisor();
  /** Sessions with a child home (`sessions/<id>/`) and, for those, the file the Host reads before it starts a child. */
  readonly homes = new Set<string>();
  readonly files = new Map<string, { cwd?: string }>();
  /** The stored files of sessions in either home, which a duplicate reads for the folder to start in. */
  readonly sources = new Map<string, { cwd?: string }>();
  readonly lease = new FakeLease((event) => this.events.push(event));
  readonly directory = new SessionDirectory("host-test");
  readonly lifecycle: ChildLifecycle;
  readonly network = new FakeNetwork();
  readonly primary: FakeDaemon;
  readonly endpoint: SessionEndpoint;
  readonly processes: ChildProcess[] = [];
  /** The commands the primary received. */
  readonly primaryArrivals: string[] = [];
  /** False: a child that starts does not report its session until `report` is called. */
  reportOnRegistration = true;
  /** What the next start does instead of starting a child. */
  failNextSpawn?: Error;
  private nextPort = 2000;

  /** The Host's clock for the barrier after a command was placed on a child. */
  clock = 0;
  /** Whether a reload is going to every daemon. */
  fanoutInFlight = false;

  constructor(timing: Partial<RelayTiming> = {}, returnRetryDelaysMs: readonly number[] = [1, 1, 1], lifecycleOptions: Partial<ChildLifecycleOptions> = {}) {
    this.lifecycle = new ChildLifecycle(this.supervisor, {
      now: () => this.clock,
      fanoutInFlight: () => this.fanoutInFlight,
      ...lifecycleOptions,
      lease: this.lease,
      isChildSession: (sessionId) => this.homes.has(sessionId),
      readSession: async (sessionId) => this.files.get(sessionId),
      readSourceSession: async (sessionId) => this.sources.get(sessionId),
      pins: this.directory,
      returnRetryDelaysMs,
      log: () => {},
    });
    this.primary = this.network.addDaemon(1000);
    this.primary.onReceive = (_connection, frame) => {
      if (typeof frame.id === "string" && frame.type !== "registerAppCapabilities") this.primaryArrivals.push(frame.id);
    };
    this.supervisor.setPrimary(1000);
    this.endpoint = new SessionEndpoint({
      topology: this.lifecycle,
      connector: this.network.connector,
      directory: this.directory,
      timing: { backoff: { initialMs: 1, maxMs: 4 }, ...timing },
    });
    this.supervisor.onExited = (sessionId, generation) => {
      this.events.push(`exit:${sessionId}`);
      this.lifecycle.noteChildExited({ sessionId, generation });
    };
    this.supervisor.onChanged = () => this.endpoint.topologyChanged();
    this.lifecycle.onChange(() => this.endpoint.topologyChanged());
    this.supervisor.onSpawn = async (request, generation) => {
      this.events.push(`spawn:${request.sessionId}`);
      // The child takes a moment, as a process does: the command that caused the start is held by then.
      await Promise.resolve();
      if (this.failNextSpawn) {
        const error = this.failNextSpawn;
        this.failNextSpawn = undefined;
        throw error;
      }
      return this.makeChild(request.sessionId, generation).daemon.port;
    };
  }

  /** A session with a child home and a file, whose child is not running: an earlier run's child Pickle, or one that was released. */
  seed(sessionId: string, cwd: string | undefined = "/work/project"): void {
    this.homes.add(sessionId);
    this.files.set(sessionId, cwd === undefined ? {} : { cwd });
  }

  /** The app's `spawnPickleDaemon`: a ready child, and the session has a home from then on. */
  appSpawns(sessionId: string, cwd = "/work/project"): ChildProcess {
    this.homes.add(sessionId);
    this.files.set(sessionId, { cwd });
    const daemon = this.nextDaemon();
    const generation = this.supervisor.startReady({ sessionId, cwd }, daemon.port);
    return this.attach(sessionId, generation, daemon);
  }

  /** The daemon process of a start the Host asked for. */
  makeChild(sessionId: string, generation: number): ChildProcess {
    return this.attach(sessionId, generation, this.nextDaemon());
  }

  private nextDaemon(): FakeDaemon {
    return this.network.addDaemon(this.nextPort++);
  }

  private attach(sessionId: string, generation: number, daemon: FakeDaemon): ChildProcess {
    const process: ChildProcess = { daemon, generation, arrivals: [] };
    daemon.onReceive = (connection, frame) => {
      if (frame.type === "registerAppCapabilities") {
        if (this.reportOnRegistration) this.report(process, sessionId, connection, String(frame.id));
        return;
      }
      if (typeof frame.id === "string") process.arrivals.push(frame.id);
    };
    this.processes.push(process);
    return process;
  }

  report(process: ChildProcess, sessionId: string, connection: FakeConnection = process.daemon.current, bootstrapId?: string): void {
    const epoch = `child-${process.generation}`;
    connection.emit(snapshotFrame(sessionId, { epoch, revision: 1 }));
    if (bootstrapId) connection.emit(completionFrame(bootstrapId, epoch, [sessionId]));
  }

  /** Adds a reaction to the frames a daemon receives, keeping what it already does (registering, recording arrivals). */
  tap(daemon: FakeDaemon, react: (connection: FakeConnection, frame: Record<string, unknown>) => void): void {
    const previous = daemon.onReceive;
    daemon.onReceive = (connection, frame, text) => {
      previous?.(connection, frame, text);
      react(connection, frame);
    };
  }

  /** The primary reports the session, as it does after taking the lease back. */
  primaryReports(sessionId: string, revision = 1): void {
    this.primary.current.emit(snapshotFrame(sessionId, { epoch: "primary-1", revision }));
  }

  connect(registered = true): { client: FakeClient; send: (frame: object) => void } {
    const client = new FakeClient();
    const connection = this.endpoint.connect(client);
    const send = (frame: object): void => connection.receive(JSON.stringify(frame));
    if (registered) send(registrationCommand(`registration-${this.processes.length}-${Math.random()}`));
    return { client, send };
  }

  quiesce(): Promise<void> {
    return this.network.quiesce({ timers: true });
  }

  latest(): ChildProcess {
    const process = this.processes.at(-1);
    if (!process) throw new Error("no child process");
    return process;
  }
}

function command(id: string, type: string, fields: object = {}): object {
  return { id, protocolVersion: "x", type, ...fields };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a runtime command for a child session whose child is not running", () => {
  it("lends the lease, then starts the child in the folder the session file names, then delivers the command to it", async () => {
    const world = new World();
    const { send } = world.connect();
    await world.quiesce();
    world.seed("c1", "/work/moved");
    send(command("wake", "followUp", { sessionId: "c1", text: "continue" }));
    await world.quiesce();

    expect(world.events).toEqual(["lend:c1", "lent:c1", "spawn:c1"]);
    expect(world.supervisor.spawnRequests).toEqual([{ sessionId: "c1", cwd: "/work/moved", resume: true }]);
    expect(world.latest().arrivals).toEqual(["wake"]);
    expect(world.primaryArrivals).toEqual([]);
  });

  // parity: P23-032
  it("starts the child for a warmSession hint, the inverse of a read mark, and delivers the hint to it", async () => {
    const world = new World();
    const { send } = world.connect();
    await world.quiesce();
    world.seed("c1", "/work/moved");
    send(command("warm", "warmSession", { sessionId: "c1" }));
    await world.quiesce();

    expect(world.events).toEqual(["lend:c1", "lent:c1", "spawn:c1"]);
    expect(world.supervisor.spawnRequests).toEqual([{ sessionId: "c1", cwd: "/work/moved", resume: true }]);
    expect(world.latest().arrivals).toEqual(["warm"]);
    expect(world.primaryArrivals).toEqual([]);
  });

  it("starts the child of a Pickle whose scheduled message fell due while it was stopped, and no second one while it runs", async () => {
    const world = new World();
    world.connect();
    await world.quiesce();
    world.seed("c1", "/work/moved");
    const due = new Map([["c1", [Date.now() - 60_000]]]);
    const wake = new ScheduledMessageWake({
      listChildSessions: async () => [...world.homes],
      readDueTimes: async (sessionId) => due.get(sessionId) ?? [],
      wake: (sessionId) => world.lifecycle.wakeForHost(sessionId),
    });
    await wake.start();
    await world.quiesce();
    expect(world.events).toEqual(["lend:c1", "lent:c1", "spawn:c1"]);
    expect(world.supervisor.spawnRequests).toEqual([{ sessionId: "c1", cwd: "/work/moved", resume: true }]);

    await wake.note("c1");
    await world.quiesce();
    expect(world.supervisor.spawnRequests).toHaveLength(1);
    wake.stop();
  });

  it("starts nothing until the primary has answered the lend", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    let release!: () => void;
    world.lease.lendGate = new Promise<void>((resolve) => { release = resolve; });
    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    expect(world.events).toEqual(["lend:c1"]);
    expect(world.supervisor.spawnRequests).toEqual([]);

    release();
    await world.quiesce();
    expect(world.events).toEqual(["lend:c1", "lent:c1", "spawn:c1"]);
    expect(world.latest().arrivals).toEqual(["wake"]);
  });

  it("starts one child for two clients sending at once and delivers both in the order they reached the Host", async () => {
    const world = new World();
    const app = world.connect();
    const phone = world.connect();
    world.seed("c1");
    await world.quiesce();

    // The phone's command reaches the Host first although the app's connection is older.
    phone.send(command("from-phone", "followUp", { sessionId: "c1", text: "one" }));
    app.send(command("from-app", "steer", { sessionId: "c1", text: "two" }));
    await world.quiesce();

    expect(world.events.filter((event) => event.startsWith("lend:") || event.startsWith("spawn:"))).toEqual(["lend:c1", "spawn:c1"]);
    expect(world.latest().arrivals).toEqual(["from-phone", "from-app"]);
    expect(world.primaryArrivals).toEqual([]);
  });

  it("leaves a session without a child home with the primary, which runs it itself", async () => {
    const world = new World();
    const { send } = world.connect();
    await world.quiesce();
    send(command("old", "followUp", { sessionId: "flat-pickle", text: "x" }));
    await world.quiesce();
    expect(world.lease.calls).toEqual([]);
    expect(world.supervisor.spawnRequests).toEqual([]);
    expect(world.primaryArrivals).toEqual(["old"]);
  });

  it("answers 'session not found' when the session file is gone, forgets the session, and lends nothing", async () => {
    const world = new World();
    const { client, send } = world.connect();
    world.homes.add("gone");
    await world.quiesce();
    send(command("wake", "followUp", { sessionId: "gone", text: "x" }));
    await world.quiesce();

    expect(client.framesOfType("error")).toMatchObject([{ commandId: "wake", message: SESSION_NOT_FOUND_MESSAGE }]);
    expect(world.supervisor.forgotten).toEqual(["gone"]);
    expect(world.lease.calls).toEqual([]);
    expect(world.supervisor.spawnRequests).toEqual([]);
  });

  it("gives the lease back and fails the command when the file disappears while the primary finishes its writes", async () => {
    const world = new World();
    const { client, send } = world.connect();
    world.seed("c1");
    let release!: () => void;
    world.lease.lendGate = new Promise<void>((resolve) => { release = resolve; });
    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    world.files.delete("c1");
    release();
    await world.quiesce();

    expect(client.framesOfType("error")).toMatchObject([{ commandId: "wake", message: SESSION_NOT_FOUND_MESSAGE }]);
    expect(world.events).toEqual(["lend:c1", "lent:c1", "giveBack:c1", "returned:c1"]);
    expect(world.supervisor.spawnRequests).toEqual([]);
  });

  it("gives the lease back when the child cannot be started, fails the command once, and does not start it in a loop", async () => {
    const world = new World();
    const { client, send } = world.connect();
    world.seed("c1");
    world.failNextSpawn = new Error("exited before it was ready (code 1)");
    send(command("a", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();

    expect(client.framesOfType("error")).toMatchObject([{ commandId: "a", code: "sessionOwnerUnavailable", message: expect.stringContaining("exited before it was ready") }]);
    expect(world.events).toEqual(["lend:c1", "lent:c1", "spawn:c1", "exit:c1", "giveBack:c1", "returned:c1"]);
    expect(world.supervisor.spawnRequests).toHaveLength(1);
    expect(world.primaryArrivals).toEqual([]);

    // The next command is a new attempt.
    send(command("b", "followUp", { sessionId: "c1", text: "y" }));
    await world.quiesce();
    expect(world.supervisor.spawnRequests).toHaveLength(2);
    expect(world.latest().arrivals).toEqual(["b"]);
  });

  it("fails the command and starts no child when the lend itself fails, and still gives the lease back", async () => {
    const world = new World();
    const { client, send } = world.connect();
    world.seed("c1");
    world.lease.failLend = new Error("lendSessionLease for c1 was not answered in time.");
    send(command("a", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();

    expect(client.framesOfType("error")).toMatchObject([{ commandId: "a", message: expect.stringContaining("not answered in time") }]);
    expect(world.supervisor.spawnRequests).toEqual([]);
    // A lend whose answer was lost may have happened: the primary is told to take the lease back.
    expect(world.lease.calls.map((call) => call.op)).toEqual(["lend", "giveBack"]);
  });

  it("holds a session's commands until its child has reported the session, and sends a creation command at once", async () => {
    const world = new World();
    world.reportOnRegistration = false;
    const { send } = world.connect();
    world.homes.add("n1");
    const child = world.appSpawns("n1");
    await world.quiesce();

    // The command that makes the session reaches a ready child before it has reported anything; a later one waits for the report.
    send(command("early", "followUp", { sessionId: "n1", text: "typed before the session exists" }));
    await world.quiesce();
    expect(child.arrivals).toEqual([]);

    world.report(child, "n1");
    await world.quiesce();
    expect(child.arrivals).toEqual(["early"]);
  });

  it("fails the held commands after the bound and stops a child that never reported, and a later command starts it again", async () => {
    vi.useFakeTimers();
    const world = new World({ childStartingHoldMs: 35_000 });
    world.reportOnRegistration = false;
    const { client, send } = world.connect();
    world.seed("c1");
    await vi.advanceTimersByTimeAsync(10);

    send(command("a", "followUp", { sessionId: "c1", text: "x" }));
    await vi.advanceTimersByTimeAsync(10_000);
    send(command("b", "steer", { sessionId: "c1", text: "y" }));
    await vi.advanceTimersByTimeAsync(24_000);
    expect(client.framesOfType("error")).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "a", code: "sessionOwnerUnavailable" }]);
    expect(world.supervisor.stops).toEqual([{ sessionId: "c1", generation: 1, killGraceMs: 10_000 }]);
    expect(world.latest().arrivals).toEqual([]);

    // The process goes, the lease goes back, and the command still held fails with it instead of starting a child in a loop.
    world.supervisor.exitChild("c1");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "a" }, { commandId: "b", code: "sessionOwnerUnavailable" }]);
    expect(world.supervisor.spawnRequests).toHaveLength(1);
    expect(world.events.at(-1)).toBe("returned:c1");
    // The next command is a new attempt.
    world.reportOnRegistration = true;
    send(command("c", "followUp", { sessionId: "c1", text: "z" }));
    await vi.advanceTimersByTimeAsync(100);
    expect(world.supervisor.spawnRequests).toHaveLength(2);
    expect(world.latest().arrivals).toEqual(["c"]);
  });
});

describe("a creation command", () => {
  const folderOf = (cwd: string) => ({ context: { id: "context-1", cwd } });

  it("makes the Host start the session's child in the command's folder, holds the command until it is ready, and delivers it there, never to the primary", async () => {
    const world = new World();
    const { send } = world.connect();
    await world.quiesce();

    send(command("create", "createEmptyPickleSession", { sessionId: "n1", ...folderOf("/work/new") }));
    await world.quiesce();

    expect(world.supervisor.spawnRequests).toEqual([{ sessionId: "n1", cwd: "/work/new" }]);
    expect(world.latest().arrivals).toEqual(["create"]);
    expect(world.primaryArrivals).toEqual([]);
    expect(world.lease.calls).toEqual([]);
  });

  it("starts a handoff's child in the folder the command names, before the context's, and the default folder when it names none", async () => {
    const world = new World();
    const { send } = world.connect();
    await world.quiesce();

    send(command("named", "createPickleFromHandoff", { sessionId: "h1", ...folderOf("/from/context"), cwd: "/from/handoff", title: "T", instructions: "I" }));
    send(command("bare", "createPickleFromHandoff", { sessionId: "h2", context: { id: "context-2" }, title: "T", instructions: "I" }));
    await world.quiesce();

    expect(world.supervisor.spawnRequests.map((request) => request.cwd)).toEqual(["/from/handoff", homedir()]);
  });

  it("refuses an id that is taken (a home, a running child, or a creation in progress) and starts nothing", async () => {
    const world = new World();
    world.reportOnRegistration = false;
    const { client, send } = world.connect();
    world.seed("home");
    world.appSpawns("running");
    await world.quiesce();

    send(command("a", "createEmptyPickleSession", { sessionId: "home", ...folderOf("/w") }));
    send(command("b", "createEmptyPickleSession", { sessionId: "running", ...folderOf("/w") }));
    send(command("c", "createEmptyPickleSession", { sessionId: "fresh", ...folderOf("/w") }));
    send(command("d", "createEmptyPickleSession", { sessionId: "fresh", ...folderOf("/w") }));
    await world.quiesce();

    expect(client.framesOfType("error")).toMatchObject([
      { commandId: "a", code: "sessionAlreadyExists" },
      { commandId: "b", code: "sessionAlreadyExists" },
      { commandId: "d", code: "sessionAlreadyExists" },
    ]);
    expect(world.supervisor.spawnRequests).toEqual([{ sessionId: "fresh", cwd: "/w" }]);
    expect(world.primaryArrivals).toEqual([]);
  });

  it("holds a follow-up and a rename that arrive meanwhile and delivers them behind the creation, once the child reported", async () => {
    const world = new World();
    const { send } = world.connect();
    await world.quiesce();

    send(command("create", "createEmptyPickleSession", { sessionId: "n1", ...folderOf("/w") }));
    send(command("early", "followUp", { sessionId: "n1", text: "x" }));
    send(command("name", "renameSession", { sessionId: "n1", title: "N" }));
    await world.quiesce();

    expect(world.latest().arrivals).toEqual(["create", "early", "name"]);
    expect(world.primaryArrivals).toEqual([]);
  });

  it("fails the command and starts no second child when the child cannot be started, and remembers nothing about the session", async () => {
    const world = new World();
    const { client, send } = world.connect();
    world.failNextSpawn = new Error("exited before it was ready");
    await world.quiesce();

    send(command("create", "createEmptyPickleSession", { sessionId: "n1", ...folderOf("/w") }));
    await world.quiesce();

    expect(client.framesOfType("error")).toMatchObject([{ commandId: "create", code: "sessionOwnerUnavailable", message: expect.stringContaining("could not be started") }]);
    expect(world.supervisor.spawnRequests).toHaveLength(1);
    expect(world.supervisor.forgotten).toEqual(["n1"]);
    expect(world.primaryArrivals).toEqual([]);
  });

  it("fails the commands held for a session whose child exits before it created it", async () => {
    const world = new World();
    world.reportOnRegistration = false;
    const { client, send } = world.connect();
    await world.quiesce();

    send(command("create", "createEmptyPickleSession", { sessionId: "n1", ...folderOf("/w") }));
    send(command("early", "followUp", { sessionId: "n1", text: "x" }));
    await world.quiesce();
    world.supervisor.exitChild("n1");
    await world.quiesce();

    expect(client.framesOfType("error")).toMatchObject([{ commandId: "early", message: expect.stringContaining("exited before it created the session") }]);
    expect(world.supervisor.spawnRequests).toHaveLength(1);
  });

  it("stops the child when it answers the creation with an error before it reported a session, and leaves it when it reported one that failed", async () => {
    const world = new World();
    world.reportOnRegistration = false;
    const { client, send } = world.connect();
    await world.quiesce();

    send(command("never", "createEmptyPickleSession", { sessionId: "n1", ...folderOf("/w") }));
    await world.quiesce();
    world.latest().daemon.current.emit({ type: "error", commandId: "never", code: "bad_message", message: "Failed to start runtime" });
    await world.quiesce();
    expect(world.supervisor.stops).toEqual([{ sessionId: "n1", generation: 1, killGraceMs: 10_000 }]);
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "never", message: "Failed to start runtime" }]);

    // A failed prewarm: the child made the session, reported it, and then answered the command with the error.
    send(command("failed", "createEmptyPickleSession", { sessionId: "n2", ...folderOf("/w") }));
    await world.quiesce();
    const second = world.latest();
    world.report(second, "n2");
    second.daemon.current.emit({ type: "error", commandId: "failed", code: "bad_message", message: "Failed to start runtime" });
    await world.quiesce();
    expect(world.supervisor.stops).toHaveLength(1);
  });

  it("starts a duplicate's child in the source's folder, read from its stored file, and fails when the source is gone", async () => {
    const world = new World();
    const { client, send } = world.connect();
    world.sources.set("src", { cwd: "/work/source" });
    await world.quiesce();

    send(command("dup", "duplicatePickleSession", { sessionId: "copy", sourceSessionId: "src" }));
    send(command("lost", "duplicatePickleSession", { sessionId: "copy-2", sourceSessionId: "gone" }));
    await world.quiesce();

    expect(world.supervisor.spawnRequests).toEqual([{ sessionId: "copy", cwd: "/work/source" }]);
    expect(world.latest().arrivals).toEqual(["dup"]);
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "lost", message: SESSION_NOT_FOUND_MESSAGE }]);
    expect(world.primaryArrivals).toEqual([]);
  });

  // parity: P21-115
  it("refuses a duplicate whose source's folder is gone instead of starting a child that would recreate it", async () => {
    const world = new World(undefined, undefined, { folderExists: (cwd) => cwd !== "/work/deleted" });
    const { client, send } = world.connect();
    world.sources.set("src", { cwd: "/work/deleted" });
    await world.quiesce();

    send(command("dup", "duplicatePickleSession", { sessionId: "copy", sourceSessionId: "src" }));
    await world.quiesce();

    expect(world.supervisor.spawnRequests).toEqual([]);
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "dup", code: "workingDirectoryMissing", message: "Working folder does not exist: /work/deleted" }]);
    expect(world.primaryArrivals).toEqual([]);
  });

  it("lets the Host create a session itself: it starts the child, refuses a taken id, and commands pass once it noted the session created", async () => {
    const world = new World();
    world.reportOnRegistration = false;
    const { send } = world.connect();
    await world.quiesce();

    const started = await world.lifecycle.createForHost("h1", "/work/host");
    expect(world.supervisor.spawnRequests).toEqual([{ sessionId: "h1", cwd: "/work/host" }]);
    await expect(world.lifecycle.createForHost("h1", "/work/host")).rejects.toThrow("already exists");

    // Nothing reported the session through a relay, so a command waits until the Host says the child created it.
    send(command("early", "followUp", { sessionId: "h1", text: "x" }));
    await world.quiesce();
    expect(world.latest().arrivals).toEqual([]);
    world.lifecycle.noteCreated("h1", started.generation);
    await world.quiesce();
    expect(world.latest().arrivals).toEqual(["early"]);
  });
});

describe("the lease goes back when a child's process is gone", () => {
  it("gives the lease back after the exit, for a crash as well as a release, and delivers what was held after that", async () => {
    const world = new World();
    const { send } = world.connect();
    const first = world.appSpawns("c1", "/work/c1");
    await world.quiesce();
    world.events.length = 0;
    world.supervisor.exitChild("c1");
    // A runtime command that arrives right after the crash must not go to the primary, and must wait for the return.
    send(command("after", "followUp", { sessionId: "c1", text: "after the crash" }));
    await world.quiesce();

    expect(world.events).toEqual(["exit:c1", "giveBack:c1", "returned:c1", "lend:c1", "lent:c1", "spawn:c1"]);
    expect(first.arrivals).toEqual([]);
    expect(world.latest().generation).toBe(2);
    expect(world.latest().arrivals).toEqual(["after"]);
    expect(world.primaryArrivals).toEqual([]);
  });

  it("holds a record command that arrives during the return, then sends it to the primary, which has the lease again", async () => {
    const world = new World();
    const { send } = world.connect();
    world.appSpawns("c1");
    await world.quiesce();
    let finish!: () => void;
    world.lease.giveBackGate = new Promise<void>((resolve) => { finish = resolve; });
    world.supervisor.exitChild("c1");
    send(command("rename", "renameSession", { sessionId: "c1", title: "x" }));
    send(command("read", "markSessionRead", { sessionId: "c1" }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual([]);

    finish();
    await world.quiesce();
    expect(world.primaryArrivals).toEqual(["rename", "read"]);
    expect(world.supervisor.spawnRequests).toEqual([]);
  });

  it("keeps retrying a return the primary cannot take, with a wait that stops growing, until it does", async () => {
    vi.useFakeTimers();
    const world = new World({}, [10, 20, 40]);
    world.appSpawns("c1");
    await vi.advanceTimersByTimeAsync(10);
    world.lease.failGiveBacks = 12;
    world.supervisor.exitChild("c1");

    // Ten attempts in, far past any fixed number of retries: still trying, at the cap (40 ms) rather than slower.
    await vi.advanceTimersByTimeAsync(10 + 20 + 40 * 9 + 5);
    const attempts = world.lease.calls.filter((call) => call.op === "giveBack").length;
    expect(attempts).toBeGreaterThanOrEqual(10);
    expect(world.events).not.toContain("returned:c1");

    await vi.advanceTimersByTimeAsync(40 * 5);
    expect(world.events.at(-1)).toBe("returned:c1");
    expect(world.lease.calls.filter((call) => call.op === "giveBack")).toHaveLength(13);
    // Done: nothing is tried again.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(world.lease.calls.filter((call) => call.op === "giveBack")).toHaveLength(13);
  });

  it("makes a command for the session wait for a return that is still being retried, then sends it to the primary", async () => {
    vi.useFakeTimers();
    const world = new World({}, [10]);
    const { client, send } = world.connect();
    world.appSpawns("c1");
    await vi.advanceTimersByTimeAsync(10);
    world.lease.failGiveBacks = 5;
    world.supervisor.exitChild("c1");
    await vi.advanceTimersByTimeAsync(5);

    send(command("mark", "markSessionRead", { sessionId: "c1" }));
    await vi.advanceTimersByTimeAsync(30);
    expect(world.primaryArrivals).toEqual([]);
    expect(client.framesOfType("error")).toEqual([]);

    await vi.advanceTimersByTimeAsync(100);
    expect(world.events.at(-1)).toBe("returned:c1");
    expect(world.primaryArrivals).toEqual(["mark"]);
  });

  it("stops retrying a return when the Host shuts down", async () => {
    vi.useFakeTimers();
    const world = new World({}, [10]);
    world.appSpawns("c1");
    await vi.advanceTimersByTimeAsync(10);
    world.lease.failGiveBacks = 1_000;
    world.supervisor.exitChild("c1");
    await vi.advanceTimersByTimeAsync(55);
    world.lifecycle.beginShutdown();
    await vi.advanceTimersByTimeAsync(20);
    const attempts = world.lease.calls.length;
    await vi.advanceTimersByTimeAsync(500);
    expect(world.lease.calls).toHaveLength(attempts);
  });

  it("returns the leases of the sessions a child ran for whose child is not alive after a Host restart, and leaves a live child's", async () => {
    const world = new World();
    world.appSpawns("alive");
    world.supervisor.exitChild("dead-never-started");
    world.events.length = 0;
    await world.lifecycle.reconcileAfterRestart(["alive", "dead"]);
    await world.quiesce();
    expect(world.events).toEqual(["giveBack:dead", "returned:dead"]);
  });

  it("also returns what the primary reports as lent when no child runs for it: a child that died before it was ready is not in the registry", async () => {
    const world = new World();
    world.appSpawns("alive");
    world.lease.lent = ["alive", "never-ready", "dead"];
    world.events.length = 0;
    await world.lifecycle.reconcileAfterRestart(["dead"]);
    await world.quiesce();
    // `dead` is in both lists and is returned once; the session a live child runs keeps its lease.
    expect(world.events).toEqual(["giveBack:dead", "returned:dead", "giveBack:never-ready", "returned:never-ready"]);
  });

  it("says the restart reconciliation is over only once the returns for what the primary reports have started", async () => {
    vi.useFakeTimers();
    const world = new World({}, [10]);
    // The Host started the primary itself: nothing to reconcile.
    expect(world.lifecycle.restartReconciled()).toBe(true);
    world.lease.lent = ["stuck"];
    world.lease.failLists = 2;
    let changes = 0;
    world.lifecycle.onChange(() => { changes += 1; });
    const done = world.lifecycle.reconcileAfterRestart([]);
    expect(world.lifecycle.restartReconciled()).toBe(false);
    await vi.advanceTimersByTimeAsync(15);
    expect(world.lease.listCalls).toBeGreaterThan(0);
    expect(world.lifecycle.restartReconciled()).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(world.events).toContain("giveBack:stuck");
    expect(world.lifecycle.restartReconciled()).toBe(true);
    // The endpoint is told, so a complete view can form without waiting for another bootstrap.
    expect(changes).toBeGreaterThan(0);
  });

  it("asks the primary for its lent sessions again until it answers, and a command waits for none of it", async () => {
    vi.useFakeTimers();
    const world = new World({}, [10]);
    world.lease.lent = ["stuck"];
    world.lease.failLists = 3;
    const done = world.lifecycle.reconcileAfterRestart([]);
    await vi.advanceTimersByTimeAsync(5);
    expect(world.lease.listCalls).toBe(1);
    expect(world.events).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(world.lease.listCalls).toBe(4);
    expect(world.events).toEqual(["giveBack:stuck", "returned:stuck"]);
  });

  it("answers a command for a session whose return is still pending from the start of a restart's reconciliation: it waits, it does not reach the primary", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    world.lease.giveBackGate = new Promise<void>(() => {});
    void world.lifecycle.reconcileAfterRestart(["c1"]);
    send(command("mark", "markSessionRead", { sessionId: "c1" }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual([]);
  });

  it("sends nothing to the primary once the Host is shutting down", async () => {
    const world = new World();
    world.appSpawns("c1");
    await world.quiesce();
    world.lifecycle.beginShutdown();
    world.supervisor.exitChild("c1");
    await world.quiesce();
    expect(world.lease.calls).toEqual([]);
  });

  it("lends before it starts the child the app asks for when the session already has a child home", async () => {
    const world = new World();
    world.seed("c1", "/work/c1");
    world.supervisor.onSpawn = (request, generation) => {
      world.events.push(`spawn:${request.sessionId}`);
      return world.makeChild(request.sessionId, generation).daemon.port;
    };
    await world.lifecycle.spawnForApp({ sessionId: "c1", cwd: "/work/c1" });
    expect(world.events).toEqual(["lend:c1", "lent:c1", "spawn:c1"]);

    // A brand-new session has no home: nothing to lend.
    world.events.length = 0;
    await world.lifecycle.spawnForApp({ sessionId: "fresh", cwd: "/work/fresh" });
    expect(world.events).toEqual(["spawn:fresh"]);
  });

  it("gives the lease back when the app's start of a child fails", async () => {
    const world = new World();
    world.seed("c1");
    world.failNextSpawn = new Error("exited before it was ready (code 1)");
    await expect(world.lifecycle.spawnForApp({ sessionId: "c1", cwd: "/work/c1" })).rejects.toThrow("exited before it was ready");
    await world.quiesce();
    expect(world.events).toEqual(["lend:c1", "lent:c1", "spawn:c1", "exit:c1", "giveBack:c1", "returned:c1"]);
  });
});

describe("the app starts a child while a handover is in flight", () => {
  it("waits for a return in flight, then lends and starts the child, so the return cannot write over the new child's file", async () => {
    const world = new World();
    world.seed("c1", "/work/c1");
    let finishReturn!: () => void;
    world.lease.giveBackGate = new Promise<void>((resolve) => { finishReturn = resolve; });
    void world.lifecycle.reconcileAfterRestart(["c1"]);
    await world.quiesce();

    const started = world.lifecycle.spawnForApp({ sessionId: "c1", cwd: "/work/c1" });
    await world.quiesce();
    // Nothing is lent and nothing starts while the primary is still reloading the session.
    expect(world.events).toEqual(["giveBack:c1"]);
    expect(world.supervisor.spawnRequests).toEqual([]);

    finishReturn();
    await started;
    expect(world.events).toEqual(["giveBack:c1", "returned:c1", "lend:c1", "lent:c1", "spawn:c1"]);
  });

  it("waits for a handover a runtime command started, and then refuses the second child like the supervisor does", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    let finishLend!: () => void;
    world.lease.lendGate = new Promise<void>((resolve) => { finishLend = resolve; });
    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();

    const request = world.lifecycle.spawnForApp({ sessionId: "c1", cwd: "/work/project" });
    const outcome = request.then(() => "started", (error: Error) => error.message);
    await world.quiesce();
    expect(world.supervisor.spawnRequests).toEqual([]);

    finishLend();
    expect(await outcome).toContain("already running");
    // One lend, one child: the command's.
    expect(world.lease.calls.filter((call) => call.op === "lend")).toHaveLength(1);
    expect(world.supervisor.spawnRequests).toHaveLength(1);
    expect(world.latest().arrivals).toEqual(["wake"]);
  });

  it("lends once for two app starts of the same session that arrive together", async () => {
    const world = new World();
    world.seed("c1");
    const outcomes = await Promise.allSettled([
      world.lifecycle.spawnForApp({ sessionId: "c1", cwd: "/work/project" }),
      world.lifecycle.spawnForApp({ sessionId: "c1", cwd: "/work/project" }),
    ]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "rejected"]);
    expect(world.lease.calls.filter((call) => call.op === "lend")).toHaveLength(1);
  });
});

describe("a command's hold covers the whole handover", () => {
  it("does not stop anything when it expires while the primary is still lending", async () => {
    vi.useFakeTimers();
    const world = new World({ childStartingHoldMs: 100 });
    const { client, send } = world.connect();
    world.seed("c1");
    await vi.advanceTimersByTimeAsync(10);
    let finishLend!: () => void;
    world.lease.lendGate = new Promise<void>((resolve) => { finishLend = resolve; });
    send(command("a", "followUp", { sessionId: "c1", text: "x" }));
    await vi.advanceTimersByTimeAsync(150);
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "a", code: "sessionOwnerUnavailable" }]);
    expect(world.supervisor.stops).toEqual([]);

    // The handover goes on and a later command finds the child.
    finishLend();
    await vi.advanceTimersByTimeAsync(10);
    expect(world.supervisor.spawnRequests).toHaveLength(1);
    send(command("b", "followUp", { sessionId: "c1", text: "y" }));
    await vi.advanceTimersByTimeAsync(10);
    expect(world.supervisor.stops).toEqual([]);
    expect(world.latest().arrivals).toEqual(["b"]);
  });

  it("does not stop the child while its own start is still within the supervisor's deadline", async () => {
    vi.useFakeTimers();
    const world = new World({ childStartingHoldMs: 100 });
    const { client, send } = world.connect();
    world.seed("c1");
    await vi.advanceTimersByTimeAsync(10);
    let finishStart!: () => void;
    const startGate = new Promise<void>((resolve) => { finishStart = resolve; });
    world.supervisor.onSpawn = async (request, generation) => {
      world.events.push(`spawn:${request.sessionId}`);
      await startGate;
      return world.makeChild(request.sessionId, generation).daemon.port;
    };
    send(command("a", "followUp", { sessionId: "c1", text: "x" }));
    await vi.advanceTimersByTimeAsync(150);
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "a" }]);
    expect(world.supervisor.stops).toEqual([]);

    finishStart();
    await vi.advanceTimersByTimeAsync(10);
    expect(world.supervisor.stops).toEqual([]);
    expect(world.supervisor.childState("c1")?.phase).toBe("ready");
  });

  it("still covers the moment the Host needs to connect to a child that took longer to start than a lost link is waited for", async () => {
    vi.useFakeTimers();
    const world = new World();
    const { client, send } = world.connect();
    await vi.advanceTimersByTimeAsync(10);
    world.supervisor.onSpawn = async (request, generation) => {
      await new Promise((resolve) => setTimeout(resolve, DEFAULT_RELAY_TIMING.linkDownHoldMs + 2_000));
      return world.makeChild(request.sessionId, generation).daemon.port;
    };
    send(command("create", "createEmptyPickleSession", { sessionId: "n1", context: { id: "context-1", cwd: "/work" } }));
    await vi.advanceTimersByTimeAsync(DEFAULT_RELAY_TIMING.linkDownHoldMs + 3_000);
    expect(client.framesOfType("error")).toEqual([]);
    expect(world.latest().arrivals).toEqual(["create"]);
  });

  it("is longer than a lend plus a child start and shorter than the 45 s the app waits for a follow-up", () => {
    expect(DEFAULT_RELAY_TIMING.childStartingHoldMs).toBeGreaterThan(DEFAULT_LEND_TIMEOUT_MS + DEFAULT_SPAWN_TIMEOUT_MS);
    // PickyComposerSender: 30 s rejection window plus 15 s delivery allowance.
    expect(DEFAULT_RELAY_TIMING.childStartingHoldMs).toBeLessThan(30_000 + 15_000);
  });
});

describe("every way a handover can fail ends with the lease back or the session forgotten", () => {
  it("returns the lease when the child does not become ready in time (the supervisor's deadline kills it)", async () => {
    const world = new World();
    const { client, send } = world.connect();
    world.seed("c1");
    // The supervisor's spawn deadline: the process is stopped, its start fails with the timeout, its exit is reported.
    world.failNextSpawn = new Error("Child daemon for c1 was not ready within 30s.");
    send(command("a", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "a", message: expect.stringContaining("not ready within 30s") }]);
    expect(world.events.at(-1)).toBe("returned:c1");
    expect(world.events.filter((event) => event.startsWith("giveBack"))).toHaveLength(1);
  });

  it("gives the lease back while a failed return is still being retried, without starting a second return", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    world.lease.failGiveBacks = 3;
    world.failNextSpawn = new Error("exited before it was ready (code 1)");
    send(command("a", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    // Three failures and the fourth attempt: the exit's return and the failure path's share one retry loop.
    expect(world.lease.calls.filter((call) => call.op === "giveBack")).toHaveLength(4);
    expect(world.events.at(-1)).toBe("returned:c1");
  });

  it("forgets a session deleted during the lend, gives the lease back, and the primary is told to clean up", async () => {
    const world = new World();
    const { client, send } = world.connect();
    world.seed("c1");
    let finishLend!: () => void;
    world.lease.lendGate = new Promise<void>((resolve) => { finishLend = resolve; });
    send(command("a", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    // Another process deletes the session's files while the primary finishes its writes.
    world.files.delete("c1");
    world.homes.delete("c1");
    finishLend();
    await world.quiesce();
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "a", message: SESSION_NOT_FOUND_MESSAGE }]);
    expect(world.supervisor.forgotten).toEqual(["c1"]);
    expect(world.events.at(-1)).toBe("returned:c1");
    expect(world.supervisor.spawnRequests).toEqual([]);
  });

  it("a deletion that arrives during the lend is held, then goes to the child, whose acknowledgement stops it and returns the lease", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    let finishLend!: () => void;
    world.lease.lendGate = new Promise<void>((resolve) => { finishLend = resolve; });
    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    send(command("delete", "deleteSession", { sessionId: "c1" }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual([]);

    world.supervisor.onSpawn = async (request, generation) => {
      world.events.push(`spawn:${request.sessionId}`);
      const child = world.makeChild(request.sessionId, generation);
      world.tap(child.daemon, (connection, frame) => {
        if (frame.type === "deleteSession") connection.emit({ type: "ack", commandId: frame.id });
      });
      return child.daemon.port;
    };
    finishLend();
    await world.quiesce();
    expect(world.latest().arrivals).toEqual(["wake", "delete"]);
    expect(world.supervisor.stops).toMatchObject([{ sessionId: "c1" }]);
    expect(world.supervisor.forgotten).toContain("c1");
    expect(world.primaryArrivals).toEqual([]);
  });
});

describe("a record command", () => {
  it.each(["markSessionRead", "renameSession", "setNotifyMainOnCompletion", "getAsyncControlContext", "awaitPickleSessionTerminal", "getSessionProjectionSnapshot", "abort", "answerExtensionUi"])("%s goes to the primary while it holds the lease and starts no child", async (type) => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    await world.quiesce();
    send(command("r1", type, { sessionId: "c1" }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual(["r1"]);
    expect(world.lease.calls).toEqual([]);
    expect(world.supervisor.spawnRequests).toEqual([]);
  });

  it("waits while the lease is being lent, and then goes to the child, not to the primary that gave the lease up", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    let release!: () => void;
    world.lease.lendGate = new Promise<void>((resolve) => { release = resolve; });
    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    send(command("rename", "renameSession", { sessionId: "c1", title: "x" }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual([]);

    release();
    await world.quiesce();
    expect(world.primaryArrivals).toEqual([]);
    expect(world.latest().arrivals).toEqual(["wake", "rename"]);
  });

  it("waits while the child starts, even for a command that arrives after the lend answered", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    let finishSpawn!: () => void;
    world.supervisor.onSpawn = (request, generation) => new Promise<number>((resolve) => {
      finishSpawn = () => resolve(world.makeChild(request.sessionId, generation).daemon.port);
    });
    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    expect(world.supervisor.childState("c1")?.phase).toBe("starting");
    send(command("rename", "renameSession", { sessionId: "c1", title: "A" }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual([]);

    finishSpawn();
    await world.quiesce();
    expect(world.latest().arrivals).toEqual(["wake", "rename"]);
    expect(world.primaryArrivals).toEqual([]);
  });

  it("never reaches a child that is exiting: it waits for the exit and the return, then goes to the primary", async () => {
    const world = new World();
    const { send } = world.connect();
    const first = world.appSpawns("c1");
    await world.quiesce();
    world.supervisor.stopChild("c1", 1, 10_000);
    send(command("read", "markSessionRead", { sessionId: "c1" }));
    await world.quiesce();
    expect(first.arrivals).toEqual([]);
    expect(world.primaryArrivals).toEqual([]);

    world.supervisor.exitChild("c1");
    await world.quiesce();
    expect(world.primaryArrivals).toEqual(["read"]);
    expect(world.supervisor.spawnRequests).toEqual([]);
  });

  it("restores through the runtime path: setSessionArchived with archived false starts a child, archived true does not", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    await world.quiesce();
    send(command("archive", "setSessionArchived", { sessionId: "c1", archived: true }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual(["archive"]);
    expect(world.supervisor.spawnRequests).toEqual([]);

    send(command("restore", "setSessionArchived", { sessionId: "c1", archived: false }));
    await world.quiesce();
    expect(world.supervisor.spawnRequests).toHaveLength(1);
    expect(world.latest().arrivals).toEqual(["restore"]);
  });

  it("answers the app's restore flow in order: the first context from the primary, the second from the new child", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    await world.quiesce();
    send(command("context-1", "getAsyncControlContext", { sessionId: "c1" }));
    await world.quiesce();
    send(command("restore", "setSessionArchived", { sessionId: "c1", archived: false }));
    send(command("context-2", "getAsyncControlContext", { sessionId: "c1" }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual(["context-1"]);
    expect(world.latest().arrivals).toEqual(["restore", "context-2"]);
  });

  it.each([
    ["asyncTaskDetail"], ["cancelAsyncTask"], ["prepareSessionArchive"], ["executeSessionArchive"], ["prepareRuntimeRelease"], ["cancelRuntimeRelease"],
  ])("asyncTaskCommand %s is bound to a live runtime: it goes to the lease holder and never starts a child", async (kind) => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    await world.quiesce();
    send(command("a1", "asyncTaskCommand", { command: { type: kind, sessionId: "c1" } }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual(["a1"]);
    expect(world.supervisor.spawnRequests).toEqual([]);
  });

  it("validateCliCaller is checked by the daemon that runs the caller: a running child gets it, the primary gets the rest, and none starts a child", async () => {
    const world = new World();
    const { send } = world.connect();
    const child = world.appSpawns("c1");
    world.seed("p1");
    await world.quiesce();
    const caller = (sessionId: string) => ({ callerContext: { bindingId: "b", sessionId, piSessionId: "pi", generation: 1 } });
    send(command("v-child", "validateCliCaller", caller("c1")));
    send(command("v-primary-pickle", "validateCliCaller", caller("p1")));
    send(command("v-main", "validateCliCaller", caller("picky")));
    await world.quiesce();
    expect(child.arrivals).toEqual(["v-child"]);
    expect(world.primaryArrivals).toEqual(["v-primary-pickle", "v-main"]);
    expect(world.supervisor.spawnRequests).toEqual([]);
    expect(world.lease.calls).toEqual([]);
  });

  it("holds validateCliCaller while the lease is being lent, then delivers it to the child that now runs the session", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    let release!: () => void;
    world.lease.lendGate = new Promise<void>((resolve) => { release = resolve; });
    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    send(command("v1", "validateCliCaller", { callerContext: { bindingId: "b", sessionId: "c1", piSessionId: "pi", generation: 1 } }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual([]);

    release();
    await world.quiesce();
    expect(world.primaryArrivals).toEqual([]);
    expect(world.latest().arrivals).toEqual(["wake", "v1"]);
  });

  it("setTerminalSessionTailEnabled starts a child to turn tailing on, not to turn it off", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    await world.quiesce();
    send(command("off", "setTerminalSessionTailEnabled", { sessionId: "c1", enabled: false }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual(["off"]);
    expect(world.supervisor.spawnRequests).toEqual([]);

    send(command("on", "setTerminalSessionTailEnabled", { sessionId: "c1", enabled: true }));
    await world.quiesce();
    expect(world.supervisor.spawnRequests).toHaveLength(1);
    expect(world.latest().arrivals).toEqual(["on"]);
  });

  it.each(["getToolHistoryDetail", "commitRuntimeRelease"])("%s is never held: it goes to the primary at once, even during a handover, and starts no child", async (type) => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    world.lease.lendGate = new Promise<void>(() => {});
    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    send(command("k1", type, { sessionId: "c1" }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual(["k1"]);
    expect(world.lease.calls).toEqual([{ op: "lend", sessionId: "c1" }]);
  });
});

describe("a session deleted for good", () => {
  it("is stopped when its child acknowledges the deletion, and the lease goes back so the primary forgets it", async () => {
    const world = new World();
    const { send } = world.connect();
    const child = world.appSpawns("c1");
    await world.quiesce();
    world.tap(child.daemon, (connection, frame) => {
      if (frame.type === "deleteSession") connection.emit({ type: "ack", commandId: frame.id });
    });
    world.events.length = 0;
    send(command("delete", "deleteSession", { sessionId: "c1" }));
    await world.quiesce();
    expect(world.supervisor.forgotten).toEqual(["c1"]);
    expect(world.supervisor.stops).toEqual([{ sessionId: "c1", generation: 1, killGraceMs: 10_000 }]);

    world.supervisor.exitChild("c1");
    await world.quiesce();
    expect(world.events).toEqual(["exit:c1", "giveBack:c1", "returned:c1"]);
    // No handover starts for it again: nothing is held and no child is started.
    send(command("after", "markSessionRead", { sessionId: "c1" }));
    await world.quiesce();
    expect(world.supervisor.spawnRequests).toEqual([]);
    expect(world.primaryArrivals).toEqual(["after"]);
  });

  it("is deleted by the primary when no child runs, and leaves no handover behind", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    world.tap(world.primary, (connection, frame) => {
      if (frame.type === "deleteSession") connection.emit({ type: "ack", commandId: frame.id });
    });
    send(command("delete", "deleteSession", { sessionId: "c1" }));
    await world.quiesce();
    expect(world.supervisor.forgotten).toEqual(["c1"]);
    expect(world.lease.calls).toEqual([]);
    expect(world.supervisor.spawnRequests).toEqual([]);
  });
});

describe("the card stays on screen while the lease moves", () => {
  it("pins the session while the lease is moving, so another client's bootstrap neither removes the card nor closes a client", async () => {
    const world = new World();
    const app = world.connect();
    world.seed("c1");
    // The app already shows the card: the primary reported it.
    await world.quiesce();
    world.primaryReports("c1");
    await world.quiesce();
    expect(world.directory.presentSessionIds()).toEqual(["c1"]);

    // The lend is under way: the primary still owns the session in the Host's table, and a bootstrap now omits it.
    world.lease.lendGate = new Promise<void>(() => {});
    app.send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    expect(world.directory.isPinned("c1")).toBe(true);

    const other = world.connect();
    await world.quiesce();
    const registration = world.primary.connections.at(-1)!.frames.find((frame) => frame.type === "registerAppCapabilities");
    world.primary.connections.at(-1)!.emit(snapshotFrame("filler", { epoch: "primary-1", revision: 1 }));
    world.primary.connections.at(-1)!.emit(completionFrame(String(registration?.id), "primary-1", ["filler"]));
    await world.quiesce();
    expect(world.directory.presentSessionIds()).toContain("c1");
    expect(app.client.closedWith).toBeUndefined();
    expect(other.client.closedWith).toBeUndefined();
  });

  it("lifts the pin when the child reports the session", async () => {
    const world = new World();
    const { send } = world.connect();
    world.seed("c1");
    world.reportOnRegistration = false;
    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    expect(world.directory.isPinned("c1")).toBe(true);
    world.report(world.latest(), "c1");
    await world.quiesce();
    expect(world.directory.isPinned("c1")).toBe(false);
  });

  it("keeps the pin through the return and lifts it at the primary's first frame, whether it came before or after the return finished", async () => {
    const world = new World();
    world.connect();
    world.appSpawns("a");
    world.appSpawns("b");
    await world.quiesce();
    let finish!: () => void;
    world.lease.giveBackGate = new Promise<void>((resolve) => { finish = resolve; });
    world.supervisor.exitChild("a");
    await world.quiesce();
    expect(world.directory.isPinned("a")).toBe(true);
    // The primary's snapshot arrives before its ack.
    world.primaryReports("a", 2);
    await world.quiesce();
    finish();
    await world.quiesce();
    expect(world.directory.isPinned("a")).toBe(false);

    world.lease.giveBackGate = undefined;
    world.supervisor.exitChild("b");
    await world.quiesce();
    expect(world.directory.isPinned("b")).toBe(true);
    world.primaryReports("b", 2);
    await world.quiesce();
    expect(world.directory.isPinned("b")).toBe(false);
  });

  it("lifts the pin after a safety bound when the primary reports nothing", async () => {
    vi.useFakeTimers();
    const world = new World();
    world.appSpawns("a");
    await vi.advanceTimersByTimeAsync(10);
    world.supervisor.exitChild("a");
    await vi.advanceTimersByTimeAsync(50);
    expect(world.directory.isPinned("a")).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(world.directory.isPinned("a")).toBe(false);
  });
});

describe("a wait for a session's final status across a handover", () => {
  /** What the client was told for the wait: acks and answers carrying its command id. */
  function told(client: FakeClient): Array<{ type: unknown; status?: unknown }> {
    return client.frames
      .filter((frame) => frame.commandId === "wait")
      .map((frame) => ({ type: frame.type, ...((frame.session as { status?: unknown } | undefined)?.status ? { status: (frame.session as { status: unknown }).status } : {}) }));
  }

  function answersWaits(world: World, daemon: FakeDaemon): void {
    world.tap(daemon, (connection, frame) => {
      if (frame.type === "awaitPickleSessionTerminal") connection.emit({ type: "ack", commandId: frame.id });
    });
  }

  it("is sent again to the child that takes the lease, and the client sees one ack", async () => {
    const world = new World();
    const { client, send } = world.connect();
    world.seed("c1");
    answersWaits(world, world.primary);
    send(command("wait", "awaitPickleSessionTerminal", { sessionId: "c1" }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual(["wait"]);

    // A follow-up starts the child; the wait goes to it once it has the session.
    const started = world.supervisor.onSpawn!;
    world.supervisor.onSpawn = async (request, generation) => {
      const port = await started(request, generation);
      answersWaits(world, world.processes.at(-1)!.daemon);
      return port;
    };
    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    // The wait reached the Host first, so it goes out first.
    expect(world.latest().arrivals).toEqual(["wait", "wake"]);
    expect(told(client)).toEqual([{ type: "ack" }]);

    // The child finishes the session: that answer reaches the client, and a later one from the old daemon does not.
    world.latest().daemon.current.emit({ type: "pickleSessionUpdated", commandId: "wait", session: { id: "c1", status: "completed" } });
    world.primary.current.emit({ type: "pickleSessionUpdated", commandId: "wait", session: { id: "c1", status: "failed" } });
    await world.quiesce();
    expect(told(client)).toEqual([{ type: "ack" }, { type: "pickleSessionUpdated", status: "completed" }]);
  });

  it("survives the child's crash: the primary holds the wait while the session is blocked, and answers once", async () => {
    const world = new World();
    const { client, send } = world.connect();
    const first = world.appSpawns("c1");
    answersWaits(world, first.daemon);
    await world.quiesce();
    send(command("wait", "awaitPickleSessionTerminal", { sessionId: "c1" }));
    await world.quiesce();
    expect(first.arrivals).toEqual(["wait"]);
    expect(told(client)).toEqual([{ type: "ack" }]);

    // The child crashes. The primary takes the lease back and gets the wait; a blocked session is not final, so it answers nothing yet.
    answersWaits(world, world.primary);
    world.supervisor.exitChild("c1");
    await world.quiesce();
    expect(world.primaryArrivals).toEqual(["wait"]);
    expect(told(client)).toEqual([{ type: "ack" }]);

    // The session finishes after a restore, in the primary or in a child: one answer reaches the client.
    world.primary.current.emit({ type: "pickleSessionUpdated", commandId: "wait", session: { id: "c1", status: "completed" } });
    world.primary.current.emit({ type: "pickleSessionUpdated", commandId: "wait", session: { id: "c1", status: "completed" } });
    await world.quiesce();
    expect(told(client)).toEqual([{ type: "ack" }, { type: "pickleSessionUpdated", status: "completed" }]);
  });

  it("forwards only the first answer when the daemon that was left behind answers too", async () => {
    const world = new World();
    const { client, send } = world.connect();
    const first = world.appSpawns("c1");
    answersWaits(world, first.daemon);
    await world.quiesce();
    send(command("wait", "awaitPickleSessionTerminal", { sessionId: "c1" }));
    await world.quiesce();
    const stale = first.daemon.current;
    world.tap(world.primary, (connection, frame) => {
      if (frame.type === "awaitPickleSessionTerminal") {
        connection.emit({ type: "ack", commandId: frame.id });
        connection.emit({ type: "pickleSessionUpdated", commandId: frame.id, session: { id: "c1", status: "failed" } });
      }
    });
    world.supervisor.exitChild("c1");
    await world.quiesce();
    stale.emit({ type: "pickleSessionUpdated", commandId: "wait", session: { id: "c1", status: "completed" } });
    await world.quiesce();
    expect(told(client)).toEqual([{ type: "ack" }, { type: "pickleSessionUpdated", status: "failed" }]);
  });

  it("ends with an error once the session is deleted, and is not sent again", async () => {
    const world = new World();
    const { client, send } = world.connect();
    const first = world.appSpawns("c1");
    world.tap(first.daemon, (connection, frame) => {
      if (frame.type === "awaitPickleSessionTerminal" || frame.type === "deleteSession") connection.emit({ type: "ack", commandId: frame.id });
    });
    await world.quiesce();
    send(command("wait", "awaitPickleSessionTerminal", { sessionId: "c1" }));
    send(command("delete", "deleteSession", { sessionId: "c1" }));
    await world.quiesce();
    expect(first.arrivals).toEqual(["wait", "delete"]);
    expect(client.frames.filter((frame) => frame.commandId === "wait").map((frame) => [frame.type, frame.code, frame.message])).toEqual([
      ["ack", undefined, undefined],
      ["error", "sessionDeleted", "Pickle c1 was deleted."],
    ]);
    world.supervisor.exitChild("c1");
    await world.quiesce();
    expect(world.primaryArrivals).toEqual([]);
  });

  it("ends with an error on another connection when one connection deletes the session", async () => {
    const world = new World();
    const waiting = world.connect();
    const deleting = world.connect();
    const first = world.appSpawns("c1");
    world.tap(first.daemon, (connection, frame) => {
      if (frame.type === "awaitPickleSessionTerminal" || frame.type === "deleteSession") connection.emit({ type: "ack", commandId: frame.id });
    });
    await world.quiesce();
    waiting.send(command("wait", "awaitPickleSessionTerminal", { sessionId: "c1" }));
    await world.quiesce();
    deleting.send(command("delete", "deleteSession", { sessionId: "c1" }));
    await world.quiesce();
    expect(waiting.client.frames.filter((frame) => frame.commandId === "wait").map((frame) => [frame.type, frame.code])).toEqual([["ack", undefined], ["error", "sessionDeleted"]]);
  });
});

describe("lease commands", () => {
  it.each(["lendSessionLease", "returnSessionLease", "listLentSessionLeases"])("rejects %s from a client and never reaches a daemon", async (type) => {
    const world = new World();
    const { client, send } = world.connect();
    world.seed("c1");
    await world.quiesce();
    send(command("sneaky", type, { sessionId: "c1" }));
    await world.quiesce();
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "sneaky", code: "hostOnlyCommand" }]);
    expect(world.primaryArrivals).toEqual([]);
  });
});

describe("an idle release the Host decides", () => {
  /** A ready child that has reported its session, and a client connected to it. */
  async function readyChild(options: Partial<ChildLifecycleOptions> = {}) {
    const world = new World({}, [1, 1, 1], options);
    const connection = world.connect();
    world.seed("c1");
    connection.send(command("wake", "followUp", { sessionId: "c1", text: "hello" }));
    await world.quiesce();
    const child = world.latest();
    world.clock += 60_000;
    const ask = (fields: Partial<{ sessionId: string; generation: number }> = {}) => world.lifecycle.decideIdleRelease({ sessionId: "c1", generation: child.generation, quietMs: 600_000, viewedOnly: false, ...fields });
    return { world, ...connection, child, ask };
  }

  it("approves the live ready child that has been left alone, and then holds every new command for the session", async () => {
    const { world, send, child, ask } = await readyChild();

    expect(ask()).toEqual({ approved: true });
    send(command("later", "followUp", { sessionId: "c1", text: "again" }));
    await world.quiesce();

    expect(child.arrivals).toEqual(["wake"]);
    expect(world.supervisor.spawnRequests).toHaveLength(1);
  });

  it("holds the command that arrives meanwhile, and starts the next generation for it once the child is gone", async () => {
    const { world, send, child, ask } = await readyChild();
    ask();
    send(command("later", "followUp", { sessionId: "c1", text: "again" }));
    await world.quiesce();

    world.supervisor.exitChild("c1");
    await world.quiesce();

    expect(world.supervisor.spawnRequests).toHaveLength(2);
    expect(world.latest().generation).toBe(child.generation + 1);
    expect(world.latest().arrivals).toEqual(["later"]);
    expect(world.events).toContain("returned:c1");
  });

  it.each([
    ["a generation that is not the live one", (child: { generation: number }) => ({ generation: child.generation + 1 })],
    ["a session that has no child", () => ({ sessionId: "other" })],
  ])("denies %s", async (_name, fields) => {
    const { child, ask } = await readyChild();
    expect(ask(fields(child))).toMatchObject({ approved: false });
  });

  it("denies a command placed on the child in the last 5 seconds, and approves once they have passed", async () => {
    const { world, send, ask } = await readyChild();
    send(command("recent", "followUp", { sessionId: "c1", text: "just now" }));
    await world.quiesce();

    world.clock += 4_999;
    expect(ask()).toEqual({ approved: false, reason: "a command was just placed on the child" });
    world.clock += 1;
    expect(ask()).toEqual({ approved: true });
  });

  it("denies while a release is already in progress, and while a reload goes to every daemon", async () => {
    const { world, ask } = await readyChild();
    world.fanoutInFlight = true;
    expect(ask()).toEqual({ approved: false, reason: "a reload is going to every daemon" });
    world.fanoutInFlight = false;
    expect(ask()).toEqual({ approved: true });
    expect(ask()).toEqual({ approved: false, reason: "a release is in progress" });
  });

  it("denies a child that is stopping, and one whose session is still being created", async () => {
    const stopping = await readyChild();
    stopping.world.supervisor.stopChild("c1", stopping.child.generation, 1);
    expect(stopping.ask()).toEqual({ approved: false, reason: "the child is stopping" });

    const creating = new World();
    creating.reportOnRegistration = false;
    const { send } = creating.connect();
    send(command("create", "createEmptyPickleSession", { sessionId: "new-1", context: {} }));
    await creating.quiesce();
    expect(creating.lifecycle.decideIdleRelease({ sessionId: "new-1", generation: creating.latest().generation, quietMs: 1, viewedOnly: false })).toEqual({ approved: false, reason: "the session is being created" });
  });

  it("denies everything once the Host is shutting down", async () => {
    const { world, ask } = await readyChild();
    world.lifecycle.beginShutdown();
    expect(ask()).toEqual({ approved: false, reason: "the Host is shutting down" });
  });

  it("ends the hold when the child refused before it fenced, and the held command goes to the same child", async () => {
    const { world, send, child, ask } = await readyChild();
    ask();
    send(command("held", "followUp", { sessionId: "c1", text: "while it might leave" }));
    await world.quiesce();
    expect(child.arrivals).toEqual(["wake"]);

    world.lifecycle.idleReleaseEnded("c1", child.generation);
    await world.quiesce();

    expect(child.arrivals).toEqual(["wake", "held"]);
    expect(world.supervisor.spawnRequests).toHaveLength(1);
  });

  it("keeps a command waiting for the next generation when the child may have fenced (an error after the fence, or no answer), and stops the child if it is still there after the grace", async () => {
    const { world, send, child, ask } = await readyChild({ idleReleaseExitGraceMs: 500 });
    vi.useFakeTimers();
    ask();
    send(command("held", "followUp", { sessionId: "c1", text: "while it is fenced" }));
    await vi.advanceTimersByTimeAsync(10);
    world.lifecycle.idleReleaseUnconfirmed("c1", child.generation);
    await vi.advanceTimersByTimeAsync(499);
    expect(child.arrivals).toEqual(["wake"]);
    expect(world.supervisor.stops).toEqual([]);

    await vi.advanceTimersByTimeAsync(2);
    expect(world.supervisor.stops).toMatchObject([{ sessionId: "c1", generation: child.generation }]);
    expect(child.arrivals).toEqual(["wake"]);

    world.supervisor.exitChild("c1");
    await vi.advanceTimersByTimeAsync(10);
    expect(world.supervisor.spawnRequests).toHaveLength(2);
    expect(world.latest().generation).toBe(child.generation + 1);
    expect(world.latest().arrivals).toEqual(["held"]);
  });

  it("keeps the hold of an archive release commit when an idle release ends after the relay marked the same generation", async () => {
    const { world, send, child, ask } = await readyChild();
    ask();
    world.lifecycle.noteReleaseCommitSent("c1", child.generation);
    send(command("held", "followUp", { sessionId: "c1", text: "while the archive commit runs" }));
    await world.quiesce();

    world.lifecycle.idleReleaseEnded("c1", child.generation);
    await world.quiesce();
    expect(child.arrivals).toEqual(["wake"]);

    world.lifecycle.noteReleaseCommitEnded("c1", child.generation);
    await world.quiesce();
    expect(child.arrivals).toEqual(["wake", "held"]);
  });

  it("keeps the hold of an idle release when an archive release commit that the relay marked ends first", async () => {
    const { world, send, child, ask } = await readyChild();
    ask();
    world.lifecycle.noteReleaseCommitSent("c1", child.generation);
    send(command("held", "followUp", { sessionId: "c1", text: "while the idle release is answered" }));
    await world.quiesce();

    world.lifecycle.noteReleaseCommitEnded("c1", child.generation);
    await world.quiesce();
    expect(child.arrivals).toEqual(["wake"]);

    world.lifecycle.idleReleaseEnded("c1", child.generation);
    await world.quiesce();
    expect(child.arrivals).toEqual(["wake", "held"]);
  });

  it("denies while the session's lease is still moving", async () => {
    const world = new World();
    world.seed("c1");
    const { send } = world.connect();
    send(command("wake", "followUp", { sessionId: "c1", text: "hello" }));
    await world.quiesce();
    let openGate!: () => void;
    world.lease.giveBackGate = new Promise<void>((resolve) => { openGate = resolve; });
    world.supervisor.exitChild("c1");
    await world.quiesce();
    const next = world.appSpawns("c1");
    world.clock += 60_000;

    expect(world.lifecycle.decideIdleRelease({ sessionId: "c1", generation: next.generation, quietMs: 600_000, viewedOnly: false })).toEqual({ approved: false, reason: "the lease is moving" });
    openGate();
    await world.quiesce();
  });

  it("stops a child that acked its release and is still there after the grace, and not one that exited by itself", async () => {
    const staying = await readyChild({ idleReleaseExitGraceMs: 500 });
    const leaving = await readyChild({ idleReleaseExitGraceMs: 500 });
    vi.useFakeTimers();
    staying.ask();
    staying.world.lifecycle.idleReleaseAcked("c1", staying.child.generation);
    await vi.advanceTimersByTimeAsync(499);
    expect(staying.world.supervisor.stops).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(staying.world.supervisor.stops).toMatchObject([{ sessionId: "c1", generation: staying.child.generation }]);

    leaving.ask();
    leaving.world.lifecycle.idleReleaseAcked("c1", leaving.child.generation);
    leaving.world.supervisor.exitChild("c1");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(leaving.world.supervisor.stops).toEqual([]);
  });

  it("keeps the hold through the grace when the child's link was lost, and ends it when the child is still alive after that", async () => {
    const { world, send, child, ask } = await readyChild({ idleReleaseExitGraceMs: 500 });
    vi.useFakeTimers();
    ask();
    send(command("held", "followUp", { sessionId: "c1", text: "x" }));
    await vi.advanceTimersByTimeAsync(10);
    world.lifecycle.idleReleaseLinkLost("c1", child.generation);
    await vi.advanceTimersByTimeAsync(400);
    expect(child.arrivals).toEqual(["wake"]);

    await vi.advanceTimersByTimeAsync(200);
    expect(child.arrivals).toEqual(["wake", "held"]);
  });
});
