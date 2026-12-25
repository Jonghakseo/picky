/** The looks of a document against what the Mac's own code says of them (contracts/markdown, recorded by scripts/markdown-fixture/run.sh). */
import { describe, expect, it } from "vitest";
import cases from "../../../../contracts/markdown/cases.json";
import expected from "../../../../contracts/markdown/expected.json";
import { macBlocks } from "../room/markdown/mac-blocks";
import { columnWidths, gapAbove, READING_STYLES, type ReadingBlock, type ReadingPreset } from "./styles";

const PRESETS = Object.keys(READING_STYLES) as ReadingPreset[];

describe("the looks of a document", () => {
  // parity: P26-145, P26-146
  it.each(PRESETS)("are the Mac's: %s", (preset) => {
    expect(READING_STYLES[preset]).toEqual(expected.styles[preset]);
  });

  // parity: P26-147
  it.each(PRESETS)("set blocks as far apart as the Mac: %s", (preset) => {
    const style = READING_STYLES[preset];
    cases.readings.forEach((text, index) => {
      const blocks: ReadingBlock[] = macBlocks(text);
      // A diagram the Mac draws leaves this text, with the same room on both sides; the record has it as code.
      if (style.isReport && blocks.some(({ kind }) => kind === "mermaid")) return;
      // The record has an entry for every line of code and every cell; the first one carries the gap.
      const seen = expected.readings[index]![preset] as { gap: number; box?: { cell: number[] } }[];
      const firsts: number[] = [];
      let at = 0;
      for (const block of blocks) {
        firsts.push(seen[at]!.gap);
        at += block.kind === "code" || block.kind === "mermaid" ? Math.max(1, block.text.split("\n").length) : block.kind === "table" ? (block.rows.length + 1) * block.headers.length : 1;
      }
      expect(at).toBe(seen.length);
      expect(blocks.map((block, place) => gapAbove(block, blocks[place - 1], style))).toEqual(firsts);
    });
  });
});

describe("the columns of a table", () => {
  const width = (text: string, isHeader: boolean): number => text.length * (isHeader ? 11 : 10);

  // parity: P26-152
  it("follow the longest line each holds, between 44 and 360 points", () => {
    expect(columnWidths([["#", "Name", "What"], ["1", "Ten letter", "x".repeat(80)], ["2", "a\nlonger one than", ""]], 7, width)).toEqual([44, 164, 360]);
    expect(columnWidths([["Long header", ""]], 7, width)).toEqual([135, 44]);
  });
});
