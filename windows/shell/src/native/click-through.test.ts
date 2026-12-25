import { expect, it } from "vitest";
import { HitTable, type PointerWindow } from "../hit-table";
import { ClickThrough } from "./click-through";

const [MOVE, DOWN, UP, RIGHT_DOWN, RIGHT_UP] = [0x200, 0x201, 0x202, 0x204, 0x205];

function setUp(windows: PointerWindow[]) {
  // As in the shell: one side writes, the other reads the same memory.
  const table = new HitTable();
  const clicksThrough = new Map<number, boolean>();
  const told: unknown[] = [];
  const rules = new ClickThrough(new HitTable(table.memory), { setClickThrough: (handle, isOn) => clicksThrough.set(handle, isOn), tell: (at) => told.push(at) });
  table.write(windows);
  return { table, rules, clicksThrough, told };
}
const dock = { x: 0, y: 100, width: 60, height: 300, radius: 14 };

it("a window takes the mouse over its shapes and nowhere else, before the click arrives", () => {
  const { rules, clicksThrough, told } = setUp([{ handle: 7, shapes: [dock] }, { handle: -9, shapes: [{ ...dock, x: 2000 }] }]);
  rules.mouse(MOVE, 500, 500);
  expect([...clicksThrough]).toEqual([[7, true], [-9, true]]);
  rules.mouse(DOWN, 30, 200);
  expect(clicksThrough.get(7)).toBe(false);
  rules.mouse(UP, 30, 200);
  rules.mouse(MOVE, 2030, 200);
  expect([...clicksThrough]).toEqual([[7, true], [-9, false]]);
  rules.mouse(MOVE, 500, 500);
  rules.mouse(MOVE, 510, 500);
  expect(told).toEqual([{ x: 30, y: 200, handle: 7 }, { x: 30, y: 200, handle: 7 }, { x: 2030, y: 200, handle: -9 }, undefined]);
});

it("a drag that began on a shape stays with its window until every button is up", () => {
  const { rules, clicksThrough, told } = setUp([{ handle: 7, shapes: [dock] }]);
  rules.mouse(DOWN, 30, 200);
  rules.mouse(MOVE, 900, 200);
  expect(clicksThrough.get(7)).toBe(false);
  expect(told.at(-1)).toEqual({ x: 900, y: 200, handle: 7 });
  rules.mouse(RIGHT_DOWN, 900, 200);
  rules.mouse(UP, 900, 200);
  expect(clicksThrough.get(7)).toBe(false);
  rules.mouse(RIGHT_UP, 900, 200);
  rules.mouse(MOVE, 901, 200);
  expect(clicksThrough.get(7)).toBe(true);
});

it("a drag that began in another app does not end on the dock", () => {
  const { rules, told } = setUp([{ handle: 7, shapes: [dock] }]);
  rules.mouse(DOWN, 500, 200);
  rules.mouse(UP, 30, 200);
  rules.mouse(MOVE, 500, 200);
  expect(told.at(-1)).toBeUndefined();
});

it("shapes that change under a resting pointer count at once, and a window that is gone is left alone", () => {
  const { table, rules, clicksThrough } = setUp([{ handle: 7, shapes: [] }]);
  rules.mouse(MOVE, 30, 200);
  expect(clicksThrough.get(7)).toBe(true);
  table.write([{ handle: 7, shapes: [dock] }]);
  rules.settle(30, 200);
  expect(clicksThrough.get(7)).toBe(false);
  rules.mouse(DOWN, 30, 200);
  table.write([]);
  clicksThrough.clear();
  rules.mouse(MOVE, 30, 200);
  expect(clicksThrough.size).toBe(0);
  table.write([{ handle: 7, shapes: [dock] }]);
  rules.mouse(MOVE, 500, 200);
  expect(clicksThrough.get(7)).toBe(true);
});
