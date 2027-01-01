/**
 * How far the room lifts its bottom edge so the composer rides above the
 * software keyboard. Pure, no DOM: `trackKeyboardInset` feeds it the page's
 * `clientHeight` and `window.visualViewport`.
 */
export interface ViewportReading {
  /**
   * `documentElement.clientHeight`: the layout viewport, which neither a pinch nor the iOS keyboard shrinks. Not
   * `window.innerHeight`: iOS takes what it scrolled for the keyboard off that one, so subtracting `offsetTop` as well
   * counted the scroll twice and left the composer's buttons under the keyboard's bar.
   */
  layoutHeight: number;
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
 * keyboard covers `layoutHeight - height * scale` screen points, which is that
 * over `scale` in CSS pixels.
 */
export function keyboardInset(reading: ViewportReading): number {
  const scale = reading.scale > 0 ? reading.scale : 1;
  const below = reading.layoutHeight - reading.height - reading.offsetTop;
  const keyboard = reading.layoutHeight / scale - reading.height;
  return Math.round(Math.max(0, Math.min(below, keyboard)));
}
