import { describe, expect, it } from "vitest";
import { availableRailLength, cardFrame, cardMaxHeight, clampedAnchor, railFrame, sideAt, toggledSide, verticalRailTop, type DockPosition } from "./placement";

const AREA = { width: 1440, height: 875 };
const at = (side: DockPosition["side"], anchorPercent = 22): DockPosition => ({ side, anchorPercent });
const RAIL = { width: 168, height: 300 };

describe("the rail", () => {
  // parity: P05-083, P05-084, P20-069
  it("starts 22% down, a whole point, 4 from the edge it is on", () => {
    expect(verticalRailTop(AREA, at("right"))).toBe(193);
    expect(railFrame(AREA, at("right"), RAIL)).toEqual({ x: 1268, y: 193, ...RAIL });
    expect(railFrame(AREA, at("left"), RAIL).x).toBe(4);
    expect(railFrame(AREA, at("bottom"), { width: 400, height: 66 })).toEqual({ x: 520, y: 805, width: 400, height: 66 });
    expect(railFrame(AREA, at("top"), { width: 400, height: 66 }).y).toBe(4);
  });

  // parity: P04-104, P05-095, P05-096
  it("may use the room below it, all but 192 of the height, and 720 of the width", () => {
    expect(availableRailLength(AREA, at("right"))).toBe(678);
    expect(availableRailLength(AREA, at("right", 1))).toBe(683);
    expect(availableRailLength(AREA, at("bottom"))).toBe(720);
    expect(availableRailLength({ width: 600, height: 800 }, at("top"))).toBe(562);
  });

  // parity: P05-089, P20-071
  it("keeps one rail width above the bottom edge", () => {
    expect(clampedAnchor(99, 800, 168)).toBeCloseTo(79);
    expect([clampedAnchor(-4, 800, 168), clampedAnchor(50, 800, 168)]).toEqual([1, 50]);
  });

  // parity: P05-086, P05-090
  it("changes sides past 40% and 60% and keeps its side between them", () => {
    expect([0.39, 0.4, 0.5, 0.6, 0.61].map((share) => sideAt(share * 1000, 1000, "right"))).toEqual(["left", "right", "right", "right", "right"]);
    expect([0.39, 0.5, 0.61].map((share) => sideAt(share * 1000, 1000, "top"))).toEqual(["top", "top", "bottom"]);
  });

  // parity: P05-092, P20-070
  it("turns to the nearer horizontal edge, and back to the right", () => {
    expect([toggledSide(at("right", 49)), toggledSide(at("left", 50)), toggledSide(at("top"))]).toEqual(["top", "bottom", "right"]);
  });
});

describe("the card", () => {
  const rail = railFrame(AREA, at("right"), RAIL);

  // parity: P02-105, P05-049, P05-170
  it("is 446 by 640, 10 from the rail toward the interior, tops aligned", () => {
    const tall = { width: 1440, height: 1200 };
    const right = railFrame(tall, at("right"), RAIL);
    expect(cardFrame(tall, at("right"), right)).toEqual({ x: right.x - 456, y: right.y, width: 446, height: 640 });
    const left = railFrame(tall, at("left"), RAIL);
    expect(cardFrame(tall, at("left"), left).x).toBe(left.x + 178);
    const bottom = railFrame(tall, at("bottom"), { width: 400, height: 66 });
    expect(cardFrame(tall, at("bottom"), bottom)).toEqual({ x: bottom.x - 23, y: bottom.y - 650, width: 446, height: 640 });
  });

  // parity: P02-106, P05-173, P05-177, P05-178, P20-078
  it("gets shorter on a low dock, never under 320, and keeps a chosen size within the screen", () => {
    expect(cardMaxHeight(AREA, at("right"), 168)).toBe(654);
    expect(cardMaxHeight(AREA, at("right", 60), 168)).toBe(322);
    expect(cardMaxHeight(AREA, at("right", 79), 168)).toBe(320);
    expect(cardMaxHeight(AREA, at("bottom"), 66)).toBe(583);
    expect(cardFrame(AREA, at("right"), rail, { width: 9_000, height: 9_000 })).toMatchObject({ width: 1224, height: 654 });
    expect(cardFrame(AREA, at("right"), rail, { width: 10, height: 10 })).toMatchObject({ width: 360, height: 320 });
  });

  // parity: P05-094
  it("never moves the rail, whatever its height", () => {
    expect(new Set([10, 22, 37.3, 61.9].map((percent) => Number.isInteger(verticalRailTop(AREA, at("right", percent)))))).toEqual(new Set([true]));
  });
});

