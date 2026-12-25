/**
 * Where the pointer is and which window takes it. A window of the HUD covers a whole work area and lets every click through except on
 * what it draws, and that has to be decided before Windows routes the click: Electron's own forwarding answers through the page and was
 * wrong for 4.6% of quick clicks, a mouse hook for none of 2,000 (docs/multi-platform-plan.md 10.8).
 *
 * The native helper (windows/native) has such a hook, reached through `native/pointer-helper.ts`. Until it has run on Windows the shell uses
 * its own, `native/pointer-standin.ts`; `PICKY_SHELL_POINTER=helper` switches.
 */
import type { Point, Shape } from "./geometry";

/** A window by its native handle, with its shapes in its page's pixels. */
export interface PointerWindow {
  handle: number;
  /** Where the page begins on the desktop, in physical pixels. */
  origin: Point;
  scale: number;
  shapes: readonly Shape[];
}

export interface PointerEvents {
  /** Physical pixels of the desktop. Told while the pointer is over a shape or a button is held that went down on one, then once `undefined`. */
  onPointer(at: (Point & { handle: number }) | undefined): void;
}

export interface PointerHook {
  /** The whole set, at every change. A window that is not in it is left as it is. */
  setWindows(windows: readonly PointerWindow[]): void;
  stop(): void;
}

/** Whose the keyboard is. Handles are native windows, of any program; 0 is none. */
export interface Foreground {
  current(): number;
  /** False when Windows refused. */
  give(handle: number): boolean;
}
