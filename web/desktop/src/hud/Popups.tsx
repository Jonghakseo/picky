/**
 * Menus, popovers and dialogs of the HUD page: DOM layers that stay inside the work area and close on a press outside, Esc, or a
 * choice (client-architecture: "Popovers, menus, tooltips"). The dock stays open while one is up.
 */
import { render, type ComponentChildren, type JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { focusableIn } from "@ui/use-dialog";
import { t } from "@ui/i18n";
import { ChevronRightIcon } from "@ui/icons";
import { Checkmark } from "@ui/room/icons";
import { useHover } from "../page/hover";
import type { Anchor } from "../dock/model";
import type { DockSide } from "../tokens";

interface LayerProps {
  /** A point for a menu, a box for a popover. */
  at: Anchor;
  /** Which side of the box it opens on: away from the dock's edge. Missing: like a menu, down and right of the point. */
  side?: DockSide;
  role: "menu" | "dialog";
  label: string;
  class?: string;
  width?: number;
  onClose: () => void;
  /** Esc inside: true when it went back a step instead of closing. */
  onEscape?: () => boolean;
  children: ComponentChildren;
}

const GAP = 8;

/** The layers that are up, the newest last: a menu opened from a popover closes alone. */
const open: Array<HTMLElement> = [];

/**
 * Draws at the end of the page, whatever opened it: inside a card it would lie under what is beside the card, and inside an element
 * with a filter it would take its place from that element.
 */
function OnTop({ children }: { children: ComponentChildren }): null {
  const host = useRef<HTMLElement | undefined>(undefined);
  useLayoutEffect(() => {
    if (!host.current) {
      host.current = document.createElement("div");
      (document.querySelector(".hud") ?? document.body).append(host.current);
    }
    render(<>{children}</>, host.current);
  });
  useLayoutEffect(() => () => {
    if (!host.current) return;
    render(null, host.current);
    host.current.remove();
  }, []);
  return null;
}

export function Layer({ at, side, role, label, class: className, width, onClose, onEscape, children }: LayerProps): JSX.Element {
  const node = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | undefined>(undefined);
  const close = useRef(onClose);
  close.current = onClose;
  const escape = useRef(onEscape);
  escape.current = onEscape;

  useLayoutEffect(() => {
    const element = node.current;
    if (!element) return;
    const put = (): void => {
      const { offsetWidth: w, offsetHeight: h } = element;
      const { innerWidth, innerHeight } = window;
      const wanted = side === "right" ? { left: at.left - GAP - w, top: at.top }
        : side === "left" ? { left: at.right + GAP, top: at.top }
          : side === "bottom" ? { left: (at.left + at.right - w) / 2, top: at.top - GAP - h }
            : side === "top" ? { left: (at.left + at.right - w) / 2, top: at.bottom + GAP }
              : { left: at.right + w > innerWidth - GAP ? at.left - w : at.right, top: at.top };
      const next = { left: Math.max(GAP, Math.min(wanted.left, innerWidth - w - GAP)), top: Math.max(GAP, Math.min(wanted.top, innerHeight - h - GAP)) };
      setPlace((held) => (held?.left === next.left && held.top === next.top ? held : next));
    };
    put();
    const observer = new ResizeObserver(put);
    observer.observe(element);
    return () => observer.disconnect();
  }, [at.left, at.top, side]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const own = node.current!;
    open.push(own);
    const pressed = (event: PointerEvent): void => {
      const target = event.target as Element;
      // The button that opened it closes it itself.
      if (!target.closest('.hud-dialog, [aria-haspopup][aria-expanded="true"]') && !open.slice(open.indexOf(own)).some((layer) => layer.contains(target))) close.current();
    };
    const key = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || open.at(-1) !== own) return;
      event.preventDefault();
      event.stopPropagation();
      if (escape.current?.() !== true) close.current();
    };
    document.addEventListener("pointerdown", pressed, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", onBlur);
    function onBlur(): void { close.current(); }
    return () => {
      open.splice(open.indexOf(own), 1);
      document.removeEventListener("pointerdown", pressed, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", onBlur);
      if (opener?.isConnected && (document.activeElement === document.body || own.contains(document.activeElement))) opener.focus({ preventScroll: true });
    };
  }, []);
  // Once it is in place: what is not visible yet cannot take the keyboard.
  const placed = place !== undefined;
  useLayoutEffect(() => {
    const element = node.current;
    if (placed && element && !element.contains(document.activeElement)) (element.querySelector<HTMLElement>("[data-autofocus]") ?? focusableIn(element)[0])?.focus();
  }, [placed]);

  return (
    <OnTop><div
      ref={node} class={`hud-layer${className ? ` ${className}` : ""}`} data-chrome={8} role={role} aria-label={label}
      style={{ left: `${place?.left ?? 0}px`, top: `${place?.top ?? 0}px`, visibility: place ? undefined : "hidden", ...(width ? { width: `${width}px` } : {}) }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </div></OnTop>
  );
}

export type MenuItem =
  | "separator"
  | { label: string; onSelect: () => void; checked?: boolean; disabled?: boolean; danger?: boolean; swatch?: string; /** The list opens with this one in the middle. */ isNear?: boolean }
  | { label: string; submenu: MenuItem[] };

export function Menu({ items, at, side, label, onClose }: { items: MenuItem[]; at: Anchor; side?: DockSide; label: string; onClose: () => void }): JSX.Element {
  return (
    <Layer at={at} {...(side ? { side } : {})} role="menu" label={label} class="hud-menu" onClose={onClose}>
      <MenuItems items={items} onClose={onClose} />
    </Layer>
  );
}

function MenuItems({ items, onClose }: { items: MenuItem[]; onClose: () => void }): JSX.Element {
  const list = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent): void => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const buttons = [...(list.current?.querySelectorAll<HTMLElement>(":scope > button:not(:disabled), :scope > .hud-submenu > button") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    buttons[(at + step + buttons.length) % buttons.length]?.focus();
  };
  useLayoutEffect(() => list.current?.querySelector("[data-autofocus]")?.scrollIntoView({ block: "center" }), []);
  const checks = items.some((item) => item !== "separator" && "checked" in item);
  return (
    <div ref={list} class={`hud-menu-items${checks ? " has-checks" : ""}`} onKeyDown={move}>
      {items.map((item, index) => {
        if (item === "separator") return <span key={index} class="hud-menu-separator" role="separator" />;
        if ("submenu" in item) return <Submenu key={item.label} label={item.label} items={item.submenu} indented={checks} onClose={onClose} />;
        return (
          <button
            key={item.label} type="button" role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={item.checked}
            class={`hud-menu-item${item.danger ? " is-danger" : ""}`} disabled={item.disabled === true} data-autofocus={item.isNear || undefined}
            onClick={() => { onClose(); item.onSelect(); }}
          >
            {checks ? <span class="hud-menu-check">{item.checked ? <Checkmark size={11} /> : null}</span> : null}
            {item.swatch ? <span class="hud-menu-swatch" style={{ background: item.swatch }} /> : null}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function Submenu({ label, items, indented, onClose }: { label: string; items: MenuItem[]; indented: boolean; onClose: () => void }): JSX.Element {
  const node = useRef<HTMLDivElement>(null);
  const hovered = useHover(node);
  const [opened, setOpened] = useState(false);
  const [flips, setFlips] = useState(false);
  const open = hovered || opened;
  useLayoutEffect(() => {
    const box = node.current?.getBoundingClientRect();
    if (open && box) setFlips(box.right + 180 > window.innerWidth);
  }, [open]);
  return (
    <div ref={node} class={`hud-submenu${flips ? " is-flipped" : ""}`} onKeyDown={(event) => {
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") { event.stopPropagation(); setOpened(event.key === "ArrowRight"); }
    }}>
      <button type="button" role="menuitem" class="hud-menu-item" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpened(!opened)}>
        {indented ? <span class="hud-menu-check" /> : null}<span>{label}</span><ChevronRightIcon size={10} />
      </button>
      {open ? <div class="hud-layer hud-menu" role="menu" aria-label={label}><MenuItems items={items} onClose={onClose} /></div> : null}
    </div>
  );
}

export interface DialogButton {
  label: string;
  kind?: "primary" | "danger";
  /** Has the keyboard first, in place of the button that acts. */
  isInitial?: true;
  onSelect: () => void;
}

/** A question in the middle of the page. It does not dim the page: around it is the desktop. */
export function Dialog({ title, message, buttons, onClose, children }: { title: string; message?: string; buttons: DialogButton[]; onClose: () => void; children?: ComponentChildren }): JSX.Element {
  const node = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    (node.current?.querySelector<HTMLElement>("[data-autofocus]") ?? node.current?.querySelector<HTMLElement>(".is-primary, .is-danger"))?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  return (
    <div class="hud-dialog-place">
      <div
        ref={node} class="hud-dialog" data-chrome={12} role="alertdialog" aria-modal="true" aria-label={title}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape" && !event.isComposing) onClose();
          if (event.key !== "Tab" || !node.current) return;
          const stops = focusableIn(node.current);
          const at = stops.indexOf(document.activeElement as HTMLElement);
          event.preventDefault();
          stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
        }}
      >
        <h2>{title}</h2>
        {message ? <p>{message}</p> : null}
        {children}
        <div class="hud-dialog-buttons">
          {buttons.map((button) => <button key={button.label} type="button" class={button.kind ? `is-${button.kind}` : ""} {...(button.isInitial ? { "data-autofocus": "" } : {})} onClick={button.onSelect}>{button.label}</button>)}
        </div>
      </div>
    </div>
  );
}

export function RenameDialog({ name, onSave, onClose }: { name: string; onSave: (name: string) => void; onClose: () => void }): JSX.Element {
  const [value, setValue] = useState(name);
  const save = (): void => { onClose(); onSave(value.trim()); };
  return (
    <Dialog title={t("group.rename.dialog.title")} message={t("group.rename.dialog.message")} onClose={onClose} buttons={[{ label: t("common.cancel"), onSelect: onClose }, { label: t("group.rename.dialog.confirm"), kind: "primary", onSelect: save }]}>
      <input
        class="hud-field" data-autofocus value={value} placeholder={t("group.rename.dialog.placeholder")} aria-label={t("group.rename.dialog.title")}
        onFocus={(event) => event.currentTarget.select()} onInput={(event) => setValue(event.currentTarget.value)}
        // While a syllable is composed, Enter commits it and nothing else.
        onKeyDown={(event) => { if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) save(); }}
      />
    </Dialog>
  );
}
