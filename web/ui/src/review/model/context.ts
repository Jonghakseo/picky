/**
 * Unchanged lines a diff leaves out around its hunks, and the ones the reviewer revealed. A revealed line comes from the
 * diff's new side and joins the hunks as an unchanged line, so comments, selection, find and colors work on it unchanged.
 * Port of Picky/HUD/Review/PickyReviewContextExpansion.swift.
 */
import { hudTokens } from "../../desktop/tokens/hud";
import { hunkRanges, fileDiff, numberedHunk } from "./diff";
import type { DiffHunk, DiffLine, FileDiff } from "./types";

/** A run of hidden lines in new-side numbers. The old side numbers them `oldOffset` lower. */
export interface HiddenLines {
  readonly first: number;
  /** Undefined below the last hunk until the file was read. */
  readonly last?: number;
  readonly oldOffset: number;
}

export interface FileGaps {
  /** Right above a shown hunk, by hunk index. */
  readonly above: ReadonlyMap<number, HiddenLines>;
  readonly below?: HiddenLines;
}

export type ExpandDirection = "up" | "down" | "all";

/** Lines one click reveals; a gap this short is revealed whole. */
export const EXPAND_STEP = hudTokens.reviewContextExpansion.step;
/** The unchanged lines Git puts around a change. A last hunk ending with fewer ends at the end of the file. */
export const GIT_CONTEXT_LINES = hudTokens.reviewContextExpansion.gitContextLines;

const NO_GAPS: FileGaps = { above: new Map() };

export function hiddenCount(hidden: HiddenLines): number | undefined {
  return hidden.last === undefined ? undefined : hidden.last - hidden.first + 1;
}

/** An added file is all in the diff, a deleted one has no new side, a partly read one has no reliable numbers past its hunks. */
export function canExpandContext(file: FileDiff): boolean {
  return !file.isBinary && !file.isTruncated && !file.isUnreadable && file.hunks.length > 0 && file.status !== "added" && file.status !== "deleted";
}

/** Whether `newLines` is the version the diff was made from: every line shown on the new side is there, at its number. */
export function matchesNewSide(file: FileDiff, newLines: readonly string[]): boolean {
  return file.hunks.every((hunk) => hunk.lines.every((line) => line.kind === "deletion" || (line.newNumber >= 1 && newLines[line.newNumber - 1] === line.text)));
}

export function expandButtons(hidden: HiddenLines, isBelowLastHunk: boolean): ExpandDirection[] {
  const count = hiddenCount(hidden);
  if (count !== undefined && count <= EXPAND_STEP) return ["all"];
  if (isBelowLastHunk) return ["down"];
  return hidden.first === 1 ? ["up"] : ["down", "up"];
}

/** The first and last line a click reveals. */
export function linesToReveal(hidden: HiddenLines, direction: ExpandDirection, lineCount: number): [number, number] | undefined {
  const last = Math.min(hidden.last ?? lineCount, lineCount);
  if (hidden.first > last) return undefined;
  if (direction === "down") return [hidden.first, Math.min(last, hidden.first + EXPAND_STEP - 1)];
  if (direction === "up") return [Math.max(hidden.first, last - EXPAND_STEP + 1), last];
  return [hidden.first, last];
}

/** The text after a hunk header's ranges, such as the enclosing function. */
export function hunkSection(header: string): string {
  if (!header.startsWith("@@")) return "";
  const close = header.indexOf("@@", 2);
  return close < 0 ? "" : header.slice(close + 2).trim();
}

