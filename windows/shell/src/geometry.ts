/**
 * Displays and shapes, without Electron. Pages and Electron count in device-independent pixels of one display; the mouse hook counts in
 * the physical pixels of the whole desktop.
 */
import type { Screen } from "electron";
import type { Rect } from "../../../web/desktop/src/dock/layout";

export type { Rect };
export interface Point { x: number; y: number }
export interface Size { width: number; height: number }
export interface Shape extends Rect { radius: number }

export interface DisplayInfo {
  id: string;
  name: string;
  bounds: Rect;
  workArea: Rect;
  scaleFactor: number;
}

export function displaysOf(screen: Pick<Screen, "getAllDisplays">): DisplayInfo[] {
  return screen.getAllDisplays().map(({ id, label, bounds, workArea, scaleFactor }) => ({ id: String(id), name: label, bounds, workArea, scaleFactor }));
}

/** A shape of a page whose window begins at the physical `origin`. */
export function physicalShape(shape: Shape, origin: Point, scaleFactor: number): Shape {
  const [left, top] = [Math.round(origin.x + shape.x * scaleFactor), Math.round(origin.y + shape.y * scaleFactor)];
  return {
    x: left,
    y: top,
    width: Math.round(origin.x + (shape.x + shape.width) * scaleFactor) - left,
    height: Math.round(origin.y + (shape.y + shape.height) * scaleFactor) - top,
    radius: Math.round(shape.radius * scaleFactor),
  };
}

export function pagePoint(point: Point, origin: Point, scaleFactor: number): Point {
  return { x: (point.x - origin.x) / scaleFactor, y: (point.y - origin.y) / scaleFactor };
}

/** Inside a rounded rectangle, right and bottom edges excluded. */
export function contains(shape: Shape, x: number, y: number): boolean {
  const { width, height } = shape;
  const [left, top] = [x - shape.x, y - shape.y];
  if (left < 0 || top < 0 || left >= width || top >= height) return false;
  const radius = Math.min(shape.radius, width / 2, height / 2);
  // From the pixel's center to the center of the nearest corner's circle; zero along the straight parts.
  const dx = Math.max(radius - (left + 0.5), left + 0.5 - (width - radius), 0);
  const dy = Math.max(radius - (top + 0.5), top + 0.5 - (height - radius), 0);
  return dx * dx + dy * dy <= radius * radius;
}

export interface DisplayChange {
  added: DisplayInfo[];
  removed: string[];
  /** Another place, size, or scale. */
  changed: DisplayInfo[];
}

export function displayChange(before: readonly DisplayInfo[], now: readonly DisplayInfo[]): DisplayChange {
  const held = new Map(before.map((display) => [display.id, display]));
  const present = new Set(now.map(({ id }) => id));
  const place = ({ bounds, workArea, scaleFactor }: DisplayInfo): string => [...[bounds, workArea].flatMap(({ x, y, width, height }) => [x, y, width, height]), scaleFactor].join();
  return {
    added: now.filter(({ id }) => !held.has(id)),
    removed: before.filter(({ id }) => !present.has(id)).map(({ id }) => id),
    changed: now.filter((display) => held.has(display.id) && place(held.get(display.id)!) !== place(display)),
  };
}

export function centered(size: Size, area: Rect): Rect {
  const [width, height] = [Math.min(size.width, area.width), Math.min(size.height, area.height)];
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height };
}

/** How much of a title bar must be on a display for the user to get hold of the window. */
const GRIP = { width: 80, height: 24 };

const gap = (from: number, length: number, start: number, size: number): number => Math.max(start - (from + length), from - (start + size), 0);

/**
 * Where a window was left. One whose title bar can no longer be reached, because a display is gone or smaller, keeps its size as far as the
 * nearest display has room for it and comes back onto that display (`constrainFrameRect`).
 */
export function restoredFrame(saved: Rect | undefined, minimum: Size, areas: readonly Rect[]): Rect | undefined {
  if (!saved || areas.length === 0) return undefined;
  const reachable = areas.find(({ x, y, width, height }) =>
    Math.min(saved.x + saved.width, x + width) - Math.max(saved.x, x) >= GRIP.width && saved.y >= y && saved.y + GRIP.height <= y + height);
  const distance = ({ x, y, width, height }: Rect): number => Math.hypot(gap(saved.x, saved.width, x, width), gap(saved.y, saved.height, y, height));
  const area = reachable ?? areas.reduce((nearest, other) => (distance(other) < distance(nearest) ? other : nearest));
  const width = Math.max(minimum.width, Math.min(saved.width, area.width));
  const height = Math.max(minimum.height, Math.min(saved.height, area.height));
  if (reachable) return { x: saved.x, y: saved.y, width, height };
  const inside = (from: number, length: number, start: number, size: number): number => Math.max(start, Math.min(from, start + size - length));
  return { x: inside(saved.x, width, area.x, area.width), y: inside(saved.y, height, area.y, area.height), width, height };
}
