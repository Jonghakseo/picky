import { describe, expect, it } from "vitest";
import { fileDiff, numberedHunk } from "./diff";
import { changedLines, findMatches, MATCH_LIMIT, openFileLines, revealOffset, stepMatch } from "./find";
import { anchorAt, clickRange, coveredRows, extendSelection, isEmptySelection, remapSelection, selectedText, selectionInRow, type TextPosition, type TextSelection } from "./selection";
import { codeWidth, drawnText, wrapLine, type CodeMeasure } from "./wrap";
import type { DiffLine } from "./types";

const lines = ["const a = 1;", "", "  return a_b + 가나다;", "end"];
const at = (row: number, offset: number): TextPosition => ({ row, key: `${row}`, offset });
const textAt = (row: number): string | undefined => lines[row];
const selection = (start: TextPosition, end: TextPosition): TextSelection => ({ start, end });

describe("selected text", () => {
  // parity: P06-075, P07-108
  it("is the lines' own text with their breaks", () => {
    expect(selectedText(selection(at(0, 6), at(2, 8)), textAt)).toBe("a = 1;\n\n  return");
    expect(selectedText(selection(at(0, 0), at(3, 3)), textAt)).toBe(lines.join("\n"));
    // Ends at the start of a line: the break before it is part of the selection.
    expect(selectedText(selection(at(0, 0), at(1, 0)), textAt)).toBe("const a = 1;\n");
  });

  // parity: P07-102
  it("passes over rows without a line on its side", () => {
    const withCard = (row: number): string | undefined => (row === 1 ? undefined : row === 0 ? "above" : "below");
    expect(selectedText(selection(at(0, 0), at(2, 5)), withCard)).toBe("above\nbelow");
  });

  // parity: P06-077
  it("covers each row's part and says where the line break is selected too", () => {
    const picked = selection(at(0, 6), at(2, 0));
    expect(selectionInRow(picked, 0, 12)).toEqual({ range: [6, 12], includesLineBreak: true });
    expect(selectionInRow(picked, 1, 0)).toEqual({ range: [0, 0], includesLineBreak: true });
    expect(selectionInRow(picked, 2, 22)).toBeUndefined();
    expect(selectionInRow(picked, 3, 3)).toBeUndefined();
  });

  // parity: P07-112
  it("does not cover a line it only reaches the start of", () => {
    expect(coveredRows(selection(at(0, 6), at(2, 0)))).toEqual([0, 1]);
    expect(coveredRows(selection(at(1, 0), at(1, 0)))).toEqual([1, 1]);
  });

  // parity: P07-103
  it("takes a word on a double click and the line on a triple click", () => {
    expect(clickRange(lines[2]!, 10, "word")).toEqual([9, 12]);
    expect(clickRange(lines[2]!, 16, "word")).toEqual([15, 18]);
    expect(clickRange("a  b", 1, "word")).toEqual([1, 3]);
    expect(clickRange("f(x)", 1, "word")).toEqual([1, 2]);
    expect(clickRange(lines[2]!, 3, "line")).toEqual([0, 19]);
    expect(clickRange("", 0, "word")).toEqual([0, 0]);
  });

  // parity: P07-103, P07-104
  it("extends by words from where a double click began, in both directions", () => {
    const anchor = anchorAt(at(2, 10), lines[2]!, "word");
    expect(extendSelection(anchor, at(2, 4), lines[2]!, "word", undefined)).toEqual(selection(at(2, 2), at(2, 12)));
    expect(extendSelection(anchor, at(3, 1), lines[3]!, "word", "new")).toEqual({ side: "new", ...selection(at(2, 9), at(3, 3)) });
    const caret = anchorAt(at(1, 0), "", "character");
    expect(isEmptySelection(extendSelection(caret, at(1, 0), "", "character", undefined))).toBe(true);
  });

  // parity: P06-076, P07-113
  it("follows its lines to other rows and ends when one of them is gone", () => {
    const picked = selection(at(0, 6), at(2, 3));
    const moved = remapSelection(picked, (key) => Number(key) + 5);
    expect([moved?.start.row, moved?.end.row, moved?.end.offset]).toEqual([5, 7, 3]);
    expect(remapSelection(picked, (key) => (key === "2" ? undefined : 0))).toBeUndefined();
  });
});

