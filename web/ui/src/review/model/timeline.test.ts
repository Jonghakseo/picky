import { describe, expect, it } from "vitest";
import type { ReviewCommit } from "./documents";
import { branchPicker, buildTimeline, defaultRows, dragRows, localBaseName, moveRows, runContents, scopeForRows, timelineSelection, WORKING_TREE_ID, type RowRun } from "./timeline";
import type { ReviewScope } from "./types";

const commit = (hash: string, isInBase = false): ReviewCommit => ({ hash, shortHash: hash, subject: hash, author: "a", date: 0, isInBase, filesChanged: 0, additions: 0, deletions: 0 });
const own = buildTimeline({ commits: [commit("c3"), commit("c2"), commit("c1"), commit("base", true)], includesWorkingTree: true, baseRef: "origin/main" });

describe("the commit timeline", () => {
  // parity: P07-047, P06-129, P06-131
  it("lists uncommitted changes and the commits new since the base", () => {
    expect(own.nodes.map((node) => node.id)).toEqual([WORKING_TREE_ID, "c3", "c2", "c1"]);
    expect(own.baseRef).toBe("origin/main");
  });

  // parity: P07-050, P07-051, P07-052, P06-132
  it("maps runs of rows to scopes and back", () => {
    const pairs: [RowRun, ReviewScope][] = [
      [[0, 0], { kind: "uncommitted" }],
      [[0, 3], { kind: "branch" }],
      [[2, 2], { kind: "commit", hash: "c2" }],
      [[1, 3], { kind: "range", from: "c1", to: "c3" }],
      [[0, 2], { kind: "range", from: "c2" }],
    ];
    for (const [rows, scope] of pairs) {
      expect(scopeForRows(rows, own)).toEqual(scope);
      expect(timelineSelection(scope, own)).toEqual(rows);
    }
    expect(timelineSelection({ kind: "commit", hash: "gone" }, own)).toBeUndefined();
    expect(scopeForRows([0, 9], own)).toBeUndefined();
  });

  // parity: P07-048
  it("lists recent history without a base, where a whole run is not the branch", () => {
    const plain = buildTimeline({ commits: [commit("b"), commit("a")], includesWorkingTree: true });
    expect(plain.baseRef).toBeUndefined();
    expect(scopeForRows([0, 2], plain)).toEqual({ kind: "range", from: "a" });
    const nothingNew = buildTimeline({ commits: [commit("a", true)], includesWorkingTree: true, baseRef: "origin/main" });
    expect(nothingNew).toMatchObject({ isTruncated: false });
    expect(nothingNew.baseRef).toBeUndefined();
    expect(nothingNew.nodes.map(({ id }) => id)).toEqual([WORKING_TREE_ID, "a"]);
    expect(defaultRows(nothingNew)).toEqual([0, 0]);
  });

  // parity: P07-057, P07-047
  it("of another branch has no uncommitted row and opens on its new commits", () => {
    const other = buildTimeline({ commits: [commit("d2"), commit("d1"), commit("base", true)], includesWorkingTree: false, baseRef: "origin/main" });
    expect(defaultRows(other)).toEqual([0, 1]);
    expect(scopeForRows([0, 1], other)).toEqual({ kind: "range", from: "d1", to: "d2" });
    expect(timelineSelection({ kind: "uncommitted" }, other)).toBeUndefined();
    expect(other.nodes.map(({ id }) => id)).toEqual(["d2", "d1"]);
    // With nothing new it is its newest commit.
    const merged = buildTimeline({ commits: [commit("m2", true), commit("m1", true)], includesWorkingTree: false, baseRef: "origin/main" });
    expect([merged.nodes.map(({ id }) => id), scopeForRows(defaultRows(merged)!, merged)]).toEqual([["m2", "m1"], { kind: "commit", hash: "m2" }]);
  });

  // parity: P07-049, P07-052, P06-131
  it("that was cut at 100 commits does not claim to be the whole branch", () => {
    const cut = buildTimeline({ commits: Array.from({ length: 100 }, (_, index) => commit(`c${index}`)), includesWorkingTree: true, baseRef: "origin/main" });
    expect(cut).toMatchObject({ isTruncated: true });
    expect(cut.baseRef).toBeUndefined();
    expect(timelineSelection({ kind: "branch" }, cut)).toEqual([0, 100]);
    expect(scopeForRows([0, 100], cut)).toEqual({ kind: "range", from: "c99" });
  });

  // parity: P07-053, P06-134
  it("moves its pick with the arrow keys, and one end of it with Shift", () => {
    expect(moveRows([1, 2], undefined, 1, false, 5)).toEqual({ rows: [3, 3], anchor: 3 });
    expect(moveRows([0, 0], 0, -1, false, 5).rows).toEqual([0, 0]);
    expect(moveRows([2, 2], 2, 1, true, 5)).toEqual({ rows: [2, 3], anchor: 2 });
    expect(moveRows([2, 3], 2, -1, true, 5)).toEqual({ rows: [2, 2], anchor: 2 });
    expect(moveRows([2, 2], 2, -1, true, 5)).toEqual({ rows: [1, 2], anchor: 2 });
    expect(moveRows([1, 4], undefined, 1, true, 5).rows).toEqual([1, 4]);
  });

  // parity: P06-133, P07-055
  it("stretches from either handle and counts what the run holds", () => {
    expect(dragRows([1, 2], "bottom", 3)).toEqual([1, 3]);
    expect(dragRows([1, 2], "bottom", 0)).toEqual([1, 1]);
    expect(dragRows([1, 2], "top", 0)).toEqual([0, 2]);
    expect(runContents([0, 2], own)).toEqual({ commits: 2, includesWorkingTree: true });
    expect(runContents([0, 0], own)).toEqual({ commits: 0, includesWorkingTree: true });
    expect(runContents([1, 1], own)).toEqual({ commits: 1, includesWorkingTree: false });
  });
});

