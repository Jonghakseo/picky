import { describe, expect, it } from "vitest";
import type { RowSegment } from "../model/rows";
import { wrapLine } from "../model/wrap";
import { RowGeometry, ScrollSpace } from "./geometry";
import { CanvasMeasure, caretX, offsetAtPoint } from "./measure";
import { cardFrame, commentChrome, reviewMetrics } from "./metrics";

const segment = (file: number, lines: number): RowSegment => ({ file, path: `f${file}`, widest: 80, hasCards: false, rows: [{ type: "fileHeader" }, ...Array.from({ length: lines }, (_, line) => ({ type: "line" as const, hunk: 0, line })), { type: "gap" }] });
const heights = { fileHeader: 33, line: 20, gap: 12 } as Record<string, number>;

describe("where rows sit", () => {
  const segments = [segment(0, 3), segment(1, 0), segment(2, 2)];
  const geometry = new RowGeometry(segments, (_, row) => heights[row.type]!, () => "1", new WeakMap());

  it("finds rows by position and positions by row across files", () => {
    expect([geometry.count, geometry.height]).toEqual([11, 3 * 45 + 5 * 20]);
    for (let row = 0; row < geometry.count; row += 1) {
      const top = geometry.topOf(row);
      expect(geometry.rowAt(top)).toBe(row);
      expect(geometry.rowAt(top + geometry.heightOf(row) - 0.5)).toBe(row);
    }
    expect([geometry.rowAt(-50), geometry.rowAt(1e9)]).toEqual([0, 10]);
    expect(geometry.place(5)).toEqual({ segment: 1, index: 0 });
    expect(new RowGeometry([], () => 0, () => "1", new WeakMap()).rowAt(0)).toBe(-1);
  });

  it("measures only the files whose rows or surroundings changed", () => {
    const cache = new WeakMap();
    let measured = 0;
    const build = (list: RowSegment[], version: string) => new RowGeometry(list, (_, row) => { measured += 1; return heights[row.type]!; }, () => version, cache);
    build(segments, "a");
    measured = 0;
    build([segments[0]!, segment(1, 7), segments[2]!], "a");
    expect(measured).toBe(9);
    build(segments, "b");
    expect(measured).toBe(9 + 11);
  });
});

describe("a document taller than a browser can lay out", () => {
  // parity: P07-095
  it("scrolls pixel for pixel, reaches both ends, and jumps with the scrollbar", () => {
    const space = new ScrollSpace(1_000_000, 500, 20_000);
    let container = space.moveTo(400_000);
    let top = 400_000;
    for (let step = 0; step < 2_000; step += 1) {
      const next = Math.min(container + 60, space.height - 500);
      const result = space.scrolled(next, container);
      expect(result.top).toBe(top + 60);
      top = result.top;
      container = result.rebase ?? next;
      expect(container + space.offset).toBe(top);
    }
    expect(space.scrolled(space.height - 500, 0).top).toBe(space.maximum);
    expect(space.scrolled(0, 10_000).top).toBe(0);
    expect(space.scrolled(9_750, 0).top).toBeCloseTo(space.maximum / 2, -2);
  });

  it("is the document itself while it fits", () => {
    const space = new ScrollSpace(5_000, 500);
    expect(space.moveTo(9_999)).toBe(4_500);
    expect(space.scrolled(300, 4_500)).toEqual({ top: 300 });
  });

  it("goes on to the very top from close to it", () => {
    const space = new ScrollSpace(1_000_000, 500, 20_000);
    let container = space.moveTo(3_000);
    let top = 3_000;
    while (top > 0) {
      const next = Math.max(0, container - 100);
      const result = space.scrolled(next, container);
      expect(result.top).toBe(Math.max(0, top - 100));
      top = result.top;
      container = result.rebase ?? next;
    }
    expect(top).toBe(0);
  });
});

describe("text under the pointer", () => {
  const context = { font: "", measureText: (text: string) => ({ width: [...text].reduce((width, point) => width + (/[\uac00-\ud7a3]/.test(point) ? 12 : 6), 0) }) };
  const measure = new CanvasMeasure(context, "12px code");

  it("is the caret nearest to a point, over Hangul and tabs", () => {
    const at = (text: string, x: number) => offsetAtPoint(text, { x, y: 5 }, 20, undefined, measure);
    expect([at("abc", -4), at("abc", 2), at("abc", 4), at("abc", 99)]).toEqual([0, 0, 1, 3]);
    expect([at("가나b", 5), at("가나b", 7), at("가나b", 26)]).toEqual([0, 1, 2]);
    expect(at("\tx", 20)).toBe(1);
    expect(caretX("가\tx", 2, measure)).toBe(28);
  });

  // parity: P06-095
  it("follows the pieces of a wrapped line", () => {
    const text = "  alpha beta gamma delta";
    const wrap = wrapLine(text, 78, measure);
    expect(wrap.pieces.map((piece) => text.slice(...piece))).toEqual(["  alpha beta ", "gamma delta"]);
    expect(offsetAtPoint(text, { x: 12 + 6 * 2, y: 25 }, 20, wrap, measure)).toBe(15);
    expect(offsetAtPoint(text, { x: 0, y: 500 }, 20, wrap, measure)).toBe(13);
  });

  // parity: P06-041
  it("means the line's end on the cut of a very long line", () => {
    const text = "x".repeat(900);
    expect(offsetAtPoint(text, { x: 401 * 6 + 5, y: 5 }, 20, undefined, measure)).toBe(900);
    expect(offsetAtPoint(text, { x: 399 * 6, y: 5 }, 20, undefined, measure)).toBe(399);
  });
});

describe("sizes", () => {
  // parity: P07-096, P06-037, P07-097
  it("follow the font as on the Mac", () => {
    expect(reviewMetrics(1)).toMatchObject({ line: 20, header: 33, hunk: 23, notice: 37, gap: 12, draft: 125 });
    expect(reviewMetrics(1.5)).toMatchObject({ line: 27, header: 40, hunk: 30, notice: 44 });
    expect(reviewMetrics(1).numberColumn).toBeCloseTo(40.45, 1);
  });

  // parity: P07-135, P06-079
  it("place cards at the code, no wider than 640 and no narrower than their minimum", () => {
    const metrics = reviewMetrics(1);
    expect(cardFrame({ layout: "unified", side: "new", width: 2_000 }, metrics)).toEqual({ x: metrics.unifiedText - 8, width: 640 });
    expect(cardFrame({ layout: "unified", side: "new", width: 300 }, metrics).width).toBe(280);
    const right = cardFrame({ layout: "split", side: "new", width: 880 }, metrics);
    expect(right).toEqual({ x: 440 + metrics.splitText - 8, width: 440 - (metrics.splitText - 8) - 12 });
    expect(cardFrame({ layout: "split", side: "old", width: 300 }, metrics).width).toBe(160);
    expect(commentChrome(metrics)).toBe(55);
  });
});
