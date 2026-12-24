/**
 * The reply card's lines: `PickyCursorResponseBubbleLayout` and its cache. The card shows eight lines at once and follows the voice,
 * so it must know where each line starts. It breaks the lines itself and draws each one as it broke it: what is measured is what is
 * drawn, whatever the browser would have done.
 */
import type { ReadingPosition } from "@picky/client-core/interaction/interaction-projection";
import type { TextRuler, TextStyle } from "../geometry/text-measure";
import { REPLY } from "../pending-tokens";
import { inlineRuns, paragraphsOf, plainText, readingRanges, type Run, type TextRange } from "./reply-text";

/** "Reply text size": Small, Default, Large, Extra large. */
export type ReplyTextSize = "small" | "standard" | "large" | "extraLarge";
const SIZES: Readonly<Record<ReplyTextSize, number>> = { small: 12, standard: 13, large: 15, extraLarge: 17 };

export interface ReplyMetrics {
  readonly fontSize: number;
  readonly maxTextWidth: number;
  readonly paddingX: number;
  readonly paddingY: number;
  readonly headerSize: number;
  readonly headerGap: number;
  readonly lineHeight: number;
  readonly lineSpacing: number;
  readonly paragraphGap: number;
}

/** Width and padding grow with the text, so a line holds the same words at every size. */
export function replyMetrics(size: ReplyTextSize, ruler: Pick<TextRuler, "lineHeight">): ReplyMetrics {
  const fontSize = SIZES[size];
  const scale = fontSize / REPLY.referenceSize;
  const paddingY = Math.round(REPLY.paddingY * scale);
  const lineHeight = ruler.lineHeight(fontSize);
  const lineSpacing = lineHeight * (REPLY.lineHeight - 1);
  return {
    fontSize,
    maxTextWidth: Math.round(REPLY.textWidth * scale),
    paddingX: Math.round(REPLY.paddingX * scale),
    paddingY,
    headerSize: fontSize - REPLY.headerStep,
    headerGap: Math.round(paddingY / 2),
    lineHeight,
    lineSpacing,
    paragraphGap: lineSpacing + (REPLY.paragraphGap * fontSize) / REPLY.bodySize,
  };
}

export interface LineRun extends Run {
  /** Undefined while nothing is read aloud, or the sentence is not in the card. */
  readonly isRead?: boolean;
}

export type ReplyLine = readonly LineRun[];

export interface ReplyLayout {
  readonly metrics: ReplyMetrics;
  readonly width: number;
  /** The lines on screen, by paragraph. */
  readonly paragraphs: readonly (readonly ReplyLine[])[];
  readonly firstLine: number;
  readonly lineCount: number;
}

interface Paragraph {
  readonly runs: readonly Run[];
  readonly text: string;
  readonly lines: readonly TextRange[];
}

interface Reply {
  readonly text: string;
  readonly size: ReplyTextSize;
  readonly metrics: ReplyMetrics;
  readonly width: number;
  readonly paragraphs: readonly Paragraph[];
  readonly lineCount: number;
}

const styleOf = ({ isBold, isItalic, isCode }: Run, size: number): TextStyle => ({ size, weight: isBold ? 700 : 500, isItalic, isCode });

function slice(runs: readonly Run[], { from, to }: TextRange): Run[] {
  let start = 0;
  return runs.flatMap((run) => {
    const text = run.text.slice(Math.max(0, from - start), Math.max(0, to - start));
    start += run.text.length;
    return text === "" ? [] : [{ ...run, text }];
  });
}

const widthOf = (runs: readonly Run[], size: number, ruler: TextRuler): number => runs.reduce((sum, run) => sum + ruler.width(run.text, styleOf(run, size)), 0);

/** Pieces that stay together: words with the spaces after them, parts of a hyphenated word, single ideographs and kana. */
const PIECE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}][、。，．！？」』）]*\s*|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[^\s-])*(?:-+(?=\S)|\s+|(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])|$)|-+/gu;

function breakLines(runs: readonly Run[], text: string, width: number, size: number, ruler: TextRuler): TextRange[] {
  const lines: TextRange[] = [];
  let hardStart = 0;
  for (const hardLine of text.split("\n")) {
    let [from, taken, at] = [hardStart, 0, hardStart];
    const close = (to: number): void => {
      lines.push({ from, to });
      [from, taken] = [to, 0];
    };
    for (const [piece] of hardLine.matchAll(PIECE)) {
      if (piece === "") continue;
      const range = { from: at, to: at + piece.length };
      const full = widthOf(slice(runs, range), size, ruler);
      const bare = piece.trimEnd() === piece ? full : widthOf(slice(runs, { from: at, to: at + piece.trimEnd().length }), size, ruler);
      if (taken > 0 && taken + bare > width) close(at);
      if (bare > width) {
        // A word longer than the line runs on.
        for (let next = at; next < range.to; next += 1) {
          const letter = widthOf(slice(runs, { from: next, to: next + 1 }), size, ruler);
          if (taken > 0 && taken + letter > width) close(next);
          taken += letter;
        }
      } else taken += full;
      at = range.to;
    }
    close(hardStart + hardLine.length);
    hardStart += hardLine.length + 1;
    from = hardStart;
  }
  return lines;
}

