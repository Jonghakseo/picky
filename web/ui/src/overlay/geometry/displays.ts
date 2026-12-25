/**
 * Window rectangles for the shell, in the desktop's physical pixels (Windows virtual screen: the primary display starts at 0, 0,
 * others may be negative, y grows downward). Sizes come from the pages in CSS pixels of the display the window is on. Everything
 * is worked out in that display's own CSS pixels and scaled once at the end, so two displays with different scales never mix.
 */
import { ACTIVITY_SIDES, MASCOT_GAP, placeBubble, type BubbleSide } from "./placement";
import type { Point, Rect, Size } from "./rect";
import { bottom, clampInto, grow, holds, midX, right } from "./rect";

export interface Display {
  readonly id: string;
  /** Physical pixels. */
  readonly frame: Rect;
  /** Without the taskbar. */
  readonly workArea: Rect;
  /** 1.5 at 150%. */
  readonly scale: number;
}

/** The display under a physical point; the nearest when it is on none (a gap between displays of different heights). */
export function displayAt(displays: readonly Display[], point: Point): Display | undefined {
  const distance = ({ frame }: Display): number =>
    Math.hypot(Math.max(frame.x - point.x, 0, point.x - right(frame) + 1), Math.max(frame.y - point.y, 0, point.y - bottom(frame) + 1));
  return displays.find(({ frame }) => holds(frame, point)) ?? [...displays].sort((a, b) => distance(a) - distance(b))[0];
}

export function toPage(display: Display, point: Point): Point {
  return { x: (point.x - display.frame.x) / display.scale, y: (point.y - display.frame.y) / display.scale };
}

export function toPhysical(display: Display, point: Point): Point {
  return { x: display.frame.x + point.x * display.scale, y: display.frame.y + point.y * display.scale };
}

export function pageSize({ frame, scale }: Display): Size {
  return { width: frame.width / scale, height: frame.height / scale };
}

function pageWorkArea({ frame, workArea, scale }: Display): Rect {
  return { x: (workArea.x - frame.x) / scale, y: (workArea.y - frame.y) / scale, width: workArea.width / scale, height: workArea.height / scale };
}

/**
 * Whole physical pixels. The corner is rounded and the size rounded up, so a window keeps its size while it moves (a resize every
 * frame would make the page lay out again) and never cuts its content.
 */
export function windowRect(display: Display, rect: Rect): Rect {
  const at = toPhysical(display, rect);
  return { x: Math.round(at.x), y: Math.round(at.y), width: Math.ceil(rect.width * display.scale - 1e-6), height: Math.ceil(rect.height * display.scale - 1e-6) };
}

/** Clear room around a floating surface, so its shadow is not cut. `PickyFloatingChromeSurface.shadowOutset`. */
export const SHADOW_OUTSET = 6;
/** Half the mascot's window: its 39 px frame, the outer shadow at the top of a flight (35 px of blur) and 1.3 times its size. */
export const MASCOT_REACH = 64;

/** The mascot's window around its centre. */
export function mascotWindow(display: Display, centre: Point): Rect {
  return windowRect(display, grow({ ...centre, width: 0, height: 0 }, MASCOT_REACH));
}

export interface BubbleWindow {
  readonly side: BubbleSide;
  readonly rect: Rect;
}

/** A bubble's window beside the mascot or pointer. `card` is the drawn card; the window adds the shadow's room. */
export function bubbleWindow(display: Display, anchor: Point, card: Size, gap: Size = MASCOT_GAP, sides?: readonly BubbleSide[]): BubbleWindow {
  const { side, at } = placeBubble(anchor, card, pageSize(display), gap, sides);
  return { side, rect: windowRect(display, grow({ ...at, ...card }, SHADOW_OUTSET)) };
}

export function activityWindow(display: Display, anchor: Point, card: Size, gap: Size = MASCOT_GAP): BubbleWindow {
  return bubbleWindow(display, anchor, card, gap, ACTIVITY_SIDES);
}

