/** The small pieces of the Vault page and its dialogs (`PickyHubVaultComponents.swift`). */
import type { ComponentChildren, JSX } from "preact";
import { classes } from "../components/environment";

export const VaultField = ({ title, hint, children }: { title: string; hint?: string | undefined; children: ComponentChildren }): JSX.Element => <div class="vt-field"><span class="vt-label">{title}</span>{children}{hint && <p class="vt-hint">{hint}</p>}</div>;

export const SummaryBox = ({ children }: { children: ComponentChildren }): JSX.Element => <div class="hb-card vt-summary">{children}</div>;
export const SummaryRow = ({ label, value, isCode = true, tone, children }: { label: string; value: string; isCode?: boolean; tone?: "tertiary" | "warning"; children?: ComponentChildren }): JSX.Element => (
  <div class="vt-summary-row"><span>{label}</span><span class={classes("hb-selectable", isCode && "vt-code", tone && `hb-tone-${tone}`)}>{value}</span>{children && <div>{children}</div>}</div>
);

export const Badge = ({ text, tone, label }: { text: string; tone?: "success" | "neutral" | "warning"; label?: string }): JSX.Element => <span class="vt-badge" data-tone={tone} {...(label ? { role: "img", "aria-label": label } : {})}>{text}</span>;
