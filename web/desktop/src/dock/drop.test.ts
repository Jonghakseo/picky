import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { dockGroup } from "../testing/recordings";
import { groupPlacement, groupPreview, placeGroup, placeSession, pullOutDistance, pullOutThreshold, resolveDrop, resolveGroupDrop, sessionDestination, sessionPreview, structureChanged, type AxisExtent, type DockPlacement } from "./drop";
import { projectDock, type DockContainer, type DockEntry, type DockLayout } from "./layout";
import { dockMetrics } from "../tokens";

const session = (id: string): DockEntry => ({ kind: "session", id });
const group = (id: string, memberIds: string[], isCollapsed = false): DockEntry => ({ kind: "group", group: dockGroup(id, memberIds, { isCollapsed }) });
const top = (index: number): DockContainer => ({ kind: "topLevel", index });
const inside = (id: string, memberIndex: number): DockContainer => ({ kind: "group", id, memberIndex });

/* The Host's own fixtures: contracts/dock-layout/moves. */
interface MoveFixture {
  layout: { entries: Array<{ kind: "session"; id: string } | { kind: "group"; group: { id: string; name: string; colorRaw: number; memberSessionIDs: string[]; isCollapsed: boolean } }> };
  sessionMoves: Array<{ sessionId: string; destination: { kind: "topLevel"; index: number } | { kind: "group"; groupId: string; memberIndex: number }; anchor: { kind: string; groupId?: string; placement: DockPlacement }; expected: string[] }>;
  groupMoves: Array<{ groupId: string; toTopLevelIndex: number; anchor: DockPlacement; expected: string[] }>;
}
const folder = fileURLToPath(new URL("../../../../contracts/dock-layout/moves/", import.meta.url));
const describeLayout = ({ entries }: DockLayout): string[] => entries.map((entry) => (entry.kind === "session" ? entry.id : `${entry.group.id}[${entry.group.memberIds.join(",")}]`));

// parity: P04-086, P04-087, P05-129, P05-136
describe.each(readdirSync(folder).filter((name) => name.endsWith(".json")))("contracts/dock-layout/moves/%s", (name) => {
  const fixture = JSON.parse(readFileSync(folder + name, "utf8")) as MoveFixture;
  const layout: DockLayout = { entries: fixture.layout.entries.map((entry) => (entry.kind === "session" ? entry : { kind: "group", group: { id: entry.group.id, name: entry.group.name, colorRaw: entry.group.colorRaw, isCollapsed: entry.group.isCollapsed, memberIds: entry.group.memberSessionIDs } })) };

  // parity: P22-016
  it("names every session move by its neighbour and previews what the Host will store", () => {
    expect(fixture.sessionMoves.length).toBeGreaterThan(0);
    for (const { sessionId, destination, anchor, expected } of fixture.sessionMoves) {
      const container = destination.kind === "topLevel" ? top(destination.index) : inside(destination.groupId, destination.memberIndex);
      const anchored = sessionDestination(layout, sessionId, container)!;
      expect(anchored, JSON.stringify({ sessionId, destination })).toEqual({ ...(anchor.groupId ? { groupId: anchor.groupId } : {}), placement: anchor.placement });
      expect(describeLayout(placeSession(layout, sessionId, anchored))).toEqual(expected);
      expect(describeLayout(sessionPreview(layout, sessionId, container))).toEqual(expected);
    }
  });

  it("does the same for whole groups", () => {
    for (const { groupId, toTopLevelIndex, anchor, expected } of fixture.groupMoves) {
      expect(groupPlacement(layout, groupId, toTopLevelIndex)).toEqual(anchor);
      expect(describeLayout(placeGroup(layout, groupId, anchor))).toEqual(expected);
      expect(describeLayout(groupPreview(layout, groupId, toTopLevelIndex))).toEqual(expected);
    }
  });
});

// parity: P04-089
it("keeps the gap where it was over a folded group and opens one in an expanded group", () => {
  const layout = { entries: [session("a"), group("closed", ["b"], true), group("open", ["c"])] };
  expect(sessionPreview(layout, "a", inside("closed", 0))).toBe(layout);
  expect(describeLayout(sessionPreview(layout, "a", inside("open", 1)))).toEqual(["closed[b]", "open[c,a]"]);
});

interface Geometry {
  centers?: Record<string, number>;
  headers?: Record<string, AxisExtent>;
  extents?: Record<string, AxisExtent>;
}
function resolve(entries: DockEntry[], sessionId: string, cursor: number, geometry: Geometry, activeIds: string[], slotPitch = 100): DockContainer | undefined {
  const layout = { entries };
  const reference = {
    projection: projectDock(layout, activeIds),
    centers: new Map(Object.entries(geometry.centers ?? {})),
    headers: new Map(Object.entries(geometry.headers ?? {})),
    extents: new Map(Object.entries(geometry.extents ?? {})),
  };
  return resolveDrop({ sessionId, cursor, layout, reference, activeIds: new Set(activeIds), slotPitch });
}

