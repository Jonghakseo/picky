import { describe, expect, it } from "vitest";

import { readFileSync } from "node:fs";

import { PREVIEW_BESIDE_ROOM_MIN_WIDTH, SIDE_COLUMN_MIN_WIDTH, isWideLayout, neighbourRoom, previewBesideRoom } from "./layout";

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
  /** A touch device whose window fills its screen, as an installed app or a phone browser does. */
  const device = (width: number, height: number) => ({ viewportWidth: width, screenWidth: width, screenHeight: height, finePointer: false });
  /** A browser on a computer, with a mouse or trackpad. */
  const computer = (viewportWidth: number, screenWidth: number, screenHeight: number) => ({ viewportWidth, screenWidth, screenHeight, finePointer: true });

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
    expect(isWideLayout(computer(1280, 1440, 900))).toBe(true);
    expect(isWideLayout(computer(1100, 1440, 900))).toBe(true);
  });

  it("splits a computer whose display scaling makes the screen small in CSS px", () => {
    // 1280x800 at 150%: the short side reads 533.
    expect(isWideLayout(computer(853, 853, 533))).toBe(true);
  });

  it("keeps one column in a browser window too narrow for the list and a room", () => {
    expect(isWideLayout(computer(640, 1440, 900))).toBe(false);
    // iPad Split View: a third of the screen.
    expect(isWideLayout({ viewportWidth: 320, screenWidth: 1024, screenHeight: 1366, finePointer: false })).toBe(false);
  });
});

describe("a file preview beside the room or in its place", () => {
  it("opens beside the room from a 1200px window, so the conversation stays on screen", () => {
    expect(PREVIEW_BESIDE_ROOM_MIN_WIDTH).toBe(1200);
    expect(previewBesideRoom(1200, true)).toBe(true);
    expect(previewBesideRoom(1440, true)).toBe(true);
  });

  it("takes the room's place on a narrower wide window and on one column", () => {
    expect(previewBesideRoom(1199, true)).toBe(false);
    expect(previewBesideRoom(1024, true)).toBe(false);
    // A phone turned sideways is wider than 1200 on some tablets' one-column cases, but one column never splits.
    expect(previewBesideRoom(1366, false)).toBe(false);
  });
});

describe("the side column's width in code and in CSS", () => {
  it("is the one room-wide.css turns the drawer into a column at", () => {
    const css = readFileSync(new URL("../../../ui/src/room/styles/room-wide.css", import.meta.url), "utf8");
    const columns = [...css.matchAll(/@media \(min-width: (\d+)px\)/g)].map((match) => Number(match[1]));
    expect(columns).toContain(SIDE_COLUMN_MIN_WIDTH);
    expect(css).toMatch(new RegExp(`third column from ${SIDE_COLUMN_MIN_WIDTH}px[^]*?@media \\(min-width: ${SIDE_COLUMN_MIN_WIDTH}px\\)`));
  });
});
