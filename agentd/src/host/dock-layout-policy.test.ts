import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DOCK_GROUP_COLOR,
  DOCK_GROUP_COLORS,
  pickNewGroupColor,
  DockLayoutSchema,
  EMPTY_DOCK_LAYOUT,
  addSessionsToGroup,
  allKnownSessionIds,
  appendNewSessionIfMissing,
  containerOfSession,
  createGroup,
  expandingAllGroups,
  groupsOf,
  moveGroup,
  moveGroupAnchored,
  moveSession,
  moveSessionAnchored,
  pruneUnknownSessions,
  reconcile,
  seedLayout,
  removeGroup,
  removeSession,
  removeSessionsFromGroups,
  renameGroup,
  setGroupCollapsed,
  setGroupColor,
  type DockEntry,
  type DockGroup,
  type DockLayout,
  type DockPlacement,
} from "./dock-layout-policy.js";

const s = (id: string): DockEntry => ({ kind: "session", id });
const g = (id: string, members: string[] = [], overrides: Partial<DockGroup> = {}): DockEntry => ({
  kind: "group",
  group: { id, name: id, colorRaw: DEFAULT_DOCK_GROUP_COLOR, memberSessionIDs: members, isCollapsed: false, ...overrides },
});
const layout = (...entries: DockEntry[]): DockLayout => ({ entries });

/** Compact view for assertions: `a`, or `G1[b,c]`. */
function shape(value: DockLayout): string[] {
  return value.entries.map((entry) => (entry.kind === "session" ? entry.id : `${entry.group.id}[${entry.group.memberSessionIDs.join(",")}]`));
}

describe("dock layout contract fixtures", () => {
  const directory = join(process.cwd(), "..", "contracts", "dock-layout");
  const names = readdirSync(directory).filter((name) => name.endsWith(".json"));

  it("covers the empty, flat, grouped and collapsed shapes", () => {
    expect(names.sort()).toEqual(["collapsed-group.json", "empty.json", "groups-with-members.json", "sessions-only.json"]);
  });

  it.each(names)("%s parses and serializes back to the same JSON", (name) => {
    const json = JSON.parse(readFileSync(join(directory, name), "utf8")) as unknown;
    const parsed = DockLayoutSchema.parse(json);
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(json);
  });

  it("rejects an entry kind this build does not know, as the Swift decoder does", () => {
    expect(DockLayoutSchema.safeParse({ entries: [{ kind: "divider" }] }).success).toBe(false);
  });
});

describe("reconcile", () => {
  // parity: P22-024
  it("appends brand-new active sessions at the bottom, newest last", () => {
    const { layout: next, changed } = reconcile(layout(s("old")), { activeSessionIds: ["new-2", "new-1", "old"] });
    expect(shape(next)).toEqual(["old", "new-1", "new-2"]);
    expect(changed).toBe(true);
  });

  // parity: P22-028
  it("prunes sessions that no longer exist, at the top level and inside groups", () => {
    const { layout: next } = reconcile(layout(s("a"), s("gone"), g("G", ["b", "gone-too"])), { activeSessionIds: ["b", "a"] });
    expect(shape(next)).toEqual(["a", "G[b]"]);
  });

  // parity: P22-025
  it("keeps an archived group member in its slot, so restoring it returns it to the group", () => {
    const start = layout(g("G", ["a", "archived", "b"]));
    const { layout: next, changed } = reconcile(start, { activeSessionIds: ["a", "b"], archivedSessionIds: ["archived"] });
    expect(shape(next)).toEqual(["G[a,archived,b]"]);
    expect(changed).toBe(false);
  });

  // parity: P22-026
  it("drops an archived top-level session and appends it again on restore", () => {
    const archived = reconcile(layout(s("a"), s("b")), { activeSessionIds: ["a"], archivedSessionIds: ["b"] }).layout;
    expect(shape(archived)).toEqual(["a"]);
    const restored = reconcile(archived, { activeSessionIds: ["b", "a"] }).layout;
    expect(shape(restored)).toEqual(["a", "b"]);
  });

  it("changes nothing, and says so, when the layout already matches", () => {
    const start = layout(s("a"), g("G", ["b"]));
    const result = reconcile(start, { activeSessionIds: ["b", "a"] });
    expect(result.changed).toBe(false);
    expect(result.layout).toBe(start);
  });

  it("seeds an empty layout from the legacy drag order, then appends what it did not know", () => {
    const { layout: next } = reconcile(EMPTY_DOCK_LAYOUT, { activeSessionIds: ["c", "b", "a"], legacyManualOrder: ["a", "b", "ghost"] });
    expect(shape(next)).toEqual(["b", "a", "c"]);
  });

  it("does not replay the legacy order onto a layout that already has entries", () => {
    const { layout: next } = reconcile(layout(s("x")), { activeSessionIds: ["x", "y"], legacyManualOrder: ["y", "x"] });
    expect(shape(next)).toEqual(["x", "y"]);
  });

  it("prunes top level and groups through pruneUnknownSessions the same way", () => {
    const { layout: next, changed } = pruneUnknownSessions(layout(s("a"), g("G", ["b", "c"])), { universe: new Set(["a", "b"]) });
    expect(shape(next)).toEqual(["a", "G[b]"]);
    expect(changed).toBe(true);
  });

  it("appendNewSessionIfMissing ignores a session that is already grouped", () => {
    const start = layout(g("G", ["a"]));
    expect(appendNewSessionIfMissing(start, "a")).toEqual({ layout: start, changed: false });
  });
});

