import type { ScreenshotSize } from "./pointer-validation.js";

export const ANNOTATION_SHAPES = ["rect", "line", "path", "target", "hover", "step"] as const;
/**
 * Guide-mode shapes: a rectangle the user is asked to click (`target`) or point at (`hover`), or a
 * step with no spot to point at (`step`, such as scrolling), which carries no geometry.
 */
export const GUIDE_ANNOTATION_SHAPES = ["target", "hover", "step"] as const;
/** `step` reads "2/3": the position of this guide step in the walkthrough. */
export const ANNOTATION_STEP_PATTERN = /^\d{1,2}\/\d{1,2}$/;
/** A rect callout carries a translation or short explanation, not a document. */
export const ANNOTATION_TEXT_MAX_LENGTH = 500;
export type AnnotationShape = typeof ANNOTATION_SHAPES[number];
export type AnnotationMode = "replace" | "append" | "clear";

export type AnnotationPathCommand =
  | { type: "move" | "line"; x: number; y: number }
  | { type: "cubic"; c1x: number; c1y: number; c2x: number; c2y: number; x: number; y: number };

export interface AnnotationInput {
  id: string;
  shape: AnnotationShape;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  commands?: AnnotationPathCommand[];
  spotlight?: boolean;
  label?: string;
  /** Translation or explanation attached to a `rect` annotation. */
  text?: string;
  /** Translation drawn over the `rect` area in place of the original text. */
  replaceText?: string;
  /** Guide-mode progress such as "2/3"; only `target`, `hover`, and `step` carry it. */
  step?: string;
}

export interface ClampedAnnotation extends AnnotationInput {
  clamped?: boolean;
}

export function clampAnnotation(annotation: AnnotationInput, screenshotSize: ScreenshotSize): ClampedAnnotation {
  const input = normalizeAnnotation(annotation);
  const textProvided = annotation.text !== undefined;
  const replaceTextProvided = annotation.replaceText !== undefined;
  if (textProvided && input.shape !== "rect") throw new Error(`${input.shape} does not support text.`);
  if (replaceTextProvided && input.shape !== "rect") throw new Error(`${input.shape} does not support replaceText.`);
  assertGuideFields(input);
  let clamped = false;
  const coordinate = (value: number | undefined, axis: "x" | "y", field: string): number => {
    const finite = requiredFinite(value, field);
    const bounded = clamp(finite, 0, axis === "x" ? screenshotSize.width : screenshotSize.height);
    clamped ||= bounded !== finite;
    return bounded;
  };
  switch (input.shape) {
    case "step":
      // No geometry to bound: the app draws no ring, only the Done pill.
      return withClamped(input, {}, false);
    case "target":
    case "hover":
      return clampRect(input, screenshotSize, coordinate, clamped);
    case "rect": {
      // An empty or oversized body must fail loudly: silently dropping it would turn a
      // translation callout into a bare rectangle and lose the agent's actual message.
      if (textProvided && (!input.text || input.text.length > ANNOTATION_TEXT_MAX_LENGTH)) {
        throw new Error(`rect text requires 1 to ${ANNOTATION_TEXT_MAX_LENGTH} characters.`);
      }
      if (replaceTextProvided && (!input.replaceText || input.replaceText.length > ANNOTATION_TEXT_MAX_LENGTH)) {
        throw new Error(`rect replaceText requires 1 to ${ANNOTATION_TEXT_MAX_LENGTH} characters.`);
      }
      return clampRect(input, screenshotSize, coordinate, clamped);
    }
    case "line":
      return withClamped(input, {
        x1: coordinate(input.x1, "x", "x1"),
        y1: coordinate(input.y1, "y", "y1"),
        x2: coordinate(input.x2, "x", "x2"),
        y2: coordinate(input.y2, "y", "y2"),
      }, clamped);
    case "path":
      return clampPath(input, coordinate, clamped);
  }
}

const STEP_FORBIDDEN_FIELDS = ["x", "y", "w", "h", "x1", "y1", "x2", "y2", "commands", "text", "replaceText", "spotlight"] as const;

/** `target` and `hover` take a rectangle and a `step`; a `step` shape takes neither geometry nor decoration; every other shape refuses `step`. */
function assertGuideFields(input: AnnotationInput): void {
  const guide = input.shape === "target" || input.shape === "hover" || input.shape === "step";
  if (input.shape === "step") {
    const forbidden = STEP_FORBIDDEN_FIELDS.find((key) => input[key] !== undefined);
    if (forbidden) throw new Error(`step does not support ${forbidden}.`);
  }
  if (guide && (input.spotlight !== undefined || input.commands !== undefined)) {
    throw new Error(`${input.shape} does not support ${input.spotlight !== undefined ? "spotlight" : "commands"}.`);
  }
  if (input.step !== undefined && (!guide || !ANNOTATION_STEP_PATTERN.test(input.step))) {
    throw new Error(guide ? "step must look like 2/3." : `${input.shape} does not support step.`);
  }
}