describe("find", () => {
  const line = (text: string, kind: DiffLine["kind"] = "context"): DiffLine => ({ kind, oldNumber: 1, newNumber: 1, text });
  const file = (path: string, texts: DiffLine[]) => fileDiff({ path, status: "modified", hunks: [numberedHunk("@@", texts)] });
  const files = [file("a.ts", [line("Token token"), line("gone token", "deletion"), line("new TOKEN", "addition")]), file("b.md", [line("token")])];

  // parity: P06-113, P06-114, P07-115
  it("matches without case and outer spaces, in row order, and leaves previewed files out", () => {
    const found = findMatches("  TOKEN ", changedLines(files, "unified", new Set()));
    expect(found.matches.map((match) => [match.key, ...match.range])).toEqual([["0:0:0", 0, 5], ["0:0:0", 6, 11], ["0:0:1", 5, 10], ["0:0:2", 4, 9], ["1:0:0", 0, 5]]);
    expect(findMatches("token", changedLines(files, "unified", new Set(["b.md"]))).matches).toHaveLength(4);
    // Both halves of an unchanged line are searched side by side.
    expect(findMatches("token", changedLines(files, "split", new Set(["b.md"]))).matches.map((match) => match.key)).toEqual(["0:0:0:old", "0:0:0:old", "0:0:0:new", "0:0:0:new", "0:0:1:old", "0:0:2:new"]);
    expect(findMatches("a.b(", openFileLines(["a.b(", "axb("])).matches).toHaveLength(1);
    expect(findMatches(" ", openFileLines(["  "])).currentIndex).toBeUndefined();
  });

  // parity: P06-116
  it("steps around the ends", () => {
    const found = findMatches("token", openFileLines(["token token"]));
    expect(found.currentIndex).toBe(0);
    expect(stepMatch(found, -1).currentIndex).toBe(1);
    expect(stepMatch(stepMatch(found, 1), 1).currentIndex).toBe(0);
  });

  // parity: P06-117
  it("stops counting at 5,000", () => {
    const found = findMatches("x", openFileLines([`${"x".repeat(MATCH_LIMIT)}x`]));
    expect([found.matches.length, found.isCapped]).toEqual([5_000, true]);
    expect(findMatches("x", openFileLines(["x".repeat(MATCH_LIMIT)])).isCapped).toBe(false);
  });

  // parity: P06-119
  it("keeps the current match when the content changes around it", () => {
    const kept = { key: "line:2", range: [0, 1] as const, file: 0 };
    expect(findMatches("x", openFileLines(["x", "x"]), kept).currentIndex).toBe(1);
    expect(findMatches("x", openFileLines(["x"]), kept).currentIndex).toBe(0);
  });

  // parity: P06-118, P07-117
  it("scrolls sideways only for a match out of view, with 4 characters before it", () => {
    const view = { current: 100, codeWidth: 200, maximum: 900, characterWidth: 6 };
    expect(revealOffset(view, { start: 120, end: 160 })).toBe(100);
    expect(revealOffset(view, { start: 500, end: 540 })).toBe(476);
    expect(revealOffset(view, { start: 10, end: 20 })).toBe(0);
    expect(revealOffset(view, { start: 2_000, end: 2_010 })).toBe(900);
  });
});

describe("long lines", () => {
  /** Latin one column, Hangul two, as the bundled code font draws them. */
  const measure: CodeMeasure = { characterWidth: 6, advance: (point) => (/[\uac00-\ud7a3]/.test(point) ? 12 : 6) };
  const pieces = (text: string, width: number): string[] => wrapLine(text, width, measure).pieces.map((piece) => text.slice(...piece));

  // parity: P06-041
  it("are cut after 400 units, never inside a character", () => {
    expect(drawnText("x".repeat(400))).toHaveLength(400);
    expect(drawnText("x".repeat(401))).toBe(`${"x".repeat(400)} \u2026`);
    expect(drawnText(`${"x".repeat(399)}👨‍👩‍👧${"y".repeat(9)}`)).toBe(`${"x".repeat(399)} \u2026`);
  });

  // parity: P06-094
  it("break at spaces into pieces that fit and keep their indentation", () => {
    const text = `        ${Array.from({ length: 40 }, (_, index) => `word${index + 1}`).join(" ")}`;
    const wrapped = wrapLine(text, 300, measure);
    const parts = pieces(text, 300);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("")).toBe(text);
    expect(wrapped.indent).toBe(48);
    parts.forEach((part, index) => {
      expect(codeWidth(part.trimEnd(), measure)).toBeLessThanOrEqual(index === 0 ? 300 : 300 - 48);
      if (index > 0) expect(part.startsWith(" ") || !parts[index - 1]!.endsWith(" ")).toBe(false);
    });
  });

  // parity: P06-094
  it("break inside a word that is longer than the view, and indent by half the width at most", () => {
    expect(pieces("x".repeat(200), 300)).toHaveLength(4);
    expect(wrapLine(`${" ".repeat(60)}${"y".repeat(60)}`, 300, measure).indent).toBe(150);
    expect(pieces("한글".repeat(30), 300).every((part) => codeWidth(part, measure) <= 300)).toBe(true);
    expect(pieces("let total = 1", 400)).toEqual(["let total = 1"]);
  });

  it("count a tab to the next stop of 28 points, as the Mac draws it", () => {
    expect(codeWidth("\ta", measure)).toBe(34);
    expect(codeWidth("ab\tc", measure)).toBe(34);
  });
});
