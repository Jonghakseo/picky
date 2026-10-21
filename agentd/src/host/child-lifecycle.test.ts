/**
 * The Host decides when a Pickle's child is started again (step 2c-2a): through the session endpoint, with the real
 * `ChildLifecycle`, fake daemons, and a fake supervisor that records the spawns it is asked for.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeClient, FakeNetwork, FakeSupervisor, registrationCommand, snapshotFrame, completionFrame, type FakeConnection, type FakeDaemon } from "./__tests__/session-testkit.js";
import { COMMANDS_THAT_NEVER_SPAWN_A_CHILD, CREATION_COMMANDS, ChildLifecycle } from "./child-lifecycle.js";
import { SESSION_COMMAND_ROUTES } from "./command-routing.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";
import type { RelayTiming } from "./session-relay.js";

const LAUNCH = { piCodingAgentDir: "/tmp/pi-agent", archivedPickleAutoDelete: true, pickleModel: "model-a" };

interface ChildProcess {
  daemon: FakeDaemon;
  generation: number;
  /** Frames the Host sent it, in arrival order, across every connection. */
  arrivals: string[];
}

class World {
  readonly supervisor = new FakeSupervisor();
  /** The folder each session's own file names now (what the Host reads before a respawn). A session without an entry has none. */
  readonly storedCwd = new Map<string, string>();
  /** While set, the read of a session's file does not finish. */
  cwdReadGate?: Promise<void>;
  /** Makes the read of a session's file fail. */
  cwdReadFails = false;
  readonly lifecycle = new ChildLifecycle(this.supervisor, {
    sessionCwd: async (sessionId) => {
      await this.cwdReadGate;
      if (this.cwdReadFails) throw new Error("unreadable");
      return this.storedCwd.get(sessionId);
    },
  });
  readonly network = new FakeNetwork();
  readonly primary: FakeDaemon;
  readonly endpoint: SessionEndpoint;
  readonly processes: ChildProcess[] = [];
  /** The commands the primary received. */
  readonly primaryArrivals: string[] = [];
  /** False: a child that starts does not report its session until `report` is called. */
  reportOnRegistration = true;
  /** What the next respawn does instead of starting a child. */
  failNextSpawn?: Error;
  private nextPort = 2000;

  constructor(timing: Partial<RelayTiming> = {}) {
    this.primary = this.network.addDaemon(1000);
    this.primary.onReceive = (_connection, frame) => {
      if (typeof frame.id === "string" && frame.type !== "registerAppCapabilities") this.primaryArrivals.push(frame.id);
    };
    this.supervisor.setPrimary(1000);
    this.endpoint = new SessionEndpoint({
      topology: this.lifecycle,
      connector: this.network.connector,
      directory: new SessionDirectory("host-test"),
      timing: { backoff: { initialMs: 1, maxMs: 4 }, ...timing },
    });
    this.supervisor.onChanged = () => this.endpoint.topologyChanged();
    this.lifecycle.onChange(() => this.endpoint.topologyChanged());
    this.supervisor.onSpawn = async (request, generation) => {
      // The child takes a moment, as a process does: the command that caused the spawn is held by then.
      await Promise.resolve();
      if (this.failNextSpawn) {
        const error = this.failNextSpawn;
        this.failNextSpawn = undefined;
        throw error;
      }
      return this.makeChild(request.sessionId, generation).daemon.port;
    };
  }

  /** The app's `spawnPickleDaemon`: a ready child, and the session may be started again later. */
  appSpawns(sessionId: string, cwd = "/work/project"): ChildProcess {
    const daemon = this.nextDaemon();
    const generation = this.supervisor.startReady({ sessionId, cwd, launch: LAUNCH }, daemon.port);
    return this.attach(sessionId, generation, daemon);
  }

