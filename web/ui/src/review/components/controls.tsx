/** Small controls the window's bars share. Ports from PickyReviewWindowView.swift and PickyReviewSidebar.swift. */
import type { ComponentChildren, JSX, Ref } from "preact";
import { useEffect, useRef } from "preact/hooks";
import type { SymbolName } from "../../icon/Icon";
import { t } from "../copy";
import { ReviewIcon } from "./ReviewIcon";

export interface Segment<Id extends string> {
  readonly id: Id;
  readonly title: string;
  /** Drawn instead of the title, which stays its name and tooltip. */
  readonly symbol?: SymbolName;
}

/** `PickyReviewSegmentedControl`. `value`: what a screen reader hears after the name of a control with one segment. */
export function SegmentedControl<Id extends string>({ segments, selected, label, value, onSelect }: { segments: readonly Segment<Id>[]; selected: Id | undefined; label: string; value?: string; onSelect: (id: Id) => void }): JSX.Element {
  return (
    <div class="rv-segments" role="group" aria-label={label}>
      {segments.map(({ id, title, symbol }) => (
        <button key={id} type="button" class="rv-segment" aria-pressed={id === selected} title={title} aria-label={title} aria-description={value} onClick={() => onSelect(id)}>
          {symbol ? <ReviewIcon name={symbol} size={16} /> : title}
        </button>
      ))}
    </div>
  );
}

/** `help` is the tooltip where it says more than the name; `value` is what a screen reader hears after the name. */
export function IconButton({ symbol, label, help = label, value, size = 16, disabled, class: name = "", onClick, children }: { symbol: SymbolName; label: string; help?: string; value?: string; size?: number; disabled?: boolean; class?: string; onClick: () => void; children?: ComponentChildren }): JSX.Element {
  return <button type="button" class={`rv-icon-button ${name}`} title={help} aria-label={label} aria-description={value} disabled={disabled} onClick={onClick}><ReviewIcon name={symbol} size={size} />{children}</button>;
}

/** `PickyReviewTextButtonStyle`: Action Blue for the next step, secondary for quiet actions. */
export function TextButton({ quiet, title, label, onClick, children }: { quiet?: boolean; title?: string; label?: string; onClick: () => void; children: ComponentChildren }): JSX.Element {
  return <button type="button" class="rv-text-button" data-quiet={quiet ? "" : undefined} title={title} aria-label={label} onClick={onClick}>{children}</button>;
}

/** `PickyReviewFilterField`. */
export function FilterField({ value, placeholder, onInput, onKeyDown, inputRef }: { value: string; placeholder: string; onInput: (value: string) => void; onKeyDown?: (event: KeyboardEvent) => void; inputRef?: Ref<HTMLInputElement> }): JSX.Element {
  return (
    <label class="rv-field">
      <ReviewIcon name="magnifyingglass" size={14} />
      <input ref={inputRef} type="text" value={value} placeholder={placeholder} aria-label={placeholder} spellcheck={false} onInput={(event) => onInput(event.currentTarget.value)} onKeyDown={onKeyDown} />
    </label>
  );
}

export const Loading = (): JSX.Element => <div class="rv-state rv-loading"><span class="rv-spinner" />{t("hud.review.loading")}</div>;

/** `PickyReviewEmptyState`. The detail is selectable, so a reason can be copied. */
export function EmptyState({ symbol, title, detail, action }: { symbol: SymbolName; title: string; detail?: string; action?: { title: string; run: () => void } }): JSX.Element {
  return (
    <div class="rv-state">
      <span class="rv-state-icon"><ReviewIcon name={symbol} size={20} /></span>
      <strong>{title}</strong>
      {detail && <p>{detail}</p>}
      {action && <TextButton onClick={action.run}>{action.title}</TextButton>}
    </div>
  );
}

export const InlineNotice = ({ text }: { text: string }): JSX.Element => <div class="rv-inline-notice"><ReviewIcon name="info.circle" size={14} />{text}</div>;

/** A divider that resizes what is beside it: drag, double-click for the default, arrow keys in steps. */
export function ResizeHandle({ axis, value, step, label, help, onDrag, onDone, onReset }: { axis: "x" | "y"; value: number; step: number; label: string; help: string; onDrag: (value: number) => void; onDone: (value: number) => void; onReset: () => void }): JSX.Element {
  const drag = useRef<{ from: number; at: number; to?: number } | undefined>(undefined);
  const moved = (event: PointerEvent): number => drag.current!.from + (axis === "x" ? event.clientX : event.clientY) - drag.current!.at;
  /** A drag is let go wherever it ends, also where it began; a press without a move is none. */
  const release = (event: PointerEvent): void => {
    const to = drag.current?.to;
    // A cancelled pointer is nowhere.
    if (to !== undefined) onDone(event.type === "pointerup" ? moved(event) : to);
    drag.current = undefined;
  };
  const [less, more] = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  return (
    <div
      class={`rv-resize rv-resize-${axis}`} role="separator" tabIndex={0} title={help} aria-label={label} aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(value)} aria-valuetext={t("hud.review.sidebar.resize.value", Math.round(value))}
      onPointerDown={(event) => { drag.current = { from: value, at: axis === "x" ? event.clientX : event.clientY }; event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault(); }}
      onPointerMove={(event) => {
        if (!drag.current || (drag.current.to === undefined && moved(event) === drag.current.from)) return;
        onDrag((drag.current.to = moved(event)));
      }}
      onPointerUp={release} onPointerCancel={release}
      onDblClick={onReset}
      onKeyDown={(event) => { if (event.key === less || event.key === more) { onDone(value + (event.key === more ? step : -step)); event.preventDefault(); } }}
    />
  );
}

export type MenuEntry = { readonly title: string; readonly symbol?: SymbolName; readonly isEnabled?: boolean; readonly run: () => void } | "separator";

/** A context menu at a point. Arrow keys move, Escape and any click outside close it. */
export function ContextMenu({ at, entries, onClose }: { at: { x: number; y: number }; entries: readonly MenuEntry[]; onClose: () => void }): JSX.Element {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const node = menu.current!;
    const { width, height } = node.getBoundingClientRect();
    node.style.left = `${Math.max(0, Math.min(at.x, innerWidth - width - 4))}px`;
    node.style.top = `${Math.max(0, Math.min(at.y, innerHeight - height - 4))}px`;
    node.focus();
    const outside = (event: Event): void => { if (!node.contains(event.target as Node)) onClose(); };
    addEventListener("pointerdown", outside, true);
    addEventListener("blur", onClose);
    return () => {
      removeEventListener("pointerdown", outside, true);
      removeEventListener("blur", onClose);
      before?.focus({ preventScroll: true });
    };
  }, []);
  const typed = (event: KeyboardEvent): void => {
    const items = [...menu.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") onClose();
    else if (event.key === "ArrowDown") items[(index + 1) % items.length]?.focus();
    else if (event.key === "ArrowUp") items[(index - 1 + items.length) % items.length]?.focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div class="rv-menu" role="menu" tabIndex={-1} ref={menu} onKeyDown={typed}>
      {entries.map((entry, index) => (entry === "separator" ? <hr key={index} /> : (
        <button key={entry.title} type="button" role="menuitem" tabIndex={-1} disabled={entry.isEnabled === false} onClick={() => { onClose(); entry.run(); }}>
          <span class="rv-menu-icon">{entry.symbol && <ReviewIcon name={entry.symbol} size={14} />}</span>{entry.title}
        </button>
      )))}
    </div>
  );
}
