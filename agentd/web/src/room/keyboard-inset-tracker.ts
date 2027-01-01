import { isTextEntry } from "../app/app-update";
import { keyboardInset } from "./policy/keyboard-inset";

/** The parts of `window` the tracker reads and listens to; tests pass a stand-in. */
export type KeyboardWindow = Pick<Window, "addEventListener" | "removeEventListener"> & {
  readonly visualViewport: Pick<VisualViewport, "height" | "offsetTop" | "scale" | "addEventListener" | "removeEventListener"> | null;
  readonly document: Pick<Document, "activeElement" | "visibilityState" | "addEventListener" | "removeEventListener"> & {
    /** Its `clientHeight` is the page without the keyboard, also while iOS shrinks `innerHeight` for one. */
    readonly documentElement: Pick<Element, "clientHeight">;
  };
};

/** Reads again after a focus change or a return: iOS animates the keyboard and may not report where it ended. */
const SETTLE_MS = [100, 350, 700, 1200];
/** Between a return and the keyboard it reopens, iOS may show the full height for some 100ms only, without an event. */
const DOUBT_POLL_MS = 16;

/**
 * Calls `onInset` with the room's keyboard inset now and whenever it may have changed; returns the cleanup.
 *
 * `visualViewport` alone is not enough on iOS (seen on 27.0, Safari and the Home Screen app):
 * - Its height changes without an event while the page is in the background.
 * - It also shrinks for a keyboard that is not the page's (the share sheet's name field), and stays that short when the
 *   keyboard closes behind another app. So there is an inset only while a text field here has focus.
 * - A field keeps its focus across the switch even when its keyboard does not come back. iOS reports the full height before
 *   a keyboard that does come back, so a height still short on return counts only after the full one, or once a field here
 *   takes focus, a tap or text.
 */
export function trackKeyboardInset(view: KeyboardWindow, onInset: (inset: number) => void): () => void {
  const { document, visualViewport: viewport } = view;
  if (!viewport) return () => {};
  /** The page came back and nothing has shown yet that a short height is its own keyboard. */
  let doubtful = false;
  let timers: ReturnType<typeof setTimeout>[] = [];
  let poll: ReturnType<typeof setInterval> | undefined;

  const read = (): number => keyboardInset({ layoutHeight: document.documentElement.clientHeight, height: viewport.height, offsetTop: viewport.offsetTop, scale: viewport.scale });
  const apply = (): void => {
    // Times the scale, since a pinch shortens the height too; 1px for its rounding.
    if (viewport.height * viewport.scale >= document.documentElement.clientHeight - 1) doubtful = false;
    if (!doubtful) clearInterval(poll);
    onInset(!doubtful && isTextEntry(document.activeElement) ? read() : 0);
  };
  const stopSettling = (): void => {
    timers.forEach(clearTimeout);
    timers = [];
    clearInterval(poll);
  };
  const settle = (): void => {
    stopSettling();
    timers = SETTLE_MS.map((delay) => setTimeout(apply, delay));
  };
  const onReturn = (): void => {
    if (document.visibilityState !== "visible") return stopSettling();
    doubtful = true;
    settle();
    poll = setInterval(apply, DOUBT_POLL_MS);
    timers.push(setTimeout(() => clearInterval(poll), SETTLE_MS.at(-1)));
    apply();
  };
  const onFieldUsed = (event: Event): void => {
    if (!isTextEntry(event.target as Element | null)) return;
    doubtful = false;
    apply();
    settle();
  };
  const onInput = (event: Event): void => {
    if (doubtful) onFieldUsed(event);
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
    [document, "input", onInput],
    [document, "focusout", settle],
  ];
  for (const [target, type, listener] of listeners) target.addEventListener(type, listener);
  return () => {
    stopSettling();
    for (const [target, type, listener] of listeners) target.removeEventListener(type, listener);
  };
}
