/** Text measuring for the viewers: widths as the page draws them, known before a row exists. */
import { TAB_WIDTH, drawnText, type CodeMeasure, type WrappedLine } from "../model/wrap";

/** Measures with a canvas in `font` (a CSS font shorthand). Printable ASCII is one column in every code font. */
export class CanvasMeasure implements CodeMeasure {
  readonly characterWidth: number;
  private readonly known = new Map<string, number>();

  constructor(private readonly context: { font: string; measureText(text: string): { width: number } }, readonly font: string) {
    context.font = font;
    this.characterWidth = context.measureText("M".repeat(100)).width / 100;
  }

  advance(cluster: string): number {
    if (cluster.length === 1 && cluster >= " " && cluster <= "~") return this.characterWidth;
    let width = this.known.get(cluster);
    if (width === undefined) {
      this.context.font = this.font;
      width = this.context.measureText(cluster).width;
      this.known.set(cluster, width);
    }
    return width;
  }
}

let graphemes: Intl.Segmenter | undefined;

/** What the browser draws as one character. */
export function* clusters(text: string): Generator<string> {
  // eslint-disable-next-line no-control-regex
  if (/^[\t\x20-\u02ff\u3131-\u318e\uac00-\ud7a3]*$/.test(text)) {
    yield* text;
    return;
  }
  graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const { segment } of graphemes.segment(text)) yield segment;
}

const nextTab = (x: number): number => (Math.floor(x / TAB_WIDTH) + 1) * TAB_WIDTH;

/** The caret nearest to `x`, measured from where the text starts. */
function offsetInPiece(text: string, x: number, measure: CodeMeasure): number {
  let offset = 0;
  let left = 0;
  for (const cluster of clusters(text)) {
    const right = cluster === "\t" ? nextTab(left) : left + measure.advance(cluster);
    if (x < (left + right) / 2) return offset;
    left = right;
    offset += cluster.length;
  }
  return offset;
}

/** The caret offset in `text` nearest to a point in its code area. A point on the cut of a very long line means its end. */
export function offsetAtPoint(text: string, point: { x: number; y: number }, lineHeight: number, wrap: WrappedLine | undefined, measure: CodeMeasure): number {
  const drawn = drawnText(text);
  let offset: number;
  if (wrap) {
    const index = Math.min(Math.max(0, Math.floor(point.y / lineHeight)), wrap.pieces.length - 1);
    const [start, end] = wrap.pieces[index]!;
    offset = start + offsetInPiece(drawn.slice(start, end), point.x - (index === 0 ? 0 : wrap.indent), measure);
  } else offset = offsetInPiece(drawn, point.x, measure);
  return drawn !== text && offset > drawn.length - 2 ? text.length : Math.min(offset, text.length);
}

/** The x of the caret before `offset`, measured from where the text starts. */
export function caretX(text: string, offset: number, measure: CodeMeasure): number {
  const drawn = drawnText(text);
  let [x, at] = [0, 0];
  for (const cluster of clusters(drawn)) {
    if (at >= offset) break;
    x = cluster === "\t" ? nextTab(x) : x + measure.advance(cluster);
    at += cluster.length;
  }
  return x;
}
