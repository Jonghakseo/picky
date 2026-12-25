/**
 * Content beside, over or under the control that opened it (`pickyInstantPopover`), with an arrow at it. It closes on Esc, a click elsewhere,
 * a second press, and with its control: when that is removed or its page goes away.
 */
import type { ComponentChildren, JSX, RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { placeArrow } from "../../popover-arrow";
import "../../popover-arrow.css";
import { focusableIn } from "../../use-dialog";
import { classes, px } from "./environment";
import { isComposingKey } from "./fields";

const EDGE = 8;
/** Between a menu and its button. A popover keeps `EDGE`, which its arrow fills. */
const MENU_GAP = 4;
/** What a menu has around its rows: a submenu's first row lines up with the row that opened it. */
const MENU_INSET = 5;

export interface PopoverPoint {
  x: number;
  y: number;
}
export type PopoverAnchor = RefObject<HTMLElement | null> | PopoverPoint;
/** `arrowEdge` on the Mac: `.trailing` is "beside", `.leading` "before", `.top` "above", `.bottom` "below". `submenu` lines up with its row. */
export type PopoverEdge = "beside" | "before" | "above" | "below" | "submenu";

export interface HubPopoverProps {
  anchor: PopoverAnchor;
  label: string;
  /** Where there is no room, the other side is taken. */
  edge?: PopoverEdge;
  /** Which edge of the control it keeps to, above and below it. A menu starts where its button does; a popover stands over its middle. */
  align?: "start" | "center" | "end";
  width?: number;
  role?: "dialog" | "menu";
  class?: string;
  onClose: () => void;
  children: ComponentChildren;
}

const isPoint = (anchor: PopoverAnchor): anchor is PopoverPoint => "x" in anchor;

/** The popover's corner. Whatever the control and the size, all of it is inside the window as long as the window has room. */
function corner(from: DOMRect, { width, height }: { width: number; height: number }, edge: PopoverEdge, align: "start" | "center" | "end", below: number): { left: number; top: number } {
  const inside = (value: number, size: number, room: number): number => Math.max(EDGE, Math.min(value, room - size - EDGE));
  const left = inside(align === "start" ? from.left : align === "end" ? from.right - width : (from.left + from.right - width) / 2, width, innerWidth);
  const at = (x: number, y: number): { left: number; top: number } => ({ left: inside(x, width, innerWidth), top: inside(y, height, innerHeight) });
  if (edge === "submenu") return at(from.right + width + EDGE <= innerWidth ? from.right : from.left - width, from.top - MENU_INSET);
  if (edge === "beside" || edge === "before") {
    const [after, before] = [from.right + EDGE, from.left - EDGE - width];
    const [fitsAfter, fitsBefore] = [after + width + EDGE <= innerWidth, before >= EDGE];
    if (fitsAfter || fitsBefore) return at((edge === "beside" ? fitsAfter : !fitsBefore) ? after : before, from.top + (from.height - height) / 2);
  }
  const gap = edge !== "below" ? EDGE : below;
  const [over, under] = [from.top - gap - height, from.bottom + gap];
  const [fitsOver, fitsUnder] = [over >= EDGE, under + height + EDGE <= innerHeight];
  return at(left, edge === "below" ? (fitsUnder || !fitsOver ? under : over) : fitsOver || !fitsUnder ? over : under);
}

export function HubPopover({ anchor, label, edge = "beside", role = "dialog", align = role === "menu" ? "start" : "center", width, class: className, onClose, children }: HubPopoverProps): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const node = box.current!;
    const from = isPoint(anchor) ? undefined : anchor.current;
    const before = document.activeElement;
    const place = (): void => {
      if (from && !(from.isConnected && from.checkVisibility())) return close.current();
      const at = from ? from.getBoundingClientRect() : new DOMRect((anchor as PopoverPoint).x, (anchor as PopoverPoint).y, 0, 0);
      const { left, top } = corner(at, node.getBoundingClientRect(), edge, align, role !== "menu" ? EDGE : from ? MENU_GAP : 0);
      node.style.left = px(left);
      node.style.top = px(top);
      if (arrow.current) placeArrow(arrow.current, at, node.getBoundingClientRect());
    };
    node.showPopover();
    arrow.current?.showPopover();
    place();
    (node.querySelector<HTMLElement>("[data-first]") ?? focusableIn(node)[0] ?? node).focus({ preventScroll: true });
    // It grows and shrinks with its content, such as a month of six weeks.
    const observer = new ResizeObserver(place);
    observer.observe(node);
    // A control that is removed or hidden has no size.
    if (from) observer.observe(from);
    // A page that was left keeps its size, and what it had open would still be there on the way back.
    const page = new MutationObserver(() => close.current());
    const own = node.closest(".hb-page");
    if (own) page.observe(own, { attributeFilter: ["data-hidden"] });
    const follow = (event: Event): void => { if (from && edge !== "below" && !node.contains(event.target as Node)) place(); };
    document.addEventListener("scroll", follow, true);
    return () => {
      observer.disconnect();
      page.disconnect();
      document.removeEventListener("scroll", follow, true);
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
    const hangs = edge === "below" || isPoint(anchor);
    if (hangs) document.addEventListener("scroll", scrolled, true);
    if (hangs) addEventListener("resize", resized);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      removeEventListener("resize", resized);
    };
  }, []);
  const popover = (
    <div ref={box} popover="manual" class={classes(role === "menu" ? "hb-menu" : "hb-popover", className)} role={role} aria-label={label} tabIndex={-1} style={width ? { width: px(width) } : undefined} onKeyDown={(event) => {
      if (event.key !== "Escape" || isComposingKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }}>{children}</div>
  );
  return role === "menu" ? popover : <>{popover}<div ref={arrow} popover="manual" class="hb-popover-arrow" data-popover-arrow="" /></>;
}
