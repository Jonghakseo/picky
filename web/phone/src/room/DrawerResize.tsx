/**
 * The width of the wide layout's right drawer (the work panel and the tool history sheet), which a diff often needs wider
 * than its default. The drawer's left edge drags; arrow keys move it by 16px; a double click goes back to the default.
 * The width is kept on this device. Without one set, room/styles/room-wide.css gives 360px, or 440px from a 1440px window, and
 * never lets a column drawer leave the conversation under 360px beside it.
 */
import { signal } from "@preact/signals";
import type { JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { SIDE_COLUMN_MIN_WIDTH } from "picky:layout";
import { t } from "@ui/room/i18n";

const STORAGE_KEY = "picky.drawerWidth";
export const DRAWER_MIN_WIDTH = 320;
/** What the conversation keeps beside the drawer while it is a column, the HUD card's minimum width. */
export const DRAWER_ROOM_MIN_WIDTH = 360;
/** What an overlaid drawer leaves of the room, enough to see and tap the dimmed conversation to close it. */
export const DRAWER_OVERLAY_GAP = 48;
const KEY_STEP = 16;

/** A stored width that is a number of pixels, or nothing. */
export function readDrawerWidth(stored: string | null | undefined): number | undefined {
  const value = Number(stored);
  return stored && Number.isFinite(value) && value >= DRAWER_MIN_WIDTH ? Math.round(value) : undefined;
}

/**
 * A dragged width, kept between the minimum and what leaves the room its share: the HUD card's minimum beside a column,
 * a strip of the dimmed conversation beside an overlay.
 */
/** The width a drag ends at, or nothing when the pointer never moved sideways: a press is not a resize. */
export function draggedWidth(start: { width: number; room: number; column: boolean }, startX: number, lastX: number | undefined): number | undefined {
  return lastX === undefined || lastX === startX ? undefined : clampDrawerWidth(start.width + (startX - lastX), start.room, start.column);
}

export function clampDrawerWidth(width: number, roomWidth: number, column: boolean): number {
  const max = roomWidth - (column ? DRAWER_ROOM_MIN_WIDTH : DRAWER_OVERLAY_GAP);
  return Math.round(Math.max(DRAWER_MIN_WIDTH, Math.min(width, max)));
}

function load(): number | undefined {
  try {
    return readDrawerWidth(globalThis.localStorage?.getItem(STORAGE_KEY));
  } catch {
    return undefined;
  }
}

const drawerWidth = signal<number | undefined>(load());

function save(width: number | undefined): void {
  drawerWidth.value = width;
  try {
    if (width === undefined) globalThis.localStorage?.removeItem(STORAGE_KEY);
    else globalThis.localStorage?.setItem(STORAGE_KEY, String(width));
  } catch {
    // Private browsing or a full storage: the width holds until the page reloads.
  }
}

/** The room's style for the chosen width; nothing while the default applies. */
export function drawerWidthStyle(): Record<string, string> | undefined {
  const width = drawerWidth.value;
  return width === undefined ? undefined : { "--drawer-width": `${width}px` };
}

/** Drawn inside the drawer's panel; room/styles/room-wide.css shows it only in the wide layout. */
export function DrawerResizeHandle(): JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  const measure = (handle: HTMLElement): { width: number; room: number; column: boolean } => ({
    width: handle.parentElement?.getBoundingClientRect().width ?? DRAWER_MIN_WIDTH,
    room: handle.closest(".room-view")?.getBoundingClientRect().width ?? globalThis.innerWidth,
    column: globalThis.innerWidth >= SIDE_COLUMN_MIN_WIDTH,
  });
  // The separator's value is the drawn width, between the minimum and what leaves the room its share.
  const sync = (): void => {
    const handle = ref.current;
    if (!handle) return;
    const { width, room, column } = measure(handle);
    handle.setAttribute("aria-valuenow", String(Math.round(width)));
    handle.setAttribute("aria-valuemin", String(DRAWER_MIN_WIDTH));
    handle.setAttribute("aria-valuemax", String(clampDrawerWidth(Number.MAX_SAFE_INTEGER, room, column)));
  };
  useEffect(() => {
    sync();
    globalThis.addEventListener("resize", sync);
    return () => globalThis.removeEventListener("resize", sync);
  }, []);
  return (
    <div
      ref={ref}
      class="drawer-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={t("remote.room.work.resize")}
      title={t("hud.review.sidebar.resize.help")}
      tabIndex={0}
      onPointerDown={(event: PointerEvent) => {
        if (event.button !== 0) return;
        const handle = event.currentTarget as HTMLElement;
        const room = handle.closest<HTMLElement>(".room-view");
        const start = measure(handle);
        const startX = event.clientX;
        // Unset until the pointer moves: a press alone (or a click to focus the handle for the arrow keys) saves nothing,
        // so the window's own default (360px, 440px from 1440px) keeps applying.
        let width: number | undefined;
        const paint = (value: number | undefined): void => {
          if (value === undefined) room?.style.removeProperty("--drawer-width");
          else room?.style.setProperty("--drawer-width", `${value}px`);
        };
        handle.setPointerCapture(event.pointerId);
        event.preventDefault();
        // While dragging only the room's CSS variable moves; the room renders once, when the drag ends.
        const move = (next: PointerEvent): void => {
          width = draggedWidth(start, startX, next.clientX);
          paint(width);
        };
        const end = (): void => {
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", end);
          handle.removeEventListener("pointercancel", end);
          if (width !== undefined) save(width);
          // Back where it started: the room shows what is saved, or the window's default.
          else paint(drawerWidth.value);
          sync();
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", end);
        handle.addEventListener("pointercancel", end);
      }}
      onDblClick={() => {
        save(undefined);
        requestAnimationFrame(sync);
      }}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const { width, room, column } = measure(event.currentTarget as HTMLElement);
        save(clampDrawerWidth(width + (event.key === "ArrowLeft" ? KEY_STEP : -KEY_STEP), room, column));
        requestAnimationFrame(sync);
      }}
    />
  );
}