function clampPath(
  input: AnnotationInput,
  coordinate: (value: number | undefined, axis: "x" | "y", field: string) => number,
  initialClamped: boolean,
): ClampedAnnotation {
  if (input.spotlight !== undefined) throw new Error("path does not support spotlight.");
  const commands = input.commands;
  if (!commands || commands.length < 2 || commands.length > 32 || commands[0]?.type !== "move") {
    throw new Error("path requires 2 to 32 commands beginning with move.");
  }
  let clamped = initialClamped;
  const bounded = commands.map((command, index): AnnotationPathCommand => {
    const x = coordinate(command.x, "x", `commands[${index}].x`);
    const y = coordinate(command.y, "y", `commands[${index}].y`);
    clamped ||= x !== command.x || y !== command.y;
    if (command.type !== "cubic") return { type: command.type, x, y };
    const c1x = coordinate(command.c1x, "x", `commands[${index}].c1x`);
    const c1y = coordinate(command.c1y, "y", `commands[${index}].c1y`);
    const c2x = coordinate(command.c2x, "x", `commands[${index}].c2x`);
    const c2y = coordinate(command.c2y, "y", `commands[${index}].c2y`);
    clamped ||= c1x !== command.c1x || c1y !== command.c1y || c2x !== command.c2x || c2y !== command.c2y;
    return { type: "cubic", c1x, c1y, c2x, c2y, x, y };
  });
  if (bounded.slice(1).some((command) => command.type === "move")) {
    throw new Error("path supports one connected subpath.");
  }
  if (!hasPathExtent(bounded)) throw new Error("path must contain visible geometry.");
  return withClamped(input, { commands: bounded }, clamped);
}

function hasPathExtent(commands: AnnotationPathCommand[]): boolean {
  const first = commands[0];
  if (!first) return false;
  return commands.some((command) => command.x !== first.x || command.y !== first.y || (
    command.type === "cubic"
      && (command.c1x !== first.x || command.c1y !== first.y || command.c2x !== first.x || command.c2y !== first.y)
  ));
}

function clampRect(
  input: AnnotationInput,
  screenshotSize: ScreenshotSize,
  coordinate: (value: number | undefined, axis: "x" | "y", field: string) => number,
  initialClamped: boolean,
): ClampedAnnotation {
  const rawX = requiredFinite(input.x, "x");
  const rawY = requiredFinite(input.y, "y");
  const rawWidth = requiredFinite(input.w, "w");
  const rawHeight = requiredFinite(input.h, "h");
  if (rawWidth < 0 || rawHeight < 0) throw new Error("rect dimensions must be non-negative.");
  const x = coordinate(rawX, "x", "x");
  const y = coordinate(rawY, "y", "y");
  const endX = coordinate(rawX + rawWidth, "x", "x + w");
  const endY = coordinate(rawY + rawHeight, "y", "y + h");
  const normalizedX = Math.min(x, endX);
  const normalizedY = Math.min(y, endY);
  const w = Math.abs(endX - x);
  const h = Math.abs(endY - y);
  const clamped = initialClamped || normalizedX !== rawX || normalizedY !== rawY || w !== rawWidth || h !== rawHeight;
  return withClamped(input, { x: normalizedX, y: normalizedY, w, h }, clamped);
}

function normalizeAnnotation(annotation: AnnotationInput): AnnotationInput {
  const id = annotation.id.trim();
  if (!id) throw new Error("Annotation id is required.");
  const label = annotation.label?.trim();
  const text = annotation.text?.trim();
  const replaceText = annotation.replaceText?.trim();
  return {
    ...annotation,
    id,
    label: label || undefined,
    text: text || undefined,
    replaceText: replaceText || undefined,
  };
}

function withClamped(input: AnnotationInput, fields: Partial<AnnotationInput>, clamped: boolean): ClampedAnnotation {
  return { ...input, ...fields, ...(clamped ? { clamped: true } : {}) };
}

function requiredFinite(value: number | undefined, field: string): number {
  if (value === undefined || !Number.isFinite(value)) throw new Error(`${field} must be a finite number.`);
  return value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
