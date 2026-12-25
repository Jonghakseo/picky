/**
 * A box to write in that grows with its text between two heights and then scrolls (`PickyGrowingTextEditor`, `PickyIMETextView`), without a
 * frame of its own: Quick Input, the Hub's conversation, and its forms. keys.ts has the meaning of its keys.
 */
import type { CSSProperties, JSX, Ref } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { TextHistory, type TextState } from "./history";
import { historyAction, isComposingKey, isReturn, returnAction } from "./keys";

export interface TextBoxProps {
  /** A text from outside takes the place of what is there and its undo history, but never while an input method composes. */
  value: string;
  onInput: (value: string) => void;
  /** Read out. The placeholder only shows. */
  label: string;
  description?: string;
  placeholder?: string | undefined;
  class?: string;
  id?: string | undefined;
  style?: CSSProperties;
  /** CSS lengths, with the padding: never lower, and past the second one it scrolls. */
  heights: readonly [least: string, most: string];
  /** For paragraphs: Return starts a line, Ctrl+Return submits. */
  returnStartsLine?: boolean;
  /** Where Return submits, Shift with it starts a line as Alt does: the Hub's conversation. */
  shiftStartsLine?: boolean;
  /** Without one Return goes on to the dialog's default button. */
  onSubmit?: ((value: string) => void) | undefined;
  /** Without one Esc goes on to what is around the box. */
  onCancel?: (() => void) | undefined;
  onFocusChange?: ((isFocused: boolean) => void) | undefined;
  isInvalid?: boolean;
  /** Off, its text can still be selected and copied. */
  isEnabled?: boolean;
  /** Takes the cursor when it appears with a number here, and again when the number changes. */
  focusKey?: number | undefined;
  /** With the cursor, all of the text is selected, as for a name about to be replaced. Else the cursor stands at its end. */
  selectsAll?: boolean;
  inputRef?: Ref<HTMLTextAreaElement> | undefined;
}

const stateOf = (node: HTMLTextAreaElement): TextState => ({ text: node.value, start: node.selectionStart, end: node.selectionEnd });
type Press = Pick<KeyboardEvent, "shiftKey" | "altKey" | "ctrlKey" | "metaKey">;
/** How long an input method has to hand a Return on, and for how long the same press may still arrive: no hand presses twice in it. */
const HANDING_ON_MS = 20;
const SAME_PRESS_MS = 80;
const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]$/;

