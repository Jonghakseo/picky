import { describe, expect, it } from "vitest";

import { toolImageDisplaySize } from "./image-box";

describe("toolImageDisplaySize", () => {
  // The same cases as the Mac's (PickyTests/PickyToolImageBubbleTests.swift), so both draw an image at one size.
  it.each([
    ["a landscape screenshot fills the width", [2880, 1800], [280, 175]],
    ["a tall image fits the height", [1000, 4000], [55, 220]],
    ["a small image shows at point size", [200, 120], [100, 60]],
    ["an icon stays easy to tap", [32, 32], [48, 48]],
  ])("%s", (_name, [width, height], [shownWidth, shownHeight]) => {
    expect(toolImageDisplaySize({ width: width!, height: height! })).toEqual({ width: shownWidth, height: shownHeight });
  });
});
