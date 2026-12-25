import { describe, expect, it } from "vitest";
import { activityWindow, bubbleWindow, capturePillWindow, dismissWindow, displayAt, guidePillWindow, mascotWindow, questionPanelWindow, quickInputRoom, quickInputWindow, resizedQuestionPanel, stopPillWindow, toPage, toPhysical, type Display } from "./displays";
import { belongsToDisplay, mascotAtTarget, mascotBeside } from "./placement";
import { bottom, midX, right, type Rect } from "./rect";

/** 150% in the middle, 100% to its left and higher (negative corner), 175% upright to its right; the taskbar is 48 px at each scale. */
const display = (id: string, x: number, y: number, width: number, height: number, scale: number): Display => ({
  id, scale, frame: { x, y, width, height }, workArea: { x, y, width, height: height - 48 * scale },
});
const MAIN = display("main", 0, 0, 2880, 1800, 1.5);
const LEFT = display("left", -1920, -300, 1920, 1080, 1);
const UPRIGHT = display("upright", 2880, -200, 1440, 2560, 1.75);
const ALL = [MAIN, LEFT, UPRIGHT];

const isInside = (inner: Rect, outer: Rect): boolean => inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && right(inner) <= right(outer) + 1 && bottom(inner) <= bottom(outer) + 1;

describe("windows on displays with their own scale and corner", () => {
  // parity: P15-022, P16-064, P16-065
  it("finds the display under a point, and the nearest beside a gap", () => {
    expect([{ x: 0, y: 0 }, { x: -1, y: -300 }, { x: 2880, y: 2359 }].map((point) => displayAt(ALL, point)?.id)).toEqual(["main", "left", "upright"]);
    expect(displayAt(ALL, { x: -500, y: 1200 })?.id).toBe("left");
    expect(displayAt(ALL, { x: 1000, y: -40 })?.id).toBe("main");
    expect(displayAt([], { x: 0, y: 0 })).toBeUndefined();
  });

  // parity: P16-064
  it.each(ALL)("goes to the page's pixels and back on $id", (one) => {
    const point = { x: one.frame.x + 333, y: one.frame.y + 777 };
    const back = toPhysical(one, toPage(one, point));
    expect(back.x).toBeCloseTo(point.x, 9);
    expect(back.y).toBeCloseTo(point.y, 9);
  });

  // parity: P15-018, P16-063
  it.each(ALL)("puts the mascot 30 right of and 20 below the pointer on $id, in that display's pixels", (one) => {
    const pointer = { x: one.frame.x + 400, y: one.frame.y + 500 };
    const window = mascotWindow(one, mascotBeside(toPage(one, pointer)));
    expect(Math.abs(midX(window) - pointer.x - 30 * one.scale)).toBeLessThanOrEqual(1);
    expect(Math.abs(window.y + window.height / 2 - pointer.y - 20 * one.scale)).toBeLessThanOrEqual(1);
  });

  // parity: P15-076
  it("keeps a window's size while it follows the pointer by fractions of a pixel", () => {
    const sizes = Array.from({ length: 40 }, (_, step) => bubbleWindow(UPRIGHT, { x: 200 + step * 0.37, y: 300 + step * 0.21 }, { width: 201, height: 47 }).rect);
    expect(new Set(sizes.map(({ width, height }) => `${width} ${height}`)).size).toBe(1);
    // The card and 6 px of clear room around it.
    expect(sizes[0]).toMatchObject({ width: Math.ceil(213 * 1.75), height: Math.ceil(59 * 1.75) });
  });

  // parity: P15-070, P15-071, P15-073
  it.each(ALL)("flips bubbles at every edge of $id and never leaves it", (one) => {
    const [width, height] = [one.frame.width / one.scale, one.frame.height / one.scale];
    const sides = [[100, 300], [width - 40, 300], [100, height - 10], [width - 40, height - 10]].map(([x, y]) => bubbleWindow(one, { x, y }, { width: 280, height: 120 }));
    expect(sides.map(({ side }) => side)).toEqual(["bottomRight", "bottomLeft", "topRight", "topLeft"]);
    expect(sides.every(({ rect }) => isInside(rect, one.frame))).toBe(true);
    expect(activityWindow(one, { x: 100, y: 300 }, { width: 200, height: 60 }).side).toBe("topRight");
  });

  // parity: P16-031, P15-178, P15-179, P15-110
  it.each(ALL)("hangs the pills at the top centre of $id", (one) => {
    const middle = midX(one.frame);
    for (const window of [stopPillWindow(one), guidePillWindow(one), capturePillWindow(one)]) expect(Math.abs(midX(window) - middle)).toBeLessThanOrEqual(1);
    expect(stopPillWindow(one).y).toBe(one.frame.y + 64 * one.scale);
    expect(guidePillWindow(one).y).toBe(stopPillWindow(one).y);
    expect(capturePillWindow(one)).toMatchObject({ y: one.frame.y + 56 * one.scale, width: 420 * one.scale, height: 48 * one.scale });
    // The stop pill draws 4 px around 28 px of capsule: 6 px below that.
    expect(guidePillWindow(one, { x: 100, y: -4, width: 160, height: 36 }).y).toBe(Math.round(one.frame.y + (64 + 32 + 6) * one.scale));
  });

  // parity: P15-148
  it("puts the control that clears drawings low in the middle of the work area", () => {
    const window = dismissWindow(LEFT);
    expect(midX(window)).toBe(midX(LEFT.frame));
    expect(window.y + window.height / 2).toBeCloseTo(-300 + (1080 - 48) * 0.85, 0);
  });
});

