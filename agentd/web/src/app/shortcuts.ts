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
  /** The physical key, for ⌘K while an input source such as Korean reports another letter. */
  code?: string;
}

export interface ShortcutContext {
  /** macOS or iPadOS: ⌘ is the command key, and Ctrl+K belongs to text fields (delete to the end of the line). */
  apple: boolean;
  /** Focus is in a text field, a text area or editable content (app/app-update.ts `isTextEntry`, the reload's rule too). */
  typing: boolean;
  /** A sheet, menu or dialog is open; its own keys come first. */
  dialogOpen: boolean;
  /** `/` and `?` are on (app/keyboard-prefs.ts); WCAG 2.1.4 lets them be turned off. */
  singleKeys: boolean;
}

/**
 * The K of ⌘K. A Latin letter is taken as the layout types it, so Colemak's or Dvorak's K position (`e`, `t`) keeps
 * its own shortcut (Ctrl+E is the address bar's search). Only a non-Latin key, such as a Hangul letter from a Korean
 * input source, falls back to the physical K key.
 */
function isQuickSwitchKey(event: ShortcutKey): boolean {
  if (/^[a-z]$/i.test(event.key)) return event.key.toLowerCase() === "k";
  return event.key.length === 1 && event.code === "KeyK";
}

export function shortcutFor(event: ShortcutKey, context: ShortcutContext): ShortcutAction | null {
  if (event.isComposing || event.keyCode === 229) return null;
  if (context.dialogOpen) return null;
  const { metaKey, ctrlKey, altKey, shiftKey } = event;
  if (isQuickSwitchKey(event) && !altKey && !shiftKey && (context.apple ? metaKey && !ctrlKey : ctrlKey && !metaKey)) {
    return "quickSwitch";
  }
  if (altKey && !metaKey && !ctrlKey && !shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
    return event.key === "ArrowUp" ? "previousRoom" : "nextRoom";
  }
  if (!context.singleKeys || context.typing || metaKey || ctrlKey || altKey) return null;
  // Shift is allowed for both: `?` is Shift+/ on a US layout, and `/` itself is Shift+7 on German and other layouts.
  if (event.key === "/") return "focusComposer";
  if (event.key === "?") return "help";
  return null;
}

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
