/** Note cards beside marked text: `PickyAnnotationTextLayoutPolicy`. All cards are placed together, so they avoid each other. */
import type { Point, Rect, Size } from "./rect";
import { bottom, clamp, clampInto, grow, midX, midY, overlapArea, right } from "./rect";
import { wrappedSize, type TextRuler } from "./text-measure";

export const CALLOUT = {
  minWrapWidth: 280,
  maxWidth: 560,
  /** Above this many lines a card widens before it grows taller. */
  preferredLines: 4,
  widthStep: 40,
  screenMargin: 16,
  /** Between the measured and the drawn width. */
  slack: 1,
  paddingX: 12,
  paddingY: 8,
  gap: 16,
  numberWidth: 24,
  lineSpacing: 4,
  spacing: 4,
  fontSize: 13,
} as const;

export interface CalloutItem {
  readonly id: string;
  readonly rect: Rect;
  readonly text: string;
}

export interface CalloutLayout {
  readonly frame: Rect;
  /** On the edge of the marked text, and on the edge of the card. */
  readonly from: Point;
  readonly to: Point;
}

const FONT = { size: CALLOUT.fontSize, weight: 400 };

export function calloutSize(text: string, anchorWidth: number, screenWidth: number, isNumbered: boolean, ruler: TextRuler): Size {
  const cap = Math.max(1, Math.min(CALLOUT.maxWidth, screenWidth - CALLOUT.screenMargin * 2));
  const around = CALLOUT.paddingX * 2 + CALLOUT.slack + (isNumbered ? CALLOUT.numberWidth : 0);
  const lineHeight = ruler.lineHeight(CALLOUT.fontSize);
  const measure = (width: number): Size => wrappedSize(text, FONT, width - around, ruler, CALLOUT);
  const preferred = lineHeight * CALLOUT.preferredLines + CALLOUT.lineSpacing * (CALLOUT.preferredLines - 1);
  let width = Math.min(cap, Math.max(CALLOUT.minWrapWidth, anchorWidth));
  let body = measure(width);
  while (body.height > preferred + 0.5 && width < cap) {
    width = Math.min(cap, width + CALLOUT.widthStep);
    body = measure(width);
  }
  // Only one line hugs its text: a block narrowed to its widest line could break once more than measured.
  return { width: body.height < lineHeight * 1.5 ? Math.min(width, body.width + around) : width, height: body.height + CALLOUT.paddingY * 2 };
}

/** Below, above, right, left; then the same sides slid along the text, to clear a neighbour. */
function besideAnchor(anchor: Rect, { width, height }: Size): Rect[] {
  const [below, above] = [bottom(anchor) + CALLOUT.gap, anchor.y - CALLOUT.gap - height];
  const [after, before] = [right(anchor) + CALLOUT.gap, anchor.x - CALLOUT.gap - width];
  const frame = (x: number, y: number): Rect => ({ x, y, width, height });
  const xs = [right(anchor) - width, midX(anchor) - width / 2, right(anchor) + CALLOUT.spacing, anchor.x - width - CALLOUT.spacing];
  const ys = [anchor.y, bottom(anchor) - height, bottom(anchor) + CALLOUT.spacing, anchor.y - height - CALLOUT.spacing];
  return [
    frame(anchor.x, below), frame(anchor.x, above), frame(after, midY(anchor) - height / 2), frame(before, midY(anchor) - height / 2),
    ...xs.flatMap((x) => [frame(x, below), frame(x, above)]),
    ...ys.flatMap((y) => [frame(after, y), frame(before, y)]),
  ];
}

/** Just past the edges of what is in the way, nearest first. */
function besideObstacles(anchor: Rect, { width, height }: Size, obstacles: readonly Rect[]): Rect[] {
  const distance = (rect: Rect): number => Math.hypot(midX(rect) - midX(anchor), midY(rect) - midY(anchor));
  return obstacles.flatMap((obstacle) => [
    { x: anchor.x, y: bottom(obstacle) + CALLOUT.spacing, width, height },
    { x: anchor.x, y: obstacle.y - CALLOUT.spacing - height, width, height },
    { x: right(obstacle) + CALLOUT.spacing, y: anchor.y, width, height },
    { x: obstacle.x - CALLOUT.spacing - width, y: anchor.y, width, height },
  ]).sort((a, b) => distance(a) - distance(b));
}

