/**
 * An agent's point or drawings, given in the pixels of a screenshot, on the desktop: `PickyPointerOverlayResolver` and
 * `PickyAnnotationOverlayResolver`. The screenshot's rows grow downward, the desktop's points upward.
 *
 * Every drawing gets the look the Mac falls back to without color samples of the screenshot. Choosing a color that stands out
 * (`PickyAnnotationPaletteResolver`) needs those samples, which come with the scene watcher's port.
 */
import type { PickyAnnotationOverlayRequest } from "@src/protocol";
import { PickyAnnotationOverlayRequestSchema, PickyPointerOverlayRequestSchema } from "@src/protocol";
import type { Point, Rect } from "../interaction/geometry";
import type { AgentAnnotation, AnnotationPathCommand, PointerTarget } from "../interaction/interaction-state";
import { presentText } from "../interaction/text";

type RequestedAnnotation = PickyAnnotationOverlayRequest["annotations"][number];
interface Size { readonly width: number; readonly height: number }

const POINTER_SECONDS = 1;
const VISUAL_STYLE = { palette: "actionBlue", keyline: "light" } as const;

function clamp(value: number, limit: number): number {
  return Math.min(Math.max(value, 0), limit);
}

/** Undefined when it cannot be placed. */
export function resolvePointer(request: unknown): PointerTarget | undefined {
  const parsed = PickyPointerOverlayRequestSchema.safeParse(request);
  if (!parsed.success) return undefined;
  const { id, x, y, label, screenBounds: bounds, screenshotSize: size } = parsed.data;
  if (bounds.width <= 0 || bounds.height <= 0) return undefined;
  return {
    id,
    source: "agent",
    screenLocation: placeIn(bounds, size, clamp(x, size.width), clamp(y, size.height)),
    displayFrame: bounds,
    bubbleText: presentText(label),
    duration: POINTER_SECONDS,
    returnsToCursor: true,
    parksAtTarget: false,
  };
}

function placeIn(frame: Rect, size: Size, x: number, y: number): Point {
  return { x: frame.x + (x / size.width) * frame.width, y: frame.y + frame.height - (y / size.height) * frame.height };
}

/** The numbers the shape needs, or undefined when one is missing: the schema leaves them all optional. */
function numbers<Field extends string>(annotation: { readonly [Key in Field]?: number }, ...fields: readonly Field[]): number[] | undefined {
  const values = fields.map((field) => annotation[field]).filter((value) => value !== undefined);
  return values.length === fields.length ? values : undefined;
}

function geometryOf(annotation: RequestedAnnotation, frame: Rect, size: Size): Pick<AgentAnnotation, "point" | "endPoint" | "rect" | "pathCommands"> | undefined {
  const place = (x: number, y: number): Point => placeIn(frame, size, x, y);
  switch (annotation.shape) {
    case "step":
      return {};
    case "rect":
    case "target":
    case "hover": {
      const [x, y, width, height] = numbers(annotation, "x", "y", "w", "h") ?? [];
      if (height === undefined) return undefined;
      return { rect: { ...place(x, y + height), width: (width / size.width) * frame.width, height: (height / size.height) * frame.height } };
    }
    case "line": {
      const [x1, y1, x2, y2] = numbers(annotation, "x1", "y1", "x2", "y2") ?? [];
      return y2 === undefined ? undefined : { point: place(x1, y1), endPoint: place(x2, y2) };
    }
    case "path": {
      const [first, ...rest] = annotation.commands ?? [];
      if (first?.type !== "move" || rest.some(({ type }) => type === "move")) return undefined;
      return { pathCommands: [first, ...rest].map((command) => pathCommand(command, place)) };
    }
  }
}

function pathCommand(command: NonNullable<RequestedAnnotation["commands"]>[number], place: (x: number, y: number) => Point): AnnotationPathCommand {
  const to = place(command.x, command.y);
  return command.type === "cubic" ? { type: "cubic", to, control1: place(command.c1x, command.c1y), control2: place(command.c2x, command.c2y) } : { type: command.type, to };
}

/** Undefined when any of them cannot be placed: half a drawing misleads. */
export function resolveAnnotations(request: unknown): AgentAnnotation[] | undefined {
  const parsed = PickyAnnotationOverlayRequestSchema.safeParse(request);
  if (!parsed.success) return undefined;
  const { annotations, screenBounds: frame, screenshotSize: size } = parsed.data;
  if (!frame || !size || frame.width <= 0 || frame.height <= 0) return undefined;
  const resolved: AgentAnnotation[] = [];
  for (const annotation of annotations) {
    const { id, shape, label, step, text, replaceText, spotlight = false } = annotation;
    const geometry = geometryOf(annotation, frame, size);
    if (!geometry) return undefined;
    resolved.push({ id, shape, displayFrame: frame, ...geometry, spotlight, label: presentText(label), step, text, replaceText, visualStyle: VISUAL_STYLE });
  }
  return resolved;
}
