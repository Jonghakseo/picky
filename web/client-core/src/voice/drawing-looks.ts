/**
 * How the agent's drawings look on this very screen: the color of their strokes (`annotationBasePaletteByTurnScreen` in
 * `CompanionManager`), and what a translation has to look like to cover its text (`PickyReplaceTextSampler`, `PickyReplaceTextSampleStore`).
 */
import type { PickyAnnotationOverlayRequest } from "@src/protocol";
import { basePalette, PLAIN_STYLE, visualStyle } from "../interaction/annotation-palette";
import type { Rect } from "../interaction/geometry";
import { contains } from "../interaction/geometry";
import type { AgentAnnotation, AnnotationVisualStyle, ReplaceTextAppearance } from "../interaction/interaction-state";
import { replaceTextStyle } from "../interaction/replace-text-style";
import type { Log } from "../log";
import { errorMessage } from "../log";
import type { Clock, ContextPort, DisplayInfo } from "./ports";
import type { SentContexts } from "./sent-contexts";

/** Around the boxes: the ground beside a short label says how far its translation may widen. */
const MARGIN = { x: 240, y: 8 };
/** A capture that hangs must not hold the translation back. */
const SAMPLE_SECONDS = 1.5;

export type StyleOf = (annotation: PickyAnnotationOverlayRequest["annotations"][number]) => AnnotationVisualStyle;

export interface DrawingLooksOptions {
  readonly port: ContextPort;
  readonly clock: Clock;
  readonly contexts: SentContexts;
  readonly log: Log;
  readonly changed: () => void;
}

export class DrawingLooks {
  /** The first color of a turn on a screen stays, so its drawings match. */
  private readonly palettes = new Map<string, AnnotationVisualStyle["palette"]>();
  private readonly appearances = new Map<string, ReplaceTextAppearance>();
  /** The newest sample of each box; an older one that is still under way does not count any more. */
  private readonly sampling = new Map<string, AbortController>();

  constructor(private readonly options: DrawingLooksOptions) {}

  /** The strokes' colors for one request. */
  styles({ contextId, contextGeneration, screenId, screenshotSize, mode, annotations }: PickyAnnotationOverlayRequest): StyleOf {
    const key = JSON.stringify([contextId, contextGeneration, screenId]);
    if (mode === "replace") this.palettes.delete(key);
    const colors = this.options.contexts.screen(contextId, screenId)?.colors;
    if (!colors || !screenshotSize) return () => PLAIN_STYLE;
    const base = this.palettes.get(key) ?? basePalette(annotations, screenshotSize, colors);
    if (!base) return () => PLAIN_STYLE;
    this.palettes.set(key, base);
    return (annotation) => visualStyle(annotation, screenshotSize, colors, base);
  }

  /** Reads the look of the text under each translation. Until it is known nothing is drawn, or the box would flash as a note. */
  sample(annotations: readonly AgentAnnotation[]): void {
    const { port, clock, log, changed } = this.options;
    const boxes = annotations.filter(({ shape, replaceText, rect }) => shape === "rect" && replaceText !== undefined && rect);
    if (boxes.length === 0 || !port.pixels) return;
    const control = new AbortController();
    for (const { id } of boxes) {
      this.sampling.set(id, control);
      this.appearances.set(id, { type: "pending" });
    }
    const settle = (id: string, appearance: ReplaceTextAppearance): void => {
      if (this.sampling.get(id) !== control) return;
      this.sampling.delete(id);
      this.appearances.set(id, appearance);
      changed();
    };
    const cancelDeadline = clock.after(SAMPLE_SECONDS, () => {
      control.abort();
      for (const { id } of boxes) settle(id, { type: "unavailable" });
    });
    const displays = port.displays().all;
    const read = displays.map(async (display) => {
      const here = boxes.filter(({ displayFrame: { x, y, width, height } }) => contains(display.frame, { x: x + width / 2, y: y + height / 2 }));
      if (here.length === 0) return;
      const looks = await this.read(display, here, control.signal);
      for (const { id } of here) settle(id, looks.get(id) ?? { type: "unavailable" });
    });
    void Promise.all(read)
      .catch((error: unknown) => log("text under a translation not read", { error: errorMessage(error) }))
      .finally(() => {
        cancelDeadline();
        for (const { id } of boxes) settle(id, { type: "unavailable" });
      });
  }

  private async read({ id: displayID, frame }: DisplayInfo, boxes: readonly AgentAnnotation[], signal: AbortSignal): Promise<Map<string, ReplaceTextAppearance>> {
    /** From the display's upper left corner, y growing downward. */
    const local = boxes.map(({ id, rect }) => ({ id, box: { x: rect!.x - frame.x, y: frame.y + frame.height - rect!.y - rect!.height, width: rect!.width, height: rect!.height } }));
    const region = regionAround(local.map(({ box }) => box), frame);
    if (!region) return new Map();
    const pixels = await this.options.port.pixels!({ displayID, rect: { ...region, x: frame.x + region.x, y: frame.y + frame.height - region.y - region.height } }, signal);
    const placed = { ...pixels, scale: pixels.width / region.width, origin: { x: region.x, y: region.y } };
    return new Map(local.flatMap(({ id, box }) => {
      const style = replaceTextStyle(placed, box);
      return style ? [[id, { type: "sampled" as const, style }] as const] : [];
    }));
  }

  /** `drawing` as it can be drawn now. */
  with<Drawing extends Pick<AgentAnnotation, "id" | "replaceText">>(drawing: Drawing): Drawing & { readonly replaceAppearance?: ReplaceTextAppearance } {
    const replaceAppearance = drawing.replaceText === undefined ? undefined : this.appearances.get(drawing.id);
    return replaceAppearance ? { ...drawing, replaceAppearance } : drawing;
  }

  /** The drawings were cleared. */
  clear(): void {
    for (const control of this.sampling.values()) control.abort();
    this.sampling.clear();
    this.appearances.clear();
    this.palettes.clear();
  }
}

function regionAround(boxes: readonly Rect[], display: Pick<Rect, "width" | "height">): Rect | undefined {
  const left = Math.floor(Math.max(0, Math.min(...boxes.map(({ x }) => x)) - MARGIN.x));
  const top = Math.floor(Math.max(0, Math.min(...boxes.map(({ y }) => y)) - MARGIN.y));
  const right = Math.ceil(Math.min(display.width, Math.max(...boxes.map(({ x, width }) => x + width)) + MARGIN.x));
  const bottom = Math.ceil(Math.min(display.height, Math.max(...boxes.map(({ y, height }) => y + height)) + MARGIN.y));
  return right - left >= 1 && bottom - top >= 1 ? { x: left, y: top, width: right - left, height: bottom - top } : undefined;
}
