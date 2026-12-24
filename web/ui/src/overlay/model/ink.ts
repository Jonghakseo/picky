/**
 * Drawing on the screen while the talk key is held or Quick Input is open: `PickyInkGesturePolicy`, the strokes and trail of
 * `PickyInkCaptureController`, and the curve of `PickyInkOverlayView`. The hook that takes the mouse from the app underneath is the
 * shell's; it asks `decideInkGesture` who owns each event.
 */
import type { Point } from "../geometry/rect";
import { INK, TIMES } from "../pending-tokens";

/** `passthrough`: it began over a control of Picky's. `invalid`: capture began in the middle of a drag. */
export type InkOwner = "idle" | "ink" | "passthrough" | "invalid";
export type InkEvent = "down" | "drag" | "up" | "move" | "other";

export interface InkDecision {
  readonly owner: InkOwner;
  /** Whether the app underneath, or Picky's own control, gets the event. */
  readonly passes: boolean;
  readonly stroke?: "begin" | "extend" | "finish";
}

/** Whoever owns the press owns the drag and the release, wherever the pointer goes. */
export function decideInkGesture(owner: InkOwner, event: InkEvent, isOverControl: boolean): InkDecision {
  switch (event) {
    case "down":
      return isOverControl ? { owner: "passthrough", passes: true } : { owner: "ink", passes: false, stroke: "begin" };
    case "drag":
      if (owner === "passthrough") return { owner, passes: true };
      return owner === "ink" ? { owner, passes: false, stroke: "extend" } : { owner: "invalid", passes: false };
    case "up":
      if (owner === "passthrough") return { owner: "idle", passes: true };
      return owner === "ink" ? { owner: "idle", passes: false, stroke: "finish" } : { owner: "idle", passes: false };
    case "move":
    case "other":
      return { owner, passes: isOverControl };
  }
}

export interface TrailPoint extends Point {
  readonly at: number;
}

export interface InkState {
  readonly strokes: readonly (readonly Point[])[];
  /** The last stroke still grows. */
  readonly isDrawing: boolean;
  /** Where the pointer went without drawing: it says that drawing is on. */
  readonly trail: readonly TrailPoint[];
  readonly press?: TrailPoint;
}

export const NO_INK: InkState = { strokes: [], isDrawing: false, trail: [] };

const apart = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

export function drawInk(ink: InkState, stroke: InkDecision["stroke"], point: Point, now: number): InkState {
  if (stroke === "begin") return { strokes: [...ink.strokes, [point]], isDrawing: true, trail: [], press: { ...point, at: now } };
  if (!ink.isDrawing) {
    const last = ink.trail.at(-1);
    if (last && apart(last, point) < INK.trailStep) return ink;
    return { ...ink, trail: [...ink.trail.filter(({ at }) => at >= now - TIMES.inkTrail), { ...point, at: now }] };
  }
  const current = ink.strokes.at(-1) ?? [];
  const last = current.at(-1);
  const extended = last && apart(last, point) < INK.minimumStep ? current : [...current, point];
  const strokes = extended === current ? ink.strokes : [...ink.strokes.slice(0, -1), extended];
  return stroke === "finish" ? { ...ink, strokes, isDrawing: false, press: undefined } : { ...ink, strokes };
}

/** The hook was cut off: the stroke in progress leaves no line. */
export function interruptInk(ink: InkState): InkState {
  return ink.isDrawing ? { ...ink, strokes: ink.strokes.slice(0, -1), isDrawing: false, press: undefined } : ink;
}

const spot = ({ x, y }: Point): string => `${Number(x.toFixed(2))} ${Number(y.toFixed(2))}`;

/** Curves from midpoint to midpoint, with the drawn points as their controls. */
export function inkPath(points: readonly Point[]): string {
  const [first, ...rest] = points;
  if (!first) return "";
  if (points.length <= 2) return `M${spot(first)}${rest.map((point) => `L${spot(point)}`).join("")}`;
  const curves = rest.map((point, index) => `Q${spot(points[index])} ${spot({ x: (points[index].x + point.x) / 2, y: (points[index].y + point.y) / 2 })}`);
  return `M${spot(first)}${curves.join("")}L${spot(rest[rest.length - 1])}`;
}

export interface TrailSegment {
  readonly from: Point;
  readonly to: Point;
  readonly width: number;
  readonly opacity: number;
}

export function trailSegments(trail: readonly TrailPoint[], now: number): TrailSegment[] {
  const live = trail.filter(({ at }) => now - at <= TIMES.inkTrail);
  return live.slice(1).map((to, index) => {
    const life = Math.max(0, 1 - Math.max(now - to.at, 0) / TIMES.inkTrail) ** 2;
    return { from: live[index], to, width: 1.5 + 4.5 * life, opacity: 0.55 * life };
  });
}
