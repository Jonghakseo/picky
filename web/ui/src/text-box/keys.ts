/** What keys mean in a box to write in, the same in every one (`PickyFormFieldKeys`, `PickyIMENSTextView`). The Mac's Command is Ctrl here. */

type Press = Pick<KeyboardEvent, "shiftKey" | "altKey" | "ctrlKey" | "metaKey">;

/** Return, Esc and the arrows belong to an input method while it composes (Korean, Japanese). Chrome reports the key that ends it as 229. */
export const isComposingKey = (event: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean => event.isComposing || event.keyCode === 229;

/**
 * The key a command was pressed with: what the layout types there, so Ctrl+W is the key marked W also on a French keyboard, where it lies
 * elsewhere. Where the layout types no ASCII character (Korean, Russian, Greek), the key's place says which letter it is.
 */
export function commandKey(event: Pick<KeyboardEvent, "key" | "code">): string {
  const key = event.key.toLowerCase();
  return /^[ -~]$/.test(key) ? key : /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : key;
}

/** The keypad's Enter too, and the press an input method reports as "Process". */
export const isReturn = (event: Pick<KeyboardEvent, "key" | "code">): boolean => event.key === "Enter" || event.code === "Enter" || event.code === "NumpadEnter";

/**
 * - `submit`: the box's own submit, or the default button of its dialog when it has none.
 * - `submitOwn`: only a submit of its own.
 */
export type ReturnAction = "submit" | "submitOwn" | "newLine" | "nothing";

/**
 * Return by itself submits and Alt+Return starts a line. In a box for paragraphs Return starts a line, also with Shift or Alt, and
 * Ctrl+Return submits. Any other chord does nothing.
 */
export function returnAction({ shiftKey, altKey, ctrlKey, metaKey }: Press, startsLine = false): ReturnAction {
  const held = [shiftKey, altKey, ctrlKey || metaKey].filter(Boolean).length;
  if (held > 1) return "nothing";
  if (startsLine) return ctrlKey || metaKey ? "submit" : "newLine";
  if (held === 0) return "submit";
  return altKey ? "newLine" : shiftKey ? "submitOwn" : "nothing";
}

/** Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y, by the key's place: in Hangul mode its letter is another one. */
export function historyAction({ code, key, shiftKey, altKey, ctrlKey, metaKey }: Press & Pick<KeyboardEvent, "code" | "key">): "undo" | "redo" | undefined {
  if (altKey || !(ctrlKey || metaKey)) return undefined;
  const letter = /^[a-z]$/i.test(key) ? key.toLowerCase() : code.replace(/^Key/, "").toLowerCase();
  if (letter === "z") return shiftKey ? "redo" : "undo";
  return letter === "y" && !shiftKey ? "redo" : undefined;
}