describe("where a row lands", () => {
  const header = (center: number): AxisExtent => ({ lower: center - 27, upper: center + 27 });

  // parity: P04-088, P05-131
  it("joins the group whose header it is over, up to the header's edge", () => {
    const entries = [session("loose"), group("g", [])];
    expect(resolve(entries, "loose", 127, { centers: { loose: 0 }, headers: { g: header(100) } }, ["loose"])).toEqual(inside("g", 0));
    expect(resolve(entries, "loose", 128, { centers: { loose: 0 }, headers: { g: header(100) } }, ["loose"])).toEqual(top(2));
  });

  // parity: P04-092
  it("lands before the first visible member, after the archived ones ahead of it", () => {
    expect(resolve([session("loose"), group("g", ["archived", "active"], true)], "loose", 100, { centers: { loose: 0 }, headers: { g: header(100) } }, ["loose", "active"])).toEqual(inside("g", 1));
  });

  // parity: P04-091
  it("goes to the very top or end past the first and last visible entries", () => {
    const rows = [session("a"), session("b")];
    const centers = { a: 0, b: 100 };
    expect(resolve(rows, "a", 180, { centers }, ["a", "b"])).toEqual(top(2));
    expect(resolve(rows, "b", -80, { centers }, ["a", "b"])).toEqual(top(0));
    expect(resolve([group("g", []), session("b")], "b", -45, { centers: { b: 100 }, headers: { g: header(0) } }, ["b"])).toEqual(top(0));
    // An archived entry at the edge of the layout is not an edge of the dock.
    expect(resolve([session("hidden"), group("g", []), session("b")], "b", 20, { centers: { b: 100 }, headers: { g: header(0) } }, ["b"])).toEqual(inside("g", 0));
    expect(resolve([session("h1"), ...rows, session("h2")], "a", 180, { centers }, ["a", "b"])).toEqual(top(4));
  });

  // parity: P04-090, P05-131
  it("lands between two groups when dropped in the gap between them", () => {
    const entries = [group("left", ["x"], true), group("right", ["y"], true), session("a")];
    const geometry = {
      centers: { a: 260 }, headers: { left: { lower: 0, upper: 50 }, right: { lower: 60, upper: 110 } },
      extents: { "group:left": { lower: 0, upper: 50 }, "group:right": { lower: 60, upper: 110 }, "session:a": { lower: 235, upper: 285 } },
    };
    expect(resolve(entries, "a", 55, geometry, ["a", "x", "y"], 50)).toEqual(top(1));
    expect(resolve(entries, "a", 48, geometry, ["a", "x", "y"], 50)).toEqual(inside("left", 0));
  });

  // parity: P04-091
  it("inserts at an expanded group's start and end within 0.4 of a row, and leaves it only past its last member", () => {
    const entries = [session("a"), group("g", ["b", "c"])];
    const geometry = {
      centers: { a: 15, b: 85, c: 115 }, headers: { g: { lower: 40, upper: 66 } },
      extents: { "session:a": { lower: 0, upper: 30 }, "group:g": { lower: 40, upper: 132 } },
    };
    const active = ["a", "b", "c"];
    expect(resolve(entries, "a", 74, geometry, active, 31)).toEqual(inside("g", 0));
    expect(resolve(entries, "a", 126, geometry, active, 31)).toEqual(inside("g", 2));
    expect(resolve(entries, "a", 133, geometry, active, 31)).toEqual(top(2));
    // A member is taken out past the same edge.
    expect(resolve(entries, "b", 133, geometry, active, 31)).toEqual(top(2));
  });
});

// parity: P04-093, P05-130
it("moves a group to the entry whose captured center is nearest", () => {
  const layout = { entries: [session("a"), group("g", ["b"]), session("c")] };
  const reference = { projection: projectDock(layout, ["a", "b", "c"]), centers: new Map(), headers: new Map(), extents: new Map([["session:a", { lower: 0, upper: 28 }], ["group:g", { lower: 33, upper: 92 }], ["session:c", { lower: 97, upper: 125 }]]) };
  expect([10, 60, 100].map((cursor) => resolveGroupDrop(cursor, layout, reference))).toEqual([0, 1, 2]);
});

// parity: P04-098, P05-134
it("notices when the top level is no longer the one the drag began on", () => {
  const projection = projectDock({ entries: [session("a"), group("g", ["b"])] }, ["a", "b"]);
  const reference = { projection, centers: new Map(), headers: new Map(), extents: new Map() };
  expect(structureChanged(reference, projectDock({ entries: [session("a"), group("g", ["b"], true)] }, ["a", "b"]))).toBe(false);
  expect(structureChanged(reference, projectDock({ entries: [group("g", ["b"]), session("a")] }, ["a", "b"]))).toBe(true);
});

// parity: P04-095, P05-132
it("measures a pull-out away from the dock's own edge, half the rail and 40 more", () => {
  expect((["left", "right", "top", "bottom"] as const).map((side) => pullOutDistance({ x: 30, y: 20 }, side))).toEqual([30, -30, 20, -20]);
  expect([pullOutThreshold("right", dockMetrics("medium")), pullOutThreshold("bottom", dockMetrics("medium"))]).toEqual([124, 58]);
});