describe("group operations", () => {
  it("creates an expanded group in the given colour with a trimmed name at the bottom", () => {
    const next = createGroup(layout(s("a")), { id: "G", name: "  Work  ", colorRaw: DOCK_GROUP_COLORS.blue });
    expect(shape(next)).toEqual(["a", "G[]"]);
    expect(groupsOf(next)[0]).toEqual({ id: "G", name: "Work", colorRaw: DOCK_GROUP_COLORS.blue, memberSessionIDs: [], isCollapsed: false });
  });

  // parity: P22-007
  it("picks a new group's colour among the accents no group uses yet, never gray", () => {
    const used = layout(g("A", [], { colorRaw: DOCK_GROUP_COLORS.teal }), g("B", [], { colorRaw: DOCK_GROUP_COLORS.red }));
    const picks = new Set([0, 0.2, 0.4, 0.6, 0.8, 0.999].map((r) => pickNewGroupColor(used, () => r)));
    expect(picks).toEqual(new Set([DOCK_GROUP_COLORS.amber, DOCK_GROUP_COLORS.blue, DOCK_GROUP_COLORS.pink, DOCK_GROUP_COLORS.purple]));
    const empty = new Set([0, 0.2, 0.4, 0.6, 0.8, 0.999].map((r) => pickNewGroupColor(layout(), () => r)));
    expect(empty.has(DOCK_GROUP_COLORS.gray)).toBe(false);
    expect(empty.size).toBe(6);
  });

  // parity: P22-007
  it("falls back to the least used accent once every accent is taken", () => {
    const accents = [DOCK_GROUP_COLORS.teal, DOCK_GROUP_COLORS.amber, DOCK_GROUP_COLORS.blue, DOCK_GROUP_COLORS.pink, DOCK_GROUP_COLORS.purple, DOCK_GROUP_COLORS.red];
    const groups = accents.map((colorRaw, index) => g(`G${index}`, [], { colorRaw }));
    groups.push(g("X", [], { colorRaw: DOCK_GROUP_COLORS.teal }), g("Y", [], { colorRaw: DOCK_GROUP_COLORS.gray }));
    const picks = new Set([0, 0.3, 0.6, 0.999].map((r) => pickNewGroupColor(layout(...groups), () => r)));
    expect(picks.has(DOCK_GROUP_COLORS.teal)).toBe(false);
    expect(picks.has(DOCK_GROUP_COLORS.gray)).toBe(false);
  });

  it("takes deduplicated members out of their previous containers, in request order", () => {
    const next = createGroup(layout(s("a"), g("Old", ["b", "c"]), s("d")), { id: "G", memberSessionIds: ["c", "a", "c", "fresh"], colorRaw: DOCK_GROUP_COLORS.teal });
    expect(shape(next)).toEqual(["Old[b]", "d", "G[c,a,fresh]"]);
  });

  it("renames with a trimmed name, recolours, and sets the stored collapsed default", () => {
    let next = layout(g("G", [], { isCollapsed: true }));
    next = renameGroup(next, "G", "  Renamed ");
    next = setGroupColor(next, "G", DOCK_GROUP_COLORS.amber);
    next = setGroupCollapsed(next, "G", false);
    expect(groupsOf(next)[0]).toMatchObject({ name: "Renamed", colorRaw: 1, isCollapsed: false });
  });

  it("leaves the layout alone when the group does not exist", () => {
    const start = layout(s("a"));
    expect(renameGroup(start, "nope", "x")).toBe(start);
    expect(setGroupColor(start, "nope", 1)).toBe(start);
    expect(removeGroup(start, "nope", true)).toEqual({ layout: start, removedMemberIds: [] });
  });

  it("ungroups by splicing the members back where the group was", () => {
    const { layout: next, removedMemberIds } = removeGroup(layout(s("a"), g("G", ["b", "c"]), s("d")), "G", true);
    expect(shape(next)).toEqual(["a", "b", "c", "d"]);
    expect(removedMemberIds).toEqual([]);
  });

  it("returns the member ids when the group goes with its members", () => {
    const { layout: next, removedMemberIds } = removeGroup(layout(s("a"), g("G", ["b", "c"])), "G", false);
    expect(shape(next)).toEqual(["a"]);
    expect(removedMemberIds).toEqual(["b", "c"]);
  });

  it("removes a session from its group and keeps the group even when it ends up empty", () => {
    const { layout: next, from } = removeSession(layout(g("G", ["a"])), "a");
    expect(shape(next)).toEqual(["G[]"]);
    expect(from).toEqual({ kind: "group", groupId: "G", memberIndex: 0 });
  });

  it("adds sessions to the end of a group and takes them out of groups to the top-level bottom in request order", () => {
    const grouped = addSessionsToGroup(layout(s("a"), s("b"), g("G", ["x"])), ["b", "a"], "G");
    expect(shape(grouped)).toEqual(["G[x,b,a]"]);
    const ungrouped = removeSessionsFromGroups(layout(g("G", ["a", "b", "c"]), s("z")), ["c", "a"]);
    expect(shape(ungrouped)).toEqual(["G[b]", "z", "c", "a"]);
  });

  it("expands every group for the one-time migration, leaving everything else as it was", () => {
    const next = expandingAllGroups(layout(s("a"), g("G", ["b"], { isCollapsed: true })));
    expect(groupsOf(next).map((group) => group.isCollapsed)).toEqual([false]);
    expect(shape(next)).toEqual(["a", "G[b]"]);
  });

  it("never changes the layout it was given", () => {
    const start = layout(s("a"), g("G", ["b"]));
    const frozen = JSON.stringify(start);
    createGroup(start, { id: "N", memberSessionIds: ["a"], colorRaw: DOCK_GROUP_COLORS.teal });
    moveSessionAnchored(start, "a", { kind: "group", groupId: "G", placement: { kind: "end" } });
    removeGroup(start, "G", true);
    expandingAllGroups(start);
    expect(JSON.stringify(start)).toBe(frozen);
    expect([...allKnownSessionIds(start)].sort()).toEqual(["a", "b"]);
  });
});

