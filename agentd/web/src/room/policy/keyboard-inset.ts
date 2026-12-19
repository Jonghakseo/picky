/**
 * How far the room lifts its bottom edge so the composer rides above the
 * software keyboard. Pure, no DOM: RoomView feeds it `window.innerHeight` and
 * `window.visualViewport`.
 */
export interface ViewportReading {
  /**
   * `window.innerHeight`. Chrome reports the layout viewport, which a pinch does not shrink. Safari on iOS reports the
   * visible area, the same as `height`, so there the inset stays 0 and Safari scrolls the focused field into view.
   */
  innerHeight: number;
  /** `visualViewport.height`, in CSS pixels: shrinks with the keyboard and with zoom. */
  height: number;
  /** `visualViewport.offsetTop`: how far the visible area is scrolled down the layout viewport. */
  offsetTop: number;
  /** `visualViewport.scale`: 1 unless the page is zoomed. */
  scale: number;
}

/**
 * The layout below the visible area's bottom edge, capped at the keyboard's own
 * height. At scale 1 the cap never binds. Zoomed in, the visible area is small
 * for the zoom alone: the full gap counted that too and pushed the composer far
 * above the keyboard, or above an empty screen when no keyboard was up. The
 * keyboard covers `innerHeight - height * scale` screen points, which is that
 * over `scale` in CSS pixels.
 */
export function keyboardInset(reading: ViewportReading): number {
  const scale = reading.scale > 0 ? reading.scale : 1;
  const below = reading.innerHeight - reading.height - reading.offsetTop;
  const keyboard = reading.innerHeight / scale - reading.height;
  return Math.round(Math.max(0, Math.min(below, keyboard)));
}
