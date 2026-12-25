/**
 * The color of the agent's strokes: Picky's blue unless it would be hard to see on what lies beneath, then yellow
 * (`PickyAnnotationPaletteResolver`). It looks at a small copy of the very screenshot the agent drew on.
 */
import type { PickyAnnotationOverlayRequest } from "@src/protocol";
import type { AnnotationVisualStyle, SampleColor } from "./interaction-state";

type Requested = PickyAnnotationOverlayRequest["annotations"][number];
type Palette = AnnotationVisualStyle["palette"];
interface Size { readonly width: number; readonly height: number }
interface Point { readonly x: number; readonly y: number }

/** The longer side of the copy. */
export const COLOR_GRID_SIDE = 64;

/** sRGB, three bytes a pixel, rows from the top. */
export interface ColorGrid extends Size {
  readonly rgb: Uint8Array;
}

/** What non-text needs to be told apart (WCAG). */
const ENOUGH_CONTRAST = 3;
const COLORS: Readonly<Record<Palette, SampleColor>> = { signalYellow: { red: 1, green: 0.84, blue: 0.04 }, actionBlue: { red: 37 / 255, green: 99 / 255, blue: 235 / 255 } };
const KEYLINES: Readonly<Record<AnnotationVisualStyle["keyline"], SampleColor>> = { light: { red: 1, green: 1, blue: 1 }, dark: { red: 0.04, green: 0.05, blue: 0.05 } };
export const PLAIN_STYLE: AnnotationVisualStyle = { palette: "actionBlue", keyline: "light" };

export function luminance({ red, green, blue }: SampleColor): number {
  const linear = (part: number): number => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

function contrast(left: SampleColor, right: SampleColor): number {
  const [one, other] = [luminance(left), luminance(right)];
  return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05);
}

const clamp = (value: number): number => Math.min(Math.max(value, 0), 1);

/** Each point with its eight neighbours. */
function samplesNear(grid: ColorGrid, points: readonly Point[], size: Size): SampleColor[] {
  if (size.width <= 0 || size.height <= 0) return [];
  const { width, height, rgb } = grid;
  return points.flatMap((point) => {
    const [centerX, centerY] = [Math.round(clamp(point.x / size.width) * (width - 1)), Math.round(clamp(point.y / size.height) * (height - 1))];
    const found: SampleColor[] = [];
    for (let y = Math.max(0, centerY - 1); y <= Math.min(height - 1, centerY + 1); y += 1) {
      for (let x = Math.max(0, centerX - 1); x <= Math.min(width - 1, centerX + 1); x += 1) {
        const at = (y * width + x) * 3;
        found.push({ red: rgb[at] / 255, green: rgb[at + 1] / 255, blue: rgb[at + 2] / 255 });
      }
    }
    return found;
  });
}

/** Along the outline, where the stroke will be. */
function strokePoints({ shape, x, y, w, h, x1, y1, x2, y2, commands }: Requested): Point[] {
  switch (shape) {
    case "rect":
    case "target":
    case "hover":
      if (x === undefined || y === undefined || w === undefined || h === undefined) return [];
      return Array.from({ length: 13 }, (_, index) => index / 12).flatMap((part) => [
        { x: x + w * part, y }, { x: x + w * part, y: y + h }, { x, y: y + h * part }, { x: x + w, y: y + h * part },
      ]);
    case "line":
      if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) return [];
      return Array.from({ length: 25 }, (_, index) => ({ x: x1 + ((x2 - x1) * index) / 24, y: y1 + ((y2 - y1) * index) / 24 }));
    case "path":
      return pathPoints(commands ?? []);
    case "step":
      return [];
  }
}

function pathPoints(commands: NonNullable<Requested["commands"]>): Point[] {
  const points: Point[] = [];
  let start: Point | undefined;
  for (const command of commands) {
    const end = { x: command.x, y: command.y };
    if (command.type === "move") points.push(end);
    else if (!start) continue;
    else if (command.type !== "cubic") {
      for (let index = 1; index <= 8; index += 1) points.push({ x: start.x + (end.x - start.x) * (index / 8), y: start.y + (end.y - start.y) * (index / 8) });
    } else {
      for (let index = 1; index <= 16; index += 1) {
        const [part, rest] = [index / 16, 1 - index / 16];
        const on = (from: number, control1: number, control2: number, to: number): number => from * rest ** 3 + control1 * 3 * rest * rest * part + control2 * 3 * rest * part * part + to * part ** 3;
        points.push({ x: on(start.x, command.c1x, command.c2x, end.x), y: on(start.y, command.c1y, command.c2y, end.y) });
      }
    }
    start = end;
  }
  return points;
}

/** Nearly the worst place counts, not the average: a stroke has to be seen everywhere. */
function contrastOn(samples: readonly SampleColor[], color: SampleColor): number {
  const sorted = samples.map((sample) => contrast(color, sample)).sort((left, right) => left - right);
  return sorted[Math.floor((sorted.length - 1) * 0.1)];
}

const paletteOn = (samples: readonly SampleColor[]): Palette => (contrastOn(samples, COLORS.actionBlue) >= ENOUGH_CONTRAST ? "actionBlue" : "signalYellow");

/** The color for all drawings of a request. Undefined when nothing of them can be looked up. */
export function basePalette(annotations: readonly Requested[], size: Size, grid: ColorGrid): Palette | undefined {
  const samples = annotations.flatMap((annotation) => samplesNear(grid, strokePoints(annotation), size));
  return samples.length === 0 ? undefined : paletteOn(samples);
}

/** One drawing's look. `base` is what the turn's earlier drawings on this screen have. */
export function visualStyle(annotation: Requested, size: Size, grid: ColorGrid, base: Palette): AnnotationVisualStyle {
  const samples = samplesNear(grid, strokePoints(annotation), size);
  if (samples.length === 0) return PLAIN_STYLE;
  const isSeen = (palette: Palette): boolean => contrastOn(samples, COLORS[palette]) >= ENOUGH_CONTRAST;
  const palette = isSeen("actionBlue") ? "actionBlue" : isSeen(base) ? base : "signalYellow";
  const score = (tone: AnnotationVisualStyle["keyline"]): number => Math.min(contrastOn(samples, KEYLINES[tone]), contrast(KEYLINES[tone], COLORS[palette]));
  return { palette, keyline: score("dark") > score("light") ? "dark" : "light" };
}
