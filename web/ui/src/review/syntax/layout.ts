/**
 * A hunk as the two texts its sides are, and colored ranges cut over lines. Port of `PickyReviewSyntaxLayout`
 * (PickyReviewSyntax.swift).
 */
import type { LineKind } from "../model/types";
import type { Span } from "./highlighter";

export interface CodeSide {
  readonly text: string;
  /** Line indexes in the hunk or file, and where each starts in `text`. */
  readonly lines: readonly number[];
  readonly starts: readonly number[];
}

export function codeSide(lines: readonly string[], shows: (index: number) => boolean = () => true): CodeSide {
  const [indexes, starts, texts]: [number[], number[], string[]] = [[], [], []];
  let offset = 0;
  lines.forEach((line, index) => {
    if (!shows(index)) return;
    indexes.push(index);
    starts.push(offset);
    texts.push(line, "\n");
    offset += line.length + 1;
  });
  return { text: texts.join(""), lines: indexes, starts };
}

/** Line, start, length and token of every colored stretch, four numbers each, in line order. */
export type PackedSpans = Uint32Array;

/** Cuts spans over the lines they touch. They keep their order within a line, so a nested one still paints last. */
export function distribute(spans: readonly Span[], side: CodeSide, keeps: (line: number) => boolean = () => true): number[][] {
  const { lines, starts, text } = side;
  const byLine: number[][] = lines.map(() => []);
  let first = 0;
  for (const [start, length, token] of spans) {
    // Spans come sorted by start, so the search goes on from the last one.
    while (first + 1 < starts.length && starts[first + 1]! <= start) first += 1;
    const end = start + length;
    for (let index = first; index < lines.length && starts[index]! < end; index += 1) {
      const lineStart = starts[index]!;
      const lineEnd = (starts[index + 1] ?? text.length) - 1;
      const [from, to] = [Math.max(start, lineStart), Math.min(end, lineEnd)];
      if (to > from) byLine[index]!.push(lines[index]!, from - lineStart, to - from, token);
    }
  }
  return byLine.filter((_, index) => keeps(lines[index]!));
}

/**
 * Colors for a hunk: added and unchanged lines from its new side, removed ones from its old side, so a string or comment over
 * several lines keeps its color on both. Without `kinds` the lines are a whole file.
 */
export async function lineColors(lines: readonly string[], kinds: readonly LineKind[] | undefined, highlight: (text: string) => Promise<Span[]>): Promise<PackedSpans> {
  const parts: number[][] = [];
  if (!kinds || kinds.some((kind) => kind !== "deletion")) {
    const side = codeSide(lines, (index) => kinds?.[index] !== "deletion");
    parts.push(...distribute(await highlight(side.text), side));
  }
  if (kinds?.includes("deletion")) {
    const side = codeSide(lines, (index) => kinds[index] !== "addition");
    parts.push(...distribute(await highlight(side.text), side, (line) => kinds[line] === "deletion"));
  }
  return Uint32Array.from(parts.flat());
}

/** Unpacks into spans by line, as the viewers read them. */
export function spansByLine(packed: PackedSpans): Map<number, Uint32Array> {
  const result = new Map<number, Uint32Array>();
  for (let start = 0; start < packed.length;) {
    const line = packed[start]!;
    let end = start;
    while (end < packed.length && packed[end] === line) end += 4;
    const spans = new Uint32Array(((end - start) / 4) * 3);
    for (let from = start, to = 0; from < end; from += 4, to += 3) spans.set(packed.subarray(from + 1, from + 4), to);
    result.set(line, spans);
    start = end;
  }
  return result;
}
