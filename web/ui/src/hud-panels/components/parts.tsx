/** What the panels share: chrome buttons, headers, text that is cut in the middle, menus, dialogs. Swift: PickyReportWindowComponents.swift and others named below. */
import type { ComponentChildren, JSX, RefObject } from "preact";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../copy";
import { COPIED_MS } from "../pending-tokens";

/** What a panel asks its page for. Paths are absolute, in the system's own form. */
export interface PanelActions {
  copyText(text: string): void;
  /** Opens a file in its default app; false when it is gone or nothing could open it. */
  openFile(path: string): Promise<boolean>;
  /** Shows a file in the system's file manager. */
  revealFile(path: string): Promise<boolean>;
  /** An image file as an address an `<img>` takes, or undefined when it is gone. */
  readImage(path: string): Promise<string | undefined>;
  openUrl(url: string): void;
}

export const classes = (...names: (string | false | undefined)[]): string => names.filter(Boolean).join(" ");

export function ToolButton({ symbol, label, help = label, isActive = false, isDisabled = false, onClick, children, ...rest }: {
  symbol: SymbolName; label: string; help?: string; isActive?: boolean; isDisabled?: boolean; onClick: () => void; children?: ComponentChildren;
  "aria-expanded"?: boolean; "aria-haspopup"?: "menu"; "aria-pressed"?: boolean;
}): JSX.Element {
  return (
    <button type="button" class="pn-tool" data-active={isActive || undefined} disabled={isDisabled} title={help} aria-label={label} onClick={onClick} {...rest}>
      <Icon name={symbol} size={16} />
      {children}
    </button>
  );
}

export const ToolDivider = (): JSX.Element => <span class="pn-tool-divider" aria-hidden="true" />;

export interface BackAction { title: string | undefined; perform(): void }

/** Draws nothing while there is nowhere to go back to (`PickyReportSidePanelBackButton`). */
export function BackButton({ back }: { back: BackAction | undefined }): JSX.Element | null {
  if (!back) return null;
  return <ToolButton symbol="chevron.left" label={back.title ? t("hud.report.sidePanel.backTo", back.title) : t("hud.report.sidePanel.back")} help={back.title ? t("hud.report.sidePanel.backToHelp", back.title) : t("hud.report.sidePanel.backHelp")} onClick={back.perform} />;
}

/** The header row of a side panel page: Back, an icon, one line of title, then tools. */
export function PanelHeader({ back, symbol, title, isFailed = false, subtitle, children }: { back: BackAction | undefined; symbol?: SymbolName; title: string; isFailed?: boolean; subtitle?: string | undefined; children: ComponentChildren }): JSX.Element {
  return (
    <header class="pn-header">
      <BackButton back={back} />
      {symbol ? <span class={classes("pn-header-icon", isFailed && "is-failed")}><Icon name={symbol} size={16} /></span> : null}
      <h2 class={classes("pn-header-title", subtitle !== undefined && "is-fixed")} title={title}>{title}</h2>
      {subtitle === undefined ? null : <span class="pn-header-subtitle">{subtitle}</span>}
      <span class="pn-spacer" />
      {children}
    </header>
  );
}

/** Copies and says so for a moment, or until `subject` is another one. */
export function useCopy(copyText: (text: string) => void, subject?: string): [isCopied: boolean, copy: (text: string) => void] {
  const [isCopied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { clearTimeout(timer.current); setCopied(false); }, [subject]);
  return [isCopied, (text) => {
    copyText(text);
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  }];
}

export function CopyButton({ text, copyText }: { text: string | undefined; copyText: (text: string) => void }): JSX.Element {
  const [isCopied, copy] = useCopy(copyText);
  return <ToolButton symbol={isCopied ? "checkmark" : "doc.on.doc"} label={t("hud.toolHistory.detail.copyAll")} isDisabled={text === undefined} onClick={() => copy(text!)} />;
}

let ruler: CanvasRenderingContext2D | undefined;

/** `text` with its middle left out so that it is at most `width` wide. */
function cutInMiddle(text: string, width: number, font: string): string {
  ruler ??= document.createElement("canvas").getContext("2d")!;
  ruler.font = font;
  if (ruler.measureText(text).width <= width) return text;
  const characters = [...text];
  const cut = (kept: number): string => `${characters.slice(0, Math.ceil(kept / 2)).join("")}\u2026${characters.slice(characters.length - Math.floor(kept / 2)).join("")}`;
  let [least, most] = [0, characters.length - 1];
  while (least < most) {
    const middle = Math.ceil((least + most) / 2);
    if (ruler.measureText(cut(middle)).width <= width) least = middle;
    else most = middle - 1;
  }
  return cut(least);
}

