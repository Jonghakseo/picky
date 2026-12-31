/**
 * Keeps the conversation where the reader has it while images take their final size.
 *
 * An image's size is not known before it loads, and iOS has scroll anchoring only from Safari 27 (nor does it help when
 * the image is cut by the top edge). So a bubble does not resize on its own: it hands the change to `useImageResize`,
 * which measures what is on screen right before the change and puts it back right after, before the browser paints.
 * Measured positions also make it safe beside scroll anchoring: what the browser has corrected leaves nothing to correct.
 *
 * - At the end of the conversation, the end stays. The message the room opened on is still never pushed above the place
 *   opening gives it.
 * - Elsewhere, the row without images that fills the most of the screen stays: a question or the end of an older reply
 *   above an image is not what is being read. Rows of images stand in only when nothing else is on screen, those that
 *   have their size first.
 * - While a finger in the room or a scroll is moving the room, changes wait: writing `scrollTop` then would fight the reader.
 */
import { useLayoutEffect, useRef, useState } from "preact/hooks";

import { READING_ANCHOR_LEAD_PX } from "./policy/read-position";

/** Below this many pixels from the bottom, the reader is at the end: new messages scroll into view. */
export const NEAR_BOTTOM = 80;

/** A scroll is over this long after its last event (`scrollend` is missing before Safari 26.2). */
const SCROLL_QUIET_MS = 150;

interface Holder {
  /** Runs `change` now, or once the room stops moving. */
  whenStill(change: () => void): void;
  /** Measures the room; the result puts it back after the change. */
  hold(image: Element): () => void;
}

const holders = new WeakMap<Element, Holder>();

export function distanceFromEnd(scroll: Element): number {
  return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
}

/** Holds the reading position of one conversation's scroll view. `onHeld` runs after each change; the result stops it. */
export function holdReadingPosition(scroll: HTMLElement, onHeld: () => void): () => void {
  let waiting: Array<() => void> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let touching = false;
  const touched = new WeakSet<EventTarget>();

  const flush = (): void => {
    timer = undefined;
    if (touching) return;
    const changes = waiting;
    waiting = [];
    for (const change of changes) change();
  };
  const moved = (): void => {
    clearTimeout(timer);
    timer = setTimeout(flush, SCROLL_QUIET_MS);
  };
  const onScroll = (): void => {
    // A reply being written keeps the room at its very end with a scroll per update; images need not wait for its last word.
    if (Math.abs(distanceFromEnd(scroll)) <= 1) return;
    moved();
  };
  // A touch ends at the element it began on, even when a redraw has taken that element out of the room.
  const onTouchEnd = (event: TouchEvent): void => {
    // `touches` also lists fingers outside the room, whose end is not heard here.
    touching = Array.from(event.touches).some(({ target }) => touched.has(target));
    if (!touching) moved();
  };
  const onTouchStart = (event: TouchEvent): void => {
    if (!event.target) return;
    touching = true;
    touched.add(event.target);
    event.target.addEventListener("touchend", onTouchEnd as EventListener);
    event.target.addEventListener("touchcancel", onTouchEnd as EventListener);
  };
  scroll.addEventListener("scroll", onScroll, { passive: true });
  scroll.addEventListener("touchstart", onTouchStart, { passive: true });

  holders.set(scroll, {
    whenStill: (change) => {
      if (!touching && timer === undefined) change();
      else waiting.push(change);
    },
    hold: (image) => {
      const restore = measure(scroll, image);
      return () => {
        restore();
        onHeld();
      };
    },
  });
  return () => {
    holders.delete(scroll);
    scroll.removeEventListener("scroll", onScroll);
    scroll.removeEventListener("touchstart", onTouchStart);
    clearTimeout(timer);
    touching = false;
    flush();
  };
}

function measure(scroll: HTMLElement, image: Element): () => void {
  const topOf = (row: Element): number => row.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  const fromEnd = distanceFromEnd(scroll);
  if (fromEnd <= NEAR_BOTTOM) {
    const opened = scroll.querySelector("[data-read-anchor]");
    const keepsOpened = opened !== null && topOf(opened) >= READING_ANCHOR_LEAD_PX - 1;
    return () => {
      const end = scroll.scrollHeight - scroll.clientHeight - fromEnd;
      scroll.scrollTop = opened && keepsOpened ? Math.min(end, scroll.scrollTop + topOf(opened) - READING_ANCHOR_LEAD_PX) : end;
    };
  }
  const shown = Array.from(scroll.querySelectorAll(".msgs > *"), (row) => ({ row, top: topOf(row), bottom: topOf(row) + row.clientHeight })).filter(
    ({ top, bottom }) => bottom > 0 && top < scroll.clientHeight,
  );
  const onScreen = ({ top, bottom }: { top: number; bottom: number }): number => Math.min(bottom, scroll.clientHeight) - Math.max(top, 0);
  const resizes = (row: Element): boolean => row.contains(image) || row.querySelector(".is-loading, .is-unsized") !== null;
  // A row can go with the change (a screenshot no longer on the Mac), so the next best one stands behind it.
  const images = shown.filter(({ row }) => row.contains(image) || row.matches(".screen-context") || row.querySelector(".tool-image, .screen-context") !== null);
  const anchors = [
    // The sort is stable: of two that fill as much, the upper one.
    ...shown.filter((row) => !images.includes(row)).sort((left, right) => onScreen(right) - onScreen(left)),
    ...images.filter(({ row }) => !resizes(row)),
    ...images.filter(({ row, top }) => resizes(row) && top >= 0),
  ];
  return () => {
    const anchor = anchors.find(({ row }) => row.isConnected);
    const shift = anchor ? topOf(anchor.row) - anchor.top : 0;
    // Safari cuts `scrollTop` to whole pixels: 44.99 written as it is would lose one pixel per image.
    if (Math.abs(shift) >= 0.5) scroll.scrollTop = Math.round(scroll.scrollTop + shift);
  };
}

/**
 * For a bubble whose image changes its height: `resize(image, change)` makes the change and redraws the bubble, always:
 * a measurement left over from a change that drew nothing would move the room at some later redraw. Outside a held room (a gallery) the change applies at once.
 */
export function useImageResize(): (image: Element, change: () => void) => void {
  const restore = useRef<(() => void) | undefined>(undefined);
  const [, redraw] = useState(0);
  // Every render: the one that follows `change` carries the new size.
  useLayoutEffect(() => {
    const put = restore.current;
    restore.current = undefined;
    put?.();
  });
  return (image, change) => {
    const scroll = image.closest(".room-scroll");
    const holder = scroll ? holders.get(scroll) : undefined;
    const apply = (): void => {
      change();
      redraw((count) => count + 1);
    };
    if (!holder) return apply();
    holder.whenStill(() => {
      if (image.isConnected) restore.current = holder.hold(image);
      apply();
    });
  };
}
