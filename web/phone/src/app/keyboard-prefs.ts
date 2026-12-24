/**
 * The wide layout's keyboard state the shell and the settings screen share: which keyboard sheet is open, and whether the
 * single-key shortcuts (`/` and `?`) are on. WCAG 2.1.4 asks that single-character shortcuts can be turned off: speech input
 * and screen reader keys can press them by accident. The choice stays on this device; the chords (⌘K, ⌥↑/⌥↓) stay on.
 */
import { signal } from "@preact/signals";
import type { KeyboardSheetKind } from "../screens/KeyboardSheets";

const SINGLE_KEYS_OFF = "picky.singleKeyShortcutsOff";

function load(): boolean {
  try {
    return globalThis.localStorage?.getItem(SINGLE_KEYS_OFF) !== "1";
  } catch {
    return true;
  }
}

/** `/` and `?` act outside a field. On unless turned off on this device. */
export const singleKeyShortcuts = signal(load());

export function setSingleKeyShortcuts(on: boolean): void {
  singleKeyShortcuts.value = on;
  try {
    if (on) globalThis.localStorage?.removeItem(SINGLE_KEYS_OFF);
    else globalThis.localStorage?.setItem(SINGLE_KEYS_OFF, "1");
  } catch {
    // Kept until the page reloads.
  }
}

/** The quick switcher or the shortcut list, opened by a key or from settings. */
export const keyboardSheet = signal<KeyboardSheetKind | null>(null);
