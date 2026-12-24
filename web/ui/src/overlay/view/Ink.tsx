/** The user's own marks while they hold the talk key or have Quick Input open, and the blue edge of a display that will be sent. */
import type { JSX } from "preact";
import type { Point, Size } from "../geometry/rect";
import { inkPath, trailSegments, type InkState } from "../model/ink";
import { easeOut, elapsedPart } from "../model/motion";
import { INK, TIMES } from "../pending-tokens";

function Stroke({ points }: { points: readonly Point[] }): JSX.Element {
  const [first] = points;
  if (points.length === 1) return <circle cx={first.x} cy={first.y} r={(INK.width * INK.dotScale) / 2} class="ov-ink-dot" fill-opacity={INK.opacity} />;
  return <path d={inkPath(points)} stroke-opacity={INK.opacity} />;
}

/** Strokes are in this display's CSS pixels; points of a stroke that crosses displays lie outside the others and are not seen there. */
export function InkLayer({ ink, display, now }: { ink: InkState; display: Size; now: number }): JSX.Element {
  const press = ink.press && { ...ink.press, part: easeOut(elapsedPart(now, ink.press.at, TIMES.inkFeedback)) };
  return (
    <svg class="ov-ink" width={display.width} height={display.height} aria-hidden="true">
      {trailSegments(ink.trail, now).map(({ from, to, width, opacity }, index) => <line key={index} x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke-width={width} stroke-opacity={opacity} />)}
      <g class="ov-ink-strokes" stroke-width={INK.width}>{ink.strokes.map((points, index) => <Stroke key={index} points={points} />)}</g>
      {press && press.part < 1 && <circle cx={press.x} cy={press.y} r={12 + 14 * press.part} stroke-width={1.4} stroke-opacity={0.5 * (1 - press.part)} />}
    </svg>
  );
}

/** Still, on purpose: a moving edge kept the whole display redrawing under the draft being typed. */
export function CaptureBorder({ opacity }: { opacity: number }): JSX.Element {
  return <div class="ov-border" aria-hidden="true" style={{ opacity }}><i /></div>;
}