  /** The daemon process of a spawn the Host asked for. */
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

describe("a session whose child ended gets a child again from the Host", () => {
  it("starts one child for two clients sending at once, in the folder the first child used, and delivers both in the order they reached the Host", async () => {
    const world = new World();
    const app = world.connect();
    const phone = world.connect();
    world.appSpawns("c1", "/work/c1");
    await world.quiesce();
    world.supervisor.exitChild("c1");
    await world.quiesce();

    // The phone's command reaches the Host first although the app's connection is older.
    phone.send(command("from-phone", "followUp", { sessionId: "c1", text: "one" }));
    app.send(command("from-app", "followUp", { sessionId: "c1", text: "two" }));
    await world.quiesce();

    expect(world.supervisor.spawnRequests).toEqual([{ sessionId: "c1", cwd: "/work/c1", launch: LAUNCH }]);
    expect(world.latest().generation).toBe(2);
    expect(world.latest().arrivals).toEqual(["from-phone", "from-app"]);
    expect(world.primaryArrivals).toEqual([]);
  });

  it("starts the respawned child in the folder the session's file names now, not the one the first child started in", async () => {
    const world = new World();
    const { send } = world.connect();
    world.appSpawns("c1", "/work/deleted");
    await world.quiesce();
    world.supervisor.exitChild("c1");
    // The Pickle was moved to another folder by the owner after the spawn.
    world.storedCwd.set("c1", "/work/moved");
    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();

    expect(world.supervisor.spawnRequests).toEqual([{ sessionId: "c1", cwd: "/work/moved", launch: LAUNCH }]);
    expect(world.latest().arrivals).toEqual(["wake"]);
  });

  it("falls back to the folder of the spawn when the session's file cannot be read or names none", async () => {
    const world = new World();
    const { send } = world.connect();
    world.appSpawns("c1", "/work/first");
    await world.quiesce();
    world.supervisor.exitChild("c1");
    world.cwdReadFails = true;
    send(command("a", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    expect(world.supervisor.spawnRequests.map((request) => request.cwd)).toEqual(["/work/first"]);

    world.supervisor.exitChild("c1");
    world.cwdReadFails = false;
    send(command("b", "followUp", { sessionId: "c1", text: "y" }));
    await world.quiesce();
    expect(world.supervisor.spawnRequests.map((request) => request.cwd)).toEqual(["/work/first", "/work/first"]);
    expect(world.latest().arrivals).toEqual(["b"]);
  });

  it("sends a release commit and a delete that arrive while a respawn is under way to the primary, never holding them for the new child", async () => {
    const world = new World();
    const { client, send } = world.connect();
    world.appSpawns("c1");
    await world.quiesce();
    world.supervisor.exitChild("c1");
    let finishRead!: () => void;
    world.cwdReadGate = new Promise<void>((resolve) => { finishRead = resolve; });
    world.failNextSpawn = new Error("exited before it was ready (code 1)");

    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    send(command("commit", "commitRuntimeRelease", { sessionId: "c1" }));
    send(command("delete", "deleteSession", { sessionId: "c1" }));
    await world.quiesce();
    expect(world.primaryArrivals).toEqual(["commit", "delete"]);

    // The respawn then fails: that is the follow-up's error alone, not the delete's.
    finishRead();
    await world.quiesce();
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "wake", code: "sessionOwnerUnavailable" }]);
    expect(world.processes.at(-1)?.arrivals ?? []).not.toContain("commit");
  });

  it("holds a session's commands until its child has reported the session, and sends a creation command at once", async () => {
    const world = new World();
    world.reportOnRegistration = false;
    const { send } = world.connect();
    const child = world.appSpawns("n1");
    await world.quiesce();

    send(command("create", "createEmptyPickleSession", { sessionId: "n1" }));
    send(command("early", "followUp", { sessionId: "n1", text: "typed before the session exists" }));
    await world.quiesce();
    expect(child.arrivals).toEqual(["create"]);

    world.report(child, "n1");
    await world.quiesce();
    expect(child.arrivals).toEqual(["create", "early"]);
  });

  it("fails the held commands after the bound and stops a child that never reported, and a later command starts it again", async () => {
    vi.useFakeTimers();
    const world = new World({ childStartingHoldMs: 35_000 });
    world.reportOnRegistration = false;
    const { client, send } = world.connect();
    world.appSpawns("c1");
    await vi.advanceTimersByTimeAsync(10);
    world.supervisor.exitChild("c1");
    await vi.advanceTimersByTimeAsync(10);

    send(command("a", "followUp", { sessionId: "c1", text: "x" }));
    await vi.advanceTimersByTimeAsync(10_000);
    send(command("b", "steer", { sessionId: "c1", text: "y" }));
    await vi.advanceTimersByTimeAsync(24_000);
    expect(client.framesOfType("error")).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "a", code: "sessionOwnerUnavailable" }]);
    expect(world.supervisor.stops).toEqual([{ sessionId: "c1", generation: 2, killGraceMs: 10_000 }]);
    expect(world.latest().arrivals).toEqual([]);

