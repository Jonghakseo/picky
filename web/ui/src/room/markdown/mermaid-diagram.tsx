/**
 * The drawn part of a ```mermaid block: the caption with the diagram kind and a source toggle, and
 * the diagram as SVG. Loaded with the layout engine the first time a reply contains a mermaid fence
 * (`MermaidBlock`), so none of it weighs on the first page load.
 *
 * The diagram is built from VNodes, never markup strings. Labels are centered in the columns the
 * layout reserved for them, box-drawing characters are stroked as lines and block elements (pie
 * bars) are filled as rectangles, because a monospaced font does not give Hangul exactly two cells
 * and its box and block glyphs leave gaps. The Mac paints the same cells in
 * `Picky/HUD/Mermaid/PickyMermaidDiagramView.swift`.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren, JSX } from "preact";

import { t } from "../i18n";
import type { MermaidCell, MermaidKind, MermaidLayout, MermaidRole, MermaidSpan } from "./mermaid-layout";

export { layoutMermaid } from "./mermaid-layout";

const KIND_KEYS: Record<MermaidKind, string> = {
  flowchart: "hud.markdown.diagram.flowchart",
  sequence: "hud.markdown.diagram.sequence",
  state: "hud.markdown.diagram.state",
  class: "hud.markdown.diagram.class",
  er: "hud.markdown.diagram.er",
  pie: "hud.markdown.diagram.pie",
  mindmap: "hud.markdown.diagram.mindmap",
  timeline: "hud.markdown.diagram.timeline",
  gitgraph: "hud.markdown.diagram.gitgraph",
};

export function mermaidKindLabel(kind: MermaidKind | null): string {
  return t(kind ? KIND_KEYS[kind] : "hud.markdown.diagram.generic");
}

export interface MermaidFrameProps {
  source: string;
  layout: MermaidLayout;
  showsSource: boolean;
  onToggleSource: () => void;
}

/** The block's chrome and content for a drawable layout. */
export function MermaidFrame({ source, layout, showsSource, onToggleSource }: MermaidFrameProps): JSX.Element {
  const scroller = useRef<HTMLDivElement>(null);
  const [fades, setFades] = useState(false);
  const updateFade = (): void => {
    const element = scroller.current;
    if (!element) return;
    setFades(element.scrollLeft + element.clientWidth < element.scrollWidth - 1);
  };
  // Also when the bubble or the window gets narrower, or the text larger.
  useEffect(() => {
    const element = scroller.current!;
    updateFade();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateFade);
    observer.observe(element);
    observer.observe(element.firstElementChild!);
    return () => observer.disconnect();
  }, [showsSource, layout]);

  const label = mermaidKindLabel(layout.kind);
  return (
    <div class="md-mermaid">
      <div class="md-mermaid-caption">
        <span class="md-mermaid-kind">{label}</span>
        <button
          class="md-mermaid-toggle"
          type="button"
          onClick={(event: MouseEvent) => {
            event.stopPropagation();
            onToggleSource();
          }}
        >
          {t(showsSource ? "hud.markdown.diagram.showDiagram" : "hud.markdown.diagram.showSource")}
        </button>
      </div>
      <div
        ref={scroller}
        class={fades ? "md-mermaid-scroll is-fading" : "md-mermaid-scroll"}
        tabIndex={0}
        onScroll={updateFade}
      >
        {showsSource ? <code class="md-mermaid-source">{source}</code> : <MermaidDiagram layout={layout} label={label} />}
      </div>
    </div>
  );
}

/** Cell size at the 12px supporting size; the SVG scales with --hud-font-scale. */
const FONT_SIZE = 12;
const CELL_WIDTH = FONT_SIZE * 0.6;
const CELL_HEIGHT = 15;
const BASELINE = 11.5;

/** An arm of a box-drawing character: 1 is a single line, 2 a double line. */
type Line = 1 | 2;

interface Arms {
  left?: Line;
  right?: Line;
  up?: Line;
  down?: Line;
  rounded?: boolean;
  dashed?: boolean;
  heavy?: boolean;
}

