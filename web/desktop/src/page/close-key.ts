/**
 * Ctrl+W, which closes a window that belongs to one Pickle (`PickyPanelKeyboardShortcut.isCloseWindowShortcut`, with Ctrl for Command): the
 * letter, wherever the layout puts it. The physical key counts only where the layout has no Latin letters (Korean, Russian, Greek) or an
 * input method keeps the letter to itself. Not as on the Mac, where it always counts: on a French keyboard that key is Z, and Ctrl+Z undoes.
 */
const LETTERS: ReadonlySet<string> = new Set(["w", "\u3148"]);
const typesAscii = (key: string): boolean => /^[ -~]$/.test(key);

export function isCloseKey({ code, key, ctrlKey, altKey, shiftKey, metaKey }: Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">): boolean {
  return ctrlKey && !altKey && !shiftKey && !metaKey && (LETTERS.has(key.toLowerCase()) || (code === "KeyW" && !typesAscii(key)));
}
