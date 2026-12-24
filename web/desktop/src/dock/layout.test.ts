import { describe, expect, it } from "vitest";
import { DOCK, DOCK_SIZE_PRESETS, dockMetrics } from "../pending-tokens";
import { dockGroup } from "../testing/recordings";
import { horizontalNotchLength, listLength, minimizedButtonOrigin, overflowLayout, projectDock, railCrossSize, railLayout, scrollTargetId, shortcutSessionIds, withCollapse, type DockEntry, type DockLayout } from "./layout";

const session = (id: string): DockEntry => ({ kind: "session", id });
const group = (id: string, memberIds: string[], isCollapsed = false): DockEntry => ({ kind: "group", group: dockGroup(id, memberIds, { isCollapsed }) });
const layout = (...entries: DockEntry[]): DockLayout => ({ entries });

describe("projection", () => {
  // parity: P04-059, P04-063
  it("follows the layout, hides archived Pickles, keeps empty groups, and puts unknown Pickles at the end", () => {
    const projection = projectDock(layout(session("gone"), group("g", ["x", "a"]), group("empty", []), session("b")), ["new", "a", "b"]);
    expect(projection.slots).toEqual([
      { kind: "group", id: "g" },
      { kind: "session", id: "a", container: { kind: "group", id: "g", memberIndex: 1 } },
      { kind: "group", id: "empty" },
      { kind: "session", id: "b", container: { kind: "topLevel", index: 3 } },
      { kind: "session", id: "new", container: { kind: "topLevel", index: 4 } },
    ]);
  });

  // parity: P04-051, P05-069
  it("numbers the visible rows only", () => {
    expect(shortcutSessionIds(projectDock(layout(group("closed", ["a", "b"], true), session("c"), group("open", ["d"])), ["a", "b", "c", "d"]))).toEqual(["c", "d"]);
  });

  // parity: P04-106
  it("reveals the header of the folded group that hides a Pickle", () => {
    const projection = projectDock(layout(group("closed", ["a"], true), session("b")), ["a", "b"]);
    expect([scrollTargetId(projection, "a"), scrollTargetId(projection, "b"), scrollTargetId(projection, "z")]).toEqual(["group:closed", "session:b", undefined]);
  });

  // parity: P05-138
  it("folds per display over the Host's default", () => {
    const folded = withCollapse([group("a", [], true), group("b", [])], { a: false });
    expect(folded.entries.map((entry) => entry.kind === "group" && entry.group.isCollapsed)).toEqual([false, false]);
  });
});

describe("rail length", () => {
  const ids = ["a", "b", "c", "d"];

  // parity: P04-064, P04-074
  it("adds an expanded group's rows, its card's margins, and one placeholder for an empty group", () => {
    const metrics = dockMetrics("medium");
    const length = (isCollapsed: boolean, members = ["b", "c"]): number => listLength(projectDock(layout(session("a"), group("g", members, isCollapsed), session("d")), ids), "vertical", metrics);
    const card = 2 * DOCK.groupCardOuterGap + DOCK.groupCardInnerBottom - DOCK.groupCardOuterGap;
    expect(length(false) - length(true)).toBe(2 * (metrics.rowHeight + DOCK.rowSpacing) + card);
    // b and c are loose here and come after the group.
    expect(length(false, []) - length(true, [])).toBe(metrics.rowHeight + DOCK.rowSpacing + card);
  });

  // parity: P05-110, P05-112
  it("sizes rows, cells and lanes by preset and grows them with the text, never below their base", () => {
    const table = DOCK_SIZE_PRESETS.map((preset) => dockMetrics(preset));
    expect(table.map(({ listWidth, iconColumnWidth, rowHeight, rowGlyphSide, horizontalCellSide, titleFontSize }) => [listWidth, iconColumnWidth, rowHeight, rowGlyphSide, horizontalCellSide, titleFontSize]))
      .toEqual([[112, 28, 27, 15, 36, 12], [168, 36, 28, 15, 36, 13], [200, 36, 38, 16, 47, 13]]);
    expect(dockMetrics("medium", 1.3)).toMatchObject({ rowHeight: 37, groupHeaderHeight: 34, horizontalCellSide: 45, horizontalPreviewHeight: 39 });
    expect(dockMetrics("medium", 0.9).rowHeight).toBe(28);
    expect([railCrossSize("left", table[0]!), railCrossSize("top", table[2]!)]).toEqual([112, 77]);
  });

  // parity: P04-104
  it("stops at the room it has and hands the rest to the list", () => {
    expect(overflowLayout(500, 500, 90)).toEqual({ railLength: 500, viewportLength: 410, needsScroll: false });
    expect(overflowLayout(501, 500, 90)).toEqual({ railLength: 500, viewportLength: 410, needsScroll: true });
    expect(overflowLayout(-5, -1, 90)).toEqual({ railLength: 0, viewportLength: 0, needsScroll: false });
  });

  // parity: P04-100, P05-135
  it("is never shorter during a drag than before it", () => {
    const metrics = dockMetrics("medium");
    const [before, over] = [projectDock(layout(session("a"), session("b")), ["a", "b"]), projectDock(layout(session("b")), ["b"])];
    expect(railLayout(over, "right", metrics, 900, undefined, listLength(before, "vertical", metrics)).railLength).toBe(railLayout(before, "right", metrics, 900).railLength);
  });
});

// parity: P04-008
it("fits a horizontal end's notch into the straight part of that edge", () => {
  for (const preset of DOCK_SIZE_PRESETS) for (const scale of [1, 1.3]) {
    const cell = dockMetrics(preset, scale).horizontalCellSide;
    const notch = horizontalNotchLength(cell);
    expect(notch).toBeGreaterThanOrEqual(23);
    expect(notch).toBeLessThanOrEqual(cell - 2 * Math.min(14, (cell - 23) / 2));
  }
});

// parity: P04-126
it("puts the restore button where the handle was, on every edge", () => {
  const metrics = dockMetrics("medium");
  expect(minimizedButtonOrigin("right", metrics, { width: 168, height: 300 })).toEqual({ x: 134, y: -8 });
  expect(minimizedButtonOrigin("left", metrics, { width: 168, height: 300 })).toEqual({ x: 2, y: -8 });
  // S has a lane narrower than the button, which stays within the rail.
  expect(minimizedButtonOrigin("right", dockMetrics("small"), { width: 112, height: 300 }).x).toBe(80);
  expect(minimizedButtonOrigin("bottom", metrics, { width: 400, height: 66 })).toEqual({ x: -6, y: 32 });
});
