/** Recordable shortcuts (`PickyShortcutSpec`, `PickyShortcutConflictPolicy`). Modifier values are the settings file's own numbers. */
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import type { SymbolName } from "../../../icon/Icon";

export type Shortcut = AppSettings["pushToTalkShortcut"];
export const SHORTCUT_ROLES = ["pushToTalk", "quickInput", "focusPickle"] as const;
export type ShortcutRole = (typeof SHORTCUT_ROLES)[number];
export const SHORTCUT_SETTING = { pushToTalk: "pushToTalkShortcut", quickInput: "quickInputShortcut", focusPickle: "focusPickleShortcut" } as const satisfies Record<ShortcutRole, keyof AppSettings>;

/** In the order they are drawn. */
const MODIFIERS: readonly { flag: number; label: string; icon: SymbolName }[] = [
  { flag: 8_388_608, label: "fn", icon: "globe" },
  { flag: 262_144, label: "control", icon: "control" },
  { flag: 524_288, label: "option", icon: "option" },
  { flag: 131_072, label: "shift", icon: "shift" },
  { flag: 1_048_576, label: "command", icon: "command" },
];
const COMMAND = 1_048_576;

/** macOS virtual key codes, the numbers the settings file uses on every system (`PickyShortcutKeyCodeMap`). */
const KEY_LABELS: Readonly<Record<number, string>> = {
  0: "A", 11: "B", 8: "C", 2: "D", 14: "E", 3: "F", 5: "G", 4: "H", 34: "I", 38: "J", 40: "K", 37: "L", 46: "M", 45: "N", 31: "O", 35: "P", 12: "Q", 15: "R", 1: "S", 17: "T", 32: "U", 9: "V", 13: "W", 7: "X", 16: "Y", 6: "Z",
  29: "0", 18: "1", 19: "2", 20: "3", 21: "4", 23: "5", 22: "6", 26: "7", 28: "8", 25: "9",
  27: "-", 24: "=", 33: "[", 30: "]", 41: ";", 39: "'", 43: ",", 47: ".", 44: "/", 42: "\\", 50: "`",
  48: "tab", 49: "space", 51: "delete", 123: "\u2190", 124: "\u2192", 125: "\u2193", 126: "\u2191",
  122: "F1", 120: "F2", 99: "F3", 118: "F4", 96: "F5", 97: "F6", 98: "F7", 100: "F8", 101: "F9", 109: "F10", 103: "F11", 111: "F12",
};

export interface KeyCap {
  label: string;
  icon?: SymbolName;
  /** Read out when the label alone is not enough. */
  spoken?: string;
}

/** The caps of a shortcut; none for one that cannot be named. A double tap shows its key twice. */
export function keyCaps(shortcut: Shortcut): KeyCap[] {
  const modifiers = (flags: number): KeyCap[] => MODIFIERS.filter(({ flag }) => (flags & flag) !== 0).map(({ label, icon }) => ({ label, icon }));
  switch (shortcut.kind) {
    case "modifierCombo": {
      const key = shortcut.keyCode === undefined ? undefined : KEY_LABELS[shortcut.keyCode];
      return [...modifiers(shortcut.modifiers), ...(key ? [{ label: key }] : [])];
    }
    case "doubleTapModifier": {
      const [cap] = modifiers(shortcut.modifiers);
      return cap ? [cap, cap] : [];
    }
    case "physicalModifierChord": return shortcut.physicalKeys.map((key) => (key === "leftCommand" ? { label: "left", icon: "command", spoken: "left Command" } : { label: "right", icon: "command", spoken: "right Command" }));
  }
}

/** Whether pressing one would also be the start of the other. */
export function conflicts(one: Shortcut, other: Shortcut): boolean {
  if (one.kind === "modifierCombo" && other.kind === "modifierCombo") return one.modifiers === other.modifiers && one.keyCode === other.keyCode;
  if (one.kind === "physicalModifierChord" && other.kind === "physicalModifierChord") return new Set([...one.physicalKeys, ...other.physicalKeys]).size === new Set(one.physicalKeys).size && new Set(one.physicalKeys).size === new Set(other.physicalKeys).size;
  const modifiersAlone = (shortcut: Shortcut): number | undefined => {
    if (shortcut.kind === "physicalModifierChord") return shortcut.physicalKeys.length > 0 ? COMMAND : 0;
    return shortcut.kind === "modifierCombo" && shortcut.keyCode !== undefined ? undefined : shortcut.modifiers;
  };
  const [left, right] = [modifiersAlone(one), modifiersAlone(other)];
  return left !== undefined && left === right;
}

export function isUsable(shortcut: Shortcut): boolean {
  if (shortcut.kind === "modifierCombo") return shortcut.modifiers !== 0 || shortcut.keyCode !== undefined;
  if (shortcut.kind === "doubleTapModifier") return MODIFIERS.filter(({ flag }) => (shortcut.modifiers & flag) !== 0).length === 1;
  return shortcut.physicalKeys.includes("leftCommand") && shortcut.physicalKeys.includes("rightCommand");
}

export type ShortcutRefusal = "shortcutInvalid" | "shortcutConflict";

/** Why `proposed` cannot be the shortcut of `role`, or undefined. */
export function shortcutRefusal(proposed: Shortcut, role: ShortcutRole, current: Readonly<Record<ShortcutRole, Shortcut>>): ShortcutRefusal | undefined {
  if (!isUsable(proposed)) return "shortcutInvalid";
  return SHORTCUT_ROLES.some((other) => other !== role && conflicts(proposed, current[other])) ? "shortcutConflict" : undefined;
}
