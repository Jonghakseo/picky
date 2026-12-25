/**
 * What a right click on a text to read offers: the words of a system's text menu, and a reply where the text allows one
 * (`PickyReadingTextView.menu`). A shell shows no menu of its own.
 */
import type { JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { t } from "../i18n";

export type TextMenuItem = "divider" | { title: string; onSelect: () => void };

export interface TextMenuProps {
  at: { x: number; y: number };
  label: string;
  items: readonly TextMenuItem[];
  onClose: () => void;
}

/** The part of the page's selection that is inside `node`. */
function selectionIn(node: Element): Range | undefined {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return undefined;
  const [range, all] = [selection.getRangeAt(0), document.createRange()];
  all.selectNodeContents(node);
  if (!range.intersectsNode(node)) return undefined;
  if (range.compareBoundaryPoints(Range.START_TO_START, all) > 0) all.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, all) < 0) all.setEnd(range.endContainer, range.endOffset);
  return all;
}

function select(range: Range): string {
  const selection = getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return selection.toString();
}

/** `words` finds the text in what was clicked on, where more than the text has the menu. */
export function useTextMenu(onReply: ((selection?: string) => void) | undefined, words?: string): { open: (event: MouseEvent) => void; menu: TextMenuProps | undefined } {
  const [menu, setMenu] = useState<Pick<TextMenuProps, "at" | "items">>();
  const reply = useRef(onReply);
  reply.current = onReply;
  const open = (event: MouseEvent): void => {
    const row = event.currentTarget as HTMLElement;
    const text = (words === undefined ? undefined : row.querySelector<HTMLElement>(words)) ?? row;
    event.preventDefault();
    // What is around the text may have a menu too.
    event.stopPropagation();
    const range = selectionIn(text);
    // As the page shows it, with a line for each block; `Range.toString` runs them together.
    const chosen = range ? select(range).trim() : "";
    const all = document.createRange();
    all.selectNodeContents(text);
    const { x, y, height } = text.getBoundingClientRect();
    setMenu({
      // The keyboard's menu key gives no point.
      at: event.clientX !== 0 || event.clientY !== 0 ? { x: event.clientX, y: event.clientY } : { x: x + 8, y: Math.max(y, 0) + Math.min(height / 2, 40) },
      items: [
        // The browser's own copy, so that bold text and tables go along as they do for the keyboard's.
        ...(range && chosen !== "" ? [{ title: t("hud.report.copy"), onSelect: () => { select(range); document.execCommand("copy"); } }] : []),
        { title: t("menu.selectAll"), onSelect: () => void select(all) },
        ...(onReply ? ["divider" as const, { title: t("hud.message.reply"), onSelect: () => reply.current?.() }] : []),
        ...(onReply && chosen !== "" ? [{ title: t("hud.message.replyToSelection"), onSelect: () => reply.current?.(chosen) }] : []),
      ],
    });
  };
  return { open, menu: menu && { ...menu, label: t("hud.message.reply"), onClose: () => setMenu(undefined) } };
}

/** The menu where a window has no component for one. Arrows move, Return chooses, Esc and a press elsewhere close. */
export function ReadingMenu({ at, label, items, onClose }: TextMenuProps): JSX.Element {
  const node = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const menu = node.current!;
    const before = document.activeElement as HTMLElement | null;
    menu.showPopover();
    menu.style.left = `${Math.max(8, Math.min(at.x, innerWidth - 8 - menu.offsetWidth))}px`;
    menu.style.top = `${Math.max(8, Math.min(at.y, innerHeight - 8 - menu.offsetHeight))}px`;
    menu.focus();
    const leave = (event: Event): void => { if (!(event.target instanceof Node) || !menu.contains(event.target)) close.current(); };
    addEventListener("pointerdown", leave, true);
    addEventListener("blur", leave);
    return () => {
      removeEventListener("pointerdown", leave, true);
      removeEventListener("blur", leave);
      if (menu.contains(document.activeElement) || document.activeElement === document.body) before?.focus({ preventScroll: true });
    };
  }, [at]);
  const onKeyDown = (event: KeyboardEvent): void => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (event.key === "Escape" || event.key === "Tab") onClose();
    else if (step !== undefined) {
      const rows = [...node.current!.querySelectorAll("button")];
      const held = rows.indexOf(document.activeElement as HTMLButtonElement);
      rows[held < 0 ? (step > 0 ? 0 : rows.length - 1) : (held + step + rows.length) % rows.length]!.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div ref={node} class="rd-menu" data-chrome={8} role="menu" popover="manual" tabIndex={-1} aria-label={label} onKeyDown={onKeyDown} onContextMenu={(event) => event.preventDefault()}>
      {items.map((item, index) => (item === "divider" ? <hr key={index} /> : <button key={index} type="button" role="menuitem" tabIndex={-1} onPointerMove={(event) => event.currentTarget.focus()} onClick={() => { onClose(); item.onSelect(); }}>{item.title}</button>))}
    </div>
  );
}
