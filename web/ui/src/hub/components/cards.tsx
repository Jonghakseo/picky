/** Cards and rows of the settings pages (`PickyHubSettingsCard.swift`): one row grammar, label left, control right or below. */
import type { ComponentChildren, JSX } from "preact";
import { useId, useState } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { CONTROL_WIDTH } from "../constants";
import { classes } from "./environment";

export type TextTone = "secondary" | "tertiary" | "success" | "warning" | "danger" | "action";

export function HubCard({ class: className, children, ...rest }: { class?: string; id?: string; children?: ComponentChildren }): JSX.Element {
  return <div class={classes("hb-card", className)} {...rest}>{children}</div>;
}

export interface SettingsCardProps {
  title?: string;
  summary?: string;
  /** Faded and unusable, such as a card whose values have not arrived. */
  isEnabled?: boolean;
  id?: string;
  children: ComponentChildren;
}

export function HubSettingsCard({ title, summary, isEnabled = true, id, children }: SettingsCardProps): JSX.Element {
  const heading = useId();
  return (
    <section class={classes("hb-card hb-settings-card", !isEnabled && "hb-dimmed")} id={id} {...(title ? { "aria-labelledby": heading } : {})} {...(isEnabled ? {} : { inert: true })}>
      {title && (
        <header class="hb-card-heading">
          <h3 id={heading}>{title}</h3>
          {summary && <p class="hb-selectable">{summary}</p>}
        </header>
      )}
      {children}
    </section>
  );
}

export interface SettingsRowProps {
  title: ComponentChildren;
  detail?: ComponentChildren;
  /** The most the control takes; see `CONTROL_WIDTH`. */
  controlWidth?: number;
  isEnabled?: boolean;
  /** The control is a text field, which takes all the width it can get. */
  hasField?: boolean;
  id?: string;
  children?: ComponentChildren;
}

/** The line under a row belongs to the row after it (`hub.css`), so the last one of a card has none. */
export function HubSettingsRow({ title, detail, controlWidth = CONTROL_WIDTH.standard, isEnabled = true, hasField = false, id, children }: SettingsRowProps): JSX.Element {
  return (
    <div class={classes("hb-row", hasField && "hb-row-fills", !isEnabled && "hb-dimmed")} id={id} style={{ "--control-width": `${controlWidth}px` }}>
      <div class="hb-row-labels">
        <div class="hb-row-title">{title}</div>
        {detail && <div class="hb-row-detail hb-selectable">{detail}</div>}
      </div>
      <div class="hb-row-control">{children}</div>
    </div>
  );
}

/** Full-width content that belongs to the row above it. `isJoined` leaves out the line between the two. */
export function HubSettingsRowContent({ isJoined = false, class: className, children }: { isJoined?: boolean; class?: string; children: ComponentChildren }): JSX.Element {
  return <div class={classes("hb-row-content", isJoined && "hb-joined", className)}>{children}</div>;
}

export function HubSettingsSubheading({ title, summary, isJoined = false, id, children }: { title: string; summary?: string; isJoined?: boolean; id?: string; children?: ComponentChildren }): JSX.Element {
  return (
    <div class={classes("hb-subheading", isJoined && "hb-joined")} id={id}>
      <div>
        <h4>{title}</h4>
        {summary && <p class="hb-selectable">{summary}</p>}
      </div>
      {children}
    </div>
  );
}

/** A fold inside a card. The whole label row toggles it. */
export function HubDisclosureRow({ title, isExpanded, isJoined = false, id, onToggle, children }: { title: string; isExpanded: boolean; /** No line above it. */ isJoined?: boolean; id?: string; onToggle: (isExpanded: boolean) => void; children: ComponentChildren }): JSX.Element {
  const content = useId();
  return (
    <div class={classes("hb-disclosure", isJoined && "hb-joined")} id={id}>
      <button type="button" class="hb-disclosure-label hb-focus" aria-expanded={isExpanded} aria-controls={content} onClick={() => onToggle(!isExpanded)}>
        <Icon name={isExpanded ? "chevron.down" : "chevron.right"} size={12} />
        <span>{title}</span>
      </button>
      {isExpanded && <div class="hb-disclosure-content" id={content}>{children}</div>}
    </div>
  );
}

/** Explanations behind "Details". Closed each time the page is built. */
export function HubSettingsDetails({ title = t("settings.mainAgent.details"), details, isJoined = false }: { title?: string; details: readonly string[]; isJoined?: boolean }): JSX.Element {
  const [isExpanded, setExpanded] = useState(false);
  return <HubDisclosureRow title={title} isJoined={isJoined} isExpanded={isExpanded} onToggle={setExpanded}><div class="hb-details hb-selectable">{details.map((detail) => <p key={detail}>{detail}</p>)}</div></HubDisclosureRow>;
}

/** A short state before a row's action. */
export function HubStatusText({ text, tone = "secondary", isCut = false }: { text: string; tone?: TextTone; /** Long text is cut, with the whole of it as a tooltip. */ isCut?: boolean }): JSX.Element {
  return <span class={classes(`hb-status hb-tone-${tone}`, isCut && "hb-cut")} {...(isCut ? { title: text } : {})}>{text}</span>;
}

/** An explanation inside a card, or a line of trouble under a row. */
export function HubCaption({ text, tone = "secondary" }: { text: string; tone?: TextTone }): JSX.Element {
  return <p class={`hb-caption hb-selectable hb-tone-${tone}`}>{text}</p>;
}
export const HubCardNote = ({ text }: { text: string }): JSX.Element => <div class="hb-card-note"><HubCaption text={text} /></div>;

/** A card that is only a notice (`PickyHubSettingsNotice`). */
export const HubNotice = ({ text }: { text: string }): JSX.Element => <div class="hb-card hb-notice hb-selectable">{text}</div>;
