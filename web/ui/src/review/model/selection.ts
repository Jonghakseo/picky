/**
 * Text selection in the viewers. Rows are recycled, so the browser's own selection cannot span them: two caret positions in
 * lines that keep their identity are kept here, each drawn line shows its part, and Copy joins the parts as plain text.
 * Port of PickyReviewTextSelection.swift and the copy rules of `PickyReviewLineTableView` (PickyReviewTableKit.swift).
 */
import type { TextRange } from "./inline-diff";
import type { LineSide } from "./types";

/** A line of code, whatever row shows it. `side` is the half of a side-by-side layout. */
export type LineKey = string;

export function diffLineKey(file: number, hunk: number, line: number, side?: LineSide): LineKey {
  return `${file}:${hunk}:${line}${side === undefined ? "" : `:${side}`}`;
}

export function fileLineKey(line: number): LineKey {
  return `line:${line}`;
}

/** Before the UTF-16 offset `offset` of the line at `row`. */
export interface TextPosition {
  readonly row: number;
  readonly key: LineKey;
  readonly offset: number;
}

export interface TextSelection {
  readonly side?: LineSide;
  readonly start: TextPosition;
  readonly end: TextPosition;
}

/** Selected characters of one line, and whether its line break is selected too. */
export interface LineSelection {
  readonly range: TextRange;
  readonly includesLineBreak: boolean;
}

export function precedes(a: TextPosition, b: TextPosition): boolean {
  return a.row === b.row ? a.offset < b.offset : a.row < b.row;
}

export function isEmptySelection({ start, end }: TextSelection): boolean {
  return start.row === end.row && start.offset === end.offset;
}

export function selectionInRow(selection: TextSelection, row: number, length: number): LineSelection | undefined {
  const { start, end } = selection;
  if (row < start.row || row > end.row) return undefined;
  const lower = row === start.row ? Math.min(start.offset, length) : 0;
  const upper = row === end.row ? Math.min(end.offset, length) : length;
  const includesLineBreak = row < end.row;
  return upper > lower || includesLineBreak ? { range: [lower, Math.max(lower, upper)], includesLineBreak } : undefined;
}

/** First and last covered row. A selection that stops at the very start of a line does not cover that line. */
export function coveredRows({ start, end }: TextSelection): [number, number] {
  return [start.row, Math.max(start.row, end.row > start.row && end.offset === 0 ? end.row - 1 : end.row)];
}

export type Granularity = "character" | "word" | "line";

export function granularity(clickCount: number): Granularity {
  return clickCount <= 1 ? "character" : clickCount === 2 ? "word" : "line";
}

let words: Intl.Segmenter | undefined;

/** The word under a double click. Joins what a code editor joins: letters, digits and underscores. */
function wordRange(text: string, offset: number): TextRange {
  const at = Math.min(Math.max(offset, 0), text.length - 1);
  const isWord = (index: number): boolean => /[\p{L}\p{M}\p{N}_]/u.test(String.fromCodePoint(text.codePointAt(index) ?? 0));
  if (/^[\x00-\x7f]*$/.test(text)) {
    if (!isWord(at)) {
      if (!/\s/.test(text[at]!)) return [at, at + 1];
      let [start, end] = [at, at + 1];
      while (start > 0 && /\s/.test(text[start - 1]!)) start -= 1;
      while (end < text.length && /\s/.test(text[end]!)) end += 1;
      return [start, end];
    }
    let [start, end] = [at, at + 1];
    while (start > 0 && isWord(start - 1)) start -= 1;
    while (end < text.length && isWord(end)) end += 1;
    return [start, end];
  }
  words ??= new Intl.Segmenter(undefined, { granularity: "word" });
  const segment = words.segment(text).containing(at);
  return segment ? [segment.index, segment.index + segment.segment.length] : [at, at + 1];
}

/** What a click at `offset` selects. */
export function clickRange(text: string, offset: number, by: Granularity): TextRange {
  if (by === "line") return [0, text.length];
  if (by === "word" && text.length > 0) return wordRange(text, offset);
  const at = by === "word" ? 0 : Math.min(offset, text.length);
  return [at, at];
}

/** Where a selection began, widened to the word or line a double or triple click took. Shift-click extends from here. */
export interface SelectionAnchor {
  readonly start: TextPosition;
  readonly end: TextPosition;
}

export function anchorAt(hit: TextPosition, text: string, by: Granularity): SelectionAnchor {
  const [start, end] = clickRange(text, hit.offset, by);
  return { start: { ...hit, offset: start }, end: { ...hit, offset: end } };
}

/** The selection from the anchor to the pointer, by whole words or lines after a double or triple click. */
export function extendSelection(anchor: SelectionAnchor, hit: TextPosition, text: string, by: Granularity, side: LineSide | undefined): TextSelection {
  const focus = anchorAt(hit, text, by);
  return {
    ...(side === undefined ? {} : { side }),
    start: precedes(focus.start, anchor.start) ? focus.start : anchor.start,
    end: precedes(anchor.end, focus.end) ? focus.end : anchor.end,
  };
}

/** The selection after rows were rebuilt over the same lines, or undefined when one of its ends is gone. */
export function remapSelection(selection: TextSelection, rowOf: (key: LineKey) => number | undefined): TextSelection | undefined {
  const [start, end] = [rowOf(selection.start.key), rowOf(selection.end.key)];
  if (start === undefined || end === undefined) return undefined;
  return { ...selection, start: { ...selection.start, row: start }, end: { ...selection.end, row: end } };
}

/** The selected text: whole original lines, without numbers or markers, also where the row draws a line cut. */
export function selectedText(selection: TextSelection, textAt: (row: number, side: LineSide | undefined) => string | undefined): string {
  const parts: string[] = [];
  for (let row = selection.start.row; row <= selection.end.row; row += 1) {
    const text = textAt(row, selection.side);
    if (text === undefined) continue;
    const part = selectionInRow(selection, row, text.length);
    if (part) parts.push(text.slice(...part.range));
    // Ends at the start of this line: the break before it was selected.
    else if (row === selection.end.row && row > selection.start.row) parts.push("");
  }
  return parts.join("\n");
}
