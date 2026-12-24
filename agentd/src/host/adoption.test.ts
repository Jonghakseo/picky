import { describe, expect, it } from "vitest";
import { decideAdoption, planAdoption, type AdoptionProbe } from "./adoption.js";
import type { ChildEntry, PrimaryEntry, RegistryState } from "./registry.js";

const primary: PrimaryEntry = { role: "primary", pid: 10, port: 17631, ready: true };
const unreadyPrimary: PrimaryEntry = { ...primary, ready: false };
const startingChild: ChildEntry = { role: "child", sessionId: "s3", cwd: "/w", pid: 14, generation: 1 };
const child: ChildEntry = { role: "child", sessionId: "s1", cwd: "/w", pid: 11, port: 5000, generation: 2 };
const context = { parentPid: 99, recordedParentPid: 99 };

const alive = (instance: AdoptionProbe["instance"]): AdoptionProbe => ({ pidAlive: true, instance });

describe("adoption decision", () => {
  it("adopts a daemon whose hello matches the recorded pid, mode, and session", () => {
    expect(decideAdoption(primary, alive({ pid: 10, mode: "primary" }), context).action).toBe("adopt");
    expect(decideAdoption(child, alive({ pid: 11, mode: "child", sessionId: "s1" }), context).action).toBe("adopt");
  });

  it("drops an entry whose pid is not running", () => {
    expect(decideAdoption(child, { pidAlive: false }, context)).toMatchObject({ action: "drop", reason: "pid-not-running" });
  });

  it("drops an entry it could not verify instead of trusting the pid", () => {
    expect(decideAdoption(child, alive(undefined), context)).toMatchObject({ action: "drop", reason: "unverified" });
  });

  it.each([
    ["another pid", { pid: 12, mode: "child" as const, sessionId: "s1" }],
    ["another mode", { pid: 11, mode: "primary" as const }],
    ["another session", { pid: 11, mode: "child" as const, sessionId: "s2" }],
    ["no session", { pid: 11, mode: "child" as const }],
  ])("drops a child that answered with %s", (_label, instance) => {
    expect(decideAdoption(child, alive(instance), context)).toMatchObject({ action: "drop", reason: "instance-mismatch" });
  });

  it("drops a primary that answered as a child", () => {
    expect(decideAdoption(primary, alive({ pid: 10, mode: "child", sessionId: "s1" }), context)).toMatchObject({ action: "drop", reason: "instance-mismatch" });
  });

  describe("a daemon that was still starting when the Host died", () => {
    it("terminates a child with no port when its pid is verifiably one of our daemons", () => {
      expect(decideAdoption(startingChild, { pidAlive: true, isDaemonProcess: true }, context)).toEqual({ action: "terminate", entry: startingChild, reason: "never-ready" });
    });

    it("leaves a child with no port alone when its pid cannot be verified as ours", () => {
      expect(decideAdoption(startingChild, { pidAlive: true, isDaemonProcess: false }, context)).toMatchObject({ action: "drop", reason: "unverified" });
      expect(decideAdoption(startingChild, { pidAlive: true }, context)).toMatchObject({ action: "drop", reason: "unverified" });
    });

    it("drops a child with no port whose process is already gone", () => {
      expect(decideAdoption(startingChild, { pidAlive: false }, context)).toMatchObject({ action: "drop", reason: "pid-not-running" });
    });

    it("adopts a primary that never got recorded as ready when it answers on its port as itself", () => {
      expect(decideAdoption(unreadyPrimary, { pidAlive: true, instance: { pid: 10, mode: "primary" }, isDaemonProcess: true }, context).action).toBe("adopt");
    });

    it("terminates a primary that never became ready and does not answer, so it frees the port", () => {
      expect(decideAdoption(unreadyPrimary, { pidAlive: true, isDaemonProcess: true }, context)).toMatchObject({ action: "terminate", reason: "never-ready" });
    });

    it("terminates a primary recorded without a port, which never got to report one, when its pid is verifiably ours", () => {
      const noPort: PrimaryEntry = { role: "primary", pid: 10, ready: false };
      expect(decideAdoption(noPort, { pidAlive: true, isDaemonProcess: true }, context)).toEqual({ action: "terminate", entry: noPort, reason: "never-ready" });
      expect(decideAdoption(noPort, { pidAlive: true, isDaemonProcess: false }, context)).toMatchObject({ action: "drop", reason: "unverified" });
    });

    it("never terminates a primary that was ready, or one it cannot verify", () => {
      expect(decideAdoption(primary, { pidAlive: true, isDaemonProcess: true }, context)).toMatchObject({ action: "drop", reason: "unverified" });
      expect(decideAdoption(unreadyPrimary, { pidAlive: true, isDaemonProcess: false }, context)).toMatchObject({ action: "drop", reason: "unverified" });
    });

    it("does not terminate anything recorded for a different app pid", () => {
      expect(decideAdoption(startingChild, { pidAlive: true, isDaemonProcess: true }, { parentPid: 100, recordedParentPid: 99 })).toMatchObject({ action: "drop", reason: "other-app" });
    });
  });

  it("drops everything recorded for a different app pid, even a verified daemon", () => {
    const decision = decideAdoption(child, alive({ pid: 11, mode: "child", sessionId: "s1" }), { parentPid: 100, recordedParentPid: 99 });
    expect(decision).toMatchObject({ action: "drop", reason: "other-app" });
  });
});

