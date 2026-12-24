/** Pieces that the Plugins, Integrations and Memory pages share and the Hub's components do not have. Styles: shared.css. */
import type { ComponentChildren, JSX, Ref } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { Icon, type SymbolName } from "../../../icon/Icon";
import { classes, useHub } from "../../components/environment";
import { initialFocus } from "../../components/modal";
import { onRadioGroupKeyDown } from "../../../use-dialog";
import { columnCount } from "../../model/layout";
import { hubTokens } from "../../../desktop/tokens/hub";

/**
 * A row that becomes a column when it does not fit (`ViewThatFits`): never half of each, as wrapping would be. It measures at every
 * drawing, since its buttons change with the state.
 */
export function FitRow({ class: className, children }: { class?: string; children: ComponentChildren }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const { contentWidth } = useHub();
  useLayoutEffect(() => {
    const node = box.current!;
    delete node.dataset.stacked;
    if (node.scrollWidth > node.clientWidth) node.dataset.stacked = "";
  });
  return <div ref={box} class={classes("hp-fit", className)} data-width={Math.round(contentWidth)}>{children}</div>;
}

/** A filter or a tab as a capsule (`PickyHubPluginCategoryChip`). */
export function Chip({ title, isSelected, onPress }: { title: string; isSelected: boolean; onPress: () => void }): JSX.Element {
  return <button type="button" class="hp-chip hb-focus" aria-pressed={isSelected} onClick={onPress}>{title}</button>;
}

export function IconTile({ icon, size = 16, tone = "plain" }: { icon: SymbolName; size?: number; /** `action`: something to get; `plain`: something that is there. */ tone?: "action" | "plain" | "surface" }): JSX.Element {
  return <span class={`hp-tile hp-tile-${tone}`} aria-hidden="true"><Icon name={icon} size={size} /></span>;
}

/** A text link in a color of its own. `HubTextLink` has the link's and the quiet one. */
export function ToneLink({ title, tone, isEnabled = true, onPress }: { title: string; tone: "action" | "danger"; isEnabled?: boolean; onPress: () => void }): JSX.Element {
  return <button type="button" class={`hb-link hp-link-${tone} hb-focus`} disabled={!isEnabled} onClick={onPress}>{title}</button>;
}
/** A link inside small print: no taller than its line. */
export function SmallLink({ title, icon, isEnabled = true, label, isLink = false, onPress }: { title: string; icon?: SymbolName; isEnabled?: boolean; label?: string; /** It leaves for the browser. */ isLink?: boolean; onPress: () => void }): JSX.Element {
  return <button type="button" class="hp-small-link hb-focus" {...(isLink ? { role: "link" } : {})} aria-label={label} disabled={!isEnabled} onClick={onPress}><span>{title}</span>{icon && <Icon name={icon} size={10} />}</button>;
}

export function SearchField({ label, value, inputRef, onInput }: { label: string; value: string; inputRef?: Ref<HTMLInputElement>; onInput: (text: string) => void }): JSX.Element {
  return (
    <label class="hp-search">
      <Icon name="magnifyingglass" size={18} />
      <input ref={inputRef} type="text" class="hb-field hb-focus-always" autocomplete="off" spellcheck={false} aria-label={label} placeholder={label} value={value} onInput={(event) => onInput(event.currentTarget.value)} />
    </label>
  );
}

/** A heading with a count beside it, and what belongs to its end. */
export function CountHeading({ title, count, children }: { title: string; count?: string; children?: ComponentChildren }): JSX.Element {
  return <div class="hp-heading"><h2>{title}</h2>{count !== undefined && <span class="hp-count">{count}</span>}{children && <span class="hp-heading-end">{children}</span>}</div>;
}

/** A card with one line in it. */
export const LineCard = ({ children }: { children: ComponentChildren }): JSX.Element => <div class="hb-card hp-line-card">{children}</div>;

/** Cards in as many columns as fit, by width and text size. */
export function CardGrid({ most, itemCount, children }: { most?: number; itemCount?: number; children: ComponentChildren }): JSX.Element {
  const { contentWidth, fontScale } = useHub();
  const columns = columnCount(contentWidth, { minimumCardWidth: hubTokens.layout.cardMinWidth * fontScale, spacing: hubTokens.space.field, ...(most ? { maximum: most } : {}), ...(itemCount ? { itemCount } : {}) });
  return <div class="hp-grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>{children}</div>;
}

