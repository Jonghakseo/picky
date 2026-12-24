/** Text input in the Hub's frame (`PickyHubInputChrome`, `PickyHubTextArea`, `PickySettingsFieldChrome`). */
import type { JSX, Ref } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { classes, useHub } from "./environment";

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

/** Return and Esc belong to an input method while it composes (Korean, Japanese). Chrome reports the key that ends it as 229. */
export const isComposingKey = (event: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean => event.isComposing || event.keyCode === 229;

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

/** A box that grows with its text between two heights, then scrolls. Return submits; Shift or Alt with Return starts a line. */
export function HubTextArea({ label, value, placeholder, lines, isInvalid = false, isEnabled = true, textClass, id, onInput, onSubmit, onCancel, onFocusChange }: Omit<FieldProps, "isMonospaced"> & { lines: readonly [least: number, most: number]; textClass?: string }): JSX.Element {
  const box = useRef<HTMLTextAreaElement>(null);
  const { fontScale, contentWidth } = useHub();
  useLayoutEffect(() => {
    const node = box.current!;
    const style = getComputedStyle(node);
    const [line, around] = [parseFloat(style.lineHeight), parseFloat(style.paddingTop) * 2 + parseFloat(style.borderTopWidth) * 2];
    node.style.height = "0";
    const text = node.scrollHeight - parseFloat(style.paddingTop) * 2;
    node.style.height = `${Math.min(Math.max(text, line * lines[0]), line * lines[1]) + around}px`;
  }, [value, placeholder, fontScale, contentWidth, lines[0], lines[1]]);
  return (
    <textarea
      ref={box} id={id} class={classes("hb-field hb-area hb-focus-always", textClass)} rows={1} spellcheck={false} aria-label={label} aria-invalid={isInvalid || undefined} placeholder={placeholder} disabled={!isEnabled} value={value}
      onInput={(event) => onInput(event.currentTarget.value)} onFocus={() => onFocusChange?.(true)} onBlur={() => onFocusChange?.(false)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.altKey && !isComposingKey(event)) {
          event.preventDefault();
          document.execCommand("insertLineBreak");
        } else if (!(event.key === "Enter" && event.shiftKey)) onKeyDown({ ...(onSubmit ? { onSubmit } : {}), ...(onCancel ? { onCancel } : {}) }, event);
      }}
    />
  );
}
