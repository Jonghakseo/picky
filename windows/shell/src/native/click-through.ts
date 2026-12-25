/** What the mouse hook decides for each message. Without Win32, so that it can be tested anywhere. */
import type { HitTable } from "../hit-table";

const DOWN = new Set([0x201, 0x204, 0x207, 0x20b]);
const UP = new Set([0x202, 0x205, 0x208, 0x20c]);

export interface ClickThroughPorts {
  setClickThrough(handle: number, isOn: boolean): void;
  tell(at: { x: number; y: number; handle: number } | undefined): void;
}

export class ClickThrough {
  /** The windows in the table, and whether each takes the mouse now. */
  private readonly taking = new Map<number, boolean>();
  /** Buttons that went down on a shape of this window: it keeps the mouse until they are up, wherever the pointer goes. */
  private held: { handle: number; buttons: number } | undefined;
  private wasOver = false;

  constructor(private readonly table: Pick<HitTable, "read">, private readonly ports: ClickThroughPorts) {}

  mouse(message: number, x: number, y: number): void {
    const hit = this.settle(x, y);
    if (DOWN.has(message)) {
      if (this.held) this.held.buttons += 1;
      else if (hit !== undefined) this.held = { handle: hit, buttons: 1 };
    } else if (UP.has(message) && this.held) {
      this.held.buttons -= 1;
      // The window still has to get this very message; the next one decides again.
      if (this.held.buttons === 0) this.held = undefined;
    }
  }

  /** Also when the shapes changed under a pointer that rests. */
  settle(x: number, y: number): number | undefined {
    const { handles, hit: over } = this.table.read(x, y);
    // A window that went away with a button held on it.
    if (this.held && !handles.includes(this.held.handle)) this.held = undefined;
    const hit = this.held?.handle ?? over;
    for (const handle of this.taking.keys()) if (!handles.includes(handle)) this.taking.delete(handle);
    for (const handle of handles) {
      const takes = handle === hit;
      if (this.taking.get(handle) !== takes) this.ports.setClickThrough(handle, !takes);
      this.taking.set(handle, takes);
    }
    if (hit !== undefined) this.ports.tell({ x, y, handle: hit });
    else if (this.wasOver) this.ports.tell(undefined);
    this.wasOver = hit !== undefined;
    return hit;
  }
}
