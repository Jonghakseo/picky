/** The Mac's own geometry answers, recorded by web/ui/tools/overlay-harness/swift/run.sh, against the port. */
import { describe, expect, it } from "vitest";
import type { ReplaceTextStyle } from "@picky/client-core/interaction/interaction-state";
import answers from "../testing/swift-answers.json";
import { drawing } from "../testing/drawings";
import { flightSeconds, springValue } from "../model/motion";
import { labelCentre, spotlightHoles } from "./annotations";
import { layoutCallouts } from "./callouts";
import { ACTIVITY_SIDES, placeBubble } from "./placement";
import type { Point, Rect } from "./rect";
import { fitReplaceText } from "./replace-text";
import { roughLineStrokes, roughPathStrokes, roughRectStrokes, type RoughStroke } from "./rough";
import type { TextRuler } from "./text-measure";

const rect = ([x, y, width, height]: readonly number[]): Rect => ({ x, y, width, height });
const list = ({ x, y, width, height }: Rect): number[] => [x, y, width, height];
const point = ({ x, y }: Point): number[] => [x, y];

/** Compares nested numbers to a hundred-thousandth of a pixel. */
function expectClose(actual: unknown, expected: unknown): void {
  const flat = (value: unknown): number[] => (Array.isArray(value) ? value.flatMap(flat) : [value as number]);
  const [left, right] = [flat(actual), flat(expected)];
  expect(left).toHaveLength(right.length);
  for (const [index, value] of right.entries()) expect(left[index]).toBeCloseTo(value, 5);
}

/** The widths SF Pro had when the answers were recorded. */
const ruler: TextRuler = {
  lineHeight: (size) => (answers.lineHeights as Record<string, number>)[size.toFixed(1)],
  width(text, { size, weight }) {
    const width = (answers.widths as Record<string, number>)[`${size.toFixed(1)} ${weight} ${text}`];
    if (width === undefined) throw new Error(`no recorded width for ${size} ${weight} ${text}`);
    return width;
  },
};

describe("the Mac's geometry", () => {
  // parity: P15-128, P15-129, P15-139
  it("draws the same rough strokes for the same drawing", () => {
    const numbers = (strokes: readonly RoughStroke[]): number[][][] => strokes.map((stroke) => stroke.map((command) => [...point(command.to), ...(command.type === "cubic" ? [...point(command.control1), ...point(command.control2)] : [])]));
    for (const { id, paths } of answers.strokes.line) expectClose(numbers(roughLineStrokes(id, { x: 10, y: 20 }, { x: 90, y: 80 })), paths);
    for (const { id, paths } of answers.strokes.rect) expectClose(numbers(roughRectStrokes(id, { x: 20, y: 30, width: 800, height: 50 })), paths);
    for (const { id, paths } of answers.strokes.path) {
      expectClose(numbers(roughPathStrokes(id, [
        { type: "move", to: { x: 10, y: 20 } }, { type: "line", to: { x: 30, y: 40 } },
        { type: "cubic", to: { x: 90, y: 100 }, control1: { x: 50, y: 60 }, control2: { x: 70, y: 80 } },
      ])), paths);
    }
  });

  // parity: P15-070, P15-071, P15-073
  it.each(answers.bubbles.map((answer, index) => [index, answer] as const))("puts bubble %i on the same side", (_, answer) => {
    const placed = placeBubble({ x: answer.at[0], y: answer.at[1] }, { width: answer.size[0], height: answer.size[1] }, { width: answer.screen[0], height: answer.screen[1] }, undefined, answer.isActivity ? ACTIVITY_SIDES : undefined);
    expect(placed.side).toBe(answer.side);
    expectClose(point(placed.at), answer.topLeft);
  });

  // parity: P15-132, P15-134
  it.each(answers.labels.map((answer, index) => [index, answer] as const))("puts label %i at the same place and cuts the same hole", (_, answer) => {
    const [from, to] = [answer.from, answer.to].map(([x, y]) => ({ x, y }));
    const shape = answer.shape as "rect" | "line" | "path";
    const item = drawing({
      shape, spotlight: true, point: from, endPoint: to, pathCommands: [{ type: "move", to: from }, { type: "line", to }],
      rect: { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(from.x - to.x), height: Math.abs(from.y - to.y) },
    });
    const centre = labelCentre(item, { width: answer.label[0], height: answer.label[1] }, { width: 640, height: 400 });
    expectClose(centre && point(centre), answer.centre);
    expectClose(spotlightHoles([item]).flatMap((hole) => [...list(hole.rect), hole.cornerRadius]), answer.hole);
  });

  // parity: P15-143, P15-144, P15-145
  it.each(answers.cards.map((answer, index) => [index, answer] as const))("lays out note cards %i alike", (_, answer) => {
    const items = answer.items.map((item, index) => ({ id: String(index), rect: rect(item.rect), text: item.text }));
    const layouts = layoutCallouts(items, { width: answer.screen[0], height: answer.screen[1] }, answer.obstacles.map(rect), ruler);
    for (const [index, item] of answer.items.entries()) {
      const layout = layouts.get(String(index));
      expectClose(layout && [list(layout.frame), point(layout.from), point(layout.to)], [item.frame, item.from, item.to]);
    }
  });

  // parity: P16-100, P16-101
  it.each(answers.translations.map((answer, index) => [index, answer] as const))("fits translation %i alike", (_, answer) => {
    const color = { red: 0, green: 0, blue: 0 };
    const style: ReplaceTextStyle = { ...answer, linePitch: answer.linePitch || undefined, background: color, foreground: color };
    const { frame, fontSize, lineSpacing, isSingleLine } = fitReplaceText(answer.text, rect(answer.rect), style, ruler);
    expect(isSingleLine).toBe(answer.isSingleLine);
    expectClose([list(frame), fontSize, lineSpacing], [answer.frame, answer.drawnSize, answer.lineSpacing]);
  });

  // parity: P15-019, P15-056, P16-066
  it("springs and flies at the same pace", () => {
    for (const { response, damping, samples } of answers.springs) {
      for (const [time, value, velocity] of samples) {
        const mine = springValue(0, 340, 100, time, { response, damping });
        expect(mine.value).toBeCloseTo(value, 4);
        expect(mine.velocity).toBeCloseTo(velocity, 2);
      }
    }
    for (const [distance, seconds] of answers.flights) expect(flightSeconds(distance)).toBeCloseTo(seconds, 9);
  });
});
