/** Find in the changes or in the open file. Port of `PickyReviewFindModel` (PickyReviewFind.swift). */
import { splitRows, type TextRange } from "./inline-diff";
import { diffLineKey, fileLineKey, type LineKey } from "./selection";
import type { DiffLayout, FileDiff } from "./types";

/** Enough to step through; a query this common is better narrowed. */
export const MATCH_LIMIT = 5_000;

export interface FindMatch {
  readonly key: LineKey;
  readonly range: TextRange;
  /** The match's file in the diff, which may have to be unfolded. */
  readonly file: number;
}

export interface FindResult {
  readonly matches: readonly FindMatch[];
  readonly byLine: ReadonlyMap<LineKey, readonly TextRange[]>;
  readonly currentIndex?: number;
  /** More matches exist than `MATCH_LIMIT`. */
  readonly isCapped: boolean;
}

export const NO_MATCHES: FindResult = { matches: [], byLine: new Map(), isCapped: false };

interface SearchedLine {
  readonly key: LineKey;
  readonly text: string;
  readonly file: number;
}

/** The changes in row order: folded files too, but not files shown as a preview, nor lines the diff hides. */
export function* changedLines(files: readonly FileDiff[], layout: DiffLayout, previewPaths: ReadonlySet<string>): Generator<SearchedLine> {
  for (const [file, { path, hunks }] of files.entries()) {
    if (previewPaths.has(path)) continue;
    for (const [hunk, value] of hunks.entries()) {
      if (layout === "unified") {
        for (const [line, { text }] of value.lines.entries()) yield { key: diffLineKey(file, hunk, line), text, file };
        continue;
      }
      for (const { left, right } of splitRows(value)) {
        if (left !== undefined) yield { key: diffLineKey(file, hunk, left, "old"), text: value.lines[left]!.text, file };
        if (right !== undefined) yield { key: diffLineKey(file, hunk, right, "new"), text: value.lines[right]!.text, file };
      }
    }
  }
}

export function* openFileLines(lines: readonly string[]): Generator<SearchedLine> {
  for (const [index, text] of lines.entries()) yield { key: fileLineKey(index + 1), text, file: 0 };
}

/** Every match, without case and without the spaces around the query. `kept` stays the current match if it still exists. */
export function findMatches(query: string, lines: Iterable<SearchedLine>, kept?: FindMatch): FindResult {
  const term = query.trim();
  if (term === "") return NO_MATCHES;
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  const matches: FindMatch[] = [];
  const byLine = new Map<LineKey, TextRange[]>();
  let isCapped = false;
  search: for (const { key, text, file } of lines) {
    pattern.lastIndex = 0;
    for (let found = pattern.exec(text); found; found = pattern.exec(text)) {
      if (matches.length >= MATCH_LIMIT) {
        isCapped = true;
        break search;
      }
      const range: TextRange = [found.index, found.index + found[0].length];
      matches.push({ key, range, file });
      const known = byLine.get(key);
      if (known) known.push(range);
      else byLine.set(key, [range]);
    }
  }
  if (matches.length === 0) return { ...NO_MATCHES, isCapped };
  const again = kept ? matches.findIndex((match) => match.key === kept.key && match.range[0] === kept.range[0] && match.range[1] === kept.range[1]) : -1;
  return { matches, byLine, currentIndex: Math.max(again, 0), isCapped };
}

/** The next or previous match, wrapping around. */
export function stepMatch(result: FindResult, delta: 1 | -1): FindResult {
  const count = result.matches.length;
  if (count === 0) return result;
  return { ...result, currentIndex: ((result.currentIndex ?? (delta > 0 ? -1 : 0)) + delta + count) % count };
}

/** Where to scroll the code sideways so a match shows (`PickyReviewFindReveal`): only when it is out of view, with 4 characters before it. */
export function revealOffset(view: { current: number; codeWidth: number; maximum: number; characterWidth: number }, match: { start: number; end: number }): number {
  if (match.start >= view.current && match.end <= view.current + view.codeWidth) return view.current;
  return Math.min(Math.max(0, match.start - view.characterWidth * 4), view.maximum);
}
