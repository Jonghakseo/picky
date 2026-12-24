/**
 * The words that changed between a removed line and the added line beside it, so a one-word edit reads as one word.
 * Ports `PickyReviewInlineDiff` and `PickyReviewLinePairing` (PickyReviewPolicies.swift).
 */
import { hudTokens } from "../../desktop/tokens/hud";
import type { DiffHunk } from "./types";

export interface LinePair {
  readonly left?: number;
  readonly right?: number;
}

/** Side-by-side rows: unchanged lines on both sides; removed and added lines pair up in order, the shorter side stays empty. */
export function splitRows(hunk: DiffHunk): LinePair[] {
  const rows: LinePair[] = [];
  let removed: number[] = [];
  let added: number[] = [];
  const flush = (): void => {
    for (let offset = 0; offset < Math.max(removed.length, added.length); offset += 1) {
      const [left, right] = [removed[offset], added[offset]];
      rows.push({ ...(left === undefined ? {} : { left }), ...(right === undefined ? {} : { right }) });
    }
    if (removed.length > 0) removed = [];
    if (added.length > 0) added = [];
  };
  hunk.lines.forEach((line, index) => {
    if (line.kind === "deletion") removed.push(index);
    else if (line.kind === "addition") added.push(index);
    else {
      flush();
      rows.push({ left: index, right: index });
    }
  });
  flush();
  return rows;
}

/** Removed and added lines shown next to each other, in both directions. */
export function linePartners(hunk: DiffHunk): Map<number, number> {
  const partners = new Map<number, number>();
  for (const { left, right } of splitRows(hunk)) {
    if (left === undefined || right === undefined || left === right) continue;
    partners.set(left, right);
    partners.set(right, left);
  }
  return partners;
}

/** `[start, end)` in UTF-16 units. */
export type TextRange = readonly [start: number, end: number];

export const MAX_COMPARED_LENGTH = hudTokens.reviewInlineDiff.maximumLength;
/** Below this share of unchanged text the lines are rewrites, and tinting almost every word would only add noise. */
export const MIN_SIMILARITY = hudTokens.reviewInlineDiff.minimumSimilarity;

const WORDS = /[\p{L}\p{M}\p{N}_]+|\s+|[^]/gu;
let graphemes: Intl.Segmenter | undefined;

/** Words, runs of spaces, and single symbols. A symbol made of several code points stays whole. */
export function diffTokens(text: string): string[] {
  const tokens = text.match(WORDS) ?? [];
  if (!/[^\u0000-\u02ff\u1100-\u11ff\u3000-\ud7a3]/.test(text)) return tokens;
  graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const starts = new Set([...graphemes.segment(text)].map((segment) => segment.index));
  const joined: string[] = [];
  let offset = 0;
  for (const token of tokens) {
    if (starts.has(offset) || joined.length === 0) joined.push(token);
    else joined[joined.length - 1] += token;
    offset += token.length;
  }
  return joined;
}

const isSpace = (token: string): boolean => /^\s+$/.test(token);

/** An upper bound on the unchanged length, from the words both lines hold: rules a rewrite out without comparing. */
function mayBeSimilar(old: readonly string[], fresh: readonly string[], total: number): boolean {
  const counts = new Map<string, number>();
  for (const token of old) counts.set(token, (counts.get(token) ?? 0) + 1);
  let shared = 0;
  for (const token of fresh) {
    const left = counts.get(token) ?? 0;
    if (left === 0) continue;
    counts.set(token, left - 1);
    shared += token.length;
  }
  return (2 * shared) / total >= MIN_SIMILARITY;
}

/** Myers' shortest edit script, choosing among equal scripts as Swift's `difference(from:)` does. */
function editedTokens(a: readonly string[], b: readonly string[]): { removed: Set<number>; inserted: Set<number> } {
  const [n, m] = [a.length, b.length];
  const trace: Int32Array[] = [];
  let v = new Int32Array([0, 0, 0]);
  let offset = 1;
  search: for (let d = 0; d <= n + m; d += 1) {
    const previous = v;
    const from = offset;
    trace.push(previous);
    offset = d + 1;
    v = new Int32Array(2 * d + 3);
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d) x = previous[from + k + 1] ?? 0;
      else if (k === d) x = previous[from + k - 1]! + 1;
      else {
        const [below, above] = [previous[from + k - 1]!, previous[from + k + 1]!];
        x = below < above ? above : below + 1;
      }
      while (x < n && x - k < m && a[x] === b[x - k]) x += 1;
      v[offset + k] = x;
      if (x >= n && x - k >= m) break search;
    }
  }
  const [removed, inserted] = [new Set<number>(), new Set<number>()];
  let [x, y] = [n, m];
  for (let d = trace.length - 1; d > 0; d -= 1) {
    const previous = trace[d]!;
    const at = (k: number): number => previous[d + k] ?? 0;
    const k = x - y;
    const from = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const [startX, startY] = [at(from), at(from) - from];
    while (x > startX && y > startY) {
      x -= 1;
      y -= 1;
    }
    if (y > startY) inserted.add(startY);
    else removed.add(startX);
    [x, y] = [startX, startY];
  }
  return { removed, inserted };
}

/** Changed tokens as ranges: runs with only unchanged spaces between them join, and spaces at the ends of a run drop off. */
function changedRanges(changed: ReadonlySet<number>, tokens: readonly string[]): TextRange[] {
  const runs: [number, number][] = [];
  for (const index of [...changed].sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last && tokens.slice(last[1] + 1, index).every(isSpace)) last[1] = index;
    else runs.push([index, index]);
  }
  const starts: number[] = [];
  let offset = 0;
  for (const token of tokens) {
    starts.push(offset);
    offset += token.length;
  }
  return runs.map(([lower, upper]) => {
    while (lower < upper && isSpace(tokens[lower]!)) lower += 1;
    while (upper > lower && isSpace(tokens[upper]!)) upper -= 1;
    return [starts[lower]!, starts[upper]! + tokens[upper]!.length];
  });
}

export interface ChangedWords {
  readonly old: readonly TextRange[];
  readonly new: readonly TextRange[];
}

/** Undefined when a line is too long to compare or the two have too little in common. */
export function changedWords(old: string, fresh: string): ChangedWords | undefined {
  const total = old.length + fresh.length;
  if (total === 0 || old.length > MAX_COMPARED_LENGTH || fresh.length > MAX_COMPARED_LENGTH) return undefined;
  const [oldTokens, newTokens] = [diffTokens(old), diffTokens(fresh)];
  if (!mayBeSimilar(oldTokens, newTokens, total)) return undefined;
  const { removed, inserted } = editedTokens(oldTokens, newTokens);
  let unchanged = old.length;
  for (const index of removed) unchanged -= oldTokens[index]!.length;
  if ((2 * unchanged) / total < MIN_SIMILARITY) return undefined;
  return { old: changedRanges(removed, oldTokens), new: changedRanges(inserted, newTokens) };
}
