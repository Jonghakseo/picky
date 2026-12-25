/** The Hub's buttons (`PickyHubButton`, `PickyHubPillButton`, `PickyHubTextLink`, ... in Components/PickyHubComponents.swift). */
import type { JSX, Ref } from "preact";
import { Icon, type SymbolName } from "../../icon/Icon";
import { classes, px } from "./environment";

export function Spinner({ size = 14, label }: { size?: number; label?: string }): JSX.Element {
  return <span class="hb-spinner" style={{ width: px(size), height: px(size) }} {...(label ? { role: "status", "aria-label": label } : { "aria-hidden": "true" })} />;
}

interface Pressable {
  onPress: () => void;
  isBusy?: boolean;
  isEnabled?: boolean;
  /** What a screen reader says when the face alone does not say it. */
  label?: string;
  id?: string;
  buttonRef?: Ref<HTMLButtonElement>;
}

export interface HubButtonProps extends Pressable {
  title: string;
  role?: "primary" | "secondary" | "danger";
  icon?: SymbolName;
  minWidth?: number;
  /** Return presses it from anywhere in its dialog, unless the focused control takes the key. */
  isDefault?: boolean;
  /** A dialog follows when it is no longer busy: it keeps the focus meanwhile, so that the dialog can give it back. */
  keepsFocus?: boolean;
}

export function HubButton({ title, role = "primary", icon, minWidth, isDefault, keepsFocus = false, isBusy = false, isEnabled = true, label, id, buttonRef, onPress }: HubButtonProps): JSX.Element {
  const isWaiting = isBusy && keepsFocus;
  return (
    <button type="button" class={`hb-button hb-button-${role} hb-focus`} id={id} ref={buttonRef} disabled={(isBusy && !isWaiting) || !isEnabled} aria-disabled={isWaiting || undefined} aria-busy={isBusy || undefined} aria-label={label} style={minWidth ? { minWidth: px(minWidth) } : undefined} onClick={isWaiting ? undefined : onPress} {...(isDefault ? { "data-default": "" } : {})}>
      {isBusy ? <Spinner size={12} /> : icon && <Icon name={icon} size={14} />}
      <span>{title}</span>
    </button>
  );
}

/** Outline capsule with action-colored text. */
export function HubPillButton({ title, icon, isBusy = false, isEnabled = true, label, id, buttonRef, onPress }: Pressable & { title: string; icon?: SymbolName }): JSX.Element {
  return (
    <button type="button" class="hb-button hb-pill hb-focus" id={id} ref={buttonRef} disabled={isBusy || !isEnabled} aria-busy={isBusy || undefined} aria-label={label} onClick={onPress}>
      {isBusy ? <Spinner size={12} /> : icon && <Icon name={icon} size={12} />}
      <span>{title}</span>
    </button>
  );
}

export function HubTextLink({ title, isQuiet = false, isEnabled = true, label, id, buttonRef, onPress }: Pressable & { title: string; isQuiet?: boolean }): JSX.Element {
  return <button type="button" class={classes("hb-link hb-focus", isQuiet && "hb-link-quiet")} id={id} ref={buttonRef} disabled={!isEnabled} aria-label={label} onClick={onPress}>{title}</button>;
}

/** A symbol that is a button by itself: a remove mark, a `...`. 32 points square, without a frame. */
export function HubGlyphButton({ icon, size = 12, label, isRound = false, isEnabled = true, id, buttonRef, onPress }: Pressable & { icon: SymbolName; size?: number; label: string; isRound?: boolean }): JSX.Element {
  return <button type="button" class={classes("hb-glyph-button hb-focus", isRound && "hb-glyph-round")} id={id} ref={buttonRef} disabled={!isEnabled} aria-label={label} title={label} onClick={onPress}><Icon name={icon} size={size} /></button>;
}

export function HubCircleButton({ icon, label, size = 34, isEnabled = true, id, buttonRef, onPress }: Pressable & { icon: SymbolName; label: string; size?: number }): JSX.Element {
  return <button type="button" class="hb-circle-button hb-focus" id={id} ref={buttonRef} disabled={!isEnabled} aria-label={label} title={label} style={{ width: px(size), height: px(size) }} onClick={onPress}><Icon name={icon} size={16} /></button>;
}
