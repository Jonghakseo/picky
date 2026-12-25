/** Text input in the Hub's frame (`PickyHubInputChrome`, `PickyHubTextArea`, `PickySettingsFieldChrome`). */
import type { ComponentChildren, JSX, Ref } from "preact";
import { useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { isComposingKey } from "../../text-box/keys";
import { TextBox } from "../../text-box/TextBox";
import { HubGlyphButton } from "./buttons";
import { classes, px } from "./environment";

export { isComposingKey };

interface FieldProps {
  label: string;
  value: string;
  placeholder?: string;
  isInvalid?: boolean;
  isEnabled?: boolean;
  /** Paths, keys and model names. */
  isMonospaced?: boolean;
  id?: string;
  onInput: (value: string) => void;
  /** Return, except the one that ends an input method's composition. */
  onSubmit?: () => void;
  onCancel?: () => void;
  onFocusChange?: (isFocused: boolean) => void;
}

function onKeyDown({ onSubmit, onCancel }: Pick<FieldProps, "onSubmit" | "onCancel">, event: KeyboardEvent): void {
  if (isComposingKey(event)) return;
  const run = event.key === "Enter" ? onSubmit : event.key === "Escape" ? onCancel : undefined;
  if (!run) return;
  event.preventDefault();
  event.stopPropagation();
  run();
}

export function HubTextField({ label, value, placeholder, isInvalid = false, isEnabled = true, isMonospaced = false, isSecret = false, id, inputRef, onInput, onFocusChange, ...keys }: FieldProps & { isSecret?: boolean; inputRef?: Ref<HTMLInputElement> }): JSX.Element {
  return (
    <input
      ref={inputRef} id={id} class={classes("hb-field hb-focus-always", isMonospaced && "hb-field-mono")} {...(isSecret ? { type: "password" as const } : { type: "text" as const })} autocomplete="off" spellcheck={false} autocapitalize="off"
      aria-label={label} aria-invalid={isInvalid || undefined} placeholder={placeholder} disabled={!isEnabled} value={value}
      onInput={(event) => onInput(event.currentTarget.value)} onKeyDown={(event) => onKeyDown(keys, event)} onFocus={() => onFocusChange?.(true)} onBlur={() => onFocusChange?.(false)}
    />
  );
}

/** What a stored key shows. The page is only told that there is one, never the key itself. */
const STORED = "\u2022".repeat(12);

/**
 * A key. `draft` is what the user typed since, or undefined for the stored one. Typing over the dots starts a new key, and
 * emptying them asks for the stored one to be removed.
 */
export function HubSecretField({ draft, isStored, onInput, ...field }: Omit<FieldProps, "value"> & { draft: string | undefined; isStored: boolean }): JSX.Element {
  const showsStored = draft === undefined && isStored;
  return (
    <span class="hb-secret" onFocusCapture={(event) => { if (showsStored) (event.target as HTMLInputElement).select(); }}>
      <HubTextField {...field} isSecret value={showsStored ? STORED : (draft ?? "")} onInput={(value) => onInput(showsStored ? value.replaceAll("\u2022", "") : value)} />
    </span>
  );
}

export interface HubFramedFieldProps extends FieldProps {
  icon?: SymbolName;
  /** A search field over a whole page has a larger one. */
  iconSize?: number;
  isSecret?: boolean;
  class?: string;
  inputRef?: Ref<HTMLInputElement>;
  /** After the text, inside the frame: a count, a button. */
  children?: ComponentChildren;
}

/** A one-line field whose frame also holds a symbol, a count or a button. The ring is the frame's, while the text has the focus. */
export function HubFramedField({ label, value, placeholder, icon, iconSize = 13, isInvalid = false, isEnabled = true, isMonospaced = false, isSecret = false, class: className, id, inputRef, onInput, onFocusChange, children, ...keys }: HubFramedFieldProps): JSX.Element {
  return (
    <label class={classes("hb-field hb-framed", isMonospaced && "hb-framed-mono", className)} aria-disabled={!isEnabled || undefined} {...(isInvalid ? { "data-invalid": "" } : {})}>
      {icon && <Icon name={icon} size={iconSize} />}
      <input
        ref={inputRef} id={id} {...(isSecret ? { type: "password" as const } : { type: "text" as const })} autocomplete="off" spellcheck={false} autocapitalize="off" aria-label={label} aria-invalid={isInvalid || undefined} placeholder={placeholder} disabled={!isEnabled} value={value}
        onInput={(event) => onInput(event.currentTarget.value)} onKeyDown={(event) => onKeyDown(keys, event)} onFocus={() => onFocusChange?.(true)} onBlur={() => onFocusChange?.(false)}
      />
      {children}
    </label>
  );
}

/** Hidden while it is typed, with an eye for a look at what was pasted (`PickyHubVaultSecretField`). A stored key is `HubSecretField`'s. */
export function HubHiddenField(field: Omit<HubFramedFieldProps, "icon" | "iconSize" | "isSecret" | "isMonospaced" | "children">): JSX.Element {
  const [isShown, setShown] = useState(false);
  return (
    <HubFramedField {...field} isMonospaced isSecret={!isShown}>
      <HubGlyphButton icon={isShown ? "eye.slash" : "eye"} size={13} label={t(isShown ? "vault.field.token.hide" : "vault.field.token.show")} isEnabled={field.isEnabled !== false} onPress={() => setShown(!isShown)} />
    </HubFramedField>
  );
}

export interface HubTextAreaProps extends FieldProps {
  /** The least and the most it is high, in lines (`PickyHubTextArea`) ... */
  lines?: readonly [least: number, most: number];
  /** ... or its text in points at every text size (a `TextEditor` with a frame). Return then starts a line and is not the dialog's. */
  heights?: readonly [least: number, most: number];
  /** Takes the cursor when it appears with a number here, and again when the number changes. */
  focusKey?: number | undefined;
  /** With the cursor, all of the text is selected, as for a name about to be replaced. Else the cursor stands at its end. */
  selectsAll?: boolean;
  textClass?: string | undefined;
  /** The room above and below the text, where `textClass` gives it another padding than the frame's. */
  insets?: number;
  inputRef?: Ref<HTMLTextAreaElement>;
}

/** The room above and below the text of a box, for a frame that Swift gives with it. */
export const TEXT_INSETS = 16;

/** A box that grows with its text between two heights, then scrolls. Return submits, or presses the dialog's default button; Alt+Return starts a line. */
export function HubTextArea({ lines = [1, 1], heights, isMonospaced = false, textClass, insets = TEXT_INSETS, onSubmit, ...box }: HubTextAreaProps): JSX.Element {
  const [least, most] = heights ? heights.map((height) => px(height + insets)) : lines.map((count) => `calc(${count} * 1lh + ${px(insets)})`);
  return <TextBox {...box} class={classes("hb-field hb-area hb-focus-always", isMonospaced && "hb-area-mono", textClass)} heights={[least!, most!]} returnStartsLine={heights !== undefined} onSubmit={onSubmit && (() => onSubmit())} />;
}