describe("index-based moves (the Swift primitives)", () => {
  // parity: P22-027
  it("lands a session at the final index, clamped, within the top level", () => {
    expect(shape(moveSession(layout(s("a"), s("b"), s("c")), "a", { kind: "topLevel", index: 2 }))).toEqual(["b", "c", "a"]);
    expect(shape(moveSession(layout(s("a"), s("b"), s("c")), "c", { kind: "topLevel", index: 0 }))).toEqual(["c", "a", "b"]);
    expect(shape(moveSession(layout(s("a"), s("b")), "a", { kind: "topLevel", index: 99 }))).toEqual(["b", "a"]);
    expect(shape(moveSession(layout(s("a"), s("b")), "b", { kind: "topLevel", index: -3 }))).toEqual(["b", "a"]);
  });

  it("moves a session into a group at an index and between groups", () => {
    const start = layout(s("a"), g("G", ["x", "y"]), g("H", ["z"]));
    expect(shape(moveSession(start, "a", { kind: "group", groupId: "G", memberIndex: 1 }))).toEqual(["G[x,a,y]", "H[z]"]);
    expect(shape(moveSession(start, "y", { kind: "group", groupId: "H", memberIndex: 0 }))).toEqual(["a", "G[x]", "H[y,z]"]);
  });

  it("appends at the top level instead of losing a session moved into an unknown group", () => {
    expect(shape(moveSession(layout(g("G", ["a"])), "a", { kind: "group", groupId: "nope", memberIndex: 0 }))).toEqual(["G[]", "a"]);
  });

  it("moves a group to a final top-level index, and ignores a group that is not there", () => {
    const start = layout(s("a"), g("G"), s("b"));
    expect(shape(moveGroup(start, "G", 0))).toEqual(["G[]", "a", "b"]);
    expect(shape(moveGroup(start, "G", 99))).toEqual(["a", "b", "G[]"]);
    expect(moveGroup(start, "nope", 0)).toBe(start);
  });

  it("finds where a session lives", () => {
    const start = layout(s("a"), g("G", ["b"]));
    expect(containerOfSession(start, "a")).toEqual({ kind: "topLevel", index: 0 });
    expect(containerOfSession(start, "b")).toEqual({ kind: "group", groupId: "G", memberIndex: 0 });
    expect(containerOfSession(start, "zzz")).toBeUndefined();
  });
});

