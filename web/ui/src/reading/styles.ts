/**
 * The looks a document is read in, and the gaps between its blocks (`PickyReadingStyle`, `PickyMarkdownBlockSpacing`). Points at a text
 * scale of 1. `contracts/markdown/expected.json` holds these to the Mac's own answers. The colors are in reading.css.
 */
import type { MacBlock } from "../room/markdown/mac-blocks";

/**
 * - `hubReading`: an answer in the Hub's conversation, an inbox item, a meeting's notes.
 * - `compact`: the same in Quick Input and the meeting card.
 * - `report`: a message in the report panel or window. It alone draws Mermaid diagrams.
 * - `taskDetails`: the fields of a Task.
 */
export type ReadingPreset = "hubReading" | "compact" | "report" | "taskDetails";

export interface ReadingStyle {
  body: number;
  weight: number;
  /** A multiple of the font's own line, or points more than it. */
  leading: { multiple: number } | { extra: number };
  /** From level 1; deeper levels have the last one. */
  headings: readonly number[];
  /** Level 1, then all others. */
  headingWeights: readonly number[];
  isRounded: boolean;
  gaps: { paragraph: number; bullet: number; listLeading: number; headingLeading: number; headingTrailing: number; embedded: number };
  label: readonly [size: number, above: number, below: number];
  lineGap: number;
  indent: number;
  code: readonly [size: number, padding: number];
  table: readonly [size: number, paddingX: number, paddingY: number];
  isReport: boolean;
  hasQuoteBar: boolean;
}

const PROSE = { leading: { multiple: 1.3 }, headingWeights: [600], isRounded: false, lineGap: 2, isReport: false, hasQuoteBar: false } as const;

export const READING_STYLES: Readonly<Record<ReadingPreset, ReadingStyle>> = {
  hubReading: {
    ...PROSE, body: 14, weight: 400, headings: [18.5, 16.5, 15], gaps: { paragraph: 11, bullet: 3, listLeading: 7.5, headingLeading: 19.5, headingTrailing: 4.5, embedded: 8.5 },
    label: [12, 18, 0], indent: 16, code: [12, 10], table: [12.5, 7, 7],
  },
  compact: {
    ...PROSE, body: 11.5, weight: 500, headings: [15, 13.5, 12.5], gaps: { paragraph: 9, bullet: 2.5, listLeading: 6, headingLeading: 16, headingTrailing: 3.5, embedded: 7 },
    label: [10.5, 10, 0], indent: 12, code: [10.5, 8], table: [10.5, 6, 5],
  },
  report: {
    body: 15, weight: 400, leading: { extra: 6 }, headings: [26, 20, 17, 15.5], headingWeights: [600, 500], isRounded: true, gaps: { paragraph: 14, bullet: 4, listLeading: 9, headingLeading: 26, headingTrailing: 6, embedded: 14 },
    label: [12, 18, 0], lineGap: 2, indent: 18, code: [14, 12], table: [14, 10, 8], isReport: true, hasQuoteBar: true,
  },
  taskDetails: {
    ...PROSE, body: 12, weight: 400, leading: { extra: 0 }, headings: [13], gaps: { paragraph: 2, bullet: 2, listLeading: 2, headingLeading: 2, headingTrailing: 2, embedded: 2 },
    label: [12, 8, 2], indent: 14, code: [11, 8], table: [11, 7, 7],
  },
};

/** A block of a document: what Markdown makes, a section's label inside the same text, and lines shown as they are written. */
export type ReadingBlock = MacBlock | { kind: "label"; text: string } | { kind: "lines"; lines: readonly string[]; isMonospaced?: boolean };

const isBox = ({ kind }: ReadingBlock): boolean => kind === "table" || kind === "code" || kind === "mermaid";

/** The room above `block`; the first one has none. */
export function gapAbove(block: ReadingBlock, previous: ReadingBlock | undefined, { gaps, label, isReport }: ReadingStyle): number {
  if (!previous) return 0;
  if (block.kind === "label") return label[1];
  if (previous.kind === "label") return label[2];
  // A report's diagram stands between two texts, with the same room on both sides whatever they begin with.
  if (isReport && (block.kind === "mermaid" || previous.kind === "mermaid")) return gaps.embedded;
  if (block.kind === "heading") return gaps.headingLeading;
  if (previous.kind === "heading") return gaps.headingTrailing;
  if (isBox(previous) || isBox(block)) return gaps.embedded;
  if (block.kind === "bullet") return previous.kind === "bullet" ? gaps.bullet : gaps.listLeading;
  return gaps.paragraph;
}

/** What a column may take before it wraps, padding included. */
const COLUMN = { least: 44, most: 360 } as const;

/**
 * Widths of a table's columns, from the widest line each one holds, so that a short column stays narrow. Together they are the most the
 * table takes; where it has less, each keeps its share.
 */
export function columnWidths(rows: readonly (readonly string[])[], padding: number, widthOf: (text: string, isHeader: boolean) => number): number[] {
  const count = Math.max(0, ...rows.map((row) => row.length));
  return Array.from({ length: count }, (_, column) => {
    const widest = Math.max(0, ...rows.flatMap((row, index) => (row[column] ?? "").split("\n").map((line) => widthOf(line, index === 0))));
    return Math.min(Math.max(Math.ceil(widest) + padding * 2, COLUMN.least), COLUMN.most);
  });
}
