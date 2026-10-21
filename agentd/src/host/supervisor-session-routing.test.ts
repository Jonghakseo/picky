import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDaemonLauncher, type FakeDaemonProcess } from "./__tests__/fake-process.js";
import { HostSupervisor, type LiveChild } from "./supervisor.js";

const launch = { piCodingAgentDir: "/pi", archivedPickleAutoDelete: false };

function harness() {
  const launcher = new FakeDaemonLauncher();
  const primaryReady: number[] = [];
  const childReady: Array<LiveChild & { adopted: boolean }> = [];
  const supervisor = new HostSupervisor({
    launcher,
    baseEnvironment: { PICKY_AGENTD_TOKEN: "token", PICKY_AGENTD_PORT: "17631" },
    persist: () => {},
    announcePrimaryReady: () => {},
    hostPid: 1,
    onChildExited: () => {},
    onPrimaryExited: () => {},
    onPrimaryReady: (port) => primaryReady.push(port),
    onChildReady: (child) => childReady.push(child),
  });
  return { launcher, supervisor, primaryReady, childReady };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("the supervisor's session routing input", () => {
  it("reports the primary ready once, whether it started or was adopted, and has no port before", () => {
    const fresh = harness();
    fresh.supervisor.startPrimary();
    expect(fresh.supervisor.primaryPort()).toBeUndefined();
    expect(fresh.primaryReady).toEqual([]);
    (fresh.launcher.spawned[0] as FakeDaemonProcess).ready(17631);
    expect(fresh.supervisor.primaryPort()).toBe(17631);
    expect(fresh.primaryReady).toEqual([17631]);

    const adopted = harness();
    adopted.supervisor.adoptPrimary({ pid: 77, port: 17000 });
    expect(adopted.supervisor.primaryPort()).toBe(17000);
    expect(adopted.primaryReady).toEqual([17000]);
  });

  it("owns nothing for a child that is still starting, owns it once ready, and tells the hook", async () => {
    const h = harness();
    const pending = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w", launch });
    expect(h.supervisor.childState("s1")).toEqual({ generation: 1, phase: "starting" });
    expect(h.supervisor.childFor("s1")).toBeUndefined();
    expect(h.supervisor.liveChildren()).toEqual([]);

    (h.launcher.spawned[0] as FakeDaemonProcess).ready(5001);
    await pending;
    expect(h.supervisor.childState("s1")).toEqual({ generation: 1, phase: "ready", port: 5001 });
    expect(h.supervisor.childFor("s1")).toEqual({ sessionId: "s1", generation: 1, port: 5001 });
    expect(h.supervisor.liveChildren()).toEqual([{ sessionId: "s1", generation: 1, port: 5001 }]);
    expect(h.childReady).toEqual([{ sessionId: "s1", generation: 1, port: 5001, adopted: false }]);
  });

  it("keeps owning a stopping child until it has exited, then a respawn is a new generation", async () => {
    const h = harness();
    const first = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w", launch });
    const child = h.launcher.spawned[0] as FakeDaemonProcess;
    child.ready(5001);
    await first;

    const release = h.supervisor.releasePickleDaemon("s1", 1);
    expect(h.supervisor.childFor("s1")).toMatchObject({ generation: 1, port: 5001 });
    child.exit({ code: 0, signal: null });
    await release;
    expect(h.supervisor.childFor("s1")).toBeUndefined();

    const second = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w", launch });
    (h.launcher.spawned[1] as FakeDaemonProcess).ready(5002);
    await second;
    expect(h.supervisor.childFor("s1")).toEqual({ sessionId: "s1", generation: 2, port: 5002 });
  });

  it("does not report a child whose spawn failed, and an adopted child is reported as adopted", async () => {
    const h = harness();
    const failure = h.supervisor.spawnPickleDaemon({ sessionId: "s1", cwd: "/w", launch }).catch((error: unknown) => error);
    (h.launcher.spawned[0] as FakeDaemonProcess).exit({ code: 1, signal: null });
    await failure;
    expect(h.childReady).toEqual([]);
    expect(h.supervisor.childState("s1")).toBeUndefined();

    h.supervisor.adoptChild({ sessionId: "s2", cwd: "/w", pid: 99, port: 6000, generation: 4 });
    expect(h.childReady).toEqual([{ sessionId: "s2", generation: 4, port: 6000, adopted: true }]);
    expect(h.supervisor.childFor("s2")).toEqual({ sessionId: "s2", generation: 4, port: 6000 });
  });
});
