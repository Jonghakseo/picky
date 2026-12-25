/** Switches, check boxes, segments and choice cards (`PickyToggleStyles.swift`, `PickyDispatchModeChoiceView`). */
import type { ComponentChildren, JSX } from "preact";
import { onRadioGroupKeyDown } from "../../use-dialog";
import { Icon, type SymbolName } from "../../icon/Icon";
import { SIDE_BY_SIDE_CHOICES_WIDTH, STACKED_CHOICES_SCALE } from "../constants";
import { classes, useHub } from "./environment";

interface ToggleProps {
  /** Read out; a check box also draws it. */
  label: string;
  isOn: boolean;
  isEnabled?: boolean;
  onChange: (isOn: boolean) => void;
  id?: string;
}

export function HubSwitch({ label, isOn, isEnabled = true, size = "regular", hint, id, onChange }: ToggleProps & { size?: "regular" | "small" | "mini"; hint?: string }): JSX.Element {
  return <button type="button" role="switch" class={`hb-switch hb-switch-${size} hb-focus`} id={id} aria-checked={isOn} aria-label={label} aria-description={hint} disabled={!isEnabled} onClick={() => onChange(!isOn)}><span /></button>;
}

export function HubCheckbox({ label, isOn, isEnabled = true, id, children, onChange }: ToggleProps & { children?: ComponentChildren }): JSX.Element {
  return (
    <button type="button" role="checkbox" class="hb-checkbox hb-focus" id={id} aria-checked={isOn} aria-label={label} disabled={!isEnabled} onClick={() => onChange(!isOn)}>
      <span class="hb-checkbox-box"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.16 8.48 6.88 11.04 12 5.12" /></svg></span>
      {children ?? <span>{label}</span>}
    </button>
  );
}

export interface Choice<Value extends string> {
  value: Value;
  title: string;
}

export interface Segment<Value extends string> extends Choice<Value> {
  icon?: SymbolName;
  /** False draws it off; it cannot be chosen. */
  isEnabled?: boolean;
}

/**
 * One of a few, side by side in one track, as wide as its words. `regular` is the Mac's own control (`.pickerStyle(.segmented)`): equal
 * parts, 24 points high at every text size. `large` is `PickyHubVaultSegmentedControl`, which lines up with 32-point buttons.
 */
export function HubSegments<Value extends string>({ label, options, value, size = "regular", isEnabled = true, onChange }: { label: string; options: readonly Segment<Value>[]; value: Value; size?: "regular" | "large"; isEnabled?: boolean; onChange: (value: Value) => void }): JSX.Element {
  return (
    <div class={classes("hb-segments", size === "large" && "hb-segments-large")} role="radiogroup" aria-label={label} onKeyDown={onRadioGroupKeyDown}>
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" class="hb-segment hb-focus" aria-checked={option.value === value} tabIndex={option.value === value ? 0 : -1} disabled={!isEnabled || option.isEnabled === false} onClick={() => option.value !== value && onChange(option.value)}>
          {option.icon && <Icon name={option.icon} size={12} />}<span>{option.title}</span>
        </button>
      ))}
    </div>
  );
}

/** A filter or a tab as a capsule (`PickyHubPluginCategoryChip`). */
export function HubChip({ title, isSelected, isEnabled = true, onPress }: { title: string; isSelected: boolean; isEnabled?: boolean; onPress: () => void }): JSX.Element {
  return <button type="button" class="hb-chip hb-focus" aria-pressed={isSelected} disabled={!isEnabled} onClick={onPress}>{title}</button>;
}
export const HubChips = ({ label, children }: { label?: string; children: ComponentChildren }): JSX.Element => <div class="hb-chips" role="group" aria-label={label}>{children}</div>;

export const HubRadioGroup = ({ label, class: className, children }: { label: string; class?: string; children: ComponentChildren }): JSX.Element => <div class={classes("hb-radios", className)} role="radiogroup" aria-label={label} onKeyDown={onRadioGroupKeyDown}>{children}</div>;

export interface HubRadioProps {
  title: string;
  detail: string;
  isOn: boolean;
  /** `framed`: a row in an outline (`PickyHubMeetingImportRadio`). `plain`: a ring without one (`PickyHubVaultApprovalRadio`). */
  look?: "framed" | "plain";
  onChoose: () => void;
  /** What the choice needs, under it while it is chosen. */
  children?: ComponentChildren;
}

/** One row of a short list of choices, in a `HubRadioGroup`. */
export function HubRadio({ title, detail, isOn, look = "framed", onChoose, children }: HubRadioProps): JSX.Element {
  return (
    <div class={`hb-radio hb-radio-${look}`}>
      <button type="button" role="radio" class="hb-focus" aria-checked={isOn} tabIndex={isOn ? 0 : -1} onClick={() => !isOn && onChoose()}>
        {look === "plain" ? <i /> : <Icon name={isOn ? "largecircle.fill.circle" : "circle"} size={13} />}
        <span><span class="hb-radio-title">{title}</span><span class="hb-radio-detail">{detail}</span></span>
      </button>
      {isOn && children && <div class="hb-radio-more">{children}</div>}
    </div>
  );
}

export interface ChoiceCard<Value extends string> extends Choice<Value> {
  /** A line between the title and the detail, such as a model's own name. */
  caption?: string;
  detail: string;
}

/** Whether the cards fit side by side; at a font scale of 1.3 and above they never do. */
export const choicesStack = (width: number, fontScale: number): boolean => fontScale >= STACKED_CHOICES_SCALE || width < SIDE_BY_SIDE_CHOICES_WIDTH;

export function HubChoiceCards<Value extends string>({ label, options, value, inset, onChange }: { label: string; options: readonly ChoiceCard<Value>[]; value: Value; /** Padding between the main column and the cards. */ inset: number; onChange: (value: Value) => void }): JSX.Element {
  const { contentWidth, fontScale } = useHub();
  return (
    <div class={classes("hb-choices", choicesStack(contentWidth - inset * 2, fontScale) && "hb-choices-stacked")} role="radiogroup" aria-label={label} onKeyDown={onRadioGroupKeyDown}>
      {options.map((option) => {
        const isSelected = option.value === value;
        return (
          <button key={option.value} type="button" role="radio" class="hb-choice hb-focus" aria-checked={isSelected} tabIndex={isSelected || !options.some((other) => other.value === value) ? 0 : -1} onClick={() => !isSelected && onChange(option.value)}>
            <span class="hb-choice-text">
              <span class="hb-choice-title">{option.title}</span>
              {option.caption && <span class="hb-choice-caption">{option.caption}</span>}
              <span class="hb-choice-detail">{option.detail}</span>
            </span>
            <Icon name={isSelected ? "checkmark.circle.fill" : "circle"} size={14} class="hb-choice-mark" />
          </button>
        );
      })}
    </div>
  );
}
