import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDaemonLauncher, type FakeDaemonProcess } from "./__tests__/fake-process.js";
import type { PickleAgentSettings, PickleAgentSettingsSource } from "./primary-client-link.js";
import { processTiming } from "../platform/process-timing.js";
import { registryEntries, type RegistryState } from "./registry.js";
import { HostError, HostSupervisor, type ChildExitEvent } from "./supervisor.js";

const baseEnvironment = { PICKY_AGENTD_TOKEN: "token", PICKY_AGENTD_MODE: "primary", PICKY_AGENTD_PORT: "17631" };

interface Harness {
  launcher: FakeDaemonLauncher;
  supervisor: HostSupervisor;
  announced: number[];
  exits: ChildExitEvent[];
  primaryExits: Array<{ code: number | null }>;
  snapshots: RegistryState[];
}

function harness(overrides: { initialGenerations?: Record<string, number>; initialChildSessions?: Record<string, { cwd: string }>; pickleAgentSettings?: PickleAgentSettingsSource; appRunId?: string | undefined; baseEnvironment?: NodeJS.ProcessEnv } = {}): Harness {
  const launcher = new FakeDaemonLauncher();
  launcher.exitOnTerm = { code: 0, signal: null };
  const h: Harness = { launcher, announced: [], exits: [], primaryExits: [], snapshots: [], supervisor: undefined as never };
  h.supervisor = new HostSupervisor({
    launcher,
    baseEnvironment,
    persist: (state) => { h.snapshots.push(state); },
    announcePrimaryReady: (port) => h.announced.push(port),
    hostPid: 1,
    parentPid: 2,
    appRunId: "run-1",
    // The Mac's, on every system these tests run on.
    shutdownKillGraceMs: processTiming("darwin").shutdownKillGraceMs,
    onChildExited: (event) => h.exits.push(event),
    onPrimaryExited: (exit) => h.primaryExits.push(exit),
    ...overrides,
  });
  return h;
}

const lastSnapshot = (h: Harness): RegistryState => h.snapshots[h.snapshots.length - 1] as RegistryState;

