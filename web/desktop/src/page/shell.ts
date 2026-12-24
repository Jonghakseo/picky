/**
 * What the HUD page asks the window it runs in. A desktop shell answers with the display's work area, a pointer feed that also
 * runs while the window is click-through and inactive, and takes the shapes that may receive the mouse
 * (docs/multi-platform-plan.md, stage 4). A browser tab answers with its own viewport and DOM events.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { Point, Rect, Size } from "../dock/layout";

export interface HitShapes {
  /** Grows with every report, so a late one is recognized. */
  revision: number;
  rects: Array<Rect & { radius: number }>;
}

export interface HudShell {
  /** Names this window's display; per-display choices are kept under it. */
  readonly display: string;
  readonly workArea: ReadonlySignal<Size>;
  /** Calls `listener` with the pointer in page coordinates, or undefined once it left. Returns how to stop. */
  onPointer(listener: (point: Point | undefined) => void): () => void;
  setHitShapes(shapes: HitShapes): void;
  openExternal(url: string): void;
}

export class BrowserShell implements HudShell {
  readonly display = "browser";
  readonly workArea;
  hitShapes: HitShapes = { revision: 0, rects: [] };

  constructor(private readonly page: Window) {
    const measure = (): Size => ({ width: page.innerWidth, height: page.innerHeight });
    this.workArea = signal(measure());
    page.addEventListener("resize", () => { this.workArea.value = measure(); });
  }

  onPointer(listener: (point: Point | undefined) => void): () => void {
    let last: Point | undefined;
    const move = (event: PointerEvent): void => listener((last = { x: event.clientX, y: event.clientY }));
    const leave = (): void => listener((last = undefined));
    // Rows can move away under a pointer that rests.
    const scrolled = (): void => listener(last);
    const { document } = this.page;
    document.addEventListener("pointermove", move, { capture: true, passive: true });
    document.addEventListener("pointerdown", move, { capture: true, passive: true });
    document.addEventListener("scroll", scrolled, { capture: true, passive: true });
    document.documentElement.addEventListener("pointerleave", leave);
    return () => {
      document.removeEventListener("pointermove", move, { capture: true });
      document.removeEventListener("pointerdown", move, { capture: true });
      document.removeEventListener("scroll", scrolled, { capture: true });
      document.documentElement.removeEventListener("pointerleave", leave);
    };
  }

  setHitShapes(shapes: HitShapes): void {
    if (shapes.revision > this.hitShapes.revision) this.hitShapes = shapes;
  }

  openExternal(url: string): void {
    this.page.open(url, "_blank", "noopener,noreferrer");
  }
}
