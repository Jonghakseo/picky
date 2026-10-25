import { describe, expect, it } from "vitest";
import { clampAnnotation } from "./annotation-validation.js";

const screenshotSize = { width: 100, height: 80 };

describe("annotation validation", () => {
  it("clamps every supported shape to the selected screenshot while preserving spotlight", () => {
    expect(clampAnnotation({ id: "rect", shape: "rect", x: 90, y: 70, w: 30, h: 20, spotlight: true, label: "  Save  " }, screenshotSize)).toMatchObject({ x: 90, y: 70, w: 10, h: 10, spotlight: true, label: "Save", clamped: true });
    expect(clampAnnotation({ id: "line", shape: "line", x1: -2, y1: 5, x2: 120, y2: 100, spotlight: false }, screenshotSize)).toMatchObject({ x1: 0, y1: 5, x2: 100, y2: 80, spotlight: false, clamped: true });
  });

  it("clamps every PATH endpoint and control point", () => {
    expect(clampAnnotation({
      id: "path",
      shape: "path",
      commands: [
        { type: "move", x: -10, y: 10 },
        { type: "cubic", c1x: 20, c1y: -20, c2x: 120, c2y: 40, x: 110, y: 90 },
      ],
    }, screenshotSize)).toMatchObject({
      commands: [
        { type: "move", x: 0, y: 10 },
        { type: "cubic", c1x: 20, c1y: 0, c2x: 100, c2y: 40, x: 100, y: 80 },
      ],
      clamped: true,
    });
  });

  it("requires geometry appropriate to each shape", () => {
    expect(() => clampAnnotation({ id: "line", shape: "line", x1: 1, y1: 2, x2: 3 }, screenshotSize)).toThrow("y2 must be a finite number");
    expect(() => clampAnnotation({ id: "rect", shape: "rect", x: 1, y: 2, w: -1, h: 3 }, screenshotSize)).toThrow("dimensions must be non-negative");
    expect(() => clampAnnotation({ id: "path", shape: "path", commands: [{ type: "move", x: 1, y: 1 }] }, screenshotSize)).toThrow("2 to 32 commands");
    expect(() => clampAnnotation({ id: "path", shape: "path", commands: [{ type: "move", x: 1, y: 1 }, { type: "line", x: 2, y: 2 }], spotlight: true }, screenshotSize)).toThrow("does not support spotlight");
  });

  it("clamps a rect carrying a translation body and keeps its label and spotlight", () => {
    expect(clampAnnotation({ id: "rect", shape: "rect", x: 90, y: 70, w: 30, h: 20, text: "  번역\n두 줄  ", label: "제목", spotlight: true }, screenshotSize))
      .toMatchObject({ x: 90, y: 70, w: 10, h: 10, text: "번역\n두 줄", label: "제목", spotlight: true, clamped: true });
  });

  it("keeps an in-place replaceText on a rect and rejects it when empty or on other shapes", () => {
    expect(clampAnnotation({ id: "rect", shape: "rect", x: 1, y: 1, w: 20, h: 8, replaceText: "  시작하기  ", text: "설명" }, screenshotSize))
      .toMatchObject({ replaceText: "시작하기", text: "설명" });
    expect(() => clampAnnotation({ id: "rect", shape: "rect", x: 1, y: 1, w: 2, h: 2, replaceText: "   " }, screenshotSize)).toThrow("rect replaceText requires");
    expect(() => clampAnnotation({ id: "line", shape: "line", x1: 1, y1: 2, x2: 3, y2: 4, replaceText: "번역" }, screenshotSize)).toThrow("line does not support replaceText");
  });

  it("rejects an empty or oversized rect body instead of drawing a bare rectangle", () => {
    expect(() => clampAnnotation({ id: "rect", shape: "rect", x: 1, y: 1, w: 2, h: 2, text: "   " }, screenshotSize)).toThrow("rect text requires");
    expect(() => clampAnnotation({ id: "rect", shape: "rect", x: 1, y: 1, w: 2, h: 2, text: "가".repeat(501) }, screenshotSize)).toThrow("rect text requires");
  });

  it("rejects a translation body on shapes that cannot render one", () => {
    expect(() => clampAnnotation({ id: "line", shape: "line", x1: 1, y1: 2, x2: 3, y2: 4, text: "번역" }, screenshotSize)).toThrow("line does not support text");
    expect(() => clampAnnotation({
      id: "path",
      shape: "path",
      commands: [{ type: "move", x: 1, y: 1 }, { type: "line", x: 2, y: 2 }],
      text: "번역",
    }, screenshotSize)).toThrow("path does not support text");
  });
  it("passes a guide step through with no geometry and refuses geometry, text, or a malformed step", () => {
    expect(clampAnnotation({ id: "step", shape: "step", label: " Scroll down ", step: "2/3" }, screenshotSize))
      .toMatchObject({ shape: "step", label: "Scroll down", step: "2/3" });
    expect(clampAnnotation({ id: "step", shape: "step" }, screenshotSize)).not.toHaveProperty("clamped");
    expect(() => clampAnnotation({ id: "step", shape: "step", x: 1 }, screenshotSize)).toThrow("step does not support x");
    expect(() => clampAnnotation({ id: "step", shape: "step", x1: 1 }, screenshotSize)).toThrow("step does not support x1");
    expect(() => clampAnnotation({ id: "step", shape: "step", spotlight: true }, screenshotSize)).toThrow("step does not support spotlight");
    expect(() => clampAnnotation({ id: "step", shape: "step", text: "note" }, screenshotSize)).toThrow("does not support text");
    expect(() => clampAnnotation({ id: "step", shape: "step", step: "next" }, screenshotSize)).toThrow("step must look like");
  });

  it("clamps guide target and hover like a rect and refuses callout text, spotlight, or a malformed step", () => {
    expect(clampAnnotation({ id: "target", shape: "target", x: 90, y: 70, w: 30, h: 20, label: " Send ", step: "2/3" }, screenshotSize))
      .toMatchObject({ shape: "target", x: 90, y: 70, w: 10, h: 10, label: "Send", step: "2/3", clamped: true });
    expect(() => clampAnnotation({ id: "hover", shape: "hover", x: 1, y: 1, w: 2, h: 2, text: "note" }, screenshotSize)).toThrow("hover does not support text");
    expect(() => clampAnnotation({ id: "target", shape: "target", x: 1, y: 1, w: 2, h: 2, spotlight: true }, screenshotSize)).toThrow("does not support spotlight");
    expect(() => clampAnnotation({ id: "target", shape: "target", x: 1, y: 1, w: 2, h: 2, step: "next" }, screenshotSize)).toThrow("step must look like");
    expect(() => clampAnnotation({ id: "rect", shape: "rect", x: 1, y: 1, w: 2, h: 2, step: "1/2" }, screenshotSize)).toThrow("does not support step");
  });
});
