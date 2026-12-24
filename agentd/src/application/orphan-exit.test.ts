import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OrphanExitWatch, parseOrphanExitMs, sameBuildHostHoldsFolder } from "./orphan-exit.js";
import { orphanExitBlocker, type IdleReleaseFacts } from "./child-idle-eligibility.js";
import type { PickyAgentSession } from "../protocol.js";

function watch(state: { hostAlive: boolean; linked: boolean; blocker?: string; now: number; isHost?: boolean }) {
  let orphaned = 0;
  const w = new OrphanExitWatch({
    hostPid: 1, orphanMs: 600_000, isPidAlive: () => state.hostAlive, isHostProcess: () => state.isHost ?? true, hostLinked: () => state.linked, blocker: () => state.blocker,
    onOrphaned: () => { orphaned += 1; }, now: () => state.now, log: () => {},
  });
  return { w, orphaned: () => orphaned };
}

describe("the orphan rule", () => {
  it("ends an idle daemon after ten minutes with neither its Host nor any Host's link", () => {
    const state = { hostAlive: false, linked: false, now: 0 };
    const { w, orphaned } = watch(state);
    w.check();
    state.now = 599_999;
    w.check();
    expect(orphaned()).toBe(0);
    state.now = 600_000;
    w.check();
    w.check();
    expect(orphaned()).toBe(1);
  });

  it("starts the clock again when a Host links to it meanwhile", () => {
    const state = { hostAlive: false, linked: false, now: 0 };
    const { w, orphaned } = watch(state);
    w.check();
    state.now = 500_000;
    state.linked = true;
    w.check();
    state.linked = false;
    state.now = 700_000;
    w.check();
    state.now = 1_200_000;
    w.check();
    expect(orphaned()).toBe(0);
    state.now = 1_300_000;
    w.check();
    expect(orphaned()).toBe(1);
  });

  it("waits while the daemon works and ends it once it is idle", () => {
    const state: { hostAlive: boolean; linked: boolean; blocker?: string; now: number } = { hostAlive: false, linked: false, blocker: "status running", now: 0 };
    const { w, orphaned } = watch(state);
    w.check();
    state.now = 3_600_000;
    w.check();
    expect(orphaned()).toBe(0);
    state.blocker = undefined;
    w.check();
    expect(orphaned()).toBe(1);
  });

  it("never runs while the Host that started it is alive", () => {
    const state = { hostAlive: true, linked: false, now: 0 };
    const { w, orphaned } = watch(state);
    w.check();
    state.now = 10_000_000;
    w.check();
    expect(orphaned()).toBe(0);
  });

  it("does not take a pid the system gave to another process for its Host", () => {
    const state = { hostAlive: true, isHost: false, linked: false, now: 0 };
    const { w, orphaned } = watch(state);
    w.check();
    state.now = 600_000;
    w.check();
    expect(orphaned()).toBe(1);
  });

  it("keeps the same clock where the Host has to be asked, and asks once at a time", async () => {
    const state = { now: 0, hostAnswers: true };
    const answers: Array<() => void> = [];
    let orphaned = 0;
    const asked = new OrphanExitWatch({
      hostPid: 1, orphanMs: 1_000, isPidAlive: () => true, hostLinked: () => false, blocker: () => undefined,
      isHostProcess: () => new Promise((resolve) => { const answer = state.hostAnswers; answers.push(() => resolve(answer)); }),
      onOrphaned: () => { orphaned += 1; }, now: () => state.now, log: () => {},
    });
    const round = async (at: number): Promise<void> => {
      state.now = at;
      asked.check();
      asked.check();
      expect(answers).toHaveLength(1);
      answers.pop()?.();
      await new Promise((done) => setImmediate(done));
    };
    await round(0);
    await round(5_000);
    expect(orphaned).toBe(0);
    state.hostAnswers = false;
    await round(6_000);
    await round(6_999);
    expect(orphaned).toBe(0);
    await round(7_000);
    expect(orphaned).toBe(1);
  });

  it("reads its test override, and ten minutes otherwise", () => {
    expect(parseOrphanExitMs("2000")).toBe(2000);
    expect(parseOrphanExitMs(undefined)).toBe(600_000);
    expect(parseOrphanExitMs("0")).toBe(600_000);
    expect(parseOrphanExitMs("soon")).toBe(600_000);
  });
});

describe("what keeps an orphaned Pickle child up", () => {
  const facts = (session: Partial<PickyAgentSession>, asyncBlocker?: string): IdleReleaseFacts => ({
    session: () => ({ id: "s1", status: "completed", ...session }) as PickyAgentSession,
    asyncBlocker: () => asyncBlocker,
    inputInFlight: () => false,
    terminalTailEnabled: () => false,
    completionForwardInFlight: () => false,
    reloadInFlight: () => false,
    piSessionFileExists: () => false,
  });

  it("is nothing for a child that never got its session", () => {
    expect(orphanExitBlocker({ ...facts({}), session: () => undefined })).toBeUndefined();
  });

  it("is its work, not its archive state, its async tracking, or its Pi session file", () => {
    expect(orphanExitBlocker(facts({ archived: true }))).toBeUndefined();
    expect(orphanExitBlocker(facts({}, "not async-tracked"))).toBeUndefined();
    expect(orphanExitBlocker(facts({ status: "running" }))).toBe("status running");
    expect(orphanExitBlocker(facts({ archived: true, status: "running" }))).toBe("status running");
    expect(orphanExitBlocker(facts({}, "runtime busy or async work outstanding"))).toBe("runtime busy or async work outstanding");
  });
});

describe("a Host of the daemon's own build holding the folder", () => {
  const effects = { isPidAlive: (pid: number) => pid === 100, isHostProcess: (pid: number) => pid === 100 };
  const folder = (fields: Record<string, unknown>): string => {
    const dir = mkdtempSync(join(tmpdir(), "picky-orphan-owner-"));
    writeFileSync(join(dir, "agentd-connection.json"), JSON.stringify(fields));
    return dir;
  };

  it("counts only a live background Host of the same build", () => {
    expect(sameBuildHostHoldsFolder(folder({ pid: 100, hostLifetime: "background", hostBuildId: "b1" }), "b1", effects)).toBe(true);
    expect(sameBuildHostHoldsFolder(folder({ pid: 100, hostLifetime: "background", hostBuildId: "b2" }), "b1", effects)).toBe(false);
    expect(sameBuildHostHoldsFolder(folder({ pid: 100, hostLifetime: "app", hostBuildId: "b1" }), "b1", effects)).toBe(false);
    expect(sameBuildHostHoldsFolder(folder({ pid: 200, hostLifetime: "background", hostBuildId: "b1" }), "b1", effects)).toBe(false);
    expect(sameBuildHostHoldsFolder(folder({ pid: 100, hostLifetime: "background", hostBuildId: "b1" }), undefined, effects)).toBe(false);
  });
});