/** One line cut in the middle, which CSS cannot do. A screen reader gets all of it. */
export function MiddleText({ text, class: className }: { text: string; class?: string }): JSX.Element {
  const node = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(text);
  useLayoutEffect(() => {
    const element = node.current!;
    const measure = (): void => {
      const width = element.clientWidth;
      const { font } = getComputedStyle(element);
      if (width > 0) setShown(cutInMiddle(text, width + 0.5, font));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);
  // The whole text takes part in the layout, unseen, so the room for it does not depend on what is shown.
  return <span ref={node} class={classes("pn-middle", className)}><span class="pn-middle-whole">{text}</span><span class="pn-middle-shown" aria-hidden="true">{shown}</span></span>;
}

/** One line cut at its start, for folders: the end names them. */
export const HeadText = ({ text, class: className }: { text: string; class?: string }): JSX.Element => <span class={classes("pn-head", className)}><bdi dir="ltr">{text}</bdi></span>;

export const Spinner = ({ size = 14 }: { size?: number }): JSX.Element => <span class="pn-spinner" style={{ width: `${size}px`, height: `${size}px` }} aria-hidden="true" />;

/** A key press that belongs to an input method is not a command (`isComposing`; 229 in older engines). */
export const isTyping = (event: KeyboardEvent): boolean => event.isComposing || event.keyCode === 229;
/** The Mac's Command key is Control on Windows. */
export const hasCommand = (event: KeyboardEvent): boolean => (event.ctrlKey || event.metaKey) && !event.altKey;

/** What a command was pressed with. Where the input source writes another script (Korean), the key's place says which letter it is. */
export function commandKey(event: KeyboardEvent): string {
  const key = event.key.toLowerCase();
  return /^[ -~]$/.test(key) ? key : /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : key;
}

/* Menus ----------------------------------------------------------------------------------------------------------------------- */

export type MenuItem = "divider" | { title: string; isChecked?: boolean; isDisabled?: boolean; perform(): void };

/**
 * A menu under its button, or where the pointer asked for it. Arrows move, Escape closes, and focus goes back to where it was. It is
 * drawn above everything (`popover`), so neither a scrolling list nor a row that is laid out by itself cuts it off.
 */
export function Menu({ items, at, onClose }: { items: readonly MenuItem[]; at?: { x: number; y: number }; onClose: () => void }): JSX.Element {
  const node = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const menu = node.current!;
    const before = document.activeElement as HTMLElement | null;
    const anchor = menu.parentElement!.getBoundingClientRect();
    menu.showPopover();
    const { offsetWidth: width, offsetHeight: height } = menu;
    const [x, y, above] = at ? [at.x, at.y, at.y - height] : [anchor.right - width, anchor.bottom + 2, anchor.top - height - 2];
    menu.style.left = `${Math.max(4, Math.min(x, innerWidth - 4 - width))}px`;
    menu.style.top = `${Math.max(4, y + height > innerHeight - 4 ? above : y)}px`;
    menu.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
    const outside = (event: Event): void => { if (!menu.contains(event.target as Node)) close.current(); };
    addEventListener("pointerdown", outside, true);
    return () => {
      removeEventListener("pointerdown", outside, true);
      if (menu.contains(document.activeElement) || document.activeElement === document.body) before?.focus();
    };
  }, []);
  const move = (event: KeyboardEvent): void => {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      return onClose();
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const buttons = [...node.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + step + buttons.length) % buttons.length]?.focus();
  };
  return (
    <div ref={node} class="pn-menu" role="menu" popover="manual" onKeyDown={move}>
      {items.map((item, index) => (item === "divider" ? <hr key={index} /> : (
        <button key={index} type="button" role={item.isChecked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={item.isChecked} disabled={item.isDisabled} onClick={() => { onClose(); item.perform(); }}>
          {item.isChecked === undefined ? null : <span class="pn-menu-check">{item.isChecked ? <Icon name="checkmark" size={12} /> : null}</span>}
          {item.title}
        </button>
      )))}
    </div>
  );
}

