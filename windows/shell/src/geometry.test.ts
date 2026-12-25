import { expect, it } from "vitest";
import { centered, contains, displayChange, pagePoint, physicalShape, restoredFrame, type DisplayInfo } from "./geometry";

const display = (id: string, x: number, y: number, width: number, height: number, scaleFactor: number): DisplayInfo => ({
  id, name: id, bounds: { x, y, width, height }, workArea: { x, y, width, height: height - 48 }, scaleFactor,
});

it.each([
  ["100%", 1, { x: 0, y: 0 }],
  ["150% right of another display", 1.5, { x: 2560, y: 0 }],
  ["125% left of the first display", 1.25, { x: -1920, y: 240 }],
  ["200% below", 2, { x: 0, y: 1440 }],
])("a shape of a page lies on the same pixels as the page draws it, at %s", (_name, scale, origin) => {
  const shape = { x: 10.4, y: 20.6, width: 41.2, height: 600, radius: 14 };
  const physical = physicalShape(shape, origin, scale);
  expect(Math.abs(physical.x - (origin.x + shape.x * scale))).toBeLessThanOrEqual(0.5);
  expect(Math.abs(physical.x + physical.width - (origin.x + (shape.x + shape.width) * scale))).toBeLessThanOrEqual(0.5);
  expect(Math.abs(physical.y + physical.height - (origin.y + (shape.y + shape.height) * scale))).toBeLessThanOrEqual(0.5);
  const back = pagePoint({ x: physical.x, y: physical.y }, origin, scale);
  expect(Math.abs(back.x - shape.x)).toBeLessThanOrEqual(0.5);
});

it("two shapes side by side leave no pixel between them and share none", () => {
  const left = physicalShape({ x: 0, y: 0, width: 33.3, height: 10, radius: 0 }, { x: 0, y: 0 }, 1.25);
  const right = physicalShape({ x: 33.3, y: 0, width: 33.3, height: 10, radius: 0 }, { x: 0, y: 0 }, 1.25);
  for (let x = 0; x < right.x + right.width; x += 1) expect([left, right].filter((shape) => contains(shape, x, 5))).toHaveLength(1);
});

it("the corner outside a rounded edge belongs to the app underneath", () => {
  const shape = { x: 100, y: 100, width: 80, height: 60, radius: 14 };
  expect(contains(shape, 100, 100)).toBe(false);
  expect(contains(shape, 105, 105)).toBe(true);
  expect(contains(shape, 100, 130)).toBe(true);
  expect(contains(shape, 179, 159)).toBe(false);
  expect(contains(shape, 180, 130)).toBe(false);
  // A radius larger than the shape makes a circle, not a hole.
  expect(contains({ x: 0, y: 0, width: 20, height: 20, radius: 99 }, 10, 10)).toBe(true);
});

it("tells displays that came, went, or changed", () => {
  const [first, second] = [display("1", 0, 0, 2560, 1440, 1), display("2", 2560, 0, 1280, 800, 2)];
  expect(displayChange([], [first])).toMatchObject({ added: [first], removed: [], changed: [] });
  expect(displayChange([first, second], [first])).toMatchObject({ added: [], removed: ["2"], changed: [] });
  const scaled = { ...second, scaleFactor: 1.5 };
  const withTaskbar = { ...first, workArea: { ...first.workArea, height: 1440 } };
  expect(displayChange([first, second], [withTaskbar, scaled])).toMatchObject({ added: [], removed: [], changed: [withTaskbar, scaled] });
  expect(displayChange([first, second], [{ ...first, name: "renamed" }, second]).changed).toEqual([]);
});

// parity: P10-182
it("a window comes back where it was, and onto a display when that place is gone", () => {
  const areas = [{ x: 0, y: 0, width: 1920, height: 1040 }];
  const minimum = { width: 760, height: 560 };
  const saved = { x: 200, y: 100, width: 1000, height: 700 };
  expect(restoredFrame(saved, minimum, areas)).toEqual(saved);
  // From a display that is gone, or above the only one: it keeps its size and comes back onto what is there.
  expect(restoredFrame({ ...saved, x: 2500 }, minimum, areas)).toEqual({ x: 920, y: 100, width: 1000, height: 700 });
  expect(restoredFrame({ ...saved, y: -200 }, minimum, areas)).toEqual({ x: 200, y: 0, width: 1000, height: 700 });
  expect(restoredFrame({ x: -3000, y: 5000, width: 2500, height: 1500 }, minimum, areas)).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });
  // The nearest display takes it, not the first.
  expect(restoredFrame({ ...saved, x: 4200 }, minimum, [...areas, { x: 1920, y: 0, width: 1280, height: 700 }])).toEqual({ x: 2200, y: 0, width: 1000, height: 700 });
  expect(restoredFrame({ ...saved, width: 4000, height: 100 }, minimum, areas)).toEqual({ x: 200, y: 100, width: 1920, height: 560 });
  expect([restoredFrame(undefined, minimum, areas), restoredFrame(saved, minimum, [])]).toEqual([undefined, undefined]);
  expect(centered({ width: 1020, height: 760 }, { x: 100, y: 0, width: 800, height: 600 })).toEqual({ x: 100, y: 0, width: 800, height: 600 });
});
