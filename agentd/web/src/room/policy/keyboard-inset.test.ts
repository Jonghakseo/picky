import { describe, expect, it } from "vitest";
import { keyboardInset } from "./keyboard-inset";

// An 852pt-tall phone with a 336pt keyboard, in a browser that leaves the page unscrolled (Chrome).
const screen = 852;
const keyboard = 336;

describe("keyboardInset", () => {
  it("is zero without a keyboard, zoomed or not", () => {
    expect(keyboardInset({ layoutHeight: screen, height: screen, offsetTop: 0, scale: 1 })).toBe(0);
    // Before the fix a pinch to 2x lifted the composer by 426 px over no keyboard at all.
    expect(keyboardInset({ layoutHeight: screen, height: screen / 2, offsetTop: 0, scale: 2 })).toBe(0);
    expect(keyboardInset({ layoutHeight: screen, height: screen / 2, offsetTop: 100, scale: 2 })).toBe(0);
  });

  it("lifts the composer by the keyboard less what the page already scrolled at scale 1", () => {
    expect(keyboardInset({ layoutHeight: screen, height: screen - keyboard, offsetTop: 0, scale: 1 })).toBe(keyboard);
    expect(keyboardInset({ layoutHeight: screen, height: screen - keyboard, offsetTop: 120, scale: 1 })).toBe(keyboard - 120);
  });

  it("zoomed in with the keyboard up, lifts by no more than the keyboard covers", () => {
    const scale = 16 / 14;
    const height = (screen - keyboard) / scale;
    // Before the fix: 852 - 451.5 = 401 px, 107 px above the keyboard.
    expect(keyboardInset({ layoutHeight: screen, height, offsetTop: 0, scale })).toBe(Math.round(keyboard / scale));
  });

  it("stays zero where iOS scrolled the page by the whole keyboard, zoomed or not", () => {
    expect(keyboardInset({ layoutHeight: 714, height: 384, offsetTop: 330, scale: 1 })).toBe(0);
    expect(keyboardInset({ layoutHeight: 714, height: 316, offsetTop: 398, scale: 1.23 })).toBe(0);
  });
});
