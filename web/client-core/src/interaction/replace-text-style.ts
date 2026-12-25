/**
 * How a translation has to look to pass for the text it covers: the background, color, size and place of what is under its box
 * (`PickyReplaceTextStyleAnalyzer`). The pixels are the screen's own, without Picky's drawings.
 */
import { luminance } from "./annotation-palette";
import type { Rect } from "./geometry";
import type { ReplaceTextStyle, SampleColor } from "./interaction-state";

/** RGBA in sRGB, rows from the top. */
export interface ScreenPixels {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/** `pixels`, and where they are: `origin` is their upper left corner in the points of the box, y growing downward. */
export interface PlacedPixels extends ScreenPixels {
  /** Pixels per point. */
  readonly scale: number;
  readonly origin: { readonly x: number; readonly y: number };
}

/** How different the farthest pixel has to be for the box to hold text at all. */
const LEAST_INK_CONTRAST = 0.1;
/** Height of the ink over the size of the font: a small Latin letter, and a whole Korean or Chinese one. */
const LATIN_HEIGHT = 0.53;
const FULL_HEIGHT = 0.9;
const SEMIBOLD_STROKE = 0.12;

interface Bounds { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
interface Band { readonly from: number; readonly to: number }

function colorAt({ rgba, width }: ScreenPixels, x: number, y: number): SampleColor {
  const at = (y * width + x) * 4;
  return { red: rgba[at] / 255, green: rgba[at + 1] / 255, blue: rgba[at + 2] / 255 };
}

function distance(left: SampleColor, right: SampleColor): number {
  const [red, green, blue] = [left.red - right.red, left.green - right.green, left.blue - right.blue];
  return Math.sqrt(red * red + green * green + blue * blue);
}

const median = (values: readonly number[]): number => [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)];
const sizeWithin = (value: number): number => Math.min(48, Math.max(9, Math.round(value)));

function boundsOf({ width, height, scale, origin }: PlacedPixels, box: Rect): Bounds | undefined {
  const left = Math.max(0, Math.round((box.x - origin.x) * scale));
  const top = Math.max(0, Math.round((box.y - origin.y) * scale));
  const right = Math.min(width, Math.round((box.x + box.width - origin.x) * scale));
  const bottom = Math.min(height, Math.round((box.y + box.height - origin.y) * scale));
  return right - left >= 2 && bottom - top >= 2 ? { left, top, right, bottom } : undefined;
}

/** The most common color of the point-wide ring inside the box. Nearly equal ones count together. */
function groundOf(pixels: PlacedPixels, { left, top, right, bottom }: Bounds): SampleColor {
  const ring = Math.max(1, Math.round(pixels.scale));
  const bins = new Map<number, { count: number; red: number; green: number; blue: number }>();
  for (let y = top; y < bottom; y += 1) {
    const isEdgeRow = y - top < ring || bottom - y <= ring;
    for (let x = left; x < right; x += 1) {
      if (!isEdgeRow && x - left >= ring && right - x > ring) continue;
      const { red, green, blue } = colorAt(pixels, x, y);
      const key = (Math.floor(red * 15.99) << 8) | (Math.floor(green * 15.99) << 4) | Math.floor(blue * 15.99);
      const bin = bins.get(key) ?? { count: 0, red: 0, green: 0, blue: 0 };
      bins.set(key, { count: bin.count + 1, red: bin.red + red, green: bin.green + green, blue: bin.blue + blue });
    }
  }
  const { count, red, green, blue } = [...bins.values()].reduce((most, bin) => (bin.count > most.count ? bin : most));
  return { red: red / count, green: green / count, blue: blue / count };
}

/** How far the ground goes on beside the box, in points, on its middle row. */
function roomBeside(pixels: PlacedPixels, { left, top, right, bottom }: Bounds, ground: SampleColor): { leading: number; trailing: number } {
  const y = Math.floor((top + bottom) / 2);
  const reach = (from: number, step: number): number => {
    let x = from;
    while (x >= 0 && x < pixels.width && distance(colorAt(pixels, x, y), ground) < 0.06) x += step;
    return Math.abs(x - from) / pixels.scale;
  };
  return { leading: reach(left - 1, -1), trailing: reach(right, 1) };
}

/** What stands out from the ground: its color, how much of it each row has, and how wide its strokes are. */
function inkOf(pixels: PlacedPixels, { left, top, right, bottom }: Bounds, ground: SampleColor, farthest: number) {
  const core = { red: 0, green: 0, blue: 0, count: 0 };
  const rows: number[] = [];
  const strokes: number[] = [];
  for (let y = top; y < bottom; y += 1) {
    let [run, inRow] = [0, 0];
    for (let x = left; x < right; x += 1) {
      const color = colorAt(pixels, x, y);
      const away = distance(color, ground);
      // The middle of a stroke has the text's own color; its edges are blended with the ground.
      if (away >= 0.8 * farthest) {
        core.red += color.red;
        core.green += color.green;
        core.blue += color.blue;
        core.count += 1;
      }
      if (away >= 0.5 * farthest) {
        inRow += 1;
        run += 1;
      } else if (run > 0) {
        strokes.push(run);
        run = 0;
      }
    }
    if (run > 0) strokes.push(run);
    rows.push(inRow);
  }
  return { color: { red: core.red / core.count, green: core.green / core.count, blue: core.blue / core.count }, rows, stroke: strokes.length === 0 ? 0 : median(strokes) / pixels.scale };
}

/** Lines of text. The gap under an accent joins, a speck does not count. */
function linesIn(rows: readonly number[], scale: number): Band[] {
  const bands: Band[] = [];
  for (const [row, ink] of rows.entries()) {
    if (ink === 0) continue;
    const last = bands.at(-1);
    if (last && row - last.to <= Math.trunc(2 * scale)) bands[bands.length - 1] = { from: last.from, to: row + 1 };
    else bands.push({ from: row, to: row + 1 });
  }
  return bands.filter(({ from, to }) => to - from >= 3 * scale);
}

/** Latin has a dense zone well inside its line, above and below it only some letters reach; Korean fills the line. */
function fontSizeOf(bands: readonly Band[], rows: readonly number[], scale: number): number | undefined {
  if (bands.length === 0) return undefined;
  return median(bands.map(({ from, to }) => {
    const inBand = rows.slice(from, to);
    const most = Math.max(...inBand);
    const dense = inBand.filter((ink) => ink >= most * 0.45).length / scale;
    const full = (to - from) / scale;
    return dense / full < 0.72 ? dense / LATIN_HEIGHT : full / FULL_HEIGHT;
  }));
}

/** `box` in the points of `pixels.origin`. Undefined when it is too small to look at. */
export function replaceTextStyle(pixels: PlacedPixels, box: Rect): ReplaceTextStyle | undefined {
  const bounds = boundsOf(pixels, box);
  if (!bounds) return undefined;
  const background = groundOf(pixels, bounds);
  const { leading: leadingRoom, trailing: trailingRoom } = roomBeside(pixels, bounds, background);
  let farthest = 0;
  for (let y = bounds.top; y < bounds.bottom; y += 1) for (let x = bounds.left; x < bounds.right; x += 1) farthest = Math.max(farthest, distance(colorAt(pixels, x, y), background));
  if (farthest < LEAST_INK_CONTRAST) {
    const shade = luminance(background) > 0.4 ? 0.07 : 0.96;
    return { background, foreground: { red: shade, green: shade, blue: shade }, fontSize: sizeWithin(box.height * 0.6), isSemibold: false, lineCount: 1, isCentered: false, leadingRoom, trailingRoom };
  }
  const { color: foreground, rows, stroke } = inkOf(pixels, bounds, background, farthest);
  const bands = linesIn(rows, pixels.scale);
  const fontSize = sizeWithin(fontSizeOf(bands, rows, pixels.scale) ?? box.height * 0.6);
  const pitches = bands.slice(1).map(({ from }, index) => (from - bands[index].from) / pixels.scale);
  return {
    background,
    foreground,
    fontSize,
    isSemibold: stroke / fontSize >= SEMIBOLD_STROKE,
    lineCount: Math.max(1, bands.length),
    ...(pitches.length === 0 ? {} : { linePitch: median(pitches) }),
    isCentered: bands.length <= 1 && leadingRoom > 2 && trailingRoom > 2 && Math.abs(leadingRoom - trailingRoom) <= Math.max(4, (leadingRoom + trailingRoom) * 0.2),
    leadingRoom,
    trailingRoom,
  };
}
