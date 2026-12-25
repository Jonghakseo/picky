/**
 * Ctrl+W, which closes a window that belongs to one Pickle (`PickyPanelKeyboardShortcut.isCloseWindowShortcut`, with Ctrl for Command). The
 * physical key counts wherever the layout puts the letter, and so does the letter wherever the layout puts the key.
 */
const LETTERS: ReadonlySet<string> = new Set(["w", "\u3148"]);

export function isCloseKey({ code, key, ctrlKey, altKey, shiftKey, metaKey }: Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">): boolean {
  return ctrlKey && !altKey && !shiftKey && !metaKey && (code === "KeyW" || LETTERS.has(key.toLowerCase()));
}
