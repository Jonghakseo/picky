import { describe, expect, it } from "vitest";
import table from "../../shortcuts.json";
import { readBindings, shortcutFor, type KeyPress, type Shortcut } from "./shortcuts";

const press = (code: string, ...held: Array<"ctrl" | "alt" | "shift" | "meta">): KeyPress => ({ code, ctrlKey: held.includes("ctrl"), altKey: held.includes("alt"), shiftKey: held.includes("shift"), metaKey: held.includes("meta") });
const row = (more: Partial<Shortcut>): Shortcut => ({ mac: "", what: "test", windows: null, ...more });

describe("the shipped table", () => {
  const actionOf = (event: KeyPress) => { const found = shortcutFor(event); return found && [found.action, found.number].filter((value) => value !== undefined).join(" "); };

  // parity: P05-063, P05-064, P05-067, P05-068, P05-070, P05-074
  it("puts Ctrl where the Mac has Command, by the physical key", () => {
    expect([press("KeyW", "ctrl"), press("Digit3", "ctrl"), press("BracketRight", "ctrl", "shift"), press("KeyK", "ctrl"), press("Escape"), press("NumpadEnter")].map(actionOf))
      .toEqual(["closeCard", "openNumber 3", "openNext", "armPickle", "escape", "focusComposer"]);
  });

  it("takes a letter as the layout types it, and by the key's place where the layout types no Latin letter", () => {
    const typed = (key: string, code: string) => actionOf({ ...press(code, "ctrl"), key });
    // QWERTY, the key marked W on a French keyboard, the Korean and the Russian layout.
    expect([typed("w", "KeyW"), typed("w", "KeyZ"), typed("\u3148", "KeyW"), typed("\u0446", "KeyW"), typed("k", "KeyK")]).toEqual(["closeCard", "closeCard", "closeCard", "closeCard", "armPickle"]);
    // Ctrl+Z of a French keyboard and Ctrl+, of Dvorak are on the key where QWERTY has W; digits go by the key.
    expect([typed("z", "KeyW"), typed(",", "KeyW"), typed("&", "Digit1")]).toEqual([undefined, undefined, "openNumber 1"]);
  });

  // parity: P05-068, P19-047
  it("takes a chord only with exactly its modifiers", () => {
    expect([press("KeyW"), press("KeyW", "ctrl", "shift"), press("KeyW", "ctrl", "alt"), press("KeyW", "meta"), press("Numpad3", "ctrl"), press("BracketRight", "ctrl")].map(actionOf)).toEqual(Array(6).fill(undefined));
  });

  it("leaves keys Windows gives another meaning alone", () => {
    expect([press("KeyN", "ctrl"), press("KeyR", "ctrl"), press("KeyE", "ctrl"), press("Backspace", "ctrl"), press("KeyP", "ctrl"), press("Tab", "shift")].map(actionOf)).toEqual(Array(6).fill(undefined));
  });

  it("says why wherever it binds nothing", () => {
    expect(table.shortcuts.filter((shortcut) => shortcut.windows === null && !shortcut.collision).map(({ what }) => what)).toEqual([]);
  });
});

describe("a changed table", () => {
  it("is what the page follows", () => {
    const { bindings, hintKey } = readBindings([row({ action: "archivePickle", windows: "Ctrl+Shift+Backspace" }), row({ action: "showNumbers", windows: "Alt" }), row({ action: "closeCard", windows: null })]);
    expect([shortcutFor(press("Backspace", "ctrl", "shift"), bindings)?.action, hintKey, shortcutFor(press("KeyW", "ctrl"), bindings)]).toEqual(["archivePickle", "Alt", undefined]);
  });

  it("with a mistake is refused by name", () => {
    expect(() => readBindings([row({ action: "closeCard", windows: "Strg+W" })])).toThrow('cannot read "Strg+W"');
    expect(() => readBindings([row({ action: "closeCrad", windows: "Ctrl+W" })])).toThrow('no action "closeCrad"');
    expect(() => readBindings([row({ action: "openNumber", windows: "Ctrl+1" })])).toThrow("range");
  });
});
