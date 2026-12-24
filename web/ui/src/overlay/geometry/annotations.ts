/** Labels, holes, rings and bounds of the agent's drawings (`PickyAgentAnnotationOverlayView`, `PickyGuideTargetRing`). */
import type { AnnotationPathCommand } from "@picky/client-core/interaction/interaction-state";
import type { OverlayDrawing } from "@picky/client-core/voice/overlay-state";
import type { Point, Rect, Size } from "./rect";
import { around, bottom, clamp, grow, midX, midY, right } from "./rect";

export const RING = { margin: 8, cornerRadius: 7, lineWidth: 2, fillOpacity: 0.12 } as const;

export function ringRect(target: Rect): Rect {
  return grow(target, RING.margin);
}

/** With the control points, so it holds every curve. */
export function pathBounds(commands: readonly AnnotationPathCommand[]): Rect | undefined {
  return around(commands.flatMap((command) => (command.type === "cubic" ? [command.control1, command.control2, command.to] : [command.to])));
}

const LABEL_GAP = 8;
export const LABEL_MAX_WIDTH = 240;

export function boundedLabelSize(measured: Size, display: Size): Size {
  return {
    width: Math.min(measured.width, LABEL_MAX_WIDTH, Math.max(1, display.width - LABEL_GAP * 2)),
    height: Math.min(measured.height, Math.max(1, display.height - LABEL_GAP * 2)),
  };
}

export function clampedLabelCentre(centre: Point, label: Size, display: Size): Point {
  const [halfWidth, halfHeight] = [Math.min(label.width, display.width) / 2, Math.min(label.height, display.height) / 2];
  return { x: clamp(centre.x, halfWidth, Math.max(halfWidth, display.width - halfWidth)), y: clamp(centre.y, halfHeight, Math.max(halfHeight, display.height - halfHeight)) };
}

function labelCandidates({ shape, rect, point, endPoint, pathCommands }: OverlayDrawing, { width, height }: Size): Point[] | undefined {
  const [halfWidth, halfHeight] = [width / 2, height / 2];
  switch (shape) {
    case "rect":
      return rect && [
        { x: rect.x + halfWidth, y: rect.y - LABEL_GAP - halfHeight },
        { x: right(rect) - halfWidth, y: bottom(rect) + LABEL_GAP + halfHeight },
        { x: right(rect) + LABEL_GAP + halfWidth, y: rect.y + halfHeight },
        { x: rect.x - LABEL_GAP - halfWidth, y: rect.y + halfHeight },
      ];
    case "line": {
      if (!point || !endPoint) return undefined;
      const [from, to] = point.x <= endPoint.x ? [point, endPoint] : [endPoint, point];
      const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      return [
        { x: from.x - LABEL_GAP - halfWidth, y: from.y },
        { x: to.x + LABEL_GAP + halfWidth, y: to.y },
        { x: middle.x, y: middle.y - LABEL_GAP - halfHeight },
        { x: middle.x, y: middle.y + LABEL_GAP + halfHeight },
      ];
    }
    case "path": {
      const bounds = pathCommands && pathBounds(pathCommands);
      return bounds && [
        { x: right(bounds) + LABEL_GAP + halfWidth, y: midY(bounds) },
        { x: bounds.x - LABEL_GAP - halfWidth, y: midY(bounds) },
        { x: midX(bounds), y: bounds.y - LABEL_GAP - halfHeight },
        { x: midX(bounds), y: bottom(bounds) + LABEL_GAP + halfHeight },
      ];
    }
    // The sentence in the reply card names a guide ring.
    case "target":
    case "hover":
    case "step":
      return undefined;
  }
}

/** The centre of a drawing's label: the first place beside the shape that is on the display, else the preferred one pushed inside. */
export function labelCentre(drawing: OverlayDrawing, label: Size, display: Size): Point | undefined {
  const candidates = labelCandidates(drawing, label);
  if (!candidates) return undefined;
  const fits = ({ x, y }: Point): boolean => x - label.width / 2 >= 0 && x + label.width / 2 <= display.width && y - label.height / 2 >= 0 && y + label.height / 2 <= display.height;
  return candidates.find(fits) ?? clampedLabelCentre(candidates[0], label, display);
}

export const DIMMING = 0.38;

export interface Hole {
  readonly rect: Rect;
  readonly cornerRadius: number;
}

/** What a spotlight leaves bright. */
export function spotlightHoles(drawings: readonly OverlayDrawing[]): Hole[] {
  return drawings.flatMap(({ spotlight, shape, rect, point, endPoint }): Hole[] => {
    if (!spotlight) return [];
    if (shape === "rect" && rect) {
      const hole = grow(rect, 8);
      return [{ rect: hole, cornerRadius: Math.min(6, Math.min(hole.width, hole.height) / 2) }];
    }
    const line = shape === "line" && point && endPoint && around([point, endPoint]);
    return line ? [{ rect: grow(line, 12), cornerRadius: 0 }] : [];
  });
}
