/** Small pieces the page, its tabs and its dialogs share. */
import type { ComponentChildren, JSX, Ref } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../../icon/Icon";
import { Markdown } from "../../../room/markdown/Markdown";
import { onRadioGroupKeyDown } from "../../../use-dialog";
import { classes } from "../../components/environment";
import { HubTextArea, isComposingKey } from "../../components/fields";
import { COPIED_MS } from "../constants";
import { matchRanges } from "../model/transcript";

/** The time, read again at this pace while `isRunning`. */
export function useNow(everyMs: number, isRunning: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!isRunning) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs, isRunning]);
  return now;
}

/** True for a moment after `mark`, for a symbol that turns into a check. */
export function useCopied(): [isCopied: boolean, mark: () => void] {
  const [copies, setCopies] = useState(0);
  const [isCopied, setCopied] = useState(false);
  useEffect(() => {
    if (copies === 0) return;
    setCopied(true);
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copies]);
  return [isCopied, () => setCopies((count) => count + 1)];
}

/** Written text (notes, feedback, a report) as Markdown with tables and links. Selecting crosses its blocks. */
export function Reading({ text, onOpenLink }: { text: string; onOpenLink: (url: string) => void }): JSX.Element {
  return <Markdown class="hm-reading hb-selectable" text={text} onOpenExternal={onOpenLink} />;
}

export function Marked({ text, query }: { text: string; query: string }): JSX.Element {
  const parts: ComponentChildren[] = [];
  let from = 0;
  for (const [start, end] of matchRanges(text, query)) {
    parts.push(text.slice(from, start), <mark key={start}>{text.slice(start, end)}</mark>);
    from = end;
  }
  return <>{parts}{text.slice(from)}</>;
}

export const Note = ({ text, tone = "tertiary" }: { text: string; tone?: "tertiary" | "warning" | "danger" | "secondary" }): JSX.Element => <p class={`hm-note hb-tone-${tone}`}>{text}</p>;
export const Label = ({ text }: { text: string }): JSX.Element => <h3 class="hm-label">{text}</h3>;

/** A quiet 32 point button with a gray fill under the pointer (`PickyHubInboxQuietIconButton`). */
export function QuietIconButton({ icon, label, isEnabled = true, buttonRef, onPress, ...rest }: { icon: SymbolName; label: string; isEnabled?: boolean; buttonRef?: Ref<HTMLButtonElement>; onPress: () => void; "aria-haspopup"?: "menu"; "aria-expanded"?: boolean }): JSX.Element {
  return <button ref={buttonRef} type="button" class="hm-quiet hb-focus" aria-label={label} title={label} disabled={!isEnabled} onClick={onPress} {...rest}><Icon name={icon} size={12} /></button>;
}

/** Words that act, at caption size: "Edit", "Add", "Read Again". */
export function SmallLink({ title, isQuiet = false, onPress }: { title: string; isQuiet?: boolean; onPress: () => void }): JSX.Element {
  return <button type="button" class={classes("hm-small-link hb-focus", isQuiet && "hm-small-link-quiet")} onClick={onPress}>{title}</button>;
}

export interface FramedFieldProps {
  label: string;
  value: string;
  placeholder?: string;
  icon?: SymbolName;
  class?: string;
  inputRef?: Ref<HTMLInputElement>;
  onInput: (value: string) => void;
  onSubmit?: () => void;
  /** After the text, inside the frame. */
  children?: ComponentChildren;
}
/** A one-line field whose frame also holds a symbol, a count or a button. */
export function FramedField({ label, value, placeholder = label, icon, class: className, inputRef, onInput, onSubmit, children }: FramedFieldProps): JSX.Element {
  return (
    <div class={classes("hm-framed", className)}>
      {icon && <Icon name={icon} size={11} />}
      <input
        ref={inputRef} type="text" autocomplete="off" spellcheck={false} aria-label={label} placeholder={placeholder} value={value} onInput={(event) => onInput(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !onSubmit || isComposingKey(event)) return;
          event.preventDefault();
          event.stopPropagation();
          onSubmit();
        }}
      />
      {children}
    </div>
  );
}

/** `HubTextArea` that takes the cursor when it appears, and again when `focusKey` changes. */
export function FocusedArea({ focusKey = 0, selectsAll = false, class: className, ...area }: Parameters<typeof HubTextArea>[0] & { focusKey?: number | undefined; selectsAll?: boolean; class?: string }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  // After the dialog has put the focus on its close button.
  useEffect(() => {
    const node = box.current!.querySelector("textarea")!;
    node.focus({ preventScroll: true });
    node.setSelectionRange(selectsAll ? 0 : node.value.length, node.value.length);
  }, [focusKey]);
  return <div ref={box} class={className}><HubTextArea {...area} /></div>;
}

/** A title, its control, and a hint under it (`PickyHubVaultField`). */
export function Field({ title, hint, children }: { title: string; hint?: string; children: ComponentChildren }): JSX.Element {
  return <div class="hm-field"><h3>{title}</h3>{children}{hint && <Note text={hint} />}</div>;
}

export const RadioGroup = ({ label, class: className, children }: { label: string; class?: string; children: ComponentChildren }): JSX.Element => <div class={classes("hm-radios", className)} role="radiogroup" aria-label={label} onKeyDown={onRadioGroupKeyDown}>{children}</div>;

/** One of a short list. `isPlain` draws it without a frame, inside a confirmation. */
export function Radio({ title, detail, isOn, isPlain = false, onChoose }: { title: string; detail: string; isOn: boolean; isPlain?: boolean; onChoose: () => void }): JSX.Element {
  return (
    <button type="button" role="radio" class={classes("hm-radio hb-focus", isPlain && "hm-radio-plain")} aria-checked={isOn} tabIndex={isOn ? 0 : -1} onClick={onChoose}>
      <Icon name={isOn ? "largecircle.fill.circle" : "circle"} size={13} />
      <span><span class="hm-radio-title">{title}</span><span class="hm-radio-detail">{detail}</span></span>
    </button>
  );
}

export interface Segment<Value extends string> {
  value: Value;
  title: string;
  isEnabled?: boolean;
}
/** Segments as wide as their words, one of which may be off (`PickyHubVaultSegmentedControl`). */
export function Segments<Value extends string>({ label, options, value, onChange }: { label: string; options: readonly Segment<Value>[]; value: Value; onChange: (value: Value) => void }): JSX.Element {
  return (
    <div class="hm-segments" role="radiogroup" aria-label={label} onKeyDown={onRadioGroupKeyDown}>
      {options.map((option) => <button key={option.value} type="button" role="radio" class="hb-focus" aria-checked={option.value === value} tabIndex={option.value === value ? 0 : -1} disabled={option.isEnabled === false} onClick={() => onChange(option.value)}>{option.title}</button>)}
    </div>
  );
}

export const DialogButtons = ({ children }: { children: ComponentChildren }): JSX.Element => <footer class="hm-dialog-buttons">{children}</footer>;
export const DialogTitle = ({ title, note }: { title: string; note?: string }): JSX.Element => <header class="hm-dialog-title"><h2>{title}</h2>{note && <Note text={note} />}</header>;
