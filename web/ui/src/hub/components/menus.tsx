/**
 * The Hub's menus: a picker that shows its value (`PickyHubMenuPicker`), and a button that opens actions (`PickyHubEllipsisMenu`).
 * The list is a popover in the browser's top layer, so no scroll area or dialog cuts it.
 */
import type { JSX, RefObject } from "preact";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { movedRow, typedRow } from "../model/list-keys";
import { HubGlyphButton } from "./buttons";
import { classes, px } from "./environment";

/** A second letter within this time adds to the first. */
const TYPING_MS = 700;
const EDGE = 8;

/** Places the list under its button, or above when there is more room, and closes it on a click elsewhere, a scroll or a resize. */
function usePopover(isOpen: boolean, button: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>, align: "start" | "end", close: () => void): void {
  useLayoutEffect(() => {
    const [anchor, popover] = [button.current, list.current];
    if (!isOpen || !anchor || !popover) return;
    popover.showPopover();
    const box = anchor.getBoundingClientRect();
    popover.style.minWidth = align === "start" ? `${box.width}px` : "";
    const [below, above] = [innerHeight - box.bottom - 4 - EDGE, box.top - 4 - EDGE];
    const wanted = popover.scrollHeight + 2;
    const isAbove = wanted > below && above > below;
    popover.style.maxHeight = `${Math.min(wanted, isAbove ? above : below)}px`;
    const { width, height } = popover.getBoundingClientRect();
    popover.style.top = `${isAbove ? box.top - 4 - height : box.bottom + 4}px`;
    popover.style.left = `${Math.max(EDGE, Math.min(align === "start" ? box.left : box.right - width, innerWidth - width - EDGE))}px`;
    popover.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" });
  }, [isOpen]);
  useEffect(() => {
    if (!isOpen) return;
    const outside = (event: Event): void => {
      const target = event.target as Node;
      if (!list.current?.contains(target) && !button.current?.contains(target)) close();
    };
    const scrolled = (event: Event): void => { if (!list.current?.contains(event.target as Node)) close(); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true);
    addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      removeEventListener("resize", close);
    };
  }, [isOpen]);
}

interface MenuRow {
  title: string;
  disabled?: boolean;
}