export function TextBox(props: TextBoxProps): JSX.Element {
  const { value, label, description, placeholder, class: className, id, style, heights, isInvalid = false, isEnabled = true, focusKey, inputRef } = props;
  const box = useRef<HTMLTextAreaElement>(null);
  /** The element that has had its first text: this component's ref is called anew at every drawing. */
  const drawn = useRef<HTMLTextAreaElement>(undefined);
  const history = useRef(new TextHistory());
  /** What the box held before the change that is under way. */
  const before = useRef<TextState | undefined>(undefined);
  const isComposing = useRef(false);
  /** A Return that an input method took: it ends the text it composes, and may then hand the Return on. */
  const taken = useRef<Press | undefined>(undefined);
  /** When a Return of an input method was answered. The same press can come once more, as a key or as a line break. */
  const answeredAt = useRef(-Infinity);
  const isOwnBreak = useRef(false);
  const current = useRef(props);
  current.current = props;

  useLayoutEffect(() => {
    const node = box.current!;
    if (isComposing.current || node.value === value) return;
    node.value = value;
    history.current.clear();
  }, [value]);
  // After a dialog has given the focus to its first control.
  useEffect(() => {
    if (focusKey === undefined) return;
    const node = box.current!;
    node.focus({ preventScroll: true });
    node.setSelectionRange(current.current.selectsAll ? 0 : node.value.length, node.value.length);
  }, [focusKey]);

  const put = (state: TextState | undefined): void => {
    if (!state) return;
    const node = box.current!;
    node.value = state.text;
    node.setSelectionRange(state.start, state.end);
    current.current.onInput(state.text);
  };
  /** True when the Return was the box's. */
  const onReturn = (press: Press): boolean => {
    const { returnStartsLine = false, shiftStartsLine = false, onSubmit } = current.current;
    const action = returnAction(press, returnStartsLine);
    if (action === "newLine" || (action === "submitOwn" && shiftStartsLine)) {
      isOwnBreak.current = true;
      document.execCommand("insertLineBreak");
      isOwnBreak.current = false;
    }
    else if (action === "submit" || action === "submitOwn") {
      if (!onSubmit) return action === "submitOwn";
      onSubmit(box.current!.value);
    }
    return true;
  };
  const answer = (press: Press): void => {
    taken.current = undefined;
    answeredAt.current = performance.now();
    // Submitting may draw the box anew, which the event at hand is still in.
    setTimeout(() => { if (box.current) onReturn(press); });
  };
  const isSamePress = (): boolean => performance.now() - answeredAt.current < SAME_PRESS_MS;
  const onKeyDown = (event: KeyboardEvent): void => {
    const { onCancel } = current.current;
    const isOn = !box.current!.readOnly;
    if (isComposingKey(event)) {
      if (isReturn(event) && isOn && !current.current.returnStartsLine) taken.current = event;
      return;
    }
    const step = historyAction(event);
    if (isReturn(event)) {
      taken.current = undefined;
      // In a box for paragraphs a Return is never the dialog's.
      if (!isOn || !(isSamePress() || onReturn(event) || current.current.returnStartsLine)) return;
    } else if (event.key === "Escape" && onCancel) onCancel();
    else if (step && isOn) put(history.current.step(step, stateOf(box.current!)));
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const onBeforeInput = (event: InputEvent): void => {
    if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
      event.preventDefault();
      return put(history.current.step(event.inputType === "historyUndo" ? "undo" : "redo", stateOf(box.current!)));
    }
    // The Return that ended a composition comes back as a line break when the input method did not need it, as for Korean. One that chose a
    // candidate does not.
    const isBreak = !isOwnBreak.current && !event.isComposing && (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph");
    if (isBreak && (taken.current || isSamePress())) {
      event.preventDefault();
      if (taken.current) answer(taken.current);
      return;
    }
    before.current = stateOf(box.current!);
  };
  const onInput = (event: InputEvent): void => {
    const node = box.current!;
    if (before.current) history.current.record(before.current, stateOf(node), event.inputType, Date.now(), event.isComposing);
    before.current = undefined;
    current.current.onInput(node.value);
  };
  const onCompositionEnd = (event: CompositionEvent): void => {
    isComposing.current = false;
    if (current.current.value !== box.current!.value) current.current.onInput(box.current!.value);
    const press = taken.current;
    if (!press) return;
    // Hangul has no candidates to choose with Return, and not every input method hands it on.
    setTimeout(() => {
      if (taken.current !== press) return;
      taken.current = undefined;
      if (HANGUL.test(event.data)) answer(press);
    }, HANDING_ON_MS);
  };
  return (
    <textarea
      ref={(node) => {
        // Before the first drawing, so that a filled box opens with its height and at its top.
        if (node && drawn.current !== node) {
          node.value = value;
          // As an attribute: the property wants a boolean, which the types do not know.
          node.setAttribute("autocorrect", "off");
          drawn.current = node;
        }
        box.current = node;
        if (typeof inputRef === "function") inputRef(node);
        else if (inputRef) inputRef.current = node;
      }}
      id={id} class={className} rows={1} spellcheck={false} autocapitalize="off" autocomplete="off"
      aria-label={label} aria-description={description} aria-invalid={isInvalid || undefined} aria-disabled={!isEnabled || undefined} readOnly={!isEnabled} placeholder={placeholder}
      style={{ ...style, fieldSizing: "content", minHeight: heights[0], maxHeight: heights[1], overflowY: "auto" }}
      onKeyDown={onKeyDown} onBeforeInput={onBeforeInput} onInput={onInput}
      onCompositionStart={() => { isComposing.current = true; }} onCompositionEnd={onCompositionEnd}
      onFocus={() => props.onFocusChange?.(true)} onBlur={() => props.onFocusChange?.(false)}
    />
  );
}