const BOX_ARMS: Record<string, Arms> = {};
function addArms(characters: string, arms: Arms): void {
  for (const character of characters) BOX_ARMS[character] = arms;
}
addArms("─", { left: 1, right: 1 });
addArms("│", { up: 1, down: 1 });
addArms("╌┄┈", { left: 1, right: 1, dashed: true });
addArms("╎┆┊", { up: 1, down: 1, dashed: true });
addArms("━", { left: 1, right: 1, heavy: true });
addArms("┃", { up: 1, down: 1, heavy: true });
addArms("┌", { right: 1, down: 1 });
addArms("┐", { left: 1, down: 1 });
addArms("└", { right: 1, up: 1 });
addArms("┘", { left: 1, up: 1 });
addArms("┏", { right: 1, down: 1, heavy: true });
addArms("┓", { left: 1, down: 1, heavy: true });
addArms("┗", { right: 1, up: 1, heavy: true });
addArms("┛", { left: 1, up: 1, heavy: true });
addArms("╭", { right: 1, down: 1, rounded: true });
addArms("╮", { left: 1, down: 1, rounded: true });
addArms("╰", { right: 1, up: 1, rounded: true });
addArms("╯", { left: 1, up: 1, rounded: true });
addArms("├", { right: 1, up: 1, down: 1 });
addArms("┤", { left: 1, up: 1, down: 1 });
addArms("┬", { left: 1, right: 1, down: 1 });
addArms("┴", { left: 1, right: 1, up: 1 });
addArms("┼", { left: 1, right: 1, up: 1, down: 1 });
addArms("┣", { right: 1, up: 1, down: 1, heavy: true });
addArms("┫", { left: 1, up: 1, down: 1, heavy: true });
addArms("┳", { left: 1, right: 1, down: 1, heavy: true });
addArms("┻", { left: 1, right: 1, up: 1, heavy: true });
addArms("╋", { left: 1, right: 1, up: 1, down: 1, heavy: true });
addArms("═", { left: 2, right: 2 });
addArms("║", { up: 2, down: 2 });
addArms("╔", { right: 2, down: 2 });
addArms("╗", { left: 2, down: 2 });
addArms("╚", { right: 2, up: 2 });
addArms("╝", { left: 2, up: 2 });
addArms("╤", { left: 2, right: 2, down: 1 });
addArms("╧", { left: 2, right: 2, up: 1 });
addArms("╪", { left: 2, right: 2, up: 1, down: 1 });
addArms("╟", { right: 1, up: 2, down: 2 });
addArms("╢", { left: 1, up: 2, down: 2 });
addArms("╫", { left: 1, right: 1, up: 2, down: 2 });

/** Block elements: the filled left fraction of the cell, or the faint `░` track of a pie bar. */
const BLOCKS: Record<string, { fraction: number; shade?: boolean }> = {
  "█": { fraction: 1 },
  "▉": { fraction: 7 / 8 },
  "▊": { fraction: 6 / 8 },
  "▋": { fraction: 5 / 8 },
  "▌": { fraction: 4 / 8 },
  "▍": { fraction: 3 / 8 },
  "▎": { fraction: 2 / 8 },
  "▏": { fraction: 1 / 8 },
  "░": { fraction: 1, shade: true },
};

/** Distance of a double line's rails from the cell center. */
const DOUBLE_GAP = round(CELL_WIDTH / 4);
/** Bars stay off the row edges, so bars on neighbouring rows stay apart as text lines do. */
const BAR_INSET = 3;

function roleClass(role: MermaidRole): string {
  if (role === "text") return "mm-text";
  if (role === "edge" || role === "edgeLabel") return "mm-edge";
  return "mm-border";
}

function spanColumns(cells: MermaidCell[]): number {
  return cells.reduce((sum, cell) => sum + cell.width, 0);
}

type Direction = "left" | "right" | "up" | "down";
const DIRECTIONS: Direction[] = ["left", "right", "up", "down"];
const BACK: Record<Direction, Direction> = { left: "right", right: "left", up: "down", down: "up" };