describe("id-anchored moves", () => {
  const start = layout(s("a"), s("b"), g("G", ["x", "y", "z"]), s("c"));

  // parity: P22-016
  it("mean the same place after another client changed the dock in between", () => {
    const placed = (from: DockLayout, placement: DockPlacement) => shape(moveSessionAnchored(from, "c", { kind: "topLevel", placement }));
    const changed = layout(s("new"), s("b"), s("other"), s("a"), s("c"));
    expect([placed(changed, { kind: "before", anchorId: "a" }), placed(changed, { kind: "after", anchorId: "b" }), placed(changed, { kind: "end" })]).toEqual([["new", "b", "other", "c", "a"], ["new", "b", "c", "other", "a"], ["new", "b", "other", "a", "c"]]);
  });

  // parity: P22-025
  it("land beside the Pickle the user saw, whatever archived one stands between", () => {
    const withArchived = layout(g("G", ["a", "archived", "b"]), s("c"));
    const into = (placement: DockPlacement) => shape(moveSessionAnchored(withArchived, "c", { kind: "group", groupId: "G", placement }));
    expect([into({ kind: "before", anchorId: "b" }), into({ kind: "after", anchorId: "a" })]).toEqual([["G[a,archived,c,b]"], ["G[a,c,archived,b]"]]);
  });

  it("places a session before or after a top-level sibling, by session id or group id", () => {
    const top = (placement: { kind: "before" | "after"; anchorId: string }) => shape(moveSessionAnchored(start, "c", { kind: "topLevel", placement }));
    expect(top({ kind: "before", anchorId: "a" })).toEqual(["c", "a", "b", "G[x,y,z]"]);
    expect(top({ kind: "after", anchorId: "b" })).toEqual(["a", "b", "c", "G[x,y,z]"]);
    expect(top({ kind: "before", anchorId: "G" })).toEqual(["a", "b", "c", "G[x,y,z]"]);
    expect(top({ kind: "after", anchorId: "G" })).toEqual(["a", "b", "G[x,y,z]", "c"]);
  });

  it("lands on the intended neighbour even when the session sat above or below it before", () => {
    expect(shape(moveSessionAnchored(start, "a", { kind: "topLevel", placement: { kind: "after", anchorId: "b" } }))).toEqual(["b", "a", "G[x,y,z]", "c"]);
    expect(shape(moveSessionAnchored(start, "b", { kind: "topLevel", placement: { kind: "before", anchorId: "a" } }))).toEqual(["b", "a", "G[x,y,z]", "c"]);
  });

  it("places a session into a group before or after a member, or at the end", () => {
    const into = (placement: DockPlacement) =>
      shape(moveSessionAnchored(start, "a", { kind: "group", groupId: "G", placement }));
    expect(into({ kind: "before", anchorId: "y" })).toEqual(["b", "G[x,a,y,z]", "c"]);
    expect(into({ kind: "after", anchorId: "z" })).toEqual(["b", "G[x,y,z,a]", "c"]);
    expect(into({ kind: "end" })).toEqual(["b", "G[x,y,z,a]", "c"]);
  });

  it("reorders a member inside its own group relative to another member", () => {
    expect(shape(moveSessionAnchored(start, "z", { kind: "group", groupId: "G", placement: { kind: "before", anchorId: "x" } }))).toEqual(["a", "b", "G[z,x,y]", "c"]);
    expect(shape(moveSessionAnchored(start, "x", { kind: "group", groupId: "G", placement: { kind: "after", anchorId: "y" } }))).toEqual(["a", "b", "G[y,x,z]", "c"]);
  });

  it("moves a member out of its group to a top-level slot", () => {
    expect(shape(moveSessionAnchored(start, "y", { kind: "topLevel", placement: { kind: "before", anchorId: "b" } }))).toEqual(["a", "y", "b", "G[x,z]", "c"]);
  });

  it("falls back to the end of the container when the anchor is not in it", () => {
    expect(shape(moveSessionAnchored(start, "a", { kind: "topLevel", placement: { kind: "before", anchorId: "gone" } }))).toEqual(["b", "G[x,y,z]", "c", "a"]);
    // `x` is a member of G, not a top-level sibling, so it is no anchor at the top level.
    expect(shape(moveSessionAnchored(start, "a", { kind: "topLevel", placement: { kind: "after", anchorId: "x" } }))).toEqual(["b", "G[x,y,z]", "c", "a"]);
    expect(shape(moveSessionAnchored(start, "a", { kind: "group", groupId: "G", placement: { kind: "after", anchorId: "gone" } }))).toEqual(["b", "G[x,y,z,a]", "c"]);
  });

  it("changes nothing when the anchor is the moved session or the target group does not exist", () => {
    expect(moveSessionAnchored(start, "a", { kind: "topLevel", placement: { kind: "before", anchorId: "a" } })).toBe(start);
    expect(moveSessionAnchored(start, "a", { kind: "group", groupId: "nope", placement: { kind: "end" } })).toBe(start);
  });

  it("inserts a session the layout does not know yet, like the index-based move", () => {
    expect(shape(moveSessionAnchored(start, "fresh", { kind: "group", groupId: "G", placement: { kind: "before", anchorId: "x" } }))).toEqual(["a", "b", "G[fresh,x,y,z]", "c"]);
  });

  it("places a group before or after a top-level sibling, or at the end", () => {
    expect(shape(moveGroupAnchored(start, "G", { kind: "before", anchorId: "a" }))).toEqual(["G[x,y,z]", "a", "b", "c"]);
    expect(shape(moveGroupAnchored(start, "G", { kind: "after", anchorId: "c" }))).toEqual(["a", "b", "c", "G[x,y,z]"]);
    expect(shape(moveGroupAnchored(start, "G", { kind: "end" }))).toEqual(["a", "b", "c", "G[x,y,z]"]);
  });

  it("falls back to the end for a missing group anchor and ignores a missing group or a self anchor", () => {
    expect(shape(moveGroupAnchored(start, "G", { kind: "before", anchorId: "gone" }))).toEqual(["a", "b", "c", "G[x,y,z]"]);
    expect(moveGroupAnchored(start, "nope", { kind: "end" })).toBe(start);
    expect(moveGroupAnchored(start, "G", { kind: "after", anchorId: "G" })).toBe(start);
  });
});

describe("seedLayout", () => {
  const present = new Set(["a", "b", "c"]);

  it("changes nothing when it is given nothing", () => {
    const copy = layout(s("a"), g("G", ["b"]));
    expect(seedLayout(copy, { present })).toEqual(copy);
  });

  it("expands every group on request", () => {
    expect(seedLayout(layout(g("G", [], { isCollapsed: true })), { present, expandAllGroups: true })).toEqual(layout(g("G", [], { isCollapsed: false })));
  });

  it("replays the legacy order onto an empty layout as reconcile does, and skips what does not exist", () => {
    expect(seedLayout(layout(), { present, legacyManualOrder: ["c", "ghost", "a"] }).entries).toEqual([s("a"), s("c")]);
    expect(seedLayout(layout(s("b")), { present, legacyManualOrder: ["c", "a"] }).entries).toEqual([s("b")]);
  });

  it("appends the append order after the legacy replay, once each, only for sessions that exist", () => {
    expect(seedLayout(layout(), { present, legacyManualOrder: ["a"], appendOrder: ["b", "ghost", "a", "c"] }).entries).toEqual([s("a"), s("b"), s("c")]);
  });
});
