/** Content and menus that open under a control (`pickyInstantPopover` with `arrowEdge: .bottom`, and the Mac's native menus). */
import type { ComponentChildren, JSX, RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../../icon/Icon";
import { focusableIn } from "../../../use-dialog";
import { classes, px } from "../../components/environment";
import { isComposingKey } from "../../components/fields";
import { movedRow, typedRow } from "../../model/list-keys";

const EDGE = 8;
const GAP = 4;

export type PopoverAt = RefObject<HTMLElement | null> | { x: number; y: number };
const boxOf = (at: PopoverAt): DOMRect | undefined => ("current" in at ? at.current?.getBoundingClientRect() : new DOMRect(at.x, at.y, 0, 0));

export interface PopoverProps {
  at: PopoverAt;
  label: string;
  width?: number;
  /** Which edge of the control the popover keeps to. */
  align?: "start" | "end";
  role?: "dialog" | "menu";
  class?: string;
  onClose: () => void;
  children: ComponentChildren;
}

/** Closes on Esc, a press elsewhere, a scroll of what is behind it, and a resize; the focus goes back to where it was. */
export function Popover({ at, label, width, align = "start", role = "dialog", class: className, onClose, children }: PopoverProps): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const place = (): void => {
    const [node, from] = [box.current!, boxOf(at)];
    if (!from) return;
    const size = node.getBoundingClientRect();
    const below = from.bottom + GAP;
    const top = below + size.height + EDGE <= innerHeight || from.top - GAP - size.height < EDGE ? below : from.top - GAP - size.height;
    node.style.top = px(Math.max(EDGE, Math.min(top, innerHeight - size.height - EDGE)));
    node.style.left = px(Math.max(EDGE, Math.min(align === "start" ? from.left : from.right - size.width, innerWidth - size.width - EDGE)));
  };
  useLayoutEffect(() => {
    const node = box.current!;
    const before = document.activeElement as HTMLElement | null;
    node.showPopover();
    place();
    (node.querySelector<HTMLElement>("[data-first]") ?? focusableIn(node)[0] ?? node).focus({ preventScroll: true });
    // It grows and shrinks with its content, such as a month of six weeks.
    const observer = new ResizeObserver(place);
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (node.contains(document.activeElement) || document.activeElement === document.body) before?.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const isInside = (event: Event): boolean => box.current?.contains(event.target as Node) === true;
    const outside = (event: Event): void => {
      // The press on its own control is the control's: it closes the popover by itself.
      if (!isInside(event) && !("current" in at && at.current?.contains(event.target as Node))) close.current();
    };
    const scrolled = (event: Event): void => { if (!isInside(event)) close.current(); };
    const resized = (): void => close.current();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true);
    addEventListener("resize", resized);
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

export interface MenuItem {
  title: string;
  icon?: SymbolName;
  isChecked?: boolean;
  isDestructive?: boolean;
  onSelect?: () => void;
  /** Opens beside the row, on a click, Enter or the right arrow. */
  items?: readonly MenuItem[];
}

function MenuList({ items, onChoose, onBack }: { items: readonly MenuItem[]; onChoose: (item: MenuItem) => void; /** The left arrow of a submenu. */ onBack?: () => void }): JSX.Element {
  const list = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(() => (onBack ? 0 : items.findIndex(({ isChecked }) => isChecked)));
  const [open, setOpen] = useState<number>();
  const hasChecks = items.some(({ isChecked }) => isChecked !== undefined);
  useLayoutEffect(() => { if (open === undefined) list.current!.focus({ preventScroll: true }); }, [open]);
  useLayoutEffect(() => { list.current!.querySelector(":scope > [data-active]")?.scrollIntoView({ block: "nearest" }); }, [active]);
  const press = (index: number): void => {
    const item = items[index];
    if (item?.items) setOpen(index);
    else if (item) onChoose(item);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Enter" || event.key === " ") press(active);
    else if (event.key === "ArrowRight" && items[active]?.items) setOpen(active);
    else if (event.key === "ArrowLeft" && onBack) onBack();
    else {
      const next = movedRow(items, active, event.key) ?? ([...event.key].length === 1 && !event.ctrlKey && !event.metaKey ? typedRow(items, active, event.key) : undefined);
      if (next === undefined) return;
      setActive(next);
    }
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div ref={list} class="hm-menu" data-first="" tabIndex={-1} onKeyDown={onKeyDown}>
      {items.map((item, index) => (
        <div
          key={index} class={classes("hb-menu-row", item.isDestructive && "hb-menu-destructive")} role={item.isChecked === undefined ? "menuitem" : "menuitemradio"} {...(item.isChecked === undefined ? {} : { "aria-checked": item.isChecked })}
          {...(item.items ? { "aria-haspopup": "menu", "aria-expanded": open === index } : {})} {...(index === active ? { "data-active": "" } : {})}
          onPointerMove={() => {
            if (index !== active) setActive(index);
            if (open !== undefined && open !== index) setOpen(undefined);
          }}
          onClick={() => press(index)}
        >
          {hasChecks && <span class="hb-menu-check">{item.isChecked && <Icon name="checkmark" size={12} />}</span>}
          {item.icon && <Icon name={item.icon} size={12} />}
          <span>{item.title}</span>
          {item.items && <Icon name="chevron.right" size={9} class="hm-menu-more" />}
        </div>
      ))}
      {open !== undefined && <div class="hm-submenu" role="menu" aria-label={items[open]!.title}><MenuList items={items[open]!.items!} onChoose={onChoose} onBack={() => setOpen(undefined)} /></div>}
    </div>
  );
}

/** A menu of actions under a button, or at the pointer for a row's own. */
export function Menu({ items, onClose, ...popover }: Omit<PopoverProps, "children" | "role"> & { items: readonly MenuItem[] }): JSX.Element {
  return <Popover {...popover} role="menu" onClose={onClose}><MenuList items={items} onChoose={(item) => { onClose(); item.onSelect?.(); }} /></Popover>;
}

/** Opens a menu where the pointer is, or under the row for the keyboard's menu key. */
export function useContextMenu(): { at: { x: number; y: number } | undefined; open: (event: MouseEvent) => void; close: () => void } {
  const [at, setAt] = useState<{ x: number; y: number }>();
  return {
    at,
    open: (event) => {
      event.preventDefault();
      const row = (event.currentTarget as HTMLElement).getBoundingClientRect();
      setAt(event.clientX === 0 && event.clientY === 0 ? { x: row.left + EDGE, y: row.bottom } : { x: event.clientX, y: event.clientY });
    },
    close: () => setAt(undefined),
  };
}
