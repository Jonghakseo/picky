/**
 * Keyboard and screen-reader behaviour shared by every sheet, menu and panel:
 * focus moves into it when it opens, Tab stays inside, Esc closes it, and
 * focus goes back to the control that opened it. Without this a keyboard user
 * could tab "behind" an open sheet and had no way to close it but the pointer.
 *
 * On the one-column layout it is also a history entry (`useBackLayer`): the phone's back closes the sheet, not the room.
 */
import { useEffect, useRef } from "preact/hooks";
import { currentWide } from "picky:layout";
import { historyLayers } from "picky:navigation";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=hidden])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export function focusableIn(root: ParentNode): HTMLElement[] {
  // tabIndex -1 (an unselected tab, a list row reached by arrows) is not a Tab stop.
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) => element.tabIndex >= 0 && !element.closest("[aria-hidden='true'], [inert]"),
  );
}

export interface DialogOptions {
  /** Called on Esc. */
  onDismiss: () => void;
  /** Where focus starts; the first focusable element when omitted. */
  initialFocus?: string;
}

/**
 * While `active`, the phone's back (Android's back button or gesture, the iOS back swipe) calls `onBack` instead of
 * leaving the screen (web/phone/src/app/history-layers.ts). Closing it any other way takes the history entry with it. A
 * page inside a sheet (a call opened from the tool list, a settings sub-page) is a layer of its own, so back closes one
 * step at a time. Only on the one-column layout, decided when it opens: the wide layout's sheets and drawers keep the
 * route's back.
 */
export function useBackLayer(active: boolean, onBack: () => void): void {
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    if (!active || currentWide()) return;
    const layer = historyLayers.open(() => back.current());
    return () => layer.close();
  }, [active]);
}

/** Attach the returned ref to the dialog container (the element with role="dialog"). */
export function useDialog<T extends HTMLElement>({ onDismiss, initialFocus }: DialogOptions) {
  const ref = useRef<T | null>(null);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useBackLayer(true, () => dismiss.current());

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const start = (initialFocus ? root.querySelector<HTMLElement>(initialFocus) : null) ?? focusableIn(root)[0] ?? root;
    if (start === root && !root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
    start.focus({ preventScroll: true });

    const onKey = (event: KeyboardEvent): void => {
      // Preact runs an unmounted component's useEffect cleanup after the next paint, so this listener outlives a closed
      // dialog for a frame: a key pressed then belongs to whatever is on screen now.
      if (!root.isConnected) return;
      // Keys count while focus is inside, and also when the focused control
      // just unmounted (a page change inside the dialog) and focus fell to body.
      const active = document.activeElement;
      if (active && active !== document.body && !root.contains(active)) return;
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        dismiss.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusableIn(root);
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (event.shiftKey && (active === first || !root.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !root.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      // Back to whatever opened it, if that is still on the page.
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
    // The dialog's identity is its mount; option changes do not re-run focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return ref;
}

/**
 * Arrow keys, Home and End move between the tabs of a `role="tablist"` and
 * select the one they land on, as the WAI-ARIA tabs pattern describes. Only
 * the selected tab is in the Tab order (`tabIndex` set by the caller).
 */
export function onTablistKeyDown(event: KeyboardEvent): void {
  moveWithinGroup(event, "[role='tab']:not([disabled])");
}

/** The same keys for the radios of a `role="radiogroup"` (the WAI-ARIA radio group pattern); only the checked radio is in the Tab order. */
export function onRadioGroupKeyDown(event: KeyboardEvent): void {
  moveWithinGroup(event, "[role='radio']:not([disabled])");
}

function moveWithinGroup(event: KeyboardEvent, selector: string): void {
  const list = event.currentTarget as HTMLElement;
  const tabs = [...list.querySelectorAll<HTMLElement>(selector)];
  const at = tabs.indexOf(document.activeElement as HTMLElement);
  if (at < 0 || tabs.length < 2) return;
  let next: number;
  switch (event.key) {
    case "ArrowRight":
    case "ArrowDown":
      next = (at + 1) % tabs.length;
      break;
    case "ArrowLeft":
    case "ArrowUp":
      next = (at - 1 + tabs.length) % tabs.length;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = tabs.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  tabs[next]!.focus();
  tabs[next]!.click();
}