describe("the branch picker", () => {
  const branch = (name: string, worktreePath?: string) => ({ name, tipCommit: name, committerDate: 7, ...(worktreePath ? { worktreePath } : {}) });
  const many = Array.from({ length: 60 }, (_, index) => branch(`old/${index}`));
  const branches = [branch("feature", "/work/a"), branch("other", "/work/b"), branch("main"), branch("pin"), ...many];
  const picker = (query = "", more = {}) => branchPicker({ branches, currentBranch: "feature", baseRef: "origin/main", pinned: ["pin"], otherPickles: [{ title: "Fix login", cwd: "/work/b/sub/" }], query, ...more });

  // parity: P06-123, P06-128, P07-061, P07-064, P06-125
  it("groups what matters and leaves the rest to a search", () => {
    const { sections, hiddenCount } = picker();
    expect(sections.map(({ kind, rows }) => [kind, rows.map((row) => row.name)])).toEqual([
      ["thisPickle", ["feature"]], ["otherPickles", ["other"]], ["pinned", ["pin", "main"]], ["recent", ["old/0", "old/1", "old/2", "old/3", "old/4"]],
    ]);
    expect(hiddenCount).toBe(55);
    expect(sections[1]!.rows[0]!.detail).toEqual({ kind: "pickle", title: "Fix login" });
    expect(sections[2]!.rows.map((row) => [row.detail.kind, row.isPinned])).toEqual([["date", true], ["base", false]]);
  });

  // parity: P07-062
  it("still names a detached HEAD", () => {
    expect(picker("", { currentBranch: "9d2e7f1" }).sections[0]).toMatchObject({ kind: "thisPickle", rows: [{ name: "9d2e7f1" }] });
  });

  // parity: P07-063, P06-123
  it("shows up to 50 matches of a search and how many there are", () => {
    const { sections: [results], hiddenCount } = picker(" OLD/ ");
    expect(results).toMatchObject({ kind: "results", total: 60 });
    expect(results!.rows).toHaveLength(50);
    expect(hiddenCount).toBe(0);
    expect(picker("other").sections[0]!.rows[0]!.detail).toEqual({ kind: "pickle", title: "" });
  });

  it("matches folders written with Windows separators", () => {
    const windows = branchPicker({ branches: [branch("b", "C:/work/b")], pinned: [], otherPickles: [{ title: "P", cwd: "C:\\work\\b\\src" }], query: "" });
    expect(windows.sections[0]).toMatchObject({ kind: "otherPickles" });
    expect(localBaseName("origin/release/1")).toBe("release/1");
  });
});