/** Keys of an open list; the focus stays on the button. True when the key was the list's. */
function useMenuKeys(rows: readonly MenuRow[], active: number, setActive: (index: number) => void, choose: (index: number) => void, close: () => void): (event: KeyboardEvent) => boolean {
  const typed = useRef({ text: "", at: 0 });
  return (event) => {
    if (event.isComposing) return false;
    if (event.key === "Escape") close();
    else if (event.key === "Tab") {
      close();
      return false;
    } else if (event.key === "Enter" || (event.key === " " && Date.now() - typed.current.at > TYPING_MS)) {
      if (active >= 0) choose(active);
    } else if ([...event.key].length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now();
      typed.current = { text: now - typed.current.at > TYPING_MS || typed.current.text === event.key ? event.key : typed.current.text + event.key, at: now };
      const found = typedRow(rows, active, typed.current.text);
      if (found !== undefined) setActive(found);
    } else {
      const moved = movedRow(rows, active, event.key);
      if (moved === undefined) return false;
      setActive(moved);
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
}

export interface MenuOption<Value> {
  value: Value;
  title: string;
}

export interface HubMenuPickerProps<Value> {
  /** Read out with the value. */
  label: string;
  options: readonly MenuOption<Value>[];
  value: Value;
  /** The drawn width; without one the picker fills its place. */
  width?: number;
  /** As wide as the chosen value (`fixedSize` on the Mac). */
  isFitted?: boolean;
  isEnabled?: boolean;
  onChange: (value: Value) => void;
}

export function HubMenuPicker<Value extends string | number | undefined>({ label, options, value, width, isFitted = false, isEnabled = true, onChange }: HubMenuPickerProps<Value>): JSX.Element {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const selected = options.findIndex((option) => option.value === value);
  const [active, setActive] = useState<number>();
  const isOpen = active !== undefined;
  const close = (): void => setActive(undefined);
  const choose = (index: number): void => {
    close();
    const option = options[index];
    if (option && option.value !== value) onChange(option.value);
  };
  const onKey = useMenuKeys(options, active ?? -1, setActive, choose, close);
  usePopover(isOpen, button, list, "start", close);
  useEffect(() => { list.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" }); }, [active]);
  const usable = isEnabled && options.length > 0;
  const title = options[selected]?.title ?? "";
  return (
    <span class={classes("hb-picker", isFitted && "hb-picker-fitted")} style={width ? { width: px(width) } : undefined}>
      <button
        ref={button} type="button" class="hb-picker-button hb-focus" role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={isOpen} aria-controls={`${id}-list`} disabled={!usable}
        {...(isOpen && active >= 0 ? { "aria-activedescendant": `${id}-${active}` } : {})}
        onMouseEnter={(event) => { const text = event.currentTarget.firstElementChild!; event.currentTarget.title = text.scrollWidth > text.clientWidth ? title : ""; }}
        onClick={() => setActive(isOpen ? undefined : selected)} onBlur={close}
        onKeyDown={(event) => {
          if (isOpen) onKey(event);
          else if (["ArrowDown", "ArrowUp"].includes(event.key)) {
            event.preventDefault();
            setActive(selected);
          }
        }}
      >
        <span class="hb-picker-title">{title}</span>
        <svg class="hb-picker-mark" viewBox="0 0 8 4" aria-hidden="true"><path d="M.5.5 4 3.5 7.5.5" /></svg>
      </button>
      {isOpen && (
        <div ref={list} popover="manual" class="hb-menu" role="listbox" id={`${id}-list`} aria-label={label} onPointerDown={(event) => event.preventDefault()}>
          {options.map((option, index) => (
            <div key={index} id={`${id}-${index}`} class="hb-menu-row" role="option" aria-selected={index === selected} {...(index === active ? { "data-active": "" } : {})} onPointerMove={() => index !== active && setActive(index)} onClick={() => choose(index)}>
              <span class="hb-menu-check">{index === selected && <Icon name="checkmark" size={12} />}</span>
              <span>{option.title}</span>
            </div>
          ))}
        </div>
      )}
    </span>
  );
}

export type MenuAction = { title: string; isDestructive?: boolean; disabled?: boolean; onSelect: () => void } | "divider";

/** The `...` of a row and the actions it opens. */
export function HubEllipsisMenu({ label, actions }: { label: string; actions: readonly MenuAction[] }): JSX.Element {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows: MenuRow[] = actions.map((action) => (action === "divider" ? { title: "", disabled: true } : action));
  const [active, setActive] = useState<number>();
  const isOpen = active !== undefined;
  const close = (): void => setActive(undefined);
  const choose = (index: number): void => {
    const action = actions[index];
    if (!action || action === "divider" || action.disabled) return;
    close();
    action.onSelect();
  };
  const onKey = useMenuKeys(rows, active ?? -1, setActive, choose, close);
  usePopover(isOpen, button, list, "end", close);
  return (
    <span class="hb-ellipsis" onKeyDown={(event) => {
      if (isOpen) onKey(event);
      else if (event.key === "ArrowDown") {
        event.preventDefault();
        setActive(movedRow(rows, -1, "Home"));
      }
    }} onFocusOut={close}>
      <HubGlyphButton icon="ellipsis" size={16} label={label} buttonRef={button} onPress={() => setActive(isOpen ? undefined : -1)} />
      {isOpen && (
        <div ref={list} popover="manual" class="hb-menu" role="menu" id={`${id}-menu`} aria-label={label} onPointerDown={(event) => event.preventDefault()}>
          {actions.map((action, index) => (action === "divider" ? <div key={index} class="hb-menu-divider" role="separator" /> : (
            <div key={index} class={classes("hb-menu-row", action.isDestructive && "hb-menu-destructive")} role="menuitem" aria-disabled={action.disabled || undefined} {...(index === active ? { "data-active": "" } : {})} onPointerMove={() => index !== active && !action.disabled && setActive(index)} onClick={() => choose(index)}>{action.title}</div>
          )))}
        </div>
      )}
    </span>
  );
}
