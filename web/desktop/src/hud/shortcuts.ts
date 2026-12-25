/** The keys of the HUD page while it has the keyboard. Which key does what is data: web/desktop/shortcuts.json. */
import { useLayoutEffect, useRef } from "preact/hooks";
import { commandKey } from "@ui/text-box/keys";
import table from "../../shortcuts.json";
import { hudTokens } from "../tokens";

export const SHORTCUT_ACTIONS = [
  "openNumber", "openPrevious", "openNext", "closeCard", "escape", "focusComposer", "armPickle", "toggleNotify", "archivePickle", "textLarger", "textSmaller", "textReset", "showNumbers", "restoreQueue", "openReport",
] as const;
export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number];

export interface Shortcut {
  mac: string;
  what: string;
  action?: string | null;
  windows: string | null;
}

/**
 * What a key press has to be. Digits and signs go by the physical key. A letter is the one the layout types, and the key's place where
 * the layout types no Latin letter (Korean, Russian): Ctrl+Z of a French keyboard is on the key where others have W, and stays an undo.
 */
interface Binding {
  action: ShortcutAction;
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** For `openNumber`. */
  number?: number;
}

const CODES: Readonly<Record<string, string>> = { "[": "BracketLeft", "]": "BracketRight", "+": "Equal", "-": "Minus", Enter: "Enter", Esc: "Escape", Backspace: "Backspace", Up: "ArrowUp", Down: "ArrowDown", Tab: "Tab" };

function codeOf(key: string): string | undefined {
  if (/^[A-Z]$/.test(key)) return `Key${key}`;
  return /^[0-9]$/.test(key) ? `Digit${key}` : CODES[key];
}

/** Throws for a key it cannot read, naming the row: a typo in the table must not pass for "not bound". */
export function readBindings(shortcuts: readonly Shortcut[]): { bindings: Binding[]; hintKey: string | undefined } {
  const bindings: Binding[] = [];
  let hintKey: string | undefined;
  const parse = (text: string, row: Shortcut): Omit<Binding, "action"> => {
    const parts = text.replace(/\+\+$/, "+Plus").split("+").map((part) => (part === "Plus" ? "+" : part));
    const code = codeOf(parts.at(-1)!);
    const modifiers = parts.slice(0, -1);
    if (!code || modifiers.some((modifier) => !["Ctrl", "Alt", "Shift"].includes(modifier))) throw new Error(`shortcuts.json: cannot read "${text}" for "${row.what}"`);
    return { code, ctrl: modifiers.includes("Ctrl"), alt: modifiers.includes("Alt"), shift: modifiers.includes("Shift") };
  };
  for (const row of shortcuts) {
    const action = SHORTCUT_ACTIONS.find((known) => known === row.action);
    if (row.action && !action) throw new Error(`shortcuts.json: there is no action "${row.action}"`);
    if (!action || row.windows === null) continue;
    if (action === "showNumbers") {
      hintKey = { Ctrl: "Control", Alt: "Alt", Shift: "Shift" }[row.windows];
      if (!hintKey) throw new Error(`shortcuts.json: "${row.windows}" cannot be held for "${row.what}"`);
    } else if (action === "openNumber") {
      const first = /^(.*)1 to \1(9)$/.exec(row.windows)?.[1];
      if (first === undefined) throw new Error(`shortcuts.json: "${row.windows}" has to be a range like "Ctrl+1 to Ctrl+9"`);
      for (let number = 1; number <= 9; number += 1) bindings.push({ action, ...parse(`${first}${number}`, row), number });
    } else bindings.push({ action, ...parse(row.windows, row) });
  }
  return { bindings, hintKey };
}

const { bindings: BINDINGS, hintKey: HINT_KEY } = readBindings(table.shortcuts);

/** The keys of an action as the table writes them, for tooltips; undefined where nothing is bound. */
export function shortcutText(action: ShortcutAction): string | undefined {
  return table.shortcuts.find((row) => row.action === action)?.windows ?? undefined;
}

export type KeyPress = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"> & Partial<Pick<KeyboardEvent, "key">>;

/** The press as a binding names it. */
function pressed({ key, code }: KeyPress): string {
  // The keypad's Enter is an Enter.
  if (code === "NumpadEnter") return "Enter";
  const typed = key === undefined ? undefined : commandKey({ key, code });
  if (typed === undefined || !/^[ -~]$/.test(typed)) return code;
  if (/^[a-z]$/.test(typed)) return `Key${typed.toUpperCase()}`;
  // A sign on a key where another layout has a letter (Dvorak's comma) is no letter.
  return /^Key[A-Z]$/.test(code) ? "" : code;
}

export function shortcutFor(event: KeyPress, bindings: readonly Binding[] = BINDINGS): Binding | undefined {
  if (event.metaKey) return undefined;
  // "+" needs Shift on most layouts.
  const code = pressed(event);
  return bindings.find((binding) => binding.code === code && binding.ctrl === event.ctrlKey && binding.alt === event.altKey && (binding.shift === event.shiftKey || (code === "Equal" && binding.ctrl)));
}

export interface ShortcutHandlers {
  /** Runs an action and says whether it did anything; a key that did nothing keeps its own meaning. */
  run(action: ShortcutAction, context: { editing: Element | null; number?: number }): boolean;
  showNumbers(shown: boolean): void;
}

const EDITABLE = "input, textarea, select, [contenteditable]";

export function useShortcuts(handlers: ShortcutHandlers): void {
  const latest = useRef(handlers);
  latest.current = handlers;
  useLayoutEffect(() => {
    let hint: ReturnType<typeof setTimeout> | undefined;
    const cancelHint = (): void => { clearTimeout(hint); hint = undefined; };
    const release = (): void => { cancelHint(); latest.current.showNumbers(false); };
    const down = (event: KeyboardEvent): void => {
      if (event.key === HINT_KEY) {
        if (!event.repeat) hint ??= setTimeout(() => latest.current.showNumbers(true), hudTokens.commandShortcutHint.revealDelay);
        return;
      }
      // A quick chord never flashes the numbers; ones already shown stay.
      cancelHint();
      // While a syllable is composed every key is the input method's.
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const binding = shortcutFor(event);
      if (!binding) return;
      const editing = event.target instanceof Element ? event.target.closest(EDITABLE) : null;
      if (latest.current.run(binding.action, { editing, ...(binding.number ? { number: binding.number } : {}) })) event.preventDefault();
    };
    const up = (event: KeyboardEvent): void => { if (event.key === HINT_KEY) release(); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    return () => {
      cancelHint();
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
    };
  }, []);
}
