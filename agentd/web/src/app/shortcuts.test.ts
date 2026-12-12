import { describe, expect, it } from "vitest";

import { isApplePlatform, isTextEntry, movedIndex, shortcutFor, type ShortcutContext, type ShortcutKey } from "./shortcuts";

const key = (key: string, modifiers: Partial<ShortcutKey> = {}): ShortcutKey => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  ...modifiers,
});
const mac: ShortcutContext = { apple: true, typing: false, dialogOpen: false };
const windows: ShortcutContext = { apple: false, typing: false, dialogOpen: false };

describe("wide layout shortcuts", () => {
  it("opens the quick switcher with ⌘K on Apple systems and Ctrl+K elsewhere, from a field too", () => {
    expect(shortcutFor(key("k", { metaKey: true }), mac)).toBe("quickSwitch");
    expect(shortcutFor(key("K", { metaKey: true }), { ...mac, typing: true })).toBe("quickSwitch");
    expect(shortcutFor(key("k", { ctrlKey: true }), windows)).toBe("quickSwitch");
    expect(shortcutFor(key("k", { ctrlKey: true }), { ...windows, typing: true })).toBe("quickSwitch");
  });

  it("leaves Ctrl+K to a Mac text field and ⌘K-like chords with more modifiers to the browser", () => {
    expect(shortcutFor(key("k", { ctrlKey: true }), { ...mac, typing: true })).toBeNull();
    expect(shortcutFor(key("k", { metaKey: true }), windows)).toBeNull();
    expect(shortcutFor(key("k", { metaKey: true, shiftKey: true }), mac)).toBeNull();
    expect(shortcutFor(key("k", { ctrlKey: true, altKey: true }), windows)).toBeNull();
  });

  it("never takes the browser's or the system's own shortcuts", () => {
    for (const letter of ["n", "w", "t", "f", "l", "r", "p", "s", "1", "Tab"]) {
      expect(shortcutFor(key(letter, { metaKey: true }), mac), `⌘${letter}`).toBeNull();
      expect(shortcutFor(key(letter, { ctrlKey: true }), windows), `Ctrl+${letter}`).toBeNull();
      expect(shortcutFor(key(letter, { metaKey: true, shiftKey: true }), mac), `⇧⌘${letter}`).toBeNull();
    }
    expect(shortcutFor(key("ArrowLeft", { altKey: true }), windows)).toBeNull();
    expect(shortcutFor(key("Escape"), mac)).toBeNull();
  });

  it("moves to the composer with / and shows the list with ?, only outside a field", () => {
    expect(shortcutFor(key("/"), mac)).toBe("focusComposer");
    expect(shortcutFor(key("?", { shiftKey: true }), mac)).toBe("help");
    expect(shortcutFor(key("/"), { ...mac, typing: true })).toBeNull();
    expect(shortcutFor(key("?", { shiftKey: true }), { ...mac, typing: true })).toBeNull();
    expect(shortcutFor(key("/", { metaKey: true }), mac)).toBeNull();
    expect(shortcutFor(key("/", { ctrlKey: true }), windows)).toBeNull();
  });

  it("does nothing while an input method is composing, whatever the key", () => {
    for (const event of [key("k", { metaKey: true }), key("/"), key("?"), key("ArrowDown", { altKey: true })]) {
      expect(shortcutFor({ ...event, isComposing: true }, mac)).toBeNull();
      // Safari's keydown after compositionend.
      expect(shortcutFor({ ...event, keyCode: 229 }, mac)).toBeNull();
    }
  });

  it("leaves every key to an open sheet or menu", () => {
    const open = { ...mac, dialogOpen: true };
    expect(shortcutFor(key("k", { metaKey: true }), open)).toBeNull();
    expect(shortcutFor(key("/"), open)).toBeNull();
    expect(shortcutFor(key("ArrowDown", { altKey: true }), open)).toBeNull();
  });

  it("keeps ⌥↑ / ⌥↓ for the previous and next room, from the composer too", () => {
    expect(shortcutFor(key("ArrowUp", { altKey: true }), mac)).toBe("previousRoom");
    expect(shortcutFor(key("ArrowDown", { altKey: true }), { ...mac, typing: true })).toBe("nextRoom");
    expect(shortcutFor(key("ArrowDown", { altKey: true, shiftKey: true }), mac)).toBeNull();
    expect(shortcutFor(key("ArrowDown"), mac)).toBeNull();
  });
});

describe("what counts as typing", () => {
  it("is a text field, a text area, a select or editable content, not a button or a checkbox", () => {
    expect(isTextEntry({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTextEntry({ tagName: "INPUT", type: "search" })).toBe(true);
    expect(isTextEntry({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isTextEntry({ tagName: "SELECT" })).toBe(true);
    expect(isTextEntry({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isTextEntry({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isTextEntry({ tagName: "BUTTON" })).toBe(false);
    expect(isTextEntry({ tagName: "BODY", isContentEditable: false })).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });
});

describe("platform and list movement", () => {
  it("tells Apple systems by platform, iPadOS included", () => {
    expect(isApplePlatform("MacIntel", "")).toBe(true);
    expect(isApplePlatform("iPad", "")).toBe(true);
    expect(isApplePlatform("Win32", "")).toBe(false);
    expect(isApplePlatform("Linux x86_64", "")).toBe(false);
    expect(isApplePlatform("", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)")).toBe(true);
  });

  it("wraps the arrows at either end of the quick switcher's list", () => {
    expect(movedIndex(0, 3, 1)).toBe(1);
    expect(movedIndex(2, 3, 1)).toBe(0);
    expect(movedIndex(0, 3, -1)).toBe(2);
    expect(movedIndex(0, 0, 1)).toBe(-1);
  });
});