function strokePath(arms: Arms, column: number, row: number): string {
  const minX = column * CELL_WIDTH;
  const maxX = minX + CELL_WIDTH;
  const top = row * CELL_HEIGHT;
  const bottom = top + CELL_HEIGHT;
  const cx = round(minX + CELL_WIDTH / 2);
  const cy = round(top + CELL_HEIGHT / 2);
  if (arms.rounded) {
    const radius = Math.min(CELL_WIDTH, CELL_HEIGHT) / 2;
    const hx = arms.left ? minX : maxX;
    const vy = arms.up ? top : bottom;
    const turnX = cx + (arms.left ? -radius : radius);
    const turnY = cy + (arms.up ? -radius : radius);
    return `M${round(hx)} ${cy}H${round(turnX)}Q${cx} ${cy} ${cx} ${round(turnY)}V${round(vy)}`;
  }
  // Each arm runs from near the center to its cell edge. A single arm stops at a crossing double
  // line's near rail; double rails join their neighbours so corners and tees close without stubs.
  let d = "";
  const gap = DOUBLE_GAP;
  for (const direction of DIRECTIONS) {
    const line = arms[direction];
    if (!line) continue;
    const horizontal = direction === "left" || direction === "right";
    const before = arms[horizontal ? "up" : "left"];
    const after = arms[horizontal ? "down" : "right"];
    const back = arms[BACK[direction]];
    const rails: Array<[across: number, start: number]> = [];
    if (line === 1) {
      rails.push([0, before === 2 || after === 2 ? gap : 0]);
    } else {
      for (const across of [-gap, gap]) {
        const side = across < 0 ? before : after;
        const opposite = across < 0 ? after : before;
        rails.push([across, side ? (side === 2 ? gap : 0) : back ? 0 : opposite === 2 ? -gap : 0]);
      }
    }
    for (const [across, start] of rails) {
      if (direction === "left") d += `M${round(cx - start)} ${round(cy + across)}H${round(minX)}`;
      else if (direction === "right") d += `M${round(cx + start)} ${round(cy + across)}H${round(maxX)}`;
      else if (direction === "up") d += `M${round(cx + across)} ${round(cy - start)}V${round(top)}`;
      else d += `M${round(cx + across)} ${round(cy + start)}V${round(bottom)}`;
    }
  }
  return d;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

/** The diagram as SVG VNodes. Pure, so tests can call it directly. */
export function MermaidDiagram({ layout, label }: { layout: MermaidLayout; label: string }): JSX.Element {
  const strokes = new Map<string, string>();
  const fills = new Map<string, string>();
  const texts: ComponentChildren[] = [];
  layout.rows.forEach((row: MermaidSpan[], rowIndex) => {
    let column = 0;
    for (const span of row) {
      const roleName = roleClass(span.role);
      // Titles (pie, timeline, frontmatter) read as one run like labels; cell by cell, Hangul would
      // spread over its two-cell slots.
      if (span.role === "text" || span.role === "edgeLabel" || span.role === "title") {
        let start = 0;
        while (start < span.cells.length && span.cells[start].text === " ") start++;
        let end = span.cells.length;
        while (end > start && span.cells[end - 1].text === " ") end--;
        if (end > start) {
          const core = span.cells.slice(start, end);
          const slotStart = column + spanColumns(span.cells.slice(0, start));
          const center = (slotStart + spanColumns(core) / 2) * CELL_WIDTH;
          texts.push(
            <text
              key={texts.length}
              class={span.role === "text" ? "mm-label mm-text" : "mm-label mm-edge"}
              x={round(center)}
              y={round(rowIndex * CELL_HEIGHT + BASELINE)}
              text-anchor="middle"
            >
              {core.map((cell) => cell.text).join("")}
            </text>,
          );
        }
      } else {
        let cellColumn = column;
        // One rectangle per run of blocks, so a bar has no seams between its cells.
        let bar: { start: number; end: number; shade: boolean } | null = null;
        const flushBar = (): void => {
          if (!bar) return;
          const key = `${roleName}${bar.shade ? " mm-shade" : ""}`;
          const y = round(rowIndex * CELL_HEIGHT + BAR_INSET);
          const d = `M${round(bar.start)} ${y}H${round(bar.end)}V${round(y + CELL_HEIGHT - BAR_INSET * 2)}H${round(bar.start)}Z`;
          fills.set(key, (fills.get(key) ?? "") + d);
          bar = null;
        };
        for (const cell of span.cells) {
          const block = cell.width > 0 ? BLOCKS[cell.text] : undefined;
          if (block) {
            const x = cellColumn * CELL_WIDTH;
            const shade = block.shade === true;
            if (!bar || bar.shade !== shade || bar.end < x - 0.01) {
              flushBar();
              bar = { start: x, end: x, shade };
            }
            bar.end = x + block.fraction * CELL_WIDTH;
            cellColumn += cell.width;
            continue;
          }
          flushBar();
          const arms = cell.width > 0 ? BOX_ARMS[cell.text] : undefined;
          if (arms) {
            const key = `${roleName}${arms.dashed ? " mm-dashed" : ""}${arms.heavy ? " mm-heavy" : ""}`;
            strokes.set(key, (strokes.get(key) ?? "") + strokePath(arms, cellColumn, rowIndex));
          } else if (cell.width > 0 && cell.text !== " ") {
            texts.push(
              <text
                key={texts.length}
                class={roleName}
                x={round((cellColumn + cell.width / 2) * CELL_WIDTH)}
                y={round(rowIndex * CELL_HEIGHT + BASELINE)}
                text-anchor="middle"
              >
                {cell.text}
              </text>,
            );
          }
          cellColumn += cell.width;
        }
        flushBar();
      }
      column += spanColumns(span.cells);
    }
  });

  const width = Math.ceil(layout.columns * CELL_WIDTH);
  const height = layout.rows.length * CELL_HEIGHT;
  return (
    <svg
      class="md-mermaid-svg"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${width} ${height}`}
      style={{
        width: `calc(${width}px * var(--hud-font-scale, 1))`,
        height: `calc(${height}px * var(--hud-font-scale, 1))`,
      }}
    >
      {[...fills].map(([className, d]) => (
        <path key={`fill ${className}`} class={`mm-fill ${className}`} d={d} />
      ))}
      {[...strokes].map(([className, d]) => (
        <path key={className} class={`mm-stroke ${className}`} d={d} />
      ))}
      {texts}
    </svg>
  );
}
