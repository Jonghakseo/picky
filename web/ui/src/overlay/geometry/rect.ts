/**
 * Points and rectangles of the overlay surfaces. A page counts from its display's top left corner in CSS pixels, y growing
 * downward (`OverlayState` arrives like that); only `displays.ts` knows the desktop's physical pixels.
 */
import type { Point, Rect } from "@picky/client-core/interaction/geometry";

export type { Point, Rect };

export interface Size {
  readonly width: number;
  readonly height: number;
}

export const right = (rect: Rect): number => rect.x + rect.width;
export const bottom = (rect: Rect): number => rect.y + rect.height;
export const midX = (rect: Rect): number => rect.x + rect.width / 2;
export const midY = (rect: Rect): number => rect.y + rect.height / 2;
export const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);

export function grow(rect: Rect, by: number): Rect {
  return { x: rect.x - by, y: rect.y - by, width: rect.width + by * 2, height: rect.height + by * 2 };
}

export function around(points: readonly Point[]): Rect | undefined {
  if (points.length === 0) return undefined;
  const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export function union(rects: readonly Rect[]): Rect | undefined {
  return around(rects.flatMap((rect) => [{ x: rect.x, y: rect.y }, { x: right(rect), y: bottom(rect) }]));
}

/** The shared part, without a size when there is none. */
export function overlapArea(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(right(a), right(b)) - Math.max(a.x, b.x)) * Math.max(0, Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y));
}

/** The right and lower edges are outside. */
export function holds(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.x < right(rect) && point.y >= rect.y && point.y < bottom(rect);
}

/** Moves a rectangle into `bounds`; one that is too large keeps to the left and the top. */
export function clampInto(rect: Rect, bounds: Rect): Rect {
  return {
    ...rect,
    x: clamp(rect.x, bounds.x, Math.max(bounds.x, right(bounds) - rect.width)),
    y: clamp(rect.y, bounds.y, Math.max(bounds.y, bottom(bounds) - rect.height)),
  };
}
