import { describe, expect, it } from "vitest";
import { OrphanExitWatch, parseOrphanExitMs } from "./orphan-exit.js";

function watch(state: { hostAlive: boolean; linked: boolean; blocker?: string; now: number }) {
  let orphaned = 0;
  const w = new OrphanExitWatch({
    hostPid: 1, orphanMs: 600_000, isPidAlive: () => state.hostAlive, hostLinked: () => state.linked, blocker: () => state.blocker,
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

  it("reads its test override, and ten minutes otherwise", () => {
    expect(parseOrphanExitMs("2000")).toBe(2000);
    expect(parseOrphanExitMs(undefined)).toBe(600_000);
    expect(parseOrphanExitMs("0")).toBe(600_000);
    expect(parseOrphanExitMs("soon")).toBe(600_000);
  });
});
