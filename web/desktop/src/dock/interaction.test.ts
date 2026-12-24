import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cycleOrder } from "../hud/shortcuts";
import type { DockSizePreset } from "../pending-tokens";
import { ExpansionState, autoScrollDirection, autoScrollTarget, canCompact, canStop, openAfterClick, openAfterCycle, openAfterNumber, presetAfterDrag, previewTarget, rowTitle, scrollFades } from "./interaction";

describe("expansion", () => {
  // parity: P04-013, P05-100
  it("opens after the pointer rested 0.2 s, and never later for one that only passed", () => {
    const passed = new ExpansionState();
    passed.update(true, false, 0);
    passed.advance(190);
    passed.update(false, false, 190);
    passed.advance(1_000);
    expect([passed.isExpanded, passed.deadline]).toEqual([false, undefined]);
    const rested = new ExpansionState();
    rested.update(true, false, 0);
    // Moving on over the dock does not start the wait again.
    rested.update(true, false, 150);
    rested.advance(199);
    expect(rested.isExpanded).toBe(false);
    rested.advance(200);
    expect(rested.isExpanded).toBe(true);
  });

  // parity: P04-014, P05-101
  it("closes 0.3 s after the pointer left, unless it came back", () => {
    const state = new ExpansionState();
    state.update(false, true, 0);
    state.update(false, false, 1_000);
    state.advance(1_299);
    state.update(true, false, 1_299);
    state.advance(5_000);
    expect(state.isExpanded).toBe(true);
    state.update(false, false, 6_000);
    state.advance(6_300);
    expect(state.isExpanded).toBe(false);
  });

  // parity: P04-015, P05-103
  it("opens at once while something holds it", () => {
    const state = new ExpansionState();
    state.update(false, true, 0);
    expect(state.isExpanded).toBe(true);
  });
});

// parity: P04-018, P04-019, P05-113
it("gives the name row to the alarm, the mail, the open Pickle, and while pointed at to the last cell", () => {
  const target = (input: Partial<Parameters<typeof previewTarget>[0]>) => previewTarget({ hovered: false, alarm: false, mail: false, openId: "a", last: undefined, ...input });
  expect(target({ alarm: true, mail: true })).toEqual({ kind: "alarm" });
  expect(target({ mail: true })).toEqual({ kind: "mail" });
  expect(target({})).toEqual({ kind: "session", id: "a" });
  expect(target({ hovered: true, mail: true, last: { kind: "archive" } })).toEqual({ kind: "archive" });
  expect(target({ hovered: true, mail: true })).toEqual({ kind: "mail" });
  expect(target({ openId: undefined })).toEqual({ kind: "newPickle" });
});

describe("the open card", () => {
  // parity: P04-048, P04-051, P05-068
  it("toggles by click and by the number of a visible row", () => {
    expect([openAfterClick(undefined, "a"), openAfterClick("a", "a"), openAfterClick("a", "b")]).toEqual(["a", undefined, "b"]);
    const ids = Array.from({ length: 12 }, (_, index) => `p${index + 1}`);
    expect([openAfterNumber(undefined, ids, 9), openAfterNumber("p2", ids, 2), openAfterNumber("p2", ids, 10), openAfterNumber("p1", ["p1"], 4)]).toEqual(["p9", undefined, "p2", "p1"]);
  });

  // parity: P04-052, P05-070
  it("cycles with wrap-around, from the first going forward and the last going back", () => {
    const ids = ["a", "b", "c"];
    expect([openAfterCycle(undefined, ids, 1), openAfterCycle(undefined, ids, -1), openAfterCycle("c", ids, 1), openAfterCycle("a", ids, -1), openAfterCycle("a", [], 1)]).toEqual(["a", "c", "a", "c", "a"]);
  });

  const folder = fileURLToPath(new URL("../../../../contracts/dock-order/", import.meta.url));
  // parity: P04-052, P05-070, P05-123
  it.each(readdirSync(folder).filter((name) => name.endsWith(".json")))("cycles in the order of contracts/dock-order/%s", (name) => {
    const fixture = JSON.parse(readFileSync(folder + name, "utf8")) as { layout: { entries: Array<{ kind: "session"; id: string } | { kind: "group"; group: { id: string; name: string; colorRaw: number; isCollapsed: boolean; memberSessionIDs: string[] } }> }; activeSessionIds: string[]; cycleSessionIds: string[] };
    const layout = { entries: fixture.layout.entries.map((entry) => (entry.kind === "session" ? entry : { kind: "group" as const, group: { ...entry.group, memberIds: entry.group.memberSessionIDs } })) };
    expect(cycleOrder(layout, fixture.activeSessionIds)).toEqual(fixture.cycleSessionIds);
  });
});

