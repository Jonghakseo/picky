/** What the steps are built from (`PickyOnboardingComponents.swift`). */
import type { ComponentChildren, JSX } from "preact";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { Spinner } from "../components/buttons";
import { classes } from "../components/environment";
import type { StepState } from "./model";

export type Tone = "success" | "info" | "warning" | "danger" | "neutral";

export const Title = ({ title, subtitle }: { title: string; subtitle: string }): JSX.Element => <header class="ob-title"><h1 class="hb-selectable">{title}</h1><p class="hb-selectable">{subtitle}</p></header>;
export const Text = ({ children }: { children: ComponentChildren }): JSX.Element => <p class="ob-text hb-selectable">{children}</p>;

export function Status({ icon, text, tone }: { icon: SymbolName; text: string; tone: Tone }): JSX.Element {
  return <span class="ob-status" data-tone={tone}><Icon name={icon} size={13} /><span class="hb-selectable">{text}</span></span>;
}

export const Progress = ({ text }: { text: string }): JSX.Element => <div class="ob-progress" role="status"><Spinner size={14} /><span class="hb-selectable">{text}</span></div>;
export const Notice = ({ text }: { text: string }): JSX.Element => <div class="ob-notice"><Icon name="info.circle" size={14} /><span class="hb-selectable">{text}</span></div>;
export const Card = ({ children, class: className }: { children: ComponentChildren; class?: string }): JSX.Element => <div class={classes("hb-card ob-card", className)}>{children}</div>;

export interface RowProps {
  icon?: SymbolName;
  tone?: Tone;
  title: string;
  detail: string;
  isDimmed?: boolean;
  children?: ComponentChildren;
}
export function Row({ icon, tone = "neutral", title, detail, isDimmed = false, children }: RowProps): JSX.Element {
  return (
    <div class="ob-row" data-dimmed={isDimmed || undefined}>
      {icon && <span class="ob-row-icon" data-tone={tone}><Icon name={icon} size={15} /></span>}
      <div class="ob-row-text"><strong class="hb-selectable">{title}</strong><span class="hb-selectable">{detail}</span></div>
      {children}
    </div>
  );
}

const STEP_KEYS = ["onboarding.step.account", "onboarding.step.permissions", "onboarding.step.request"] as const;
const STATE_KEY: Record<StepState, string> = { done: "onboarding.step.state.done", active: "onboarding.step.state.active", pending: "onboarding.step.state.pending", attention: "onboarding.step.state.attention" };

/** One label says each step to a screen reader; what is drawn repeats it. */
export function Stepper({ states }: { states: readonly StepState[] }): JSX.Element {
  return (
    <ol class="ob-stepper">
      {STEP_KEYS.map((key, index) => {
        const state = states[index]!;
        return (
          <li key={key} data-state={state} aria-label={t("onboarding.step.accessibility", index + 1, t(key), t(STATE_KEY[state]))} {...(state === "active" ? { "aria-current": "step" as const } : {})}>
            <span class="ob-marker" aria-hidden="true">{state === "done" ? <Icon name="checkmark" size={11} /> : state === "attention" ? <Icon name="exclamationmark" size={12} /> : index + 1}</span>
            <span class="hb-selectable" aria-hidden="true">{t(key)}</span>
          </li>
        );
      })}
    </ol>
  );
}