function joinedHeader(lines: readonly DiffLine[], section: string): string {
  let [oldStart, oldCount, newStart, newCount] = [0, 0, 0, 0];
  for (const line of lines) {
    if (line.kind !== "addition") {
      if (oldCount === 0) oldStart = line.oldNumber;
      oldCount += 1;
    }
    if (line.kind !== "deletion") {
      if (newCount === 0) newStart = line.newNumber;
      newCount += 1;
    }
  }
  const ranges = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`;
  return section === "" ? ranges : `${ranges} ${section}`;
}

interface Bounds {
  newFirst: number;
  newLast: number;
  oldFirst: number;
  oldLast: number;
}

/** A side without lines names the line before the change as its start. */
function hunkBounds(hunk: DiffHunk): Bounds {
  const { oldStart, oldCount, newStart, newCount } = hunkRanges(hunk.header);
  return {
    newFirst: newCount === 0 ? newStart + 1 : newStart,
    newLast: newCount === 0 ? newStart : newStart + newCount - 1,
    oldFirst: oldCount === 0 ? oldStart + 1 : oldStart,
    oldLast: oldCount === 0 ? oldStart : oldStart + oldCount - 1,
  };
}

/** Collects lines into hunks. A hunk shown as Git sent it keeps its header and identity, because colors are cached by it. */
class HunkJoiner {
  readonly hunks: DiffHunk[] = [];
  readonly above = new Map<number, HiddenLines>();
  pending?: HiddenLines;
  rebuilt = false;
  private lines: DiffLine[] = [];
  private section?: string;
  private original?: DiffHunk;

  get isOpen(): boolean {
    return this.lines.length > 0;
  }

  addHunk(hunk: DiffHunk): void {
    const continues = this.isOpen;
    this.startIfNeeded();
    this.section ??= hunkSection(hunk.header);
    this.original = continues ? undefined : hunk;
    for (const line of hunk.lines) this.lines.push(line);
  }

  reveal(line: DiffLine): void {
    this.startIfNeeded();
    this.original = undefined;
    this.lines.push(line);
  }

  hide(hidden: HiddenLines): void {
    this.close();
    this.pending = hidden;
  }

  close(): void {
    if (!this.isOpen) return;
    if (this.original) this.hunks.push(this.original);
    else {
      this.rebuilt = true;
      this.hunks.push(numberedHunk(joinedHeader(this.lines, this.section ?? ""), this.lines));
    }
    this.lines = [];
    this.section = undefined;
    this.original = undefined;
  }

  private startIfNeeded(): void {
    if (this.isOpen) return;
    if (this.pending) this.above.set(this.hunks.length, this.pending);
    this.pending = undefined;
  }
}

/**
 * The file as the viewer shows it, with `revealed` lines joined to its hunks, and the gaps that are still hidden. Without
 * `newLines` nothing can be revealed: the gaps come from the hunk headers alone.
 */
export function revealContext(file: FileDiff, newLines: readonly string[] | undefined, revealed: ReadonlySet<number>): { file: FileDiff; gaps: FileGaps } {
  if (!canExpandContext(file)) return { file, gaps: NO_GAPS };
  const source = newLines && matchesNewSide(file, newLines) ? newLines : undefined;
  const bounds = file.hunks.map(hunkBounds);
  const touches = (index: number): boolean => index + 1 < bounds.length && bounds[index + 1]!.newFirst <= bounds[index]!.newLast + 1;
  // Two hunks with nothing between them (a type change) are drawn as one, so only then is an untouched file rebuilt.
  if ((!source || revealed.size === 0) && !bounds.some((_, index) => touches(index))) return { file, gaps: untouchedGaps(file, bounds, source) };

  const joiner = new HunkJoiner();
  const walkGap = (first: number, last: number, oldOffset: number): void => {
    let runStart: number | undefined;
    if (!source) {
      if (first <= last) joiner.hide({ first, last, oldOffset });
      return;
    }
    for (let number = first; number <= last; number += 1) {
      if (revealed.has(number) && number <= source.length) {
        if (runStart !== undefined) joiner.hide({ first: runStart, last: number - 1, oldOffset });
        runStart = undefined;
        joiner.reveal({ kind: "context", oldNumber: number - oldOffset, newNumber: number, text: source[number - 1]! });
      } else runStart ??= number;
    }
    if (runStart !== undefined) joiner.hide({ first: runStart, last, oldOffset });
  };
  file.hunks.forEach((hunk, index) => {
    const bound = bounds[index]!;
    walkGap(index === 0 ? 1 : bounds[index - 1]!.newLast + 1, bound.newFirst - 1, bound.newFirst - bound.oldFirst);
    joiner.addHunk(hunk);
    // The next gap decides whether this hunk ends here; a revealed line keeps it open.
    if (index + 1 < bounds.length && !touches(index) && !(source && revealed.has(bound.newLast + 1))) joiner.close();
  });
  const below = gapBelow(file, bounds.at(-1)!, source);
  if (below?.last !== undefined) walkGap(below.first, below.last, below.oldOffset);
  else if (below) joiner.hide(below);
  joiner.close();
  const gaps: FileGaps = { above: joiner.above, ...(joiner.pending ? { below: joiner.pending } : {}) };
  return { file: joiner.rebuilt ? fileDiff({ ...file, hunks: joiner.hunks }) : file, gaps };
}

/** The gaps of a file as Git sent it. */
function untouchedGaps(file: FileDiff, bounds: readonly Bounds[], source: readonly string[] | undefined): FileGaps {
  const above = new Map<number, HiddenLines>();
  bounds.forEach((bound, index) => {
    const first = index === 0 ? 1 : bounds[index - 1]!.newLast + 1;
    if (first < bound.newFirst) above.set(index, { first, last: bound.newFirst - 1, oldOffset: bound.newFirst - bound.oldFirst });
  });
  const below = gapBelow(file, bounds.at(-1)!, source);
  return { above, ...(below ? { below } : {}) };
}

/** Below the last hunk: up to the end of the file once it was read; before that, a hunk that ends in unchanged lines may go on. */
function gapBelow(file: FileDiff, last: Bounds, source: readonly string[] | undefined): HiddenLines | undefined {
  const gap = { first: last.newLast + 1, oldOffset: last.newLast - last.oldLast };
  if (source) return source.length > last.newLast ? { ...gap, last: source.length } : undefined;
  const { lines } = file.hunks.at(-1)!;
  return lines.length >= GIT_CONTEXT_LINES && lines.slice(-GIT_CONTEXT_LINES).every((line) => line.kind === "context") ? gap : undefined;
}
