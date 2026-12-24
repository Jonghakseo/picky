/**
 * Points and rectangles of the interaction machines, and the few geometry rules they need.
 *
 * Coordinates are the Swift ones: global desktop points with the origin at the bottom left of the primary display and y growing
 * upward (AppKit). A shell whose desktop has y growing downward converts where it enters and leaves these machines, once.
 */
import type { AgentAnnotation, AnnotationPathCommand } from "./interaction-state";

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** `x`, `y` is the corner with the smallest coordinates (bottom left) when the size is positive. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The same rectangle with a positive size, as CoreGraphics reads `minX`, `maxX` and the others. */
export function standardized(rect: Rect): Rect {
  return {
    x: rect.width < 0 ? rect.x + rect.width : rect.x,
    y: rect.height < 0 ? rect.y + rect.height : rect.y,
    width: Math.abs(rect.width),
    height: Math.abs(rect.height),
  };
}

export function grown(rect: Rect, margin: number): Rect {
  const { x, y, width, height } = standardized(rect);
  return { x: x - margin, y: y - margin, width: width + margin * 2, height: height + margin * 2 };
}

/** The right and upper edges are outside, as in `CGRect.contains`. */
export function contains(rect: Rect, point: Point): boolean {
  const { x, y, width, height } = standardized(rect);
  return point.x >= x && point.x < x + width && point.y >= y && point.y < y + height;
}

export function sameRect(left: Rect | undefined, right: Rect | undefined): boolean {
  if (!left || !right) return left === right;
  return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height;
}

/** `PickyGuideTargetGeometry.ringMargin`: the ring is drawn this far outside a guide target. */
export const GUIDE_RING_MARGIN = 8;
const BUDDY_GAP = 12;

/** Where the buddy rests beside a guide ring: just outside its lower right corner, kept on the display. */
export function guideBuddyAnchor(rect: Rect, displayFrame: Rect): Point {
  const ring = grown(rect, GUIDE_RING_MARGIN);
  const display = standardized(displayFrame);
  return {
    x: Math.min(Math.max(ring.x + ring.width + BUDDY_GAP, display.x), display.x + display.width - 1),
    y: Math.min(Math.max(ring.y - BUDDY_GAP, display.y), display.y + display.height - 1),
  };
}

const SAMPLES_PER_CUBIC = 16;

function cubicPoint(start: Point, command: Extract<AnnotationPathCommand, { type: "cubic" }>, progress: number): Point {
  const inverse = 1 - progress;
  const weights = [inverse * inverse * inverse, 3 * inverse * inverse * progress, 3 * inverse * progress * progress, progress * progress * progress];
  const along = (axis: "x" | "y"): number =>
    start[axis] * weights[0] + command.control1[axis] * weights[1] + command.control2[axis] * weights[2] + command.to[axis] * weights[3];
  return { x: along("x"), y: along("y") };
}

function sampledPoints(commands: readonly AnnotationPathCommand[]): Point[] {
  const points: Point[] = [];
  let current: Point | undefined;
  for (const command of commands) {
    if (command.type !== "move" && !current) continue;
    if (command.type !== "cubic") points.push(command.to);
    else if (current) for (let step = 1; step <= SAMPLES_PER_CUBIC; step += 1) points.push(cubicPoint(current, command, step / SAMPLES_PER_CUBIC));
    current = command.to;
  }
  return points;
}

/** The point halfway along a drawn path. Pen moves count as length, as in Swift. */
export function arcLengthMidpoint(commands: readonly AnnotationPathCommand[]): Point | undefined {
  const points = sampledPoints(commands);
  if (points.length === 0) return undefined;
  const lengths = points.slice(1).map((point, index) => Math.hypot(point.x - points[index].x, point.y - points[index].y));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (!(total > 0)) return points[0];
  const target = total / 2;
  let traversed = 0;
  for (const [index, length] of lengths.entries()) {
    if (traversed + length >= target && length > 0) {
      const progress = (target - traversed) / length;
      const [from, to] = [points[index], points[index + 1]];
      return { x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress };
    }
    traversed += length;
  }
  return points.at(-1);
}

/** Where the buddy visits a drawing, or undefined for one without a spot (a guide step, or a shape without its geometry). */
export function annotationAnchor(annotation: AgentAnnotation): Point | undefined {
  const { shape, rect, point, endPoint, pathCommands } = annotation;
  switch (shape) {
    case "rect": {
      if (!rect) return undefined;
      const box = standardized(rect);
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }
    case "line":
      return point && endPoint ? { x: (point.x + endPoint.x) / 2, y: (point.y + endPoint.y) / 2 } : undefined;
    case "path":
      return pathCommands && arcLengthMidpoint(pathCommands);
    case "target":
    case "hover":
      return rect && guideBuddyAnchor(rect, annotation.displayFrame);
    case "step":
      return undefined;
  }
}