describe("adoption by a background Host", () => {
  const background = { parentPid: undefined, recordedParentPid: 99, backgroundBuildId: "build-a", recordedHostLifetime: "background" as const };
  const instance = { pid: 11, mode: "child" as const, sessionId: "s1" };

  it("adopts a verified daemon of its own build, whatever app pid the registry names", () => {
    expect(decideAdoption({ ...child, buildId: "build-a" }, alive(instance), background).action).toBe("adopt");
  });

  it("takes nothing an app-run Host recorded, even of its own build: those daemons end with that app", () => {
    expect(decideAdoption({ ...child, buildId: "build-a" }, alive(instance), { ...background, recordedHostLifetime: "app" })).toMatchObject({ action: "drop", reason: "other-app" });
    expect(decideAdoption({ ...child, buildId: "build-a" }, alive(instance), { ...background, recordedHostLifetime: undefined })).toMatchObject({ action: "drop", reason: "other-app" });
  });

  it("leaves alone a daemon of another build, or one recorded without a build, even one that never became ready", () => {
    expect(decideAdoption({ ...child, buildId: "build-b" }, alive(instance), background)).toMatchObject({ action: "drop", reason: "other-build" });
    expect(decideAdoption(child, alive(instance), background)).toMatchObject({ action: "drop", reason: "other-build" });
    expect(decideAdoption({ ...startingChild, buildId: "build-b" }, { pidAlive: true, isDaemonProcess: true }, background)).toMatchObject({ action: "drop", reason: "other-build" });
  });

  it("does not probe a daemon of another build", async () => {
    const probed: number[] = [];
    const state: RegistryState = { hostPid: 1, hostLifetime: "background", children: [{ sessionId: "s1", cwd: "/w", pid: 11, port: 5000, generation: 1, buildId: "build-b" }], generations: {} };
    const decisions = await planAdoption(state, { backgroundBuildId: "build-a" }, {
      isPidAlive: () => true,
      probeInstance: async (entry) => { probed.push(entry.pid); return instance; },
      isDaemonProcess: () => true,
    });
    expect(decisions).toMatchObject([{ action: "drop", reason: "other-build" }]);
    expect(probed).toEqual([]);
  });
});

describe("adoption plan", () => {
  const state: RegistryState = {
    hostPid: 1,
    parentPid: 99,
    primary: { pid: 10, port: 17631, ready: true },
    children: [
      { sessionId: "s1", cwd: "/w", pid: 11, port: 5000, generation: 2 },
      { sessionId: "dead", cwd: "/w", pid: 12, port: 5001, generation: 1 },
      { sessionId: "reused", cwd: "/w", pid: 13, port: 5002, generation: 1 },
    ],
    generations: {},
  };

  it("probes only live pids and decides each entry from its own probe", async () => {
    const probed: number[] = [];
    const decisions = await planAdoption(state, { parentPid: 99 }, {
      isPidAlive: (pid) => pid !== 12,
      isDaemonProcess: () => true,
      probeInstance: async (entry) => {
        probed.push(entry.pid);
        if (entry.pid === 13) return { pid: 999, mode: "child", sessionId: "reused" };
        return entry.role === "primary" ? { pid: 10, mode: "primary" } : { pid: entry.pid, mode: "child", sessionId: entry.sessionId };
      },
    });
    expect(probed.sort()).toEqual([10, 11, 13]);
    expect(decisions.map((decision) => [decision.entry.pid, decision.action === "adopt" ? "adopt" : decision.reason])).toEqual([
      [10, "adopt"], [11, "adopt"], [12, "pid-not-running"], [13, "instance-mismatch"],
    ]);
  });

  it("does not even connect when the registry belongs to another app pid", async () => {
    let probes = 0;
    const decisions = await planAdoption(state, { parentPid: 7 }, {
      isPidAlive: () => true,
      isDaemonProcess: () => true,
      probeInstance: async () => { probes += 1; return undefined; },
    });
    expect(probes).toBe(0);
    expect(decisions.every((decision) => decision.action === "drop" && decision.reason === "other-app")).toBe(true);
  });

  it("terminates the unready, probes only what has a port, and checks the process only when termination is possible", async () => {
    const mixed: RegistryState = {
      hostPid: 1,
      parentPid: 99,
      primary: { pid: 20, port: 17631, ready: false },
      children: [
        { sessionId: "starting", cwd: "/w", pid: 21, generation: 1 },
        { sessionId: "ready", cwd: "/w", pid: 22, port: 5000, generation: 1 },
      ],
      generations: {},
    };
    const probed: number[] = [];
    const checked: number[] = [];
    const decisions = await planAdoption(mixed, { parentPid: 99 }, {
      isPidAlive: () => true,
      isDaemonProcess: ({ pid }) => { checked.push(pid); return true; },
      probeInstance: async (entry) => {
        probed.push(entry.pid);
        return entry.role === "child" ? { pid: entry.pid, mode: "child", sessionId: entry.sessionId } : undefined;
      },
    });
    expect(decisions.map((decision) => [decision.entry.pid, decision.action])).toEqual([[20, "terminate"], [21, "terminate"], [22, "adopt"]]);
    expect(probed.sort()).toEqual([20, 22]);
    expect(checked.sort()).toEqual([20, 21]);
  });
});