function measureReply(text: string, size: ReplyTextSize, ruler: TextRuler): Reply {
  const metrics = replyMetrics(size, ruler);
  const parsed = paragraphsOf(text).map((source) => {
    const runs = inlineRuns(source);
    return { runs, text: plainText(runs) };
  });
  const hardLines = parsed.flatMap(({ runs, text: plain }) => {
    let from = 0;
    return plain.split("\n").map((line) => {
      const range = { from, to: from + line.length };
      from = range.to + 1;
      return widthOf(slice(runs, range), metrics.fontSize, ruler);
    });
  });
  const width = Math.ceil(Math.min(Math.max(1, ...hardLines), metrics.maxTextWidth));
  const paragraphs = parsed.map((paragraph) => ({ ...paragraph, lines: breakLines(paragraph.runs, paragraph.text, width, metrics.fontSize, ruler) }));
  return { text, size, metrics, width, paragraphs, lineCount: paragraphs.reduce((sum, { lines }) => sum + lines.length, 0) };
}

/** Drops from the end until the ellipsis fits. */
function withEllipsis(line: readonly LineRun[], width: number, size: number, ruler: TextRuler): LineRun[] {
  let text = plainText(line).trimEnd();
  for (;;) {
    const cut = slice(line, { from: 0, to: text.length }) as LineRun[];
    const last = cut.at(-1) ?? { ...line[0], text: "" };
    const next = [...cut.slice(0, -1), { ...last, text: `${last.text}…` }];
    if (text === "" || widthOf(next, size, ruler) <= width) return next;
    text = [...text].slice(0, -1).join("").trimEnd();
  }
}

function showLines(reply: Reply, wanted: number, reading: readonly (TextRange | undefined)[] | undefined, ruler: TextRuler): ReplyLayout {
  const { paragraphs, metrics, width, lineCount } = reply;
  const firstLine = Math.min(Math.max(wanted, 0), Math.max(lineCount - REPLY.maxLines, 0));
  const end = Math.min(firstLine + REPLY.maxLines, lineCount);
  let index = 0;
  const shown = paragraphs.map(({ runs, lines }, paragraph) => lines.flatMap((range): ReplyLine[] => {
    const line = index;
    index += 1;
    if (line < firstLine || line >= end) return [];
    const read = reading?.[paragraph];
    const [from, to] = [Math.max(range.from, read?.from ?? 0), Math.min(range.to, read?.to ?? 0)];
    const parts: LineRun[] = !reading ? slice(runs, range)
      : from >= to ? slice(runs, range).map((run) => ({ ...run, isRead: false }))
        : [[range.from, from, false], [from, to, true], [to, range.to, false]].flatMap(([start, stop, isRead]) => slice(runs, { from: start as number, to: stop as number }).map((run) => ({ ...run, isRead: isRead as boolean })));
    return [line === end - 1 && end < lineCount ? withEllipsis(parts, width, metrics.fontSize, ruler) : parts];
  }));
  return { metrics, width, paragraphs: shown.filter((lines) => lines.length > 0), firstLine, lineCount: end - firstLine };
}

export interface ReplyInput {
  readonly text: string;
  /** Changes with the reply, or with the drawing step it belongs to. */
  readonly identity: string | null;
  readonly size: ReplyTextSize;
  readonly reading: ReadingPosition | null;
}

/** What the card remembers from one text to the next. */
export interface ReplyMemory {
  readonly input: ReplyInput;
  readonly reply: Reply;
  readonly followed?: string;
  readonly layout: ReplyLayout;
}

const sameReading = (a: ReadingPosition | null, b: ReadingPosition | null): boolean =>
  a === b || (a !== null && b !== null && a.current === b.current && a.upcoming.length === b.upcoming.length && a.upcoming.every((text, index) => text === b.upcoming[index]));

/**
 * The next layout. One reply only grows: a shorter version of it that shows for a moment is ignored. The window keeps the sentence
 * being read on its second line until the end of the reply stops it, and stays where it is when the voice ends.
 */
export function layoutReply(before: ReplyMemory | undefined, input: ReplyInput, ruler: TextRuler): ReplyMemory {
  const { text, identity, size, reading } = input;
  const isSameReply = before !== undefined && before.input.identity === identity && before.input.size === size;
  if (before && isSameReply && before.input.text === text && sameReading(before.input.reading, reading)) return before;
  let reply = before && isSameReply && before.reply.text === text ? before.reply : measureReply(text, size, ruler);
  if (before && isSameReply && Math.min(reply.lineCount, REPLY.maxLines) < Math.min(before.reply.lineCount, REPLY.maxLines)) reply = before.reply;
  const hasFollowed = isSameReply && before?.followed === reply.text;
  if (!reading) return { input, reply, followed: hasFollowed ? reply.text : undefined, layout: showLines(reply, hasFollowed ? before.layout.firstLine : 0, undefined, ruler) };
  const ranges = readingRanges(reply.paragraphs.map((paragraph) => paragraph.text), reading);
  const at = ranges?.findIndex((range) => range !== undefined) ?? -1;
  const start = ranges?.[at]?.from;
  if (start === undefined) return { input, reply, followed: reply.text, layout: showLines(reply, 0, undefined, ruler) };
  const above = reply.paragraphs.slice(0, at).reduce((sum, { lines }) => sum + lines.length, 0);
  const line = above + Math.max(0, reply.paragraphs[at].lines.filter(({ from }) => from <= start).length - 1);
  return { input, reply, followed: reply.text, layout: showLines(reply, line - 1, ranges, ruler) };
}
