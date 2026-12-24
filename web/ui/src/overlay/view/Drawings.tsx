/**
 * The agent's drawings on one display: `PickyAgentAnnotationOverlayView`. Lines are SVG, words are HTML above them. The order is
 * fixed, whatever the agent sent first: translations, dimming, sketches and their labels, notes, guide rings.
 */
import type { CSSProperties, JSX } from "preact";
import { useId } from "preact/hooks";
import type { AnnotationVisualStyle, SampleColor } from "@picky/client-core/interaction/interaction-state";
import { t } from "../../i18n";
import { DIMMING, RING } from "../geometry/annotations";
import type { Rect, Size } from "../geometry/rect";
import { strokeProgress } from "../geometry/rough";
import type { CalloutPlan, DrawingPlan, OutlinePlan, ReplacePlan } from "../model/drawing-plan";
import { easeInOut, elapsedPart } from "../model/motion";
import { css } from "./css";
import { TIMES } from "../pending-tokens";

export interface DrawingsProps {
  readonly plan: DrawingPlan;
  readonly display: Size;
  /** When each drawing came up (`drawingTimes`); one without a time is there already. */
  readonly times: ReadonlyMap<string, number>;
  readonly now: number;
  readonly reduceMotion: boolean;
  readonly opacity?: number;
}

/** A drawing that stays keeps its time, so a change around it does not draw it again. */
export function drawingTimes(before: ReadonlyMap<string, number>, ids: readonly string[], now: number): ReadonlyMap<string, number> {
  if (ids.length === before.size && ids.every((id) => before.has(id))) return before;
  return new Map(ids.map((id) => [id, before.get(id) ?? now]));
}

/** Whether another frame would look different: the page stops its clock when not. */
export function areDrawing(times: ReadonlyMap<string, number>, now: number): boolean {
  return [...times.values()].some((since) => now - since < TIMES.strokes);
}

const COLORS: Readonly<Record<AnnotationVisualStyle["palette"], string>> = { actionBlue: "var(--ds-color-accent)", signalYellow: "rgb(255, 214, 10)" };
const box = ({ x, y, width, height }: Rect): CSSProperties => css({ left: x, top: y, width, height });
const rgb = ({ red, green, blue }: SampleColor): string => `rgb(${[red, green, blue].map((part) => Math.round(part * 255)).join(", ")})`;

function Outline({ outline: { strokes, palette }, progress }: { outline: OutlinePlan; progress: number }): JSX.Element {
  // Finished strokes are one path: the browser paints it once and keeps it.
  if (progress >= 1) return <path d={strokes.join("")} stroke={COLORS[palette]} />;
  return (
    <g stroke={COLORS[palette]}>
      {strokes.map((stroke, index) => {
        const part = strokeProgress(progress, index, strokes.length);
        return part > 0 && <path key={index} d={stroke} pathLength={1} stroke-dasharray="1 2" stroke-dashoffset={1 - part} />;
      })}
    </g>
  );
}

function Replacement({ item: { frame, text, style, fontSize, lineSpacing, isSingleLine } }: { item: ReplacePlan }): JSX.Element {
  const background = rgb(style.background);
  return (
    <div class="ov-replace" data-centred={style.isCentered ? "" : undefined} data-single={isSingleLine ? "" : undefined} style={css({ ...box(frame), background, boxShadow: `0 0 0 1px ${background}`, color: rgb(style.foreground), fontSize, fontWeight: style.isSemibold ? 600 : 400, lineHeight: `${Math.ceil(fontSize * 1.178) + lineSpacing}px` })}>
      <span>{text}</span>
    </div>
  );
}

function Callout({ card: { frame, text, number } }: { card: CalloutPlan }): JSX.Element {
  return <div class="ov-callout" style={box(frame)}>{number !== undefined && <b>{number}</b>}<span>{text}</span></div>;
}

function summaryOf({ labels, replaced, notes }: DrawingPlan["summary"]): string {
  const parts = [["overlay.annotation.summary", labels], ["overlay.annotation.replace.summary", replaced], ["overlay.annotation.text.summary", notes]] as const;
  return parts.flatMap(([key, words]) => (words.length > 0 ? [t(key, words.join(", "))] : [])).join(" ") || t("overlay.annotation.visible");
}

export function Drawings({ plan, display, times, now, reduceMotion, opacity = 1 }: DrawingsProps): JSX.Element | null {
  const mask = useId();
  if (!plan.bounds) return null;
  const progress = (id: string): number => (reduceMotion ? 1 : easeInOut(elapsedPart(now, times.get(id) ?? Number.NEGATIVE_INFINITY, TIMES.strokes)));
  return (
    <div class="ov-drawings" role="img" aria-label={summaryOf(plan.summary)} style={css({ ...display, opacity })}>
      {plan.replacements.map((item) => <Replacement key={item.id} item={item} />)}
      <svg width={display.width} height={display.height} aria-hidden="true">
        {plan.holes.length > 0 && (
          <>
            <mask id={mask}>
              <rect width="100%" height="100%" fill="#fff" />
              {plan.holes.map(({ rect, cornerRadius }, index) => <rect key={index} {...rect} rx={cornerRadius} fill="#000" />)}
            </mask>
            <rect width="100%" height="100%" fill="#000" fill-opacity={DIMMING} mask={`url(#${mask})`} />
          </>
        )}
        <g fill="none" stroke-width={1.5} stroke-linecap="round" stroke-linejoin="round">
          {plan.outlines.map((outline) => <Outline key={outline.id} outline={outline} progress={progress(outline.id)} />)}
        </g>
        {plan.callouts.map(({ id, source, from, to, palette }) => (
          <g key={id} fill="none" stroke={COLORS[palette]}>
            <rect x={source.x + 0.75} y={source.y + 0.75} width={Math.max(0, source.width - 1.5)} height={Math.max(0, source.height - 1.5)} rx={5.25} stroke-width={1.5} />
            <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke-width={1.25} stroke-linecap="round" />
          </g>
        ))}
        {plan.rings.map(({ id, rect }) => <rect key={id} class="ov-ring" x={rect.x + RING.lineWidth / 2} y={rect.y + RING.lineWidth / 2} width={rect.width - RING.lineWidth} height={rect.height - RING.lineWidth} rx={RING.cornerRadius - RING.lineWidth / 2} fill-opacity={RING.fillOpacity} stroke-width={RING.lineWidth} />)}
      </svg>
      {plan.labels.map(({ id, frame, text }) => <div key={id} class="ov-chip" style={box(frame)}>{text}</div>)}
      {plan.callouts.map(({ id, source, number }) => number !== undefined && <div key={id} class="ov-number" style={css({ left: source.x + 8, top: Math.max(0, source.y - 8) })}>{number}</div>)}
      {plan.callouts.map((card) => <Callout key={card.id} card={card} />)}
    </div>
  );
}
