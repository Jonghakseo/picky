/**
 * Draws one line of code: syntax colors as text colors, everything else as layers behind the text, bottom to top: changed
 * words, find matches, the current match, the selection (`PickyReviewLineGlyphs.drawCode` in PickyReviewDiffTable.swift).
 */
import type { TextRange } from "../model/inline-diff";
import type { LineSelection } from "../model/selection";
import type { WrappedLine } from "../model/wrap";
import { drawnLength } from "../model/wrap";
import { SYNTAX_TOKENS, type LineSpans } from "../syntax/spans";

export interface CodeContent {
  readonly text: string;
  readonly spans?: LineSpans;
  readonly changed?: readonly TextRange[];
  readonly matches?: readonly TextRange[];
  readonly currentMatch?: TextRange;
  readonly selection?: LineSelection;
  readonly wrap?: WrappedLine;
}

const [CHANGED, MATCH, CURRENT, SELECTED] = [1, 2, 4, 8];
const LAYERS = [[CHANGED, "rv-changed"], [MATCH, "rv-match"], [CURRENT, "rv-current"], [SELECTED, "rv-selected"]] as const;
/** Room for the 400 drawn units, the space, the ellipsis and an end. */
const [colors, layers] = [new Uint8Array(480), new Uint8Array(480)];

function paint(ranges: readonly TextRange[] | undefined, bit: number, end: number, drawnEnd: number): void {
  for (const [from, to] of ranges ?? []) {
    // A range that goes on past the cut reaches the end of the ellipsis.
    const until = to > end ? drawnEnd : to;
    for (let index = Math.min(from, end); index < until; index += 1) layers[index]! |= bit;
  }
}

/** Fills `target` with the line. Its children are replaced; the element itself stays, so sideways scrolling never redraws. */
export function drawCode(target: HTMLElement, content: CodeContent): void {
  const end = drawnLength(content.text);
  const text = end < content.text.length ? `${content.text.slice(0, end)} \u2026` : content.text;
  const { spans, selection } = content;
  const isPlain = !spans?.length && !content.changed?.length && !content.matches?.length && !selection;
  if (isPlain && !content.wrap) {
    const child = target.firstChild;
    if (child !== null && child === target.lastChild && child.nodeType === 3) (child as Text).data = text;
    else target.textContent = text;
    return;
  }
  colors.fill(0, 0, text.length + 1);
  layers.fill(0, 0, text.length + 1);
  // A nested span comes after its parent and wins.
  if (spans) for (let index = 0; index < spans.length; index += 3) colors.fill(spans[index + 2]! + 1, spans[index]!, Math.min(spans[index]! + spans[index + 1]!, end));
  paint(content.changed, CHANGED, end, text.length);
  paint(content.matches, MATCH, end, text.length);
  if (content.currentMatch) paint([content.currentMatch], CURRENT, end, text.length);
  if (selection) paint([selection.range], SELECTED, end, text.length);

  const pieces: readonly TextRange[] = content.wrap?.pieces ?? [[0, text.length]];
  const nodes = pieces.flatMap(([from, to], index): Node[] => {
    const isLast = index === pieces.length - 1;
    const runs = drawRuns(text, from, to);
    // A selected line break shows as a sliver past the last character, like in a text view.
    if (selection && (isLast ? selection.includesLineBreak : selection.range[1] > to && selection.range[0] < to)) {
      const sliver = document.createElement("span");
      sliver.className = "rv-layer rv-selected rv-break";
      runs.push(sliver);
    }
    if (!content.wrap) return runs;
    const line = document.createElement("div");
    line.className = "rv-piece";
    if (index > 0) line.style.paddingLeft = `${content.wrap.indent}px`;
    line.append(...runs);
    return [line];
  });
  target.replaceChildren(...nodes);
}

function drawRuns(text: string, from: number, to: number): Node[] {
  const runs: Node[] = [];
  let start = from;
  while (start < to) {
    const [color, layer] = [colors[start]!, layers[start]!];
    let stop = start + 1;
    while (stop < to && colors[stop] === color && layers[stop] === layer) stop += 1;
    const part = text.slice(start, stop);
    if (color === 0 && layer === 0) runs.push(document.createTextNode(part));
    else {
      const run = document.createElement("span");
      let name = color === 0 ? "" : `rv-${SYNTAX_TOKENS[color - 1]}`;
      if (layer !== 0) {
        name += " rv-layer";
        for (const [bit, layerName] of LAYERS) if (layer & bit) name += ` ${layerName}`;
      }
      run.className = name;
      run.textContent = part;
      runs.push(run);
    }
    start = stop;
  }
  return runs;
}
