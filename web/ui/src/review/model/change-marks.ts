/**
 * Gutter marks that place a file's changes in the whole file. Port of `PickyReviewChangeMarks` (PickyReviewPolicies.swift).
 */
import { hunkRanges } from "./diff";
import type { FileDiff } from "./types";

export interface ChangeMarks {
  readonly marks: ReadonlyMap<number, "added" | "modified">;
  /** The new-side line right after removed lines, and how many there were. */
  readonly removedBefore: ReadonlyMap<number, number>;
  /** The first line of every changed block, ascending, for the previous and next change buttons. */
  readonly blockStarts: readonly number[];
}

export const NO_MARKS: ChangeMarks = { marks: new Map(), removedBefore: new Map(), blockStarts: [] };

export function changeMarks(file: FileDiff | undefined): ChangeMarks {
  if (!file || file.isBinary) return NO_MARKS;
  const marks = new Map<number, "added" | "modified">();
  const removedBefore = new Map<number, number>();
  const starts = new Set<number>();
  for (const hunk of file.hunks) {
    let removals = 0;
    let added: number[] = [];
    // A hunk that only removes names the line before the change as its start.
    const { newStart, newCount } = hunkRanges(hunk.header);
    let next = newCount === 0 ? newStart + 1 : newStart;
    const flush = (position: number): void => {
      if (added.length > 0) {
        for (const number of added) marks.set(number, removals > 0 ? "modified" : "added");
        starts.add(added[0]!);
      } else if (removals > 0) {
        const line = Math.max(position, 1);
        removedBefore.set(line, (removedBefore.get(line) ?? 0) + removals);
        starts.add(line);
      }
      removals = 0;
      added = [];
    };
    for (const line of hunk.lines) {
      if (line.kind === "deletion") removals += 1;
      else {
        if (line.kind === "context") flush(line.newNumber);
        else added.push(line.newNumber);
        next = line.newNumber + 1;
      }
    }
    flush(next);
  }
  return { marks, removedBefore, blockStarts: [...starts].sort((a, b) => a - b) };
}

/** The block a button goes to from the first visible line, wrapping around (`PickyReviewFileHeader`: that line plus 3). */
export function neighborBlock(marks: ChangeMarks, topLine: number, direction: "previous" | "next"): number | undefined {
  const from = topLine + 3;
  return direction === "next"
    ? (marks.blockStarts.find((line) => line > from) ?? marks.blockStarts[0])
    : ([...marks.blockStarts].reverse().find((line) => line < from) ?? marks.blockStarts.at(-1));
}
