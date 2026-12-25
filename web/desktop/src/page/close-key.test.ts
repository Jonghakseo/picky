import { expect, it } from "vitest";
import { isCloseKey } from "./close-key";

const press = (key: string, code: string, more: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {}) =>
  isCloseKey({ key, code, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, ...more });

// parity: P07-010
it("is Ctrl with the W key or with the letter, in either layout and with Caps Lock", () => {
  expect([press("w", "KeyW"), press("W", "KeyW"), press("\u3148", "KeyW"), press("Process", "KeyW")]).toEqual([true, true, true, true]);
  // Dvorak has the letter on another key; French has another letter on this one.
  expect([press("w", "Comma"), press("\u3148", "Unidentified"), press("z", "KeyW")]).toEqual([true, true, true]);
});

// parity: P07-010
it("is nothing without Ctrl, with another modifier, or on another key", () => {
  expect(press("w", "KeyW", { ctrlKey: false })).toBe(false);
  for (const modifier of ["altKey", "shiftKey", "metaKey"] as const) expect(press("w", "KeyW", { [modifier]: true }), modifier).toBe(false);
  expect([press("e", "KeyE"), press("\u3137", "KeyE"), press(",", "Comma")]).toEqual([false, false, false]);
});
