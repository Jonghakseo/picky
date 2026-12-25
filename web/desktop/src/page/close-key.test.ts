import { expect, it } from "vitest";
import { isCloseKey } from "./close-key";

const press = (key: string, code: string, more: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {}) =>
  isCloseKey({ key, code, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, ...more });

// parity: P07-010
it("is Ctrl with the letter W, also with Caps Lock and where French and Dvorak have it", () => {
  expect([press("w", "KeyW"), press("W", "KeyW"), press("w", "KeyZ"), press("w", "Comma")]).toEqual([true, true, true, true]);
});

// parity: P07-010
it("is the W key where the layout has no Latin letter there: Korean, Russian, Greek, and an input method at work", () => {
  expect([press("\u3148", "KeyW"), press("\u0446", "KeyW"), press("\u03c2", "KeyW"), press("Process", "KeyW")]).toEqual([true, true, true, true]);
});

// Not as on the Mac (contracts/windows-parity/differences.jsonl): P19-046
it("is not the W key where the layout types something else there: Ctrl+Z on a French keyboard undoes", () => {
  expect([press("z", "KeyW"), press("Z", "KeyW"), press(",", "KeyW")]).toEqual([false, false, false]);
});

// parity: P07-010
it("is nothing without Ctrl, with another modifier, or on another key", () => {
  expect(press("w", "KeyW", { ctrlKey: false })).toBe(false);
  for (const modifier of ["altKey", "shiftKey", "metaKey"] as const) expect(press("w", "KeyW", { [modifier]: true }), modifier).toBe(false);
  expect([press("e", "KeyE"), press("\u3137", "KeyE"), press(",", "Comma")]).toEqual([false, false, false]);
});