// parity: P04-057, P05-061
it("offers compacting once a turn ended and stopping until then", () => {
  const statuses = ["queued", "running", "waiting_for_input", "blocked", "completed", "failed", "cancelled"] as const;
  expect(statuses.filter(canCompact)).toEqual(["blocked", "completed", "failed", "cancelled"]);
  expect(statuses.filter(canStop)).toEqual(["queued", "running", "waiting_for_input", "blocked"]);
});

// parity: P04-024
it("names a Pickle by its title, then its folder on either system", () => {
  expect([rowTitle({ title: "  Fix  ", cwd: "/x" }), rowTitle({ title: " ", cwd: "/Users/me/shop/" }), rowTitle({ title: "", cwd: "C:\\work\\shop" }), rowTitle({ title: "" })]).toEqual(["Fix", "shop", "shop", ""]);
});

describe("the resize tab", () => {
  const drag = (dx: number, start: DockSizePreset, current: DockSizePreset = start) => presetAfterDrag(start, current, { x: dx, y: 0 }, "right");

  // parity: P04-124, P05-107
  it("takes 40 points of travel per size and 20 more to go back", () => {
    expect([-39, -40, 40, 7, -400, 400].map((dx) => drag(dx, "medium"))).toEqual(["medium", "large", "small", "medium", "large", "small"]);
    expect([drag(-80, "small"), drag(80, "large")]).toEqual(["large", "small"]);
    expect([-39.5, -21, -19].map((dx) => drag(dx, "medium", "large"))).toEqual(["large", "large", "medium"]);
    expect([39, 19].map((dx) => drag(dx, "medium", "small"))).toEqual(["small", "medium"]);
  });

  // parity: P04-124
  it("grows toward the screen's interior on every edge", () => {
    const grown = (["left", "right", "top", "bottom"] as const).map((side) => presetAfterDrag("medium", "medium", { left: { x: 40, y: 0 }, right: { x: -40, y: 0 }, top: { x: 0, y: 40 }, bottom: { x: 0, y: -40 } }[side], side));
    expect(grown).toEqual(["large", "large", "large", "large"]);
    expect(presetAfterDrag("medium", "medium", { x: 400, y: 0 }, "bottom")).toBe("medium");
  });
});

describe("a long list", () => {
  // parity: P04-105, P05-125
  it("fades only an end that hides rows", () => {
    expect([scrollFades(0, 300, 300), scrollFades(0, 900, 300), scrollFades(200, 900, 300), scrollFades(600, 900, 300)]).toEqual([
      { leading: false, trailing: false }, { leading: false, trailing: true }, { leading: true, trailing: true }, { leading: true, trailing: false },
    ]);
  });

  // parity: P04-097, P05-133
  it("scrolls under a drag within 24 points of such an end, to the first row past it", () => {
    const viewport = { lower: 100, upper: 300 };
    expect([[290, 0], [105, 0], [105, 120], [200, 120], [290, 400]].map(([cursor, offset]) => autoScrollDirection(cursor!, viewport, offset!, 600))).toEqual([1, 0, -1, 0, 0]);
    const centers = new Map([["a", 60], ["b", 90], ["c", 150], ["d", 310], ["e", 340]]);
    expect([autoScrollTarget(1, viewport, centers), autoScrollTarget(-1, viewport, centers)]).toEqual(["d", "b"]);
  });
});
