/**
 * Where long lines break when the viewer wraps them. A wrapped line keeps one row that grows by a visual line per piece;
 * pieces after the first keep the line's indentation, up to half the width. Port of PickyReviewLineWrap.swift.
 */
import type { TextRange } from "./inline-diff";
import { MAX_DRAWN_CHARACTERS } from "./rows";

/** Measures code as it is drawn, so a row's height is known before the row exists. */
export interface CodeMeasure {
  readonly characterWidth: number;
  /** The width of one code point that is no tab. */
  advance(codePoint: string): number;
}

/** The Mac draws a tab to the next multiple of 28 points, AppKit's default (`NSParagraphStyle`), at every text size. */
export const TAB_WIDTH = 28;

export interface WrappedLine {
  readonly pieces: readonly TextRange[];
  readonly indent: number;
}

/** What a row draws of a line: all of it, or its first 400 units, a space and an ellipsis. Never cuts inside a character. */
export function drawnText(text: string): string {
  const end = drawnLength(text);
  return end < text.length ? `${text.slice(0, end)} \u2026` : text;
}

let graphemes: Intl.Segmenter | undefined;

/** How much of the line itself is drawn. */
export function drawnLength(text: string): number {
  if (text.length <= MAX_DRAWN_CHARACTERS) return text.length;
  const [before, after] = [text.charCodeAt(MAX_DRAWN_CHARACTERS - 1), text.charCodeAt(MAX_DRAWN_CHARACTERS)];
  if (before < 0x300 && after < 0x300) return MAX_DRAWN_CHARACTERS;
  graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  // A window around the cut is enough: no character is this long.
  const from = MAX_DRAWN_CHARACTERS - 64;
  const inside = graphemes.segment(text.slice(from, MAX_DRAWN_CHARACTERS + 64)).containing(64);
  return inside ? from + inside.index : MAX_DRAWN_CHARACTERS;
}

/** The width from the start of the line to each code point; `x` is where the text starts, for tabs. */
export function codeWidth(text: string, measure: CodeMeasure, x = 0): number {
  let width = x;
  for (const point of text) width = point === "\t" ? (Math.floor(width / TAB_WIDTH) + 1) * TAB_WIDTH : width + measure.advance(point);
  return width - x;
}

const CJK = /[\u1100-\u11ff\u2e80-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\uff00-\uffef]/;

/** Whether a line may break before `next`: after spaces, after a hyphen or a closing mark inside a word, and between CJK characters. */
function mayBreak(previous: string, next: string): boolean {
  if (next === " " || next === "\t") return false;
  if (previous === " " || previous === "\t") return true;
  if (/[-)\]}/?!|]/.test(previous) && /[\p{L}([{]/u.test(next)) return true;
  return (CJK.test(previous) && /[\p{L}\p{N}]/u.test(next)) || (CJK.test(next) && /[\p{L}\p{N},.;:!?)\]}]/u.test(previous));
}

export function wrapLine(line: string, width: number, measure: CodeMeasure): WrappedLine {
  const text = drawnText(line);
  const whole: WrappedLine = { pieces: [[0, text.length]], indent: 0 };
  // Short lines fit without measuring: no character is wider than two columns, tabs aside.
  if (width <= measure.characterWidth * 4 || (text.length * measure.characterWidth * 2 <= width && !text.includes("\t")) || codeWidth(text, measure) <= width) return whole;
  const leading = /^[ \t]*/.exec(text)![0];
  const indent = Math.min(codeWidth(leading, measure), width / 2);
  const pieces: TextRange[] = [];
  let start = 0;
  let x = 0;
  let previous = "";
  let breakAt = 0;
  let offset = 0;
  while (offset < text.length) {
    const point = String.fromCodePoint(text.codePointAt(offset)!);
    const available = pieces.length === 0 ? width : width - indent;
    if (offset > start && mayBreak(previous, point) && offset > leading.length) breakAt = offset;
    const next = point === "\t" ? (Math.floor(x / TAB_WIDTH) + 1) * TAB_WIDTH : x + measure.advance(point);
    // Spaces hang past the end instead of starting a piece.
    if (next > available + 0.01 && offset > start && point !== " " && point !== "\t") {
      const end = breakAt > start ? breakAt : offset;
      pieces.push([start, end]);
      start = end;
      offset = end;
      x = 0;
      previous = "";
      continue;
    }
    x = next;
    previous = point;
    offset += point.length;
  }
  pieces.push([start, text.length]);
  return { pieces, indent };
}