describe("Quick Input's window", () => {
  const card = { width: 342, height: 70 };

  // parity: P14-137, P14-144
  it.each(ALL)("opens 18 right of and 12 below the pointer on $id", (one) => {
    const pointer = { x: 200, y: 400 };
    const window = quickInputWindow(one, pointer, card);
    const corner = toPage(one, window);
    expect(corner.x + 6).toBeCloseTo(218, 0);
    expect(corner.y + 6).toBeCloseTo(412, 0);
  });

  // parity: P14-137
  it("goes to the pointer's left where the right side has no room, and stays above the taskbar", () => {
    const flipped = quickInputWindow(LEFT, { x: 1900, y: 400 }, card);
    expect(right(flipped)).toBe(-1920 + 1900 - 18 + 6);
    const low = quickInputWindow(MAIN, { x: 200, y: 1190 }, card);
    expect(bottom(low)).toBe(bottom(MAIN.workArea));
  });

  // parity: P14-145, P14-167
  it("grows upward: the lower edge stays where a one-line card put it", () => {
    const [small, tall] = [card, { width: 342, height: 254 }].map((size) => quickInputWindow(UPRIGHT, { x: 300, y: 700 }, size));
    expect(Math.abs(bottom(small) - bottom(tall))).toBeLessThanOrEqual(1);
    expect(tall.y).toBeLessThan(small.y);
  });

  // parity: P14-160
  it("knows the room above the pointer", () => {
    expect(quickInputRoom(LEFT, { x: 10, y: 130 })).toEqual({ screenHeight: 1032, above: 100 });
    expect(quickInputRoom(LEFT, { x: 10, y: 5 }).above).toBe(0);
  });
});

describe("the question panel (`PickyMainQuestionPanelPolicyTests`)", () => {
  const isCentred = (one: Display, rect: Rect): boolean => Math.abs(midX(rect) - midX(one.workArea)) <= 1 && Math.abs(rect.y - one.workArea.y - (bottom(one.workArea) - bottom(rect))) <= 1;

  // parity: P14-174, P14-177
  it("opens in the middle of the work area and takes at most 70% of its height", () => {
    for (const one of ALL) {
      const rect = questionPanelWindow(one, { width: 380, height: 300 });
      expect(isCentred(one, rect) && isInside(rect, one.workArea), one.id).toBe(true);
      expect([rect.width, rect.height]).toEqual([380 * one.scale, 300 * one.scale]);
    }
    expect(questionPanelWindow(LEFT, { width: 380, height: 900 }).height).toBe(Math.ceil(1032 * 0.7));
  });

  // parity: P14-179
  it("stays in the middle until it was dragged; then its upper edge stays, above the taskbar", () => {
    const taller = { width: 380, height: 400 };
    expect(isCentred(MAIN, questionPanelWindow(MAIN, taller))).toBe(true);
    const dragged = { ...questionPanelWindow(MAIN, { width: 380, height: 300 }), x: 90, y: 60 };
    expect(resizedQuestionPanel(MAIN, dragged, taller)).toEqual({ x: 90, y: 60, width: 570, height: 600 });
    const low = resizedQuestionPanel(MAIN, { ...dragged, y: 1400 }, taller);
    expect(bottom(low)).toBe(bottom(MAIN.workArea));
  });
});

describe("pointing", () => {
  // parity: P15-054
  it("stops 8 right of and 12 below the spot, at least 20 inside the display", () => {
    const size = { width: 800, height: 600 };
    expect(mascotAtTarget({ x: 100, y: 100 }, size)).toEqual({ x: 108, y: 112 });
    expect(mascotAtTarget({ x: 799, y: 599 }, size)).toEqual({ x: 780, y: 580 });
    expect(mascotAtTarget({ x: -30, y: -30 }, size)).toEqual({ x: 20, y: 20 });
  });

  // parity: P15-059, P16-065
  it("belongs to the display that holds the point, within a pixel, or whose frame was reported", () => {
    const frame = { x: 100, y: 200, width: 1440, height: 900 };
    expect(belongsToDisplay({ x: 99.5, y: 199.5 }, undefined, frame)).toBe(true);
    expect(belongsToDisplay({ x: -1000, y: -1000 }, { x: 200, y: 300, width: 1240, height: 700 }, frame)).toBe(true);
    expect(belongsToDisplay({ x: 3000, y: 3000 }, { x: 3000, y: 3000, width: 500, height: 500 }, frame)).toBe(false);
  });
});
