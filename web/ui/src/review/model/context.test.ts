import { describe, expect, it } from "vitest";
import { canExpandContext, expandButtons, hiddenCount, hunkSection, linesToReveal, revealContext, type HiddenLines } from "./context";
import { fileDiff, numberedHunk } from "./diff";
import type { DiffLine, FileDiff } from "./types";

/** 60 lines on the new side. Lines 1 and 2 are new (old line 1 removed), so the rest moved down by one. */
const newLines = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`);
const ctx = (line: number): DiffLine => ({ kind: "context", oldNumber: line - 1, newNumber: line, text: newLines[line - 1]! });
const add = (line: number): DiffLine => ({ kind: "addition", oldNumber: 0, newNumber: line, text: newLines[line - 1]! });
const del = (line: number): DiffLine => ({ kind: "deletion", oldNumber: line, newNumber: 0, text: `old ${line}` });

/** Hidden: 6 to 25 above the second hunk, 32 to 34 above the third, 42 to 60 below it. */
const file = fileDiff({
  path: "Sources/App.swift", status: "modified", hunks: [
    numberedHunk("@@ -1,4 +1,5 @@", [del(1), add(1), add(2), ctx(3), ctx(4), ctx(5)]),
    numberedHunk("@@ -25,6 +26,6 @@ func body()", [ctx(26), ctx(27), ctx(28), del(28), add(29), ctx(30), ctx(31)]),
    numberedHunk("@@ -34,7 +35,7 @@ func tail()", [ctx(35), ctx(36), ctx(37), del(37), add(38), ctx(39), ctx(40), ctx(41)]),
  ],
});
const range = (first: number, last: number): number[] => Array.from({ length: last - first + 1 }, (_, index) => first + index);
const shown = (value: FileDiff): number[][] => value.hunks.map((hunk) => hunk.lines.filter((line) => line.kind !== "deletion").map((line) => line.newNumber));

describe("lines a diff hides", () => {
  // parity: P06-062, P06-063, P06-067
  it("are known from the hunk headers before anything is read", () => {
    const { file: same, gaps } = revealContext(file, undefined, new Set());
    expect(same).toBe(file);
    expect([...gaps.above]).toEqual([[1, { first: 6, last: 25, oldOffset: 1 }], [2, { first: 32, last: 34, oldOffset: 1 }]]);
    // Three unchanged lines end the last hunk, so the file may go on; how far is not known yet.
    expect(gaps.below).toEqual({ first: 42, oldOffset: 1 });
    expect(hiddenCount(gaps.below!)).toBeUndefined();
    expect(expandButtons(gaps.above.get(2)!, false)).toEqual(["all"]);
    expect(expandButtons(gaps.below!, true)).toEqual(["down"]);
  });

  // parity: P06-063
  it("offer the buttons their place and length ask for", () => {
    const gap = (first: number, last: number): HiddenLines => ({ first, last, oldOffset: 0 });
    expect(expandButtons(gap(5, 24), false)).toEqual(["all"]);
    expect(expandButtons(gap(5, 25), false)).toEqual(["down", "up"]);
    expect(expandButtons(gap(1, 40), false)).toEqual(["up"]);
    expect(expandButtons(gap(50, 90), true)).toEqual(["down"]);
    expect(linesToReveal(gap(5, 60), "down", 100)).toEqual([5, 24]);
    expect(linesToReveal(gap(5, 60), "up", 100)).toEqual([41, 60]);
    expect(linesToReveal({ first: 95, oldOffset: 0 }, "down", 100)).toEqual([95, 100]);
    expect(linesToReveal({ first: 101, oldOffset: 0 }, "down", 100)).toBeUndefined();
  });

  // parity: P06-064, P07-077
  it("join the hunks around them with their own old numbers once a short gap is revealed", () => {
    const { file: joined, gaps } = revealContext(file, newLines, new Set(range(32, 34)));
    expect(shown(joined)).toEqual([[1, 2, 3, 4, 5], range(26, 41)]);
    expect(joined.hunks[1]!.lines.find((line) => line.newNumber === 33)).toEqual({ kind: "context", oldNumber: 32, newNumber: 33, text: "line 33" });
    expect(joined.hunks[1]!.header).toBe("@@ -25,16 +26,16 @@ func body()");
    expect([...gaps.above]).toEqual([[1, { first: 6, last: 25, oldOffset: 1 }]]);
    // What Git sent and nothing touched keeps its identity: its colors are cached by it.
    expect(joined.hunks[0]).toBe(file.hunks[0]);
    expect([joined.additions, joined.deletions]).toEqual([file.additions, file.deletions]);
  });

  // parity: P06-064
  it("stay hidden in the middle when both ends of a long gap are revealed", () => {
    const { file: joined, gaps } = revealContext(file, newLines, new Set([6, 7, 25]));
    expect(shown(joined)).toEqual([range(1, 7), range(25, 31), range(35, 41)]);
    expect(gaps.above.get(1)).toEqual({ first: 8, last: 24, oldOffset: 1 });
  });

  // parity: P06-067
  it("below the last hunk go away when the file ends there", () => {
    expect(revealContext(file, newLines.slice(0, 41), new Set()).gaps.below).toBeUndefined();
    expect(revealContext(file, newLines, new Set(range(42, 60))).gaps.below).toBeUndefined();
    const endsWithChange = fileDiff({ ...file, hunks: [numberedHunk("@@ -1,1 +1,2 @@", [ctx(2), add(3)])] });
    expect(revealContext(endsWithChange, undefined, new Set()).gaps.below).toBeUndefined();
    // Git puts three unchanged lines after a change unless the file ends before.
    for (const count of [1, 2, 3]) {
      const ending = fileDiff({ ...file, hunks: [numberedHunk(`@@ -1,${count} +2,${count + 1} @@`, [add(2), ...range(3, 2 + count).map(ctx)])] });
      expect(revealContext(ending, undefined, new Set()).gaps.below, `${count}`).toEqual(count === 3 ? { first: 6, oldOffset: 2 } : undefined);
    }
  });

  // parity: P06-065
  it("are not revealed from a version the diff does not describe", () => {
    const edited = newLines.with(2, "edited after the diff");
    expect(revealContext(file, edited, new Set([32])).file).toBe(file);
  });

  // parity: P06-066
  it("are not offered for files without reliable numbers around the hunks", () => {
    expect(canExpandContext(file)).toBe(true);
    for (const more of [{ status: "added" }, { status: "deleted" }, { isBinary: true }, { isTruncated: true }, { isUnreadable: true }, { hunks: [] }] as Partial<FileDiff>[]) {
      expect(canExpandContext(fileDiff({ ...file, ...more })), JSON.stringify(more)).toBe(false);
    }
  });

  // parity: P06-062
  it("are followed by the hunk's section text", () => {
    expect(hunkSection("@@ -1,2 +3,4 @@ func run() -> @@")).toBe("func run() -> @@");
    expect(hunkSection("@@ -1 +1 @@")).toBe("");
  });
});