    // The process goes, and the command still held fails with it instead of starting a child again in a loop.
    world.supervisor.exitChild("c1");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "a" }, { commandId: "b", code: "sessionOwnerUnavailable" }]);
    expect(world.supervisor.spawnRequests).toHaveLength(1);
    // The next command is a new attempt.
    world.reportOnRegistration = true;
    send(command("c", "followUp", { sessionId: "c1", text: "z" }));
    await vi.advanceTimersByTimeAsync(100);
    expect(world.supervisor.spawnRequests).toHaveLength(2);
    expect(world.latest().arrivals).toEqual(["c"]);
  });

  it("fails the command when the child cannot be started, once, and does not start it in a loop", async () => {
    const world = new World();
    const { client, send } = world.connect();
    world.appSpawns("c1");
    await world.quiesce();
    world.supervisor.exitChild("c1");
    world.failNextSpawn = new Error("exited before it was ready (code 1)");
    send(command("a", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();

    expect(client.framesOfType("error")).toMatchObject([{ commandId: "a", code: "sessionOwnerUnavailable", message: expect.stringContaining("exited before it was ready") }]);
    expect(world.supervisor.spawnRequests).toHaveLength(1);
    expect(world.primaryArrivals).toEqual([]);

    send(command("b", "followUp", { sessionId: "c1", text: "y" }));
    await world.quiesce();
    expect(world.supervisor.spawnRequests).toHaveLength(2);
    expect(world.latest().arrivals).toEqual(["b"]);
  });

  it("leaves a session from an earlier app run with the primary", async () => {
    const world = new World();
    const { send } = world.connect();
    await world.quiesce();
    send(command("old", "followUp", { sessionId: "from-earlier-run", text: "x" }));
    await world.quiesce();
    expect(world.supervisor.spawnRequests).toEqual([]);
    expect(world.primaryArrivals).toEqual(["old"]);
  });

  it.each([...COMMANDS_THAT_NEVER_SPAWN_A_CHILD])("does not start a child for %s", async (type) => {
    const world = new World();
    const { send } = world.connect();
    world.appSpawns("c1");
    await world.quiesce();
    world.supervisor.exitChild("c1");
    await world.quiesce();
    send(command("k1", type, { sessionId: "c1" }));
    await world.quiesce();
    expect(world.supervisor.spawnRequests).toEqual([]);
    expect(world.primaryArrivals).toEqual(["k1"]);
  });

  it("names only commands the routing table knows", () => {
    for (const type of [...COMMANDS_THAT_NEVER_SPAWN_A_CHILD, ...CREATION_COMMANDS]) expect(SESSION_COMMAND_ROUTES).toHaveProperty(type);
  });

  it("starts a child again for a command that arrives while the child exits, and never sends it to the primary", async () => {
    const world = new World();
    const { client, send } = world.connect();
    const first = world.appSpawns("c1");
    await world.quiesce();

    // The child acknowledges its release and is on its way out.
    first.daemon.onReceive = (connection, frame) => {
      if (frame.type === "commitRuntimeRelease") connection.emit({ type: "ack", commandId: frame.id });
    };
    send(command("release", "commitRuntimeRelease", { sessionId: "c1" }));
    await world.quiesce();
    send(command("late", "followUp", { sessionId: "c1", text: "while it exits" }));
    await world.quiesce();
    expect(world.supervisor.spawnRequests).toEqual([]);
    expect(client.framesOfType("ack").map((frame) => frame.commandId)).not.toContain("release");

    world.supervisor.exitChild("c1");
    await world.quiesce();
    expect(world.supervisor.spawnRequests).toHaveLength(1);
    expect(world.latest().arrivals).toEqual(["late"]);
    expect(world.primaryArrivals).toEqual([]);
    // The release is answered once the process is gone, as before.
    expect(client.framesOfType("ack").map((frame) => frame.commandId)).toContain("release");
  });

  it("starts a child again for a command that arrives while the child is stopping, after its exit", async () => {
    const world = new World();
    const { send } = world.connect();
    const first = world.appSpawns("c1");
    await world.quiesce();
    world.supervisor.stopChild("c1", 1, 10_000);
    send(command("late", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    expect(first.arrivals).toEqual([]);
    expect(world.supervisor.spawnRequests).toEqual([]);

    world.supervisor.exitChild("c1");
    await world.quiesce();
    expect(world.latest().arrivals).toEqual(["late"]);
    expect(world.primaryArrivals).toEqual([]);
  });

  it("does not start a child again for a session deleted for good", async () => {
    const world = new World();
    const { send } = world.connect();
    const child = world.appSpawns("c1");
    await world.quiesce();
    child.daemon.onReceive = (connection, frame) => {
      if (frame.type === "deleteSession") connection.emit({ type: "ack", commandId: frame.id });
    };
    send(command("delete", "deleteSession", { sessionId: "c1" }));
    await world.quiesce();
    expect(world.supervisor.forgotten).toEqual(["c1"]);
    world.supervisor.exitChild("c1");
    await world.quiesce();

    send(command("after", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    expect(world.supervisor.spawnRequests).toEqual([]);
    expect(world.primaryArrivals).toEqual(["after"]);
  });
});

describe("the stored rename route while a child runs the session", () => {
  it("refuses renameStoredPickle while a child starts, and again while it runs", async () => {
    const world = new World();
    const { client, send } = world.connect();
    world.appSpawns("c1");
    await world.quiesce();
    world.supervisor.exitChild("c1");
    await world.quiesce();
    // Held spawn: the child record exists and has no port yet.
    let finishSpawn!: () => void;
    world.supervisor.onSpawn = (request, generation) => new Promise<number>((resolve) => {
      finishSpawn = () => resolve(world.makeChild(request.sessionId, generation).daemon.port);
    });
    send(command("wake", "followUp", { sessionId: "c1", text: "x" }));
    await world.quiesce();
    expect(world.supervisor.childState("c1")?.phase).toBe("starting");

    send(command("while-starting", "renameStoredPickle", { sessionId: "c1", title: "A" }));
    await world.quiesce();
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "while-starting", code: "sessionRuntimeActive" }]);

    finishSpawn();
    await world.quiesce();
    send(command("while-running", "renameStoredPickle", { sessionId: "c1", title: "B" }));
    await world.quiesce();
    expect(client.framesOfType("error").map((frame) => frame.code)).toEqual(["sessionRuntimeActive", "sessionRuntimeActive"]);
    expect(world.primaryArrivals).toEqual([]);
  });
});