export interface SegmentOption<Value extends string> {
  value: Value;
  title: string;
  icon?: SymbolName;
}
/** As wide as its words, in 26-point segments (`PickyHubVaultSegmentedControl`, `PickyHubMcpModeTabs`). */
export function CompactSegments<Value extends string>({ label, options, value, isEnabled = true, onChange }: { label: string; options: readonly SegmentOption<Value>[]; value: Value; isEnabled?: boolean; onChange: (value: Value) => void }): JSX.Element {
  return (
    <div class="hp-segments" role="radiogroup" aria-label={label} onKeyDown={onRadioGroupKeyDown}>
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" class="hp-segment hb-focus" aria-checked={option.value === value} tabIndex={option.value === value ? 0 : -1} disabled={!isEnabled} onClick={() => option.value !== value && onChange(option.value)}>
          {option.icon && <Icon name={option.icon} size={12} />}<span>{option.title}</span>
        </button>
      ))}
    </div>
  );
}

/** A label over its control, with a line under it: what is wrong, else a hint. */
export function LabeledField({ title, hint, problem, end, children }: { title: string; hint?: string; problem?: string; end?: ComponentChildren; children: ComponentChildren }): JSX.Element {
  return (
    <div class="hp-field">
      <div class="hp-field-title"><span>{title}</span>{end}</div>
      {children}
      {problem !== undefined ? <p class="hp-field-note hb-tone-danger" role="alert">{problem}</p> : hint !== undefined && <p class="hp-field-note hb-tone-tertiary">{hint}</p>}
    </div>
  );
}

/** Several lines of text between two heights. `PickyHubTextArea` grows by lines; these follow points. */
export function TextBox({ label, value, placeholder, isMono = false, isInvalid = false, least, most, inputRef, onInput, onBlur }: { label: string; value: string; placeholder?: string; isMono?: boolean; isInvalid?: boolean; least: number; most: number; inputRef?: Ref<HTMLTextAreaElement>; onInput: (text: string) => void; onBlur?: () => void }): JSX.Element {
  const box = useRef<HTMLTextAreaElement | null>(null);
  const { fontScale } = useHub();
  useLayoutEffect(() => {
    const node = box.current!;
    node.style.height = "0";
    node.style.height = `${Math.min(Math.max(node.scrollHeight, least), most)}px`;
  }, [value, least, most, fontScale]);
  return (
    <textarea
      ref={(node) => { box.current = node; if (typeof inputRef === "function") inputRef(node); else if (inputRef) inputRef.current = node; }}
      class={classes("hb-field hb-area hp-box hb-focus-always", isMono && "hp-box-mono")} rows={1} spellcheck={false} autocapitalize="off" autocomplete="off" aria-label={label} aria-invalid={isInvalid || undefined} placeholder={placeholder} value={value}
      onInput={(event) => onInput(event.currentTarget.value)} onBlur={onBlur}
      // A Return that breaks the line is not the dialog's main button.
      onKeyDown={(event) => { if (event.key === "Enter") event.stopPropagation(); }}
    />
  );
}

/** A question in the place of a dialog's buttons, so what was typed stays where it is. */
export function InlineQuestion({ title, detail, children }: { title: string; detail?: string; children: ComponentChildren }): JSX.Element {
  return <div class="hp-question" role="group" aria-label={title}><strong>{title}</strong>{detail && <p>{detail}</p>}<div class="hp-buttons">{children}</div></div>;
}

const PATH_END = 22;
/** A path or a command that is cut in its middle, since both ends say the most. The tooltip has all of it. */
export function MiddleCut({ text }: { text: string }): JSX.Element {
  const at = Math.max(0, text.length - PATH_END);
  return <code class="hp-path hb-selectable" title={text}><span>{text.slice(0, at)}</span><span>{text.slice(at)}</span></code>;
}

/** A state in words with its sign, so it never relies on color alone. */
export function StateLabel({ icon, tone, text, label }: { icon: SymbolName; tone: string; text: string; label?: string }): JSX.Element {
  return <span class="hp-state" {...(label !== undefined && label !== text ? { role: "img", "aria-label": label } : {})}><Icon name={icon} size={13} class={`hb-tone-${tone}`} /><span class="hb-cut">{text}</span></span>;
}

/** The dialog's close button also asks for the first focus; what is edited goes before it. */
export const focusFirst = (node: HTMLElement | null): void => {
  if (!node || node.dataset.wasFocused) return;
  node.dataset.wasFocused = "";
  for (const other of node.closest(".hb-dialog")?.querySelectorAll("[data-initial-focus]") ?? []) other.removeAttribute("data-initial-focus");
  initialFocus(node);
};