async function spawnReady(h: Harness, sessionId: string, port = 5000): Promise<{ generation: number; port: number; process: FakeDaemonProcess }> {
  const pending = h.supervisor.spawnPickleDaemon({ sessionId, cwd: `/work/${sessionId}` });
  const process = h.launcher.spawned[h.launcher.spawned.length - 1] as FakeDaemonProcess;
  process.ready(port);
  return { ...(await pending), process };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("spawning a Pickle daemon", () => {
  it("records the child as soon as its process exists, with no port, and resolves when it reports ready", async () => {
    const h = harness();
    const pending = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/work/s1" });
    const child = h.launcher.spawned[0] as FakeDaemonProcess;
    expect(child.env.PICKY_AGENTD_MODE).toBe("child");
    expect(child.env.PICKY_AGENTD_SESSION_ID).toBe("s1");
    expect(child.env.PICKY_AGENTD_READY_FD).toBe("3");
    expect(lastSnapshot(h).children).toEqual([{ sessionId: "s1", cwd: "/work/s1", pid: child.pid, generation: 1 }]);
    expect(h.supervisor.list().children).toEqual([]);
    child.ready(5123);
    await expect(pending).resolves.toEqual({ generation: 1, port: 5123 });
    expect(lastSnapshot(h)).toMatchObject({ children: [{ sessionId: "s1", cwd: "/work/s1", pid: child.pid, port: 5123, generation: 1 }], generations: { s1: 1 } });
    expect(h.supervisor.list().children).toEqual([{ sessionId: "s1", generation: 1, port: 5123, adopted: false }]);
  });

  it("keeps a child that fails to start out of the registry once it is gone", async () => {
    const h = harness();
    const failure = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" }).catch((error: unknown) => error);
    (h.launcher.spawned[0] as FakeDaemonProcess).exit({ code: 1, signal: null });
    await failure;
    expect(lastSnapshot(h).children).toEqual([]);
  });

  // parity: P23-193
  it("kills a child that is not ready in 30 seconds and fails with a timeout, once it is really gone", async () => {
    const h = harness();
    const pending = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" });
    const failure = pending.then(() => undefined, (error: unknown) => error);
    const child = h.launcher.spawned[0] as FakeDaemonProcess;
    child.exitOnTerm = undefined;
    await vi.advanceTimersByTimeAsync(29_999);
    expect(child.signals).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(child.signals).toEqual(["SIGTERM"]);
    // Still no answer: the process is alive until it exits.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(child.signals).toEqual(["SIGTERM", "SIGKILL"]);
    const error = await failure;
    expect(error).toBeInstanceOf(HostError);
    expect((error as HostError).code).toBe("pickleDaemonSpawnTimeout");
    expect((error as HostError).details).toEqual({ timeoutSeconds: 30 });
    expect(h.supervisor.list().children).toEqual([]);
    // The session can be spawned again, with a new generation.
    const second = await spawnReady(h, "s1");
    expect(second.generation).toBe(2);
  });

  // parity: P23-193
  it("fails when the child exits before it is ready", async () => {
    const h = harness();
    const pending = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" });
    const failure = pending.catch((error: unknown) => error);
    (h.launcher.spawned[0] as FakeDaemonProcess).exit({ code: 3, signal: null });
    expect(await failure).toMatchObject({ code: "pickleDaemonSpawnFailed", details: { exitCode: 3 } });
    expect(h.exits).toEqual([{ sessionId: "s1", generation: 1, exitCode: 3, requested: false }]);
  });

  it("allows one live child per session id, while it starts and after it is ready", async () => {
    const h = harness();
    const first = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" });
    await expect(h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" })).rejects.toMatchObject({ code: "pickleDaemonAlreadyRunning" });
    (h.launcher.spawned[0] as FakeDaemonProcess).ready(5000);
    await first;
    await expect(h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" })).rejects.toMatchObject({ code: "pickleDaemonAlreadyRunning" });
    expect(h.launcher.spawned).toHaveLength(1);
    // A different session is independent.
    await expect(spawnReady(h, "s2", 5001)).resolves.toMatchObject({ generation: 1 });
  });

  it("does not start a second child for a session that is still being released", async () => {
    const h = harness();
    const { generation, process } = await spawnReady(h, "s1");
    process.exitOnTerm = undefined;
    const release = h.supervisor.releasePickleDaemon("s1", generation);
    await expect(h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" })).rejects.toMatchObject({ code: "pickleDaemonAlreadyRunning" });
    process.exit();
    await release;
  });

  it("continues numbering from the generations recorded before a Host restart", async () => {
    const h = harness({ initialGenerations: { s1: 4 } });
    expect((await spawnReady(h, "s1")).generation).toBe(5);
  });
});

describe("releasing a Pickle daemon", () => {
  it("signals in the same synchronous turn and answers only after the process has exited", async () => {
    const h = harness();
    const { generation, process } = await spawnReady(h, "s1");
    process.exitOnTerm = undefined;
    let answered = false;
    const release = h.supervisor.releasePickleDaemon("s1", generation).then(() => { answered = true; });
    expect(process.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(answered).toBe(false);
    process.exit({ code: 0, signal: null });
    await release;
    expect(answered).toBe(true);
    expect(h.exits).toEqual([{ sessionId: "s1", generation: 1, exitCode: 0, requested: true }]);
    expect(lastSnapshot(h).children).toEqual([]);
  });

  it("escalates to SIGKILL after 10 seconds and still waits for the exit", async () => {
    const h = harness();
    const { generation, process } = await spawnReady(h, "s1");
    process.exitOnTerm = undefined;
    const release = h.supervisor.releasePickleDaemon("s1", generation);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(process.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(process.signals).toEqual(["SIGTERM", "SIGKILL"]);
    await release;
    expect(h.exits[0]).toMatchObject({ signal: "SIGKILL", requested: true });
  });

  it("answers a generation that already exited at once, and never signals the one that replaced it", async () => {
    const h = harness();
    const first = await spawnReady(h, "s1");
    await h.supervisor.releasePickleDaemon("s1", first.generation);
    // Nothing runs for the session: the app's bookkeeping release of an exited child succeeds.
    await expect(h.supervisor.releasePickleDaemon("s1", first.generation)).resolves.toBeUndefined();
    const second = await spawnReady(h, "s1", 5001);
    expect(second.generation).toBe(2);
    await expect(h.supervisor.releasePickleDaemon("s1", first.generation)).resolves.toBeUndefined();
    expect(second.process.signals).toEqual([]);
    expect(h.supervisor.list().children).toHaveLength(1);
  });

  it("answers a child that exited by itself without signalling anything", async () => {
    const h = harness();
    const { generation, process } = await spawnReady(h, "s1");
    process.exit({ code: 0, signal: null });
    await expect(h.supervisor.releasePickleDaemon("s1", generation)).resolves.toBeUndefined();
    expect(process.signals).toEqual([]);
  });

  it("reports a session that never had a child, or a generation that never existed, as not running", async () => {
    const h = harness();
    await expect(h.supervisor.releasePickleDaemon("nope", 1)).rejects.toMatchObject({ code: "pickleDaemonNotRunning" });
    const { generation } = await spawnReady(h, "s1");
    await expect(h.supervisor.releasePickleDaemon("s1", generation + 1)).rejects.toMatchObject({ code: "pickleDaemonGenerationMismatch" });
  });

  it("answers a second release of the same generation once the same exit happens", async () => {
    const h = harness();
    const { generation, process } = await spawnReady(h, "s1");
    process.exitOnTerm = undefined;
    const a = h.supervisor.releasePickleDaemon("s1", generation);
    const b = h.supervisor.releasePickleDaemon("s1", generation);
    expect(process.signals).toEqual(["SIGTERM"]);
    process.exit();
    await Promise.all([a, b]);
  });

  it("fails a spawn that is released before it is ready", async () => {
    const h = harness();
    const pending = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" });
    const failure = pending.catch((error: unknown) => error);
    await h.supervisor.releasePickleDaemon("s1", 1);
    // Released, not crashed: no exit code to report.
    const released = await failure;
    expect(released).toMatchObject({ code: "pickleDaemonSpawnFailed" });
    expect((released as HostError).details).toEqual({});
  });

  it("releases every child and answers after all of them exited", async () => {
    const h = harness();
    const a = await spawnReady(h, "a", 5001);
    const b = await spawnReady(h, "b", 5002);
    a.process.exitOnTerm = undefined;
    b.process.exitOnTerm = undefined;
    let answered: unknown;
    const all = h.supervisor.releaseAllPickleDaemons().then((value) => { answered = value; });
    expect([a.process.signals, b.process.signals]).toEqual([["SIGTERM"], ["SIGTERM"]]);
    a.process.exit();
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toBeUndefined();
    b.process.exit();
    await all;
    expect(answered).toEqual([{ sessionId: "a", generation: 1 }, { sessionId: "b", generation: 1 }]);
  });
});

describe("unexpected child exits", () => {
  // parity: P23-194
  it("broadcasts an unrequested exit with its status and forgets the child", async () => {
    const h = harness();
    const { process } = await spawnReady(h, "s1");
    process.exit({ code: 1, signal: null });
    expect(h.exits).toEqual([{ sessionId: "s1", generation: 1, exitCode: 1, requested: false }]);
    expect(h.supervisor.list().children).toEqual([]);
    expect(lastSnapshot(h).children).toEqual([]);
    expect(lastSnapshot(h).generations).toEqual({ s1: 1 });
    expect((await spawnReady(h, "s1", 5001)).generation).toBe(2);
  });

  // parity: P23-194
  it("reports the signal when the child was killed", async () => {
    const h = harness();
    const { process } = await spawnReady(h, "s1");
    process.exit({ code: null, signal: "SIGKILL" });
    expect(h.exits).toEqual([{ sessionId: "s1", generation: 1, signal: "SIGKILL", requested: false }]);
  });
});

describe("the primary", () => {
  it("runs with the Host's environment plus the ready fd but binds a free port, and is recorded at once without one", () => {
    const h = harness();
    h.supervisor.startPrimary();
    const primary = h.launcher.spawned[0] as FakeDaemonProcess;
    // The configured port (17631) belongs to the Host, which clients connect to.
    expect(primary.env).toEqual({ ...baseEnvironment, PICKY_AGENTD_PORT: "0", PICKY_AGENTD_READY_FD: "3", PICKY_AGENTD_LIVE_CHILD_SESSION_IDS: "[]" });
    expect(lastSnapshot(h).primary).toEqual({ pid: primary.pid, ready: false });
    expect(lastSnapshot(h).parentPid).toBe(2);
    // Not listed as running until it says so.
    expect(h.supervisor.list().primary).toBeUndefined();
    primary.ready(53011);
    expect(h.supervisor.list().primary).toEqual({ pid: primary.pid, port: 53011 });
    expect(lastSnapshot(h).primary).toEqual({ pid: primary.pid, port: 53011, ready: true });
    // It prints its own ready line to the Host's stdout, so the Host announces nothing.
    expect(h.announced).toEqual([]);
  });

  it("leaves the children running and registered when the primary exits, and reports its exit code", async () => {
    const h = harness();
    h.supervisor.startPrimary();
    const primary = h.launcher.spawned[0] as FakeDaemonProcess;
    primary.ready(17631);
    const child = await spawnReady(h, "s1", 5001);
    primary.exit({ code: 7, signal: null });
    expect(h.primaryExits).toEqual([{ code: 7, signal: null }]);
    expect(child.process.signals).toEqual([]);
    expect(child.process.exited).toBe(false);
    expect(lastSnapshot(h)).toMatchObject({ children: [{ sessionId: "s1", port: 5001 }] });
    expect(lastSnapshot(h).primary).toBeUndefined();
  });
});

describe("a primary started while children are alive", () => {
  it("is told every live child: adopted, ready, still starting, and one that is stopping", async () => {
    const h = harness();
    h.supervisor.adoptChild({ sessionId: "adopted", cwd: "/w/a", pid: 4001, port: 5001, generation: 1 });
    await spawnReady(h, "ready", 5002);
    const stopping = await spawnReady(h, "stopping", 5003);
    stopping.process.exitOnTerm = undefined;
    void h.supervisor.releasePickleDaemon("stopping", 1);
    void h.supervisor.spawnPickleDaemon({ sessionId: "starting", cwd: "/w/s" }).catch(() => undefined);

    h.supervisor.startPrimary();

    const primary = h.launcher.spawned[h.launcher.spawned.length - 1] as FakeDaemonProcess;
    expect(JSON.parse(primary.env.PICKY_AGENTD_LIVE_CHILD_SESSION_IDS as string).sort()).toEqual(["adopted", "ready", "starting", "stopping"]);
  });

  it("holds a spawn request while the primary loads at launch, then serves it within the same 30 s", async () => {
    const h = harness();
    h.supervisor.startPrimary();
    const primary = h.launcher.spawned[0] as FakeDaemonProcess;

    const pending = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" });
    // A primary takes about 12 to 15 s to load sessions at launch.
    await vi.advanceTimersByTimeAsync(14_000);
    // No child process yet, no generation used, nothing recorded: the primary is still loading sessions.
    expect(h.launcher.spawned).toHaveLength(1);
    expect(lastSnapshot(h).children).toEqual([]);

    primary.ready(53011);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.launcher.spawned).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(15_000);
    (h.launcher.spawned[1] as FakeDaemonProcess).ready(5123);
    await expect(pending).resolves.toEqual({ generation: 1, port: 5123 });
  });

  it("counts the hold against the request's 30 s, so a child that starts late still fails before the app's 40 s", async () => {
    const h = harness();
    h.supervisor.startPrimary();
    const failure = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(20_000);
    (h.launcher.spawned[0] as FakeDaemonProcess).ready(53011);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.launcher.spawned).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(9_999);
    expect(await Promise.race([failure, Promise.resolve("pending")])).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(await failure).toMatchObject({ code: "pickleDaemonSpawnTimeout", details: { timeoutSeconds: 30 } });
  });

  it("holds requests in the order they arrived, and refuses a second request for the same session after the first started", async () => {
    const h = harness();
    h.supervisor.startPrimary();
    const first = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" });
    const second = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" }).catch((error: unknown) => error);
    const other = h.supervisor.spawnPickleDaemon({ sessionId: "s2", cwd: "/w" });

    (h.launcher.spawned[0] as FakeDaemonProcess).ready(53011);
    await vi.advanceTimersByTimeAsync(0);

    expect(h.launcher.spawned.map((process) => process.env.PICKY_AGENTD_SESSION_ID).slice(1)).toEqual(["s1", "s2"]);
    expect(await second).toMatchObject({ code: "pickleDaemonAlreadyRunning" });
    (h.launcher.spawned[1] as FakeDaemonProcess).ready(5001);
    (h.launcher.spawned[2] as FakeDaemonProcess).ready(5002);
    await expect(Promise.all([first, other])).resolves.toEqual([{ generation: 1, port: 5001 }, { generation: 1, port: 5002 }]);
  });

  it("gives up when the primary is not ready within the request's 30 s, without starting a child", async () => {
    const h = harness();
    h.supervisor.startPrimary();
    const failure = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" }).catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.launcher.spawned).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    const error = await failure;
    expect(error).toBeInstanceOf(HostError);
    expect(error).toMatchObject({ code: "pickleDaemonSpawnTimeout", details: { timeoutSeconds: 30 } });
    expect(h.launcher.spawned).toHaveLength(1);
    // A late ready does not resurrect the abandoned request.
    (h.launcher.spawned[0] as FakeDaemonProcess).ready(53011);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.launcher.spawned).toHaveLength(1);
  });

  // parity: P23-193
  it("fails a held request when the primary exits before it is ready, and when the Host shuts down", async () => {
    const h = harness();
    h.supervisor.startPrimary();
    const exited = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" }).catch((error: unknown) => error);
    (h.launcher.spawned[0] as FakeDaemonProcess).exit({ code: 1, signal: null });
    expect(await exited).toMatchObject({ code: "pickleDaemonSpawnFailed" });

    const other = harness();
    other.supervisor.startPrimary();
    const held = other.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" }).catch((error: unknown) => error);
    void other.supervisor.shutdown();
    expect(await held).toMatchObject({ code: "hostShuttingDown" });
    expect(other.launcher.spawned).toHaveLength(1);
  });

  it("holds nothing for an adopted primary or a Host without one", async () => {
    const adopted = harness();
    adopted.supervisor.adoptPrimary({ pid: 3001, port: 17632 });
    const first = adopted.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" });
    expect(adopted.launcher.spawned).toHaveLength(1);
    (adopted.launcher.spawned[0] as FakeDaemonProcess).ready(5001);
    await first;

    const none = harness();
    void none.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" }).catch(() => undefined);
    expect(none.launcher.spawned).toHaveLength(1);
  });
});

describe("adopted daemons", () => {
  it("lists an adopted child as adopted and releases it by signalling its pid", async () => {
    const h = harness();
    h.supervisor.adoptChild({ sessionId: "s1", cwd: "/w", pid: 777, port: 5555, generation: 3 });
    expect(h.supervisor.list().children).toEqual([{ sessionId: "s1", generation: 3, port: 5555, adopted: true }]);
    const adopted = h.launcher.attached[0] as FakeDaemonProcess;
    expect(adopted.pid).toBe(777);
    adopted.exitOnTerm = undefined;
    const release = h.supervisor.releasePickleDaemon("s1", 3);
    expect(adopted.signals).toEqual(["SIGTERM"]);
    adopted.exit({ code: null, signal: null });
    await release;
    expect(h.exits).toEqual([{ sessionId: "s1", generation: 3, requested: true }]);
    // The next spawn continues after the adopted generation.
    expect((await spawnReady(h, "s1")).generation).toBe(4);
  });

  it("announces an adopted primary with the ready line a fresh one prints", () => {
    const h = harness();
    h.supervisor.adoptPrimary({ pid: 555, port: 17640 });
    expect(h.announced).toEqual([17640]);
    expect(h.supervisor.hasPrimary()).toBe(true);
    expect(h.supervisor.list().primary).toEqual({ pid: 555, port: 17640 });
    (h.launcher.attached[0] as FakeDaemonProcess).exit({ code: null, signal: null });
    expect(h.primaryExits).toEqual([{ code: null, signal: null }]);
  });
});

describe("terminating a daemon that never became ready", () => {
  it("sends SIGTERM, then SIGKILL after the child grace, and answers once it is gone", async () => {
    const h = harness();
    h.launcher.exitOnTerm = undefined;
    let done = false;
    const termination = h.supervisor.terminateUnadopted({ role: "child", sessionId: "s1", cwd: "/w", pid: 888, generation: 2 }).then(() => { done = true; });
    const stale = h.launcher.attached[0] as FakeDaemonProcess;
    expect(stale.pid).toBe(888);
    expect(stale.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(stale.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(stale.signals).toEqual(["SIGTERM", "SIGKILL"]);
    await termination;
    expect(done).toBe(true);
  });

  it("gives a primary the longer grace, and never lists or adopts what it stopped", async () => {
    const h = harness();
    h.launcher.exitOnTerm = undefined;
    const termination = h.supervisor.terminateUnadopted({ role: "primary", pid: 889, port: 17631, ready: false });
    const stale = h.launcher.attached[0] as FakeDaemonProcess;
    await vi.advanceTimersByTimeAsync(14_999);
    expect(stale.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    await termination;
    expect(stale.signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(h.supervisor.hasPrimary()).toBe(false);
    expect(h.supervisor.list()).toEqual({ children: [] });
    // Nothing was announced: no client knows that process.
    expect(h.exits).toEqual([]);
    expect(h.announced).toEqual([]);
  });
});

describe("shutdown with a daemon of an earlier Host still being stopped", () => {
  it("waits for it and kills it at the shutdown grace instead of its own longer one", async () => {
    const h = harness();
    h.launcher.exitOnTerm = undefined;
    const termination = h.supervisor.terminateUnadopted({ role: "child", sessionId: "s1", cwd: "/w", pid: 888, generation: 2 });
    const stale = h.launcher.attached[0] as FakeDaemonProcess;
    expect(stale.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1_000);

    let shutDown = false;
    const done = h.supervisor.shutdown().then(() => { shutDown = true; });
    // Nothing else runs, yet the Host is not done: that daemon is still alive.
    await vi.advanceTimersByTimeAsync(1_499);
    expect(stale.signals).toEqual(["SIGTERM"]);
    expect(shutDown).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(stale.signals).toEqual(["SIGTERM", "SIGKILL"]);
    await Promise.all([termination, done]);
    expect(shutDown).toBe(true);
  });
});

describe("the names processes are asked under (Windows)", () => {
  it("stay in the registry for an adopted daemon and the gateway, so the next Host and an updater can find them", () => {
    const h = harness();
    h.supervisor.adoptPrimary({ pid: 555, port: 17640, controlId: "primary-name" });
    h.supervisor.recordGateway({ pid: 600, controlId: "gateway-name" });
    expect(lastSnapshot(h)).toMatchObject({ primary: { pid: 555, controlId: "primary-name" }, gateway: { pid: 600, controlId: "gateway-name" } });
    h.supervisor.recordGateway(undefined);
    expect(lastSnapshot(h).gateway).toBeUndefined();
  });
});

describe("shutdown while daemons of an earlier Host are still being checked", () => {
  it("stops its own daemons at once, and the ones handed over later within the same grace", async () => {
    const h = harness();
    h.launcher.exitOnTerm = undefined;
    const child = await spawnReady(h, "s1", 5001);
    let handOver!: () => void;
    let shutDown = false;
    const done = h.supervisor.shutdown(new Promise((resolve) => { handOver = resolve; })).then(() => { shutDown = true; });
    expect(child.process.signals).toEqual(["SIGTERM"]);
    child.process.exit();
    await vi.advanceTimersByTimeAsync(500);
    expect(shutDown).toBe(false);

    const termination = h.supervisor.terminateUnadopted({ role: "primary", pid: 888, ready: true });
    handOver();
    const late = h.launcher.attached[0] as FakeDaemonProcess;
    expect(late.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(999);
    expect(late.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(late.signals).toEqual(["SIGTERM", "SIGKILL"]);
    await Promise.all([termination, done]);
    expect(shutDown).toBe(true);
  });

  it("leaves the ones nothing was decided about in the registry", async () => {
    const h = harness();
    h.supervisor.keepUndecided([{ role: "primary", pid: 888, port: 17640, ready: true, controlId: "name" }]);
    await h.supervisor.shutdown();
    expect(registryEntries(lastSnapshot(h))).toEqual([{ role: "primary", pid: 888, port: 17640, ready: true, controlId: "name" }]);
  });
});

describe("shutdown", () => {
  it("signals every child and the primary at once and leaves the registry empty", async () => {
    const h = harness();
    h.supervisor.startPrimary();
    const primary = h.launcher.spawned[0] as FakeDaemonProcess;
    primary.ready(17631);
    const first = await spawnReady(h, "s1", 5001);
    const second = await spawnReady(h, "s2", 5002);
    for (const daemon of [primary, first.process, second.process]) daemon.exitOnTerm = undefined;

    const done = h.supervisor.shutdown();
    expect(first.process.signals).toEqual(["SIGTERM"]);
    expect(second.process.signals).toEqual(["SIGTERM"]);
    expect(primary.signals).toEqual(["SIGTERM"]);
    first.process.exit();
    second.process.exit();
    primary.exit();
    await done;
    expect(lastSnapshot(h)).toMatchObject({ children: [] });
    expect(lastSnapshot(h).primary).toBeUndefined();
    expect(h.primaryExits).toEqual([]);
  });

  it("kills a child or a primary that ignores SIGTERM after 1.5 seconds", async () => {
    const h = harness();
    h.supervisor.startPrimary();
    const primary = h.launcher.spawned[0] as FakeDaemonProcess;
    primary.ready(17631);
    const child = await spawnReady(h, "s1", 5001);
    primary.exitOnTerm = undefined;
    child.process.exitOnTerm = undefined;
    const done = h.supervisor.shutdown();
    await vi.advanceTimersByTimeAsync(1_499);
    expect(primary.signals).toEqual(["SIGTERM"]);
    expect(child.process.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(primary.signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(child.process.signals).toEqual(["SIGTERM", "SIGKILL"]);
    await done;
  });

  it("shortens the grace of a child that an explicit release was already stopping", async () => {
    const h = harness();
    const child = await spawnReady(h, "s1", 5001);
    child.process.exitOnTerm = undefined;
    const release = h.supervisor.releasePickleDaemon("s1", child.generation);
    await vi.advanceTimersByTimeAsync(1_000);
    const done = h.supervisor.shutdown();
    await vi.advanceTimersByTimeAsync(1_499);
    expect(child.process.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(child.process.signals).toEqual(["SIGTERM", "SIGKILL"]);
    await Promise.all([release, done]);
  });

  it("refuses new spawns once it has begun", async () => {
    const h = harness();
    void h.supervisor.shutdown();
    await expect(h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w" })).rejects.toMatchObject({ code: "hostShuttingDown" });
  });
});

describe("waiting for and stopping one child generation", () => {
  it("resolves childExited only when that generation's process is gone, and at once for one that is not running", async () => {
    const h = harness();
    const { generation, process } = await spawnReady(h, "s1");
    process.exitOnTerm = undefined;
    let exited = false;
    const waiting = h.supervisor.childExited("s1", generation).then(() => { exited = true; });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(exited).toBe(false);
    process.exit({ code: 0, signal: null });
    await waiting;
    expect(exited).toBe(true);
    await expect(h.supervisor.childExited("s1", generation)).resolves.toBeUndefined();
    await expect(h.supervisor.childExited("unknown", 1)).resolves.toBeUndefined();
  });

  it("stops exactly the named generation: SIGTERM now, SIGKILL after the given grace", async () => {
    const h = harness();
    const first = await spawnReady(h, "s1");
    first.process.exitOnTerm = undefined;
    h.supervisor.stopChild("s1", first.generation + 1, 1_500);
    expect(first.process.signals).toEqual([]);
    h.supervisor.stopChild("s1", first.generation, 1_500);
    expect(first.process.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(first.process.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(first.process.signals).toEqual(["SIGTERM", "SIGKILL"]);
    await h.supervisor.childExited("s1", first.generation);
  });
});

describe("the sessions a child ran for", () => {
  it("knows a session once its child was ready, with the folder, and remembers it across a restart in the same app run", async () => {
    const h = harness();
    expect(h.supervisor.recordedFolder("s1")).toBeUndefined();
    expect(h.supervisor.childSessionIds()).toEqual([]);
    await spawnReady(h, "s1");
    expect(h.supervisor.recordedFolder("s1")).toBe("/work/s1");
    expect(h.supervisor.childSessionIds()).toEqual(["s1"]);
    expect(lastSnapshot(h)).toMatchObject({ childSessions: { s1: { cwd: "/work/s1" } } });

    // A Host that restarts in the same app run reads them back.
    const restarted = harness({ initialChildSessions: lastSnapshot(h).childSessions });
    expect(restarted.supervisor.recordedFolder("s1")).toBe("/work/s1");
    // With nothing recorded (a registry from another app run), the session is not known.
    expect(harness().supervisor.childSessionIds()).toEqual([]);
  });

  it("records the app run id with the sessions, and a clean shutdown leaves no session behind", async () => {
    const h = harness();
    await spawnReady(h, "s1");
    expect(lastSnapshot(h)).toMatchObject({ appRunId: "run-1", childSessions: { s1: { cwd: "/work/s1" } } });
    const down = h.supervisor.shutdown();
    await vi.advanceTimersByTimeAsync(2_000);
    await down;
    expect(h.supervisor.childSessionIds()).toEqual([]);
    expect(lastSnapshot(h).childSessions).toEqual({});
  });

  it("does not know a session whose child never became ready", async () => {
    const h = harness();
    await spawnReady(h, "s1");
    const pending = h.supervisor.spawnPickleDaemon({ sessionId: "never-ready", cwd: "/w" });
    const failure = pending.catch((error: unknown) => error);
    (h.launcher.spawned[1] as FakeDaemonProcess).exit({ code: 1, signal: null });
    await failure;
    expect(h.supervisor.childSessionIds()).toEqual(["s1"]);
  });

  it("knows an adopted child's session, and forgets a session on request", () => {
    const h = harness();
    h.supervisor.adoptChild({ sessionId: "s1", cwd: "/work/s1", pid: 4242, port: 5999, generation: 4 });
    expect(h.supervisor.childState("s1")).toEqual({ generation: 4, phase: "ready", port: 5999 });
    expect(h.supervisor.childSessionIds()).toEqual(["s1"]);
    h.supervisor.forgetChildSession("s1");
    expect(h.supervisor.childSessionIds()).toEqual([]);
    expect(lastSnapshot(h).childSessions).toEqual({});
  });
});

describe("what the Host starts a child with", () => {
  /** A stand-in for the primary's core settings: `value` is the newest the Host has heard, `refresh` may change it. */
  function settings(initial: PickleAgentSettings | undefined, onRefresh?: () => PickleAgentSettings | undefined): PickleAgentSettingsSource & { value: PickleAgentSettings | undefined } {
    const source = { value: initial, current: () => source.value, refresh: async () => { if (onRefresh) source.value = onRefresh(); } };
    return source;
  }
  const hostEnvironment = { ...baseEnvironment, PI_CODING_AGENT_DIR: "/host/agent", PICKY_PI_BINARY_PATH: "/host/bin/pi", PICKY_PICKLE_MODEL: "provider/launch", PICKY_PICKLE_THINKING_LEVEL: "low", PICKY_ARCHIVED_PICKLE_AUTO_DELETE: "1" };

  async function childEnvironment(h: Harness, sessionId: string, resume = false): Promise<NodeJS.ProcessEnv> {
    const pending = h.supervisor.spawnPickleDaemon({ sessionId, cwd: `/work/${sessionId}`, ...(resume ? { resume: true } : {}) });
    await vi.advanceTimersByTimeAsync(0);
    const process = h.launcher.spawned[h.launcher.spawned.length - 1] as FakeDaemonProcess;
    process.ready(5000 + h.launcher.spawned.length);
    await pending;
    return process.env;
  }

  it("takes the model and thinking level of a new Pickle from the newest core settings, including a change after the Host started", async () => {
    const source = settings({ model: "provider/first", thinkingLevel: "high" });
    const h = harness({ baseEnvironment: hostEnvironment, pickleAgentSettings: source });
    const first = await childEnvironment(h, "s1");
    expect(first).toMatchObject({ PICKY_PICKLE_MODEL: "provider/first", PICKY_PICKLE_THINKING_LEVEL: "high" });

    source.value = { model: "provider/second" }; // the thinking level went back to automatic
    const second = await childEnvironment(h, "s2");
    expect(second.PICKY_PICKLE_MODEL).toBe("provider/second");
    expect(second.PICKY_PICKLE_THINKING_LEVEL).toBeUndefined();
  });

  it("asks the primary again before it starts a new Pickle's child, so a change made just before still counts", async () => {
    const h = harness({ baseEnvironment: hostEnvironment, pickleAgentSettings: settings({ model: "provider/stale" }, () => ({ model: "provider/changed-a-moment-ago" })) });
    expect((await childEnvironment(h, "s1")).PICKY_PICKLE_MODEL).toBe("provider/changed-a-moment-ago");
  });

  it("uses the launch environment until the primary has reported its settings, and the settings once it has, even when they are empty", async () => {
    const source = settings(undefined);
    const h = harness({ baseEnvironment: hostEnvironment, pickleAgentSettings: source });
    expect(await childEnvironment(h, "s1")).toMatchObject({ PICKY_PICKLE_MODEL: "provider/launch", PICKY_PICKLE_THINKING_LEVEL: "low" });
    source.value = {}; // the user chose automatic model and thinking level
    const automatic = await childEnvironment(h, "s2");
    expect(automatic.PICKY_PICKLE_MODEL).toBeUndefined();
    expect(automatic.PICKY_PICKLE_THINKING_LEVEL).toBeUndefined();
  });

  it("leaves the model and thinking level out for a child that resumes a session: the Pi session decides", async () => {
    const h = harness({ baseEnvironment: hostEnvironment, pickleAgentSettings: settings({ model: "provider/first", thinkingLevel: "high" }) });
    const env = await childEnvironment(h, "s1", true);
    expect(env.PICKY_PICKLE_MODEL).toBeUndefined();
    expect(env.PICKY_PICKLE_THINKING_LEVEL).toBeUndefined();
  });

  it("hands a new Pickle's child the user's completion notification defaults, and none to a child that resumes or when the primary has reported none", async () => {
    const reported = harness({ baseEnvironment: hostEnvironment, pickleAgentSettings: settings({ notifyMainOnCompletion: true, notifyMacOSOnCompletion: false }) });
    expect(await childEnvironment(reported, "s1")).toMatchObject({ PICKY_NEW_PICKLE_NOTIFY_MAIN_ON_COMPLETION: "1", PICKY_NEW_PICKLE_NOTIFY_MACOS_ON_COMPLETION: "0" });
    const resumed = await childEnvironment(reported, "s2", true);
    expect(resumed.PICKY_NEW_PICKLE_NOTIFY_MAIN_ON_COMPLETION).toBeUndefined();
    expect(resumed.PICKY_NEW_PICKLE_NOTIFY_MACOS_ON_COMPLETION).toBeUndefined();

    const unreported = harness({ baseEnvironment: { ...hostEnvironment, PICKY_NEW_PICKLE_NOTIFY_MAIN_ON_COMPLETION: "1" }, pickleAgentSettings: settings({ model: "provider/first" }) });
    expect((await childEnvironment(unreported, "s3")).PICKY_NEW_PICKLE_NOTIFY_MAIN_ON_COMPLETION).toBeUndefined();
  });

  it("tells a child that it resumes a session only when the spawn request says so, so it never recreates that session's deleted folder", async () => {
    const h = harness({ baseEnvironment: { ...hostEnvironment, PICKY_AGENTD_RESUME: "1" } });
    expect((await childEnvironment(h, "s1", true)).PICKY_AGENTD_RESUME).toBe("1");
    expect((await childEnvironment(h, "s2")).PICKY_AGENTD_RESUME).toBeUndefined();
  });

  it("takes the Pi folder and binary from its own environment, and never lets a child delete archived Pickles", async () => {
    const h = harness({ baseEnvironment: hostEnvironment });
    expect(await childEnvironment(h, "s1")).toMatchObject({ PI_CODING_AGENT_DIR: "/host/agent", PICKY_PI_BINARY_PATH: "/host/bin/pi", PICKY_ARCHIVED_PICKLE_AUTO_DELETE: "0" });
    const bare = harness({ baseEnvironment });
    const env = await childEnvironment(bare, "s1");
    expect(env.PI_CODING_AGENT_DIR).toMatch(/\.pi[\\/]agent$/);
    expect(env.PICKY_PI_BINARY_PATH).toBeUndefined();
  });
});
