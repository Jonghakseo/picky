/** Pieces that the Plugins, Integrations and Memory pages share and the Hub's components do not have. Styles: shared.css. */
import type { ComponentChildren, JSX, Ref } from "preact";
import { Icon, type SymbolName } from "../../../icon/Icon";
import { useHub } from "../../components/environment";
import { HubFramedField } from "../../components/fields";
import { columnCount } from "../../model/layout";
import { hubTokens } from "../../../desktop/tokens/hub";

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

/** Over a whole page: its symbol and its words are larger than those of the shared field. */
export const SearchField = ({ label, value, inputRef, onInput }: { label: string; value: string; inputRef?: Ref<HTMLInputElement>; onInput: (text: string) => void }): JSX.Element => <HubFramedField class="hp-search" icon="magnifyingglass" iconSize={18} label={label} placeholder={label} value={value} {...(inputRef ? { inputRef } : {})} onInput={onInput} />;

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

/** A question in the place of a dialog's buttons, so what was typed stays where it is. */
export function InlineQuestion({ title, detail, children }: { title: string; detail?: string; children: ComponentChildren }): JSX.Element {
  return <div class="hp-question" role="group" aria-label={title}><strong>{title}</strong>{detail && <p>{detail}</p>}<div class="hp-buttons">{children}</div></div>;
}

/** A state in words with its sign, so it never relies on color alone. */
export function StateLabel({ icon, tone, text, label }: { icon: SymbolName; tone: string; text: string; label?: string }): JSX.Element {
  return <span class="hp-state" {...(label !== undefined && label !== text ? { role: "img", "aria-label": label } : {})}><Icon name={icon} size={13} class={`hb-tone-${tone}`} /><span class="hb-cut">{text}</span></span>;
}
