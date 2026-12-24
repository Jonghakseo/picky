/** Everything one display's drawing page draws, worked out once per change of the drawings, not per frame. */
import type { AnnotationVisualStyle, ReplaceTextStyle } from "@picky/client-core/interaction/interaction-state";
import type { OverlayDrawing } from "@picky/client-core/voice/overlay-state";
import { boundedLabelSize, labelCentre, pathBounds, ringRect, spotlightHoles, type Hole } from "../geometry/annotations";
import { layoutCallouts, type CalloutLayout } from "../geometry/callouts";
import { bottom, grow, right, union, type Rect, type Size } from "../geometry/rect";
import { fitReplaceText, type ReplaceTextLayout } from "../geometry/replace-text";
import { roughLineStrokes, roughPathStrokes, roughRectStrokes, svgPath, type RoughStroke } from "../geometry/rough";
import type { TextRuler } from "../geometry/text-measure";

type Palette = AnnotationVisualStyle["palette"];

export interface OutlinePlan {
  readonly id: string;
  readonly palette: Palette;
  /** SVG path data, drawn one after the other. */
  readonly strokes: readonly string[];
}

export interface LabelPlan {
  readonly id: string;
  readonly text: string;
  readonly frame: Rect;
}

export interface CalloutPlan extends CalloutLayout {
  readonly id: string;
  readonly text: string;
  readonly source: Rect;
  readonly palette: Palette;
  /** With two or more notes, the source and its card carry the same number. */
  readonly number?: number;
}

export interface ReplacePlan extends ReplaceTextLayout {
  readonly id: string;
  readonly text: string;
  readonly style: ReplaceTextStyle;
}

export interface DrawingPlan {
  readonly replacements: readonly ReplacePlan[];
  readonly holes: readonly Hole[];
  readonly outlines: readonly OutlinePlan[];
  readonly labels: readonly LabelPlan[];
  readonly callouts: readonly CalloutPlan[];
  readonly rings: readonly { readonly id: string; readonly rect: Rect }[];
  /** Holds every pixel drawn, or undefined when there is none. A spotlight takes the display. */
  readonly bounds?: Rect;
  readonly summary: { readonly labels: readonly string[]; readonly replaced: readonly string[]; readonly notes: readonly string[] };
}

/** Room for the strokes' deviation, the cards' shadows and the label chips. */
const BOUNDS_PADDING = 32;
const LABEL_FONT = { size: 10.5, weight: 600 };

function strokesOf({ id, shape, rect, point, endPoint, pathCommands, text, replaceText }: OverlayDrawing): RoughStroke[] {
  // A box with a note or a translation is drawn with it.
  if (shape === "rect") return rect && text === undefined && replaceText === undefined ? roughRectStrokes(id, rect) : [];
  if (shape === "line") return point && endPoint ? roughLineStrokes(id, point, endPoint) : [];
  return shape === "path" && pathCommands ? roughPathStrokes(id, pathCommands) : [];
}

export function planDrawings(drawings: readonly OverlayDrawing[], display: Size, ruler: TextRuler): DrawingPlan {
  const holes = spotlightHoles(drawings);
  const replacements = drawings.flatMap(({ id, shape, rect, replaceText: text, replaceAppearance }): ReplacePlan[] =>
    shape === "rect" && rect && text !== undefined && replaceAppearance?.type === "sampled" ? [{ id, text, style: replaceAppearance.style, ...fitReplaceText(text, rect, replaceAppearance.style, ruler) }] : []);
  const replaced = new Map(replacements.map(({ id, frame }) => [id, frame]));

  const shapes = (["rect", "line", "path"] as const).flatMap((shape) => drawings.filter((drawing) => drawing.shape === shape));
  const outlines = shapes.map((drawing): OutlinePlan => ({ id: drawing.id, palette: drawing.visualStyle.palette, strokes: strokesOf(drawing).map(svgPath) })).filter(({ strokes }) => strokes.length > 0);
  const labels = shapes.flatMap((drawing): LabelPlan[] => {
    if (drawing.label === undefined) return [];
    const size = boundedLabelSize({ width: Math.ceil(ruler.width(drawing.label, LABEL_FONT)) + 16, height: ruler.lineHeight(LABEL_FONT.size) + 8 }, display);
    const centre = labelCentre(drawing, size, display);
    return centre ? [{ id: drawing.id, text: drawing.label, frame: { x: centre.x - size.width / 2, y: centre.y - size.height / 2, ...size } }] : [];
  });

  const notes = drawings.flatMap(({ id, shape, rect, text, replaceText, replaceAppearance, visualStyle }) => {
    if (shape !== "rect" || !rect) return [];
    // A translation without a sample becomes a card. While the sample is on its way it shows nothing, or it would flash as one.
    const unsampled = replaced.has(id) || replaceAppearance?.type === "pending" ? undefined : replaceText;
    const body = [unsampled, text].filter((part) => part !== undefined).join("\n\n");
    const over = replaced.get(id);
    return body === "" ? [] : [{ id, text: body, rect: over ? grow(over, 3) : rect, palette: visualStyle.palette }];
  });
  const plainBoxes = shapes.flatMap(({ shape, rect, text, replaceText }) => (shape === "rect" && rect && text === undefined && replaceText === undefined ? [rect] : []));
  const obstacles = [...replaced.values(), ...plainBoxes, ...labels.map(({ frame }) => frame)];
  const placed = layoutCallouts(notes, display, obstacles, ruler);
  const callouts = notes.flatMap(({ id, text, rect: source, palette }, index): CalloutPlan[] => {
    const layout = placed.get(id);
    return layout ? [{ id, text, source, palette, number: notes.length > 1 ? index + 1 : undefined, ...layout }] : [];
  });
  const rings = drawings.flatMap(({ id, shape, rect }) => ((shape === "target" || shape === "hover") && rect ? [{ id, rect: ringRect(rect) }] : []));

  const screen = { x: 0, y: 0, ...display };
  const spans = shapes.flatMap(({ shape, point, endPoint, pathCommands }): Rect[] => {
    const bounds = shape === "line" && point && endPoint ? union([{ ...point, width: 0, height: 0 }, { ...endPoint, width: 0, height: 0 }]) : shape === "path" && pathCommands ? pathBounds(pathCommands) : undefined;
    return bounds ? [bounds] : [];
  });
  const drawn = union([...obstacles, ...spans, ...callouts.flatMap(({ source, frame }) => [source, frame]), ...rings.map(({ rect }) => rect)]);
  const present = <Key extends "label" | "replaceText" | "text">(key: Key): string[] => drawings.flatMap((drawing) => drawing[key] ?? []);
  return {
    replacements, holes, outlines, labels, callouts, rings,
    bounds: drawings.some(({ spotlight }) => spotlight) ? screen : drawn && inside(grow(drawn, BOUNDS_PADDING), screen),
    summary: { labels: present("label"), replaced: present("replaceText"), notes: present("text") },
  };
}

/** Whole pixels, cut at the display's edges. */
function inside(rect: Rect, screen: Rect): Rect | undefined {
  const [x, y] = [Math.floor(Math.max(rect.x, screen.x)), Math.floor(Math.max(rect.y, screen.y))];
  const [width, height] = [Math.ceil(Math.min(right(rect), right(screen))) - x, Math.ceil(Math.min(bottom(rect), bottom(screen))) - y];
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}
