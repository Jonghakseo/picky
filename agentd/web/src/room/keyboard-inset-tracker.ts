import { isTextEntry } from "../app/app-update";
import { keyboardInset } from "./policy/keyboard-inset";

/** The parts of `window` the tracker reads and listens to; tests pass a stand-in. */
export type KeyboardWindow = Pick<Window, "innerHeight" | "addEventListener" | "removeEventListener"> & {
  readonly visualViewport: Pick<VisualViewport, "height" | "offsetTop" | "scale" | "addEventListener" | "removeEventListener"> | null;
  readonly document: Pick<Document, "activeElement" | "visibilityState" | "addEventListener" | "removeEventListener">;
};

/** Reads again after a focus change or a return: iOS animates the keyboard and may not report where it ended. */
const SETTLE_MS = [100, 350, 700, 1200];

/**
 * Calls `onInset` with the room's keyboard inset now and whenever it may have changed; returns the cleanup.
 *
 * `visualViewport` alone is not enough on iOS (seen on 27.0, Safari and the Home Screen app):
 * - Its height changes without an event while the page is in the background.
 * - It also shrinks for a keyboard that is not the page's (the share sheet's name field), and stays that short when the
 *   keyboard closes behind another app. So there is an inset only while a text field here has focus.
 * - A field keeps its focus across the switch even when its keyboard does not come back. A keyboard that does come back
 *   changes the height again, so a height that was already short on return counts only once it changes, a field takes
 *   focus or the person taps one.
 */
export function trackKeyboardInset(view: KeyboardWindow, onInset: (inset: number) => void): () => void {
  const { document, visualViewport: viewport } = view;
  if (!viewport) return () => {};
  /** The height left from before the page came back, until something shows it is current. */
  let leftover: number | null = null;
  let timers: ReturnType<typeof setTimeout>[] = [];

  const read = (): number => keyboardInset({ innerHeight: view.innerHeight, height: viewport.height, offsetTop: viewport.offsetTop, scale: viewport.scale });
  const apply = (): void => {
    if (leftover !== null && viewport.height !== leftover) leftover = null;
    onInset(leftover === null && isTextEntry(document.activeElement) ? read() : 0);
  };
  const stopSettling = (): void => {
    timers.forEach(clearTimeout);
    timers = [];
  };
  const settle = (): void => {
    stopSettling();
    timers = SETTLE_MS.map((delay) => setTimeout(apply, delay));
  };
  const onReturn = (): void => {
    if (document.visibilityState !== "visible") return;
    leftover = read() > 0 ? viewport.height : null;
    apply();
    settle();
  };
  const onFieldUsed = (event: Event): void => {
    if (!isTextEntry(event.target as Element | null)) return;
    leftover = null;
    apply();
    settle();
  };

  apply();
  // Not applied at once on focusout: focus may be on its way to another field, and a tap's click must land where it was aimed.
  const listeners: [Pick<EventTarget, "addEventListener" | "removeEventListener">, string, (event: Event) => void][] = [
    [viewport, "resize", apply],
    [viewport, "scroll", apply],
    [view, "pageshow", onReturn],
    [document, "visibilitychange", onReturn],
    [document, "focusin", onFieldUsed],
    [document, "click", onFieldUsed],
    [document, "focusout", settle],
  ];
  for (const [target, type, listener] of listeners) target.addEventListener(type, listener);
  return () => {
    stopSettling();
    for (const [target, type, listener] of listeners) target.removeEventListener(type, listener);
  };
}
