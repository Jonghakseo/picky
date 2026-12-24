/** Where the bubbles beside the pointer go, inside one display: `PickyCursorBubblePlacement` and `PickyOverlayGeometry`. */
import type { Point, Rect, Size } from "./rect";
import { clamp, holds, grow, midX, midY } from "./rect";

export type BubbleSide = "bottomRight" | "bottomLeft" | "topRight" | "topLeft";

/** The reply reads below the pointer; the activity card prefers above, so the two do not meet. */
export const REPLY_SIDES: readonly BubbleSide[] = ["bottomRight", "bottomLeft", "topRight", "topLeft"];
export const ACTIVITY_SIDES: readonly BubbleSide[] = ["topRight", "topLeft", "bottomRight", "bottomLeft"];

export const EDGE_PADDING = 8;
/** From the mascot's centre, or from the pointer itself when the mascot is hidden. */
export const MASCOT_GAP: Size = { width: 12, height: 20 };
export const POINTER_GAP: Size = { width: 14, height: 16 };
export const LABEL_GAP: Size = { width: 10, height: 18 };
export const STARTLED_GAP: Size = { width: 10, height: 16 };
/** The mascot's centre beside the pointer tip, so that it never covers the click. */
export const MASCOT_OFFSET: Size = { width: 30, height: 20 };

export interface BubblePlacement {
  readonly side: BubbleSide;
  readonly at: Point;
}

/** The first side where the whole bubble fits; else the preferred one, pushed inside. */
export function placeBubble(anchor: Point, bubble: Size, display: Size, gap: Size = MASCOT_GAP, sides: readonly BubbleSide[] = REPLY_SIDES): BubblePlacement {
  const candidates = sides.map((side) => ({
    side,
    at: {
      x: side.endsWith("Right") ? anchor.x + gap.width : anchor.x - gap.width - bubble.width,
      y: side.startsWith("bottom") ? anchor.y + gap.height : anchor.y - gap.height - bubble.height,
    },
  }));
  const fits = ({ at }: BubblePlacement): boolean =>
    at.x >= EDGE_PADDING && at.x + bubble.width + EDGE_PADDING <= display.width && at.y >= EDGE_PADDING && at.y + bubble.height + EDGE_PADDING <= display.height;
  const free = candidates.find(fits);
  if (free) return free;
  const [{ side, at }] = candidates;
  return {
    side,
    at: {
      x: clamp(at.x, EDGE_PADDING, Math.max(EDGE_PADDING, display.width - bubble.width - EDGE_PADDING)),
      y: clamp(at.y, EDGE_PADDING, Math.max(EDGE_PADDING, display.height - bubble.height - EDGE_PADDING)),
    },
  };
}

export function mascotBeside(pointer: Point): Point {
  return { x: pointer.x + MASCOT_OFFSET.width, y: pointer.y + MASCOT_OFFSET.height };
}

const TARGET_PADDING = 20;

/** The mascot points from just right of and below the spot, and stays on the display. */
export function mascotAtTarget(target: Point, display: Size): Point {
  return {
    x: Math.max(TARGET_PADDING, Math.min(target.x + 8, display.width - TARGET_PADDING)),
    y: Math.max(TARGET_PADDING, Math.min(target.y + 12, display.height - TARGET_PADDING)),
  };
}

/** Whether a target is this display's. The frame it was reported with decides when its point misses by a rounding. */
export function belongsToDisplay(target: Point, reported: Rect | undefined, display: Rect, tolerance = 1): boolean {
  const own = grow(display, tolerance);
  if (holds(own, target)) return true;
  if (!reported) return false;
  return holds(own, { x: midX(reported), y: midY(reported) }) || holds(grow(reported, tolerance), { x: midX(display), y: midY(display) });
}
