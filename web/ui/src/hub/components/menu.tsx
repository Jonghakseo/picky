/** A menu of actions as wide as its words, under a button or at the pointer (SwiftUI's `Menu` and `contextMenu`). `HubMenuPicker` shows a value instead. */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../icon/Icon";
import { movedRow, typedRow } from "../model/list-keys";
import { classes } from "./environment";
import { HubPopover, type HubPopoverProps, type PopoverPoint } from "./popover";

export interface HubMenuAction {
  title: string;
  icon?: SymbolName;
  /** A row of a choice. One row with it gives every row room for the mark. */
  isChecked?: boolean;
  isDestructive?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
  /** Opens beside the row, under the pointer or on Return or the right arrow. */
  items?: readonly HubMenuItem[];
}
/** `heading` names the rows under it. */
export type HubMenuItem = HubMenuAction | "divider" | { heading: string };

const isAction = (item: HubMenuItem | undefined): item is HubMenuAction => typeof item === "object" && !("heading" in item);

interface RowsProps {
  items: readonly HubMenuItem[];
  onChoose: (item: HubMenuAction) => void;
  /** Closes the whole menu. */
  onClose: () => void;
  /** Only a submenu has it: the left arrow. */
  onBack?: () => void;
}

function MenuRows({ items, onChoose, onClose, onBack }: RowsProps): JSX.Element {
  const list = useRef<HTMLDivElement>(null);
  const openRow = useRef<HTMLDivElement>(null);
  const rows = items.map((item) => (isAction(item) ? item : { title: "", disabled: true }));
  const [active, setActive] = useState(() => (onBack ? (movedRow(rows, -1, "Home") ?? -1) : rows.findIndex((row) => "isChecked" in row && row.isChecked)));
  const [open, setOpen] = useState<number>();
  const hasChecks = items.some((item) => isAction(item) && item.isChecked !== undefined);
  useLayoutEffect(() => { list.current!.querySelector(":scope > [data-active]")?.scrollIntoView({ block: "nearest" }); }, [active]);
  const press = (index: number): void => {
    const item = items[index];
    if (!isAction(item) || item.disabled) return;
    if (item.items) setOpen(index);
    else onChoose(item);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    // The popover's own key.
    if (event.key === "Escape") return;
    event.stopPropagation();
    if (event.key === "Tab") onClose();
    else if (event.key === "Enter" || event.key === " ") press(active);
    else if (event.key === "ArrowRight") { if (rows[active] && "items" in rows[active]) press(active); }
    else if (event.key === "ArrowLeft") onBack?.();
    else {
      const next = movedRow(rows, active, event.key) ?? ([...event.key].length === 1 && !event.ctrlKey && !event.metaKey ? typedRow(rows, active, event.key) : undefined);
      if (next === undefined) return;
      setActive(next);
    }
    event.preventDefault();
  };
  const submenu = open === undefined ? undefined : items[open];
  return (
    <div ref={list} class="hb-menu-rows" data-first="" tabIndex={-1} onKeyDown={onKeyDown} onContextMenu={(event) => event.preventDefault()}>
      {items.map((item, index) => {
        if (item === "divider") return <div key={index} class="hb-menu-divider" role="separator" />;
        if (!isAction(item)) return <div key={index} class="hb-menu-heading" role="presentation">{item.heading}</div>;
        return (
          <div
            key={index} ref={index === open ? openRow : undefined} class={classes("hb-menu-row", item.isDestructive && "hb-menu-destructive")} role={item.isChecked === undefined ? "menuitem" : "menuitemradio"} aria-disabled={item.disabled || undefined}
            {...(item.isChecked === undefined ? {} : { "aria-checked": item.isChecked })} {...(item.items ? { "aria-haspopup": "menu" as const, "aria-expanded": open === index } : {})} {...(index === active ? { "data-active": "" } : {})}
            onPointerMove={() => {
              if (item.disabled) return;
              if (index !== active) setActive(index);
              const wanted = item.items ? index : undefined;
              if (wanted !== open) setOpen(wanted);
            }}
            onClick={() => press(index)}
          >
            {hasChecks && <span class="hb-menu-check">{item.isChecked && <Icon name="checkmark" size={12} />}</span>}
            {item.icon && <Icon name={item.icon} size={12} />}
            <span>{item.title}</span>
            {item.items && <Icon name="chevron.right" size={9} class="hb-menu-more" />}
          </div>
        );
      })}
      {isAction(submenu) && submenu.items && (
        <HubPopover key={open} anchor={openRow} edge="submenu" role="menu" label={submenu.title} onClose={() => setOpen(undefined)}><MenuRows items={submenu.items} onChoose={onChoose} onClose={onClose} onBack={() => setOpen(undefined)} /></HubPopover>
      )}
    </div>
  );
}

/** It has the keyboard while it is open, and gives it back. */
export function HubMenu({ items, onClose, ...popover }: Pick<HubPopoverProps, "anchor" | "align" | "label" | "class" | "onClose"> & { items: readonly HubMenuItem[] }): JSX.Element {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const leave = (): void => close.current();
    addEventListener("blur", leave);
    return () => removeEventListener("blur", leave);
  }, []);
  return <HubPopover {...popover} edge="below" role="menu" onClose={onClose}><MenuRows items={items} onClose={onClose} onChoose={(item) => { onClose(); item.onSelect?.(); }} /></HubPopover>;
}

/** Where a `contextmenu` event wants its menu. The keyboard's menu key gives no point, only the element: the menu then opens over its start. */
export function menuPoint(event: MouseEvent): PopoverPoint {
  event.preventDefault();
  if (event.clientX !== 0 || event.clientY !== 0) return { x: event.clientX, y: event.clientY };
  const { x, y, height } = (event.currentTarget as Element).getBoundingClientRect();
  return { x: x + 8, y: y + height / 2 };
}

export function useContextMenu(): { at: PopoverPoint | undefined; open: (event: MouseEvent) => void; close: () => void } {
  const [at, setAt] = useState<PopoverPoint>();
  return { at, open: (event) => setAt(menuPoint(event)), close: () => setAt(undefined) };
}
