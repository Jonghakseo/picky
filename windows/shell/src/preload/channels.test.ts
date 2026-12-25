import { expect, it } from "vitest";
import { argument, asArgument, VALID } from "./channels";

const rect = { x: 0, y: 0, width: 10, height: 10, radius: 2 };

it("takes what the pages send", () => {
  expect(VALID["hud:shapes"]({ revision: 1, rects: [rect, { ...rect, x: -4.5 }] })).toBe(true);
  expect(VALID["hud:shown"]({ card: null, isMinimized: false })).toBe(true);
  expect(VALID["hub:quit"]("quit")).toBe(true);
  expect(VALID["page:storage"]({ "picky.display.1": "{}" })).toBe(true);
  expect(VALID["page:flushed"](null)).toBe(true);
});

it("refuses anything else", () => {
  for (const shapes of [null, {}, { revision: 1.5, rects: [] }, { revision: 1, rects: [{ ...rect, width: Number.NaN }] }, { revision: 1, rects: [{ ...rect, height: -1 }] }, { revision: 1, rects: [{ x: 0 }] }, { revision: 1, rects: Array.from({ length: 65 }, () => rect) }]) {
    expect(VALID["hud:shapes"](shapes)).toBe(false);
  }
  expect(VALID["hud:shown"]({ card: "x".repeat(300), isMinimized: false })).toBe(false);
  expect(VALID["hud:keyboard"](1)).toBe(false);
  expect(VALID["hub:quit"]("format")).toBe(false);
  expect(VALID["page:external"]({})).toBe(false);
  expect(VALID["page:storage"]({ a: 1 })).toBe(false);
  expect(VALID["page:storage"]({ a: "x".repeat(1_000_001) })).toBe(false);
});

it("a window's arguments survive the command line", () => {
  const value = '{"name":"Dell \\"U27\\" 한글"}';
  expect(argument(["--other=1", asArgument("state", value)], "state")).toBe(value);
  expect(argument([], "state")).toBeUndefined();
});
