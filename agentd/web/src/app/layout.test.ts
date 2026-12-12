import { describe, expect, it } from "vitest";

import { isWideLayout, neighbourRoom } from "./layout";

describe("moving between rooms with Option-arrows", () => {
  const order = ["main", "s1", "s2"];

  it("opens the next or previous room in list order and stops at the ends", () => {
    expect(neighbourRoom(order, "s1", 1)).toBe("s2");
    expect(neighbourRoom(order, "s1", -1)).toBe("main");
    expect(neighbourRoom(order, "s2", 1)).toBeUndefined();
    expect(neighbourRoom(order, "main", -1)).toBeUndefined();
  });

  it("starts from the top or bottom when no listed room is open", () => {
    expect(neighbourRoom(order, undefined, 1)).toBe("main");
    expect(neighbourRoom(order, "hidden-by-filter", -1)).toBe("s2");
    expect(neighbourRoom([], undefined, 1)).toBeUndefined();
  });
});

describe("one column or the list beside the room", () => {
  /** A window filling its screen, as an installed app or a phone browser is. */
  const device = (width: number, height: number) => ({ viewportWidth: width, screenWidth: width, screenHeight: height });

  it("keeps one column on a phone, upright or turned sideways", () => {
    expect(isWideLayout(device(390, 844))).toBe(false);
    expect(isWideLayout(device(844, 390))).toBe(false); // iPhone 14
    expect(isWideLayout(device(932, 430))).toBe(false); // iPhone Pro Max
    expect(isWideLayout(device(915, 412))).toBe(false); // Galaxy S Ultra
    expect(isWideLayout(device(882, 344))).toBe(false); // Galaxy Z Fold cover screen
  });

  it("splits an unfolded Galaxy Z Fold either way round", () => {
    expect(isWideLayout(device(708, 823))).toBe(true); // Fold6
    expect(isWideLayout(device(823, 708))).toBe(true);
    expect(isWideLayout(device(750, 832))).toBe(true); // Fold7
    expect(isWideLayout(device(832, 750))).toBe(true);
  });

  it("splits a tablet and a laptop browser window, even a short one", () => {
    expect(isWideLayout(device(1024, 768))).toBe(true);
    expect(isWideLayout({ viewportWidth: 1280, screenWidth: 1440, screenHeight: 900 })).toBe(true);
    expect(isWideLayout({ viewportWidth: 1100, screenWidth: 1440, screenHeight: 900 })).toBe(true);
  });

  it("keeps one column in a browser window too narrow for the list and a room", () => {
    expect(isWideLayout({ viewportWidth: 640, screenWidth: 1440, screenHeight: 900 })).toBe(false);
    // iPad Split View: a third of the screen.
    expect(isWideLayout({ viewportWidth: 320, screenWidth: 1024, screenHeight: 1366 })).toBe(false);
  });
});
