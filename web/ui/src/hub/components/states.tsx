/** Headings, badges and the states a section can be in (Components/PickyHubComponents.swift). */
import type { ComponentChildren, JSX } from "preact";
import { Icon, type SymbolName } from "../../icon/Icon";
import { HubButton, HubTextLink, Spinner, type HubButtonProps } from "./buttons";
import { classes } from "./environment";

export const HubPageHeader = ({ title, subtitle }: { title: string; subtitle: string }): JSX.Element => <header class="hb-page-header"><h1>{title}</h1><p class="hb-selectable">{subtitle}</p></header>;

export function HubSectionHeading({ title, icon, link }: { title: string; icon?: SymbolName; link?: { title: string; onPress: () => void } }): JSX.Element {
  return (
    <div class="hb-section-heading">
      <div>{icon && <span class="hb-section-mark"><Icon name={icon} size={34} /></span>}<h2>{title}</h2></div>
      {link && <HubTextLink title={link.title} onPress={link.onPress} />}
    </div>
  );
}

export const HubSubsectionTitle = ({ title }: { title: string }): JSX.Element => <h2 class="hb-subsection-title">{title}</h2>;

export const HubBadgePill = ({ text, isOnAccent = false }: { text: string; isOnAccent?: boolean }): JSX.Element => <span class={classes("hb-badge", isOnAccent && "hb-badge-accent")}>{text}</span>;

export function HubEmptyState({ icon = "tray", title, message, action }: { icon?: SymbolName; title: string; message: string; action?: Pick<HubButtonProps, "title" | "icon" | "isBusy" | "isEnabled" | "onPress"> }): JSX.Element {
  return (
    <div class="hb-card hb-empty">
      <span class="hb-empty-mark"><Icon name={icon} size={24} /></span>
      <h3>{title}</h3>
      <p class="hb-selectable">{message}</p>
      {action && <HubButton {...action} />}
    </div>
  );
}

export type StatusTone = "neutral" | "success" | "error" | "warning";
const STATUS_ICON: Record<StatusTone, SymbolName> = { neutral: "info.circle", success: "checkmark.circle.fill", error: "exclamationmark.triangle.fill", warning: "exclamationmark.circle" };

/** One line about how things are, with an optional way on. An error is read out when it appears. */
export function HubInlineStatus({ tone, message, action }: { tone: StatusTone; message: string; action?: { title: string; onPress: () => void } }): JSX.Element {
  return (
    <div class={`hb-inline hb-inline-${tone}`} role={tone === "error" ? "alert" : "status"}>
      <Icon name={STATUS_ICON[tone]} size={13} />
      <span class="hb-selectable">{message}</span>
      {action && <HubTextLink title={action.title} onPress={action.onPress} />}
    </div>
  );
}

export const HubLoadingRow = ({ message }: { message: string }): JSX.Element => <div class="hb-card hb-loading" role="status"><Spinner size={16} /><span>{message}</span></div>;
export const HubPlaceholder = ({ icon, class: className }: { icon?: SymbolName; class?: string }): JSX.Element => <div class={classes("hb-placeholder", className)} aria-hidden="true">{icon && <Icon name={icon} size={24} />}</div>;

/** The scrolling body of a page: one centered column. */
export const HubColumn = ({ children }: { children: ComponentChildren }): JSX.Element => <div class="hb-column">{children}</div>;
