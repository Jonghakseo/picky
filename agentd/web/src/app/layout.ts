/**
 * One column or two. On a phone the room list and a room take turns filling the
 * screen; an unfolded foldable, a tablet or a browser window shows the list next
 * to the open room, like a desktop messenger.
 *
 * This is the only place that decides. The CSS for the two-column layout is
 * scoped to what the shell renders from it (`.wide-shell`, `.room-view.is-wide`),
 * never to a media query of its own, so the two cannot disagree.
 */
import { useEffect, useState } from "preact/hooks";

/**
 * The window has room for the 288px list beside a room at least as wide as the
 * HUD card's 360pt minimum (288 + 360 = 648), with some margin. An unfolded
 * Galaxy Z Fold is 708 (Fold6) to 750 (Fold7) CSS px wide in portrait, so it
 * qualifies; every phone held upright (360 to 440) does not.
 */
export const WIDE_MIN_WIDTH = 700;

/**
 * The device's short side, so a phone turned sideways (844x390, 932x430, a
 * Fold's cover screen at 882x344) keeps one column: two columns at 360 to 440px
 * high leave almost no conversation once the keyboard is up. Unfolded Folds
 * (708 to 750 on the short side), iPads (744 and up) and computer screens (768
 * and up) clear it. It is the screen, not the window: with
 * `interactive-widget=resizes-content` the window shrinks by the keyboard's
 * height, and an unfolded Fold would fall back to one column, remounting the
 * room, every time a field takes focus. A laptop window kept short still splits,
 * as a desktop messenger does.
 *
 * Only where the main pointer is a finger. A computer (`pointer: fine`: a mouse
 * or trackpad) skips it and goes by the window alone: a 1280x800 screen at
 * 150% scaling reports a 533px short side, and the window should still split.
 * A window moved to another display is not measured again until it resizes.
 */
export const WIDE_MIN_SCREEN_SHORT_SIDE = 600;

export interface LayoutFacts {
  /** `innerWidth`, the window in CSS px. */
  viewportWidth: number;
  /** `screen.width` and `screen.height` in CSS px; iOS reports them for portrait in either orientation. */
  screenWidth: number;
  screenHeight: number;
  /** `(pointer: fine)`: the main pointer is a mouse or trackpad, not a finger. */
  finePointer: boolean;
}

export function isWideLayout(facts: LayoutFacts): boolean {
  if (facts.viewportWidth < WIDE_MIN_WIDTH) return false;
  return facts.finePointer || Math.min(facts.screenWidth, facts.screenHeight) >= WIDE_MIN_SCREEN_SHORT_SIDE;
}

function readLayoutFacts(): LayoutFacts | undefined {
  if (typeof globalThis.innerWidth !== "number" || !globalThis.screen) return undefined;
  return {
    viewportWidth: globalThis.innerWidth,
    screenWidth: globalThis.screen.width,
    screenHeight: globalThis.screen.height,
    finePointer: globalThis.matchMedia?.("(pointer: fine)").matches ?? false,
  };
}

/** The layout as the window is now, for code that decides once (a sheet opening) rather than following resizes. */
export function currentWide(): boolean {
  const facts = readLayoutFacts();
  return facts ? isWideLayout(facts) : false;
}

/**
 * `SIDE_COLUMN_MIN_WIDTH`: from this window width the room's drawer is a column beside the conversation, and the page's
 * keys stay the page's while it is open. styles/wide.css repeats it in `@media (min-width: 1200px)`, which cannot read a
 * constant; layout.test.ts fails when the two differ.
 *
 * From this window width a file preview opens as a third column beside the room instead of in its place, so the
 * conversation stays readable while the file is open. 1200 leaves the 320px list, a preview of at least 400px and a
 * room of 480px, more than the HUD card's 446pt default width. It is the width the work panel already turns from an
 * overlaid drawer into a column (styles/wide.css).
 */
export const SIDE_COLUMN_MIN_WIDTH = 1200;
export const PREVIEW_BESIDE_ROOM_MIN_WIDTH = SIDE_COLUMN_MIN_WIDTH;

export interface LayoutState {
  wide: boolean;
  /** A file preview opens beside the room (`PREVIEW_BESIDE_ROOM_MIN_WIDTH`). Never on one column. */
  previewBesideRoom: boolean;
}

export function previewBesideRoom(viewportWidth: number, wide: boolean): boolean {
  return wide && viewportWidth >= PREVIEW_BESIDE_ROOM_MIN_WIDTH;
}

/** The layout as the window is now (`currentWide`). */
export function currentLayout(): LayoutState {
  const wide = currentWide();
  return { wide, previewBesideRoom: previewBesideRoom(globalThis.innerWidth ?? 0, wide) };
}

export function useWideLayout(): LayoutState {
  const [layout, setLayout] = useState(currentLayout);
  useEffect(() => {
    const update = (): void =>
      setLayout((held) => {
        const next = currentLayout();
        return next.wide === held.wide && next.previewBesideRoom === held.previewBesideRoom ? held : next;
      });
    update();
    // Rotating, folding and unfolding resize the window too; `orientationchange` is for
    // browsers that report the new screen only after the resize.
    globalThis.addEventListener("resize", update);
    globalThis.addEventListener("orientationchange", update);
    return () => {
      globalThis.removeEventListener("resize", update);
      globalThis.removeEventListener("orientationchange", update);
    };
  }, []);
  return layout;
}

/**
 * The room ⌥↑ / ⌥↓ moves to: the neighbour of the open room in the list as it
 * is drawn (filter, pinned order, an expanded archive). With no room open it
 * starts from the top or the bottom.
 */
export function neighbourRoom(order: readonly string[], current: string | undefined, step: 1 | -1): string | undefined {
  if (order.length === 0) return undefined;
  const at = current === undefined ? -1 : order.indexOf(current);
  if (at < 0) return step === 1 ? order[0] : order[order.length - 1];
  const next = at + step;
  return next < 0 || next >= order.length ? undefined : order[next];
}