export function MenuButton({ symbol, label, items, isActive = false, children }: { symbol?: SymbolName; label: string; items: readonly MenuItem[]; isActive?: boolean; children?: ComponentChildren }): JSX.Element {
  const [isOpen, setOpen] = useState(false);
  const toggle = (): void => setOpen((known) => !known);
  return (
    <span class="pn-menu-anchor" onPointerDownCapture={(event) => { if (isOpen && !(event.target as Element).closest(".pn-menu")) event.stopPropagation(); }}>
      {symbol
        ? <ToolButton symbol={symbol} label={label} isActive={isActive} aria-haspopup="menu" aria-expanded={isOpen} onClick={toggle} />
        : <button type="button" class="pn-menu-title" title={label} aria-haspopup="menu" aria-expanded={isOpen} onClick={toggle}>{children}<Icon name="chevron.down" size={10} /></button>}
      {isOpen ? <Menu items={items} onClose={() => setOpen(false)} /> : null}
    </span>
  );
}

/* Files ----------------------------------------------------------------------------------------------------------------------- */

/** A text link that opens a file; when that fails its text says so until the call changes (`PickyToolCallOpenFileButton`). */
export function OpenFileLink({ path, label, title, actions }: { path: string | undefined; label: string; title: string; actions: Pick<PanelActions, "openFile"> }): JSX.Element {
  const [hasFailed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [path]);
  const open = async (): Promise<void> => setFailed(path === undefined || !(await actions.openFile(path)));
  return <button type="button" class={classes("pn-link", hasFailed && "is-dim")} title={title} onClick={() => void open()}>{hasFailed ? t("hud.toolHistory.file.unavailable") : label}</button>;
}

/* Dialogs --------------------------------------------------------------------------------------------------------------------- */

export interface DialogButton { title: string; role?: "primary" | "destructive"; isDisabled?: boolean; perform(): void }

/** A question or an error in front of its panel, as the Mac's alerts. Escape is the cancel button. */
export function AlertDialog({ title, message, buttons, onCancel }: { title: string; message: string; buttons: readonly DialogButton[]; onCancel: () => void }): JSX.Element {
  const dialog = useModal(onCancel);
  return (
    <dialog ref={dialog} class="pn-alert" aria-labelledby="pn-alert-title" aria-describedby="pn-alert-text">
      <h2 id="pn-alert-title">{title}</h2>
      <p id="pn-alert-text">{message}</p>
      <div class="pn-alert-buttons">{buttons.map((button) => <button key={button.title} type="button" data-role={button.role} disabled={button.isDisabled} onClick={button.perform}>{button.title}</button>)}</div>
    </dialog>
  );
}

/** Opens a `<dialog>` as a modal, so what is under it takes neither focus nor clicks; the browser returns focus when it closes. */
export function useModal(onCancel: () => void): RefObject<HTMLDialogElement | null> {
  const node = useRef<HTMLDialogElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useLayoutEffect(() => {
    const dialog = node.current!;
    const before = document.activeElement as HTMLElement | null;
    const onNativeCancel = (event: Event): void => { event.preventDefault(); cancel.current(); };
    dialog.addEventListener("cancel", onNativeCancel);
    dialog.showModal();
    return () => {
      dialog.removeEventListener("cancel", onNativeCancel);
      dialog.close();
      if (before?.isConnected) before.focus();
    };
  }, []);
  return node;
}

/** A pressed button may be gone from the next drawing ("Retry"); the keyboard then stays with `home` instead of falling to the page. */
export const keepKeyboard = (home: () => HTMLElement | null | undefined) => ({
  onClickCapture: (): void => void requestAnimationFrame(() => { if (document.activeElement === document.body) home()?.focus({ preventScroll: true }); }),
});

/** For a panel that has a window of its own: a key press belongs to it even while no control has the keyboard. */
export function useWindowKeyboard(root: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => { if (document.activeElement === document.body) root.current?.focus({ preventScroll: true }); });
}

/** Draws again when an object of the model says it changed. */
export function useChanges(subscribe: (listener: () => void) => () => void, keys: readonly unknown[]): void {
  const [, draw] = useState(0);
  const redraw = useCallback(() => draw((count) => count + 1), []);
  useLayoutEffect(() => {
    // Something may have changed between the drawing and this effect.
    redraw();
    return subscribe(redraw);
  }, keys);
}