/** Cards measured for the column beside the text, right then left, where such a column has room. */
function sideColumns({ rect, text }: CalloutItem, screen: Rect, isNumbered: boolean, ruler: TextRuler): Rect[] {
  return [true, false].flatMap((isRight) => {
    const room = isRight ? right(screen) - right(rect) - CALLOUT.gap : rect.x - screen.x - CALLOUT.gap;
    if (room < Math.min(CALLOUT.minWrapWidth, screen.width)) return [];
    const size = calloutSize(text, rect.width, room + CALLOUT.screenMargin * 2, isNumbered, ruler);
    if (size.height > screen.height) return [];
    return [{ x: isRight ? right(rect) + CALLOUT.gap : rect.x - CALLOUT.gap - size.width, y: midY(rect) - size.height / 2, ...size }];
  });
}

function connector(frame: Rect, anchor: Rect): Pick<CalloutLayout, "from" | "to"> {
  const inset = 12;
  if (frame.x >= right(anchor) || right(frame) <= anchor.x) {
    const isRight = frame.x >= right(anchor);
    const y = clamp(midY(frame), anchor.y, bottom(anchor));
    return { from: { x: isRight ? right(anchor) : anchor.x, y }, to: { x: isRight ? frame.x : right(frame), y: clamp(y, frame.y + inset, bottom(frame) - inset) } };
  }
  const isBelow = frame.y >= bottom(anchor);
  const x = clamp(midX(frame), anchor.x, right(anchor));
  return { from: { x, y: isBelow ? bottom(anchor) : anchor.y }, to: { x: clamp(x, frame.x + inset, right(frame) - inset), y: isBelow ? frame.y : bottom(frame) } };
}

const isLess = (a: readonly number[], b: readonly number[]): boolean => {
  const at = a.findIndex((value, index) => value !== b[index]);
  return at >= 0 && a[at] < b[at];
};

/**
 * In reading order each card takes the first place that is on the screen and covers nothing. When every place covers something, not
 * covering its own text matters most, then other marked text, then other cards.
 */
export function layoutCallouts(items: readonly CalloutItem[], display: Size, obstacles: readonly Rect[], ruler: TextRuler): Map<string, CalloutLayout> {
  const screen = grow({ x: 0, y: 0, ...display }, -CALLOUT.screenMargin);
  const isNumbered = items.length > 1;
  const cards: Rect[] = [];
  const result = new Map<string, CalloutLayout>();
  for (const item of items) {
    const body = calloutSize(item.text, item.rect.width, display.width, isNumbered, ruler);
    const others = [...items.filter(({ id }) => id !== item.id).map(({ rect }) => rect), ...obstacles];
    const placed = cards.map((card) => grow(card, CALLOUT.spacing));
    const cost = (frame: Rect): number[] => [[item.rect], others, placed].map((rects) => rects.reduce((sum, rect) => sum + overlapArea(frame, rect), 0));
    const sides = sideColumns(item, screen, isNumbered, ruler);
    const [below, ...rest] = besideAnchor(item.rect, body);
    const frames = [...(isNumbered ? [...sides, below, ...rest] : [below, ...sides, ...rest]), ...besideObstacles(item.rect, body, [...others, ...placed])].map((frame) => clampInto(frame, screen));
    let best = frames[0];
    let bestCost = cost(best);
    for (const frame of frames.slice(1)) {
      if (bestCost.every((value) => value === 0)) break;
      const next = cost(frame);
      if (isLess(next, bestCost)) [best, bestCost] = [frame, next];
    }
    cards.push(best);
    result.set(item.id, { frame: best, ...connector(best, item.rect) });
  }
  return result;
}