/** The stop pill and the guide pill hang this far below the display's upper edge. */
export const PILL_TOP = 64;
export const STOP_PILL_WINDOW: Size = { width: 360, height: 82 };
export const GUIDE_PILL_WINDOW: Size = { width: 360, height: 90 };
const GAP_BELOW_STOP_PILL = 6;
export const CAPTURE_PILL_WINDOW: Size = { width: 420, height: 48 };
const CAPTURE_PILL_TOP = 56;
export const DISMISS_WINDOW: Size = { width: 220, height: 80 };
const DISMISS_FROM_TOP = 0.85;

function topCentre(display: Display, size: Size, top: number): Rect {
  return windowRect(display, { x: pageSize(display).width / 2 - size.width / 2, y: top, ...size });
}

export function stopPillWindow(display: Display): Rect {
  return topCentre(display, STOP_PILL_WINDOW, PILL_TOP);
}

/** `stopPill`: what the stop pill draws, in its own window's CSS pixels, while it is up on this display. */
export function guidePillWindow(display: Display, stopPill?: Rect): Rect {
  return topCentre(display, GUIDE_PILL_WINDOW, stopPill ? PILL_TOP + bottom(stopPill) + GAP_BELOW_STOP_PILL : PILL_TOP);
}

export function capturePillWindow(display: Display): Rect {
  return topCentre(display, CAPTURE_PILL_WINDOW, CAPTURE_PILL_TOP);
}

/** The control that clears the drawings, low in the part of the display the taskbar leaves. */
export function dismissWindow(display: Display): Rect {
  const area = pageWorkArea(display);
  return windowRect(display, { x: midX(area) - DISMISS_WINDOW.width / 2, y: area.y + area.height * DISMISS_FROM_TOP - DISMISS_WINDOW.height / 2, ...DISMISS_WINDOW });
}

/** `QuickInputPanelManager`: the card's top left corner beside the pointer. */
const QUICK_INPUT_OFFSET: Size = { width: 18, height: 12 };
/** Quick Input's card with a draft of one line (`QuickInputPanelLayout.composerHeight`). */
const QUICK_INPUT_CARD = 58;
const QUICK_INPUT_ROOM_ABOVE = 6 + 30;

/**
 * Quick Input's window. `content` is the page's whole content with its shadow room. The card's lower edge stays where a card of
 * one line put it: the conversation above and a longer draft grow upward.
 */
export function quickInputWindow(display: Display, pointer: Point, content: Size): Rect {
  const area = pageWorkArea(display);
  let x = pointer.x + QUICK_INPUT_OFFSET.width - SHADOW_OUTSET;
  if (x + content.width > right(area)) x = pointer.x - QUICK_INPUT_OFFSET.width - content.width + SHADOW_OUTSET;
  const lower = pointer.y + QUICK_INPUT_OFFSET.height + QUICK_INPUT_CARD + SHADOW_OUTSET;
  return windowRect(display, clampInto({ x, y: lower - content.height, ...content }, area));
}

/** The room for the conversation above Quick Input's card, for `historyCardHeight` of `quick-input/history.ts`. */
export function quickInputRoom(display: Display, pointer: Point): { readonly screenHeight: number; readonly above: number } {
  const area = pageWorkArea(display);
  return { screenHeight: area.height, above: Math.max(0, pointer.y + QUICK_INPUT_OFFSET.height - area.y - QUICK_INPUT_ROOM_ABOVE - SHADOW_OUTSET) };
}

/** `PickyMainQuestionPanelLayout`: the most of the display's height the panel takes. */
const QUESTION_PANEL_HEIGHT = 0.7;

/** The question panel in the middle of what the taskbar leaves. `content` is what the page asked for (`onSize`), its shadow's room with it. */
export function questionPanelWindow(display: Display, content: Size): Rect {
  const area = pageWorkArea(display);
  const height = Math.min(content.height, area.height * QUESTION_PANEL_HEIGHT);
  return windowRect(display, { x: midX(area) - content.width / 2, y: area.y + (area.height - height) / 2, width: content.width, height });
}

/** After the user dragged it, a panel whose content changes keeps its upper edge, and moves up only to stay above the taskbar. */
export function resizedQuestionPanel(display: Display, before: Rect, content: Size): Rect {
  const { height } = questionPanelWindow(display, content);
  return { ...before, y: Math.min(before.y, bottom(display.workArea) - height), height };
}
