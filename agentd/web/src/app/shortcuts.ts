/**
 * Keyboard shortcuts of the wide layout, for a computer's browser (docs/remote-pwa-plan.md "폰에서 바뀌는 것"). The shell
 * asks `shortcutFor` on every keydown and acts only on what it returns; anything else goes on to the page and the browser
 * untouched, so the browser's and the system's own shortcuts (⌘N, ⌘W, ⌘T, ⌘F, ⌘L, Ctrl+Tab ...) keep working.
 *
 * - ⌘K (Ctrl+K off Apple systems): the quick switcher. A chord types nothing, so it also works from the composer.
 * - ⌥↑ / ⌥↓: the previous or next room in the list, as before.
 * - `/`: into the composer. `?`: the shortcut list. Both are characters, so they never fire while focus is in a field.
 * - Nothing fires while an input method is composing (Korean): those keys belong to the syllable being built.
 * - Esc does not stop a running Pickle here: it already closes sheets and menus.
 */
export type ShortcutAction = "quickSwitch" | "previousRoom" | "nextRoom" | "focusComposer" | "help";

export interface ShortcutKey {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing: boolean;
  /** 229 for a keydown an input method handles; Safari reports one after compositionend. */
  keyCode?: number;
}

export interface ShortcutContext {
  /** macOS or iPadOS: ⌘ is the command key, and Ctrl+K belongs to text fields (delete to the end of the line). */
  apple: boolean;
  /** Focus is in a text field, a text area or editable content. */
  typing: boolean;
  /** A sheet, menu or dialog is open; its own keys come first. */
  dialogOpen: boolean;
}

export function shortcutFor(event: ShortcutKey, context: ShortcutContext): ShortcutAction | null {
  if (event.isComposing || event.keyCode === 229) return null;
  if (context.dialogOpen) return null;
  const { metaKey, ctrlKey, altKey, shiftKey } = event;
  if (event.key.toLowerCase() === "k" && !altKey && !shiftKey && (context.apple ? metaKey && !ctrlKey : ctrlKey && !metaKey)) {
    return "quickSwitch";
  }
  if (altKey && !metaKey && !ctrlKey && !shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
    return event.key === "ArrowUp" ? "previousRoom" : "nextRoom";
  }
  if (context.typing || metaKey || ctrlKey || altKey) return null;
  // `?` is Shift+/ on most layouts, so Shift is allowed; `/` itself comes without it.
  if (event.key === "/" && !shiftKey) return "focusComposer";
  if (event.key === "?") return "help";
  return null;
}

/** Whether keys typed now go into text: a text field, a text area, a select, or editable content. */
export function isTextEntry(element: { tagName: string; type?: string; isContentEditable?: boolean } | null): boolean {
  if (!element) return false;
  const tag = element.tagName.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return !NON_TEXT_INPUTS.has((element.type ?? "text").toLowerCase());
  return element.isContentEditable === true;
}

const NON_TEXT_INPUTS = new Set(["button", "checkbox", "radio", "submit", "reset", "range", "color", "file", "image"]);

/** Apple systems, where ⌘ is the command key. iPadOS reports itself as a Mac. */
export function isApplePlatform(platform: string, userAgent: string): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform || userAgent);
}

/** The shortcut as the help sheet prints it: ⌘K on Apple systems, Ctrl+K elsewhere. */
export function quickSwitchKeyLabel(apple: boolean): string {
  return apple ? "⌘K" : "Ctrl+K";
}

/** The row the arrows land on in a list of `count`, wrapping at either end; -1 with nothing to choose. */
export function movedIndex(current: number, count: number, step: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0) return step === 1 ? 0 : count - 1;
  return (current + step + count) % count;
}
