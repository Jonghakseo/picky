/** A menu at the pointer, for a right click and for the keyboard's menu key (SwiftUI's `contextMenu`). It looks as the Hub's other menus do. */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { classes } from "../components/environment";
import type { MenuAction } from "../components/menus";
import { movedRow, typedRow } from "../model/list-keys";

const EDGE = 8;

/** `heading`: a line that names the rows under it, in the place of a submenu. */
export type ContextAction = MenuAction | { heading: string };
export interface MenuPlace {
  x: number;
  y: number;
}

export function ContextMenu({ place, label, actions, onClose }: { place: MenuPlace; label: string; actions: readonly ContextAction[]; onClose: () => void }): JSX.Element {
  const list = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(-1);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const node = list.current!;
    const before = document.activeElement;
    node.showPopover();
    const { width, height } = node.getBoundingClientRect();
    node.style.left = `${Math.max(EDGE, Math.min(place.x, innerWidth - width - EDGE))}px`;
    node.style.top = `${place.y + height + EDGE <= innerHeight ? place.y : Math.max(EDGE, place.y - height)}px`;
    node.focus({ preventScroll: true });
    return () => { if (before instanceof HTMLElement && (document.activeElement === document.body || node.contains(document.activeElement))) before.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    const outside = (event: Event): void => { if (!list.current?.contains(event.target as Node)) close.current(); };
    const leave = (): void => close.current();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", outside, true);
    addEventListener("blur", leave);
    addEventListener("resize", leave);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", outside, true);
      removeEventListener("blur", leave);
      removeEventListener("resize", leave);
    };
  }, []);
  const rows = actions.map((action) => (action === "divider" || "heading" in action ? { title: "", disabled: true } : action));
  const choose = (index: number): void => {
    const action = actions[index];
    if (!action || action === "divider" || "heading" in action || action.disabled) return;
    onClose();
    action.onSelect();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") onClose();
    else if (event.key === "Enter" || event.key === " ") choose(active);
    else {
      const next = movedRow(rows, active, event.key) ?? ([...event.key].length === 1 ? typedRow(rows, active, event.key) : undefined);
      if (next === undefined) return;
      setActive(next);
    }
    event.preventDefault();
  };
  return (
    <div ref={list} popover="manual" class="hb-menu" role="menu" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown} onContextMenu={(event) => event.preventDefault()}>
      {actions.map((action, index) => {
        if (action === "divider") return <div key={index} class="hb-menu-divider" role="separator" />;
        if ("heading" in action) return <div key={index} class="hin-menu-heading" role="presentation">{action.heading}</div>;
        return <div key={index} class={classes("hb-menu-row", action.isDestructive && "hb-menu-destructive")} role="menuitem" aria-disabled={action.disabled || undefined} {...(index === active ? { "data-active": "" } : {})} onPointerMove={() => index !== active && !action.disabled && setActive(index)} onClick={() => choose(index)}>{action.title}</div>;
      })}
    </div>
  );
}

/** Where a `contextmenu` event wants its menu. The menu key gives the element, whose middle it then takes. */
export function menuPlace(event: MouseEvent): MenuPlace {
  event.preventDefault();
  if (event.clientX !== 0 || event.clientY !== 0) return { x: event.clientX, y: event.clientY };
  const { x, y, height } = (event.currentTarget as Element).getBoundingClientRect();
  return { x: x + EDGE, y: y + height / 2 };
}
