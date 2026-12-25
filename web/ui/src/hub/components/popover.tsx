/** Content beside, over or under the control that opened it (`pickyInstantPopover`). It closes on Esc, a click elsewhere, and a second press. */
import type { ComponentChildren, JSX, RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { focusableIn } from "../../use-dialog";
import { classes, px } from "./environment";
import { isComposingKey } from "./fields";

const EDGE = 8;
const GAP = 4;
/** What a menu has around its rows: a submenu's first row lines up with the row that opened it. */
const MENU_INSET = 5;

export interface PopoverPoint {
  x: number;
  y: number;
}
export type PopoverAnchor = RefObject<HTMLElement | null> | PopoverPoint;
/** `arrowEdge` on the Mac: `.trailing` is "beside", `.top` "above", `.bottom` "below". `submenu` lines up with its row. */
export type PopoverEdge = "beside" | "above" | "below" | "submenu";

export interface HubPopoverProps {
  anchor: PopoverAnchor;
  label: string;
  /** Where there is no room, the other side is taken. */
  edge?: PopoverEdge;
  /** Which edge of the control it keeps to, above and below it. */
  align?: "start" | "end";
  width?: number;
  role?: "dialog" | "menu";
  class?: string;
  onClose: () => void;
  children: ComponentChildren;
}

const isPoint = (anchor: PopoverAnchor): anchor is PopoverPoint => "x" in anchor;

/** The popover's corner. Whatever the control and the size, all of it is inside the window as long as the window has room. */
function corner(from: DOMRect, { width, height }: { width: number; height: number }, edge: PopoverEdge, align: "start" | "end"): { left: number; top: number } {
  const inside = (value: number, size: number, room: number): number => Math.max(EDGE, Math.min(value, room - size - EDGE));
  const left = inside(align === "start" ? from.left : from.right - width, width, innerWidth);
  const at = (x: number, y: number): { left: number; top: number } => ({ left: inside(x, width, innerWidth), top: inside(y, height, innerHeight) });
  if (edge === "submenu") return at(from.right + width + EDGE <= innerWidth ? from.right : from.left - width, from.top - MENU_INSET);
  if (edge === "beside" && from.right + EDGE + width + EDGE <= innerWidth) return at(from.right + EDGE, from.top + (from.height - height) / 2);
  const gap = edge !== "below" ? EDGE : from.height === 0 ? 0 : GAP;
  const [above, below] = [from.top - gap - height, from.bottom + gap];
  const [fitsAbove, fitsBelow] = [above >= EDGE, below + height + EDGE <= innerHeight];
  return at(left, edge === "below" ? (fitsBelow || !fitsAbove ? below : above) : fitsAbove || !fitsBelow ? above : below);
}

export function HubPopover({ anchor, label, edge = "beside", align = "start", width, role = "dialog", class: className, onClose, children }: HubPopoverProps): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const node = box.current!;
    const from = isPoint(anchor) ? undefined : anchor.current;
    const before = document.activeElement;
    const place = (): void => {
      if (from?.isConnected === false) return;
      const { left, top } = corner(isPoint(anchor) ? new DOMRect(anchor.x, anchor.y, 0, 0) : anchor.current!.getBoundingClientRect(), node.getBoundingClientRect(), edge, align);
      node.style.left = px(left);
      node.style.top = px(top);
    };
    node.showPopover();
    place();
    (node.querySelector<HTMLElement>("[data-first]") ?? focusableIn(node)[0] ?? node).focus({ preventScroll: true });
    // It grows and shrinks with its content, such as a month of six weeks.
    const observer = new ResizeObserver(place);
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (!node.contains(document.activeElement) && document.activeElement !== document.body) return;
      const back = before instanceof HTMLElement && before !== document.body && before.isConnected ? before : from;
      back?.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const isInside = (event: Event): boolean => box.current?.contains(event.target as Node) === true;
    // The press on its own control is the control's: it closes the popover by itself.
    const outside = (event: Event): void => { if (!isInside(event) && (isPoint(anchor) || !anchor.current?.contains(event.target as Node))) close.current(); };
    const scrolled = (event: Event): void => { if (!isInside(event)) close.current(); };
    const resized = (): void => close.current();
    document.addEventListener("pointerdown", outside, true);
    // One that hangs from its control would stay behind when that moves away.
    const hangs = edge === "below";
    if (hangs) document.addEventListener("scroll", scrolled, true);
    if (hangs) addEventListener("resize", resized);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      removeEventListener("resize", resized);
    };
  }, []);
  return (
    <div ref={box} popover="manual" class={classes(role === "menu" ? "hb-menu" : "hb-popover", className)} role={role} aria-label={label} tabIndex={-1} style={width ? { width: px(width) } : undefined} onKeyDown={(event) => {
      if (event.key !== "Escape" || isComposingKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }}>{children}</div>
  );
}
