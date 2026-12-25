/**
 * Which window takes the mouse where, in memory that the shell's thread writes and the mouse hook's thread reads inside its callback.
 * Two copies: the writer fills the one nobody reads and then switches. A reader that was overtaken by two writes reads again.
 */
import { contains, type Shape } from "./geometry";

/** A window by its native handle, with its shapes in physical pixels of the desktop. */
export interface HitWindow {
  handle: number;
  shapes: readonly Shape[];
}

export const MAX_WINDOWS = 8;
export const MAX_SHAPES = 64;
const WRITES = 0;
const HEADER = 1;
const SHAPE = 5;
const WINDOW = 2 + MAX_SHAPES * SHAPE;
const COPY = 1 + MAX_WINDOWS * WINDOW;

export class HitTable {
  private readonly cells: Int32Array;

  constructor(readonly memory = new SharedArrayBuffer((HEADER + 2 * COPY) * Int32Array.BYTES_PER_ELEMENT)) {
    this.cells = new Int32Array(memory);
  }

  write(windows: readonly HitWindow[]): void {
    const { cells } = this;
    const writes = Atomics.load(cells, WRITES) + 1;
    const base = HEADER + (writes % 2) * COPY;
    const held = windows.slice(0, MAX_WINDOWS);
    cells[base] = held.length;
    held.forEach(({ handle, shapes }, index) => {
      const at = base + 1 + index * WINDOW;
      const kept = shapes.slice(0, MAX_SHAPES);
      cells[at] = handle;
      cells[at + 1] = kept.length;
      kept.forEach(({ x, y, width, height, radius }, shape) => cells.set([x, y, width, height, radius], at + 2 + shape * SHAPE));
    });
    Atomics.store(cells, WRITES, writes);
  }

  /** Every window that is in the table, and the one of them that takes the mouse at this point. */
  read(x: number, y: number): { handles: number[]; hit: number | undefined } {
    for (;;) {
      const writes = Atomics.load(this.cells, WRITES);
      const result = this.look(HEADER + (writes % 2) * COPY, x, y);
      if (Atomics.load(this.cells, WRITES) - writes < 2) return result;
    }
  }

  private look(base: number, x: number, y: number): { handles: number[]; hit: number | undefined } {
    const { cells } = this;
    const handles: number[] = [];
    let hit: number | undefined;
    for (let index = 0; index < Math.min(cells[base]!, MAX_WINDOWS); index += 1) {
      const at = base + 1 + index * WINDOW;
      handles.push(cells[at]!);
      for (let shape = 0; hit === undefined && shape < cells[at + 1]!; shape += 1) {
        const from = at + 2 + shape * SHAPE;
        if (contains({ x: cells[from]!, y: cells[from + 1]!, width: cells[from + 2]!, height: cells[from + 3]!, radius: cells[from + 4]! }, x, y)) hit = cells[at];
      }
    }
    return { handles, hit };
  }
}
