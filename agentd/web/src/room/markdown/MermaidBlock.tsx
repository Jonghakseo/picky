/**
 * A ```mermaid fence drawn as a diagram, matching the Mac bubble
 * (`Picky/HUD/Mermaid/PickyMermaidDiagramView.swift`): the code block frame, a
 * caption with the diagram kind and a source toggle, and the diagram in a
 * sideways scroller that fades at the trailing edge while more is off-screen.
 *
 * The diagram is SVG built from VNodes, never markup strings. Labels are
 * centered in the columns the layout reserved for them and box-drawing
 * characters are stroked as lines, because a monospaced font does not give
 * Hangul exactly two cells and its box glyphs leave gaps.
 *
 * Until the engine chunk loads, and whenever a source cannot be drawn, the
 * block is the ordinary code block.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren, JSX } from "preact";

import { t } from "../i18n";
import type { MermaidCell, MermaidKind, MermaidLayout, MermaidRole, MermaidSpan } from "./mermaid-layout";
import { CodeBlock } from "./CodeBlock";

type LayoutFunction = (source: string) => MermaidLayout | null;

let engine: Promise<LayoutFunction> | null = null;
let loadedEngine: LayoutFunction | null = null;
const layoutCache = new Map<string, MermaidLayout | null>();

function loadEngine(): Promise<LayoutFunction> {
  engine ??= import("./mermaid-layout").then((module) => {
    loadedEngine = module.layoutMermaid;
    return module.layoutMermaid;
  });
  return engine;
}

function cachedLayout(layout: LayoutFunction, source: string): MermaidLayout | null {
  if (!layoutCache.has(source)) {
    if (layoutCache.size >= 64) layoutCache.delete(layoutCache.keys().next().value as string);
    layoutCache.set(source, layout(source));
  }
  return layoutCache.get(source) ?? null;
}

export function MermaidBlock({ source }: { source: string }): JSX.Element {
  const [layoutFn, setLayoutFn] = useState<LayoutFunction | null>(() => loadedEngine);
  const [showsSource, setShowsSource] = useState(false);

  useEffect(() => {
    if (layoutFn) return;
    let live = true;
    loadEngine().then(
      (fn) => {
        if (live) setLayoutFn(() => fn);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [layoutFn]);

  const layout = layoutFn ? cachedLayout(layoutFn, source) : null;
  if (!layout) return <MermaidFallback source={source} />;
  return (
    <MermaidFrame
      source={source}
      layout={layout}
      showsSource={showsSource}
      onToggleSource={() => setShowsSource((value) => !value)}
    />
  );
}

/**
 * While the engine loads, and for a diagram it cannot draw (an unsupported kind, a parse failure,
 * a source too long), the source shows as an ordinary code block: framed, with its copy button.
 */
export function MermaidFallback({ source }: { source: string }): JSX.Element {
  return <CodeBlock text={source} lang="mermaid" />;
}

const KIND_KEYS: Record<MermaidKind, string> = {
  flowchart: "hud.markdown.diagram.flowchart",
  sequence: "hud.markdown.diagram.sequence",
  state: "hud.markdown.diagram.state",
  class: "hud.markdown.diagram.class",
  er: "hud.markdown.diagram.er",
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
  useEffect(updateFade, [showsSource, layout]);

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

interface Arms {
  left?: boolean;
  right?: boolean;
  up?: boolean;
  down?: boolean;
  rounded?: boolean;
  dashed?: boolean;
  heavy?: boolean;
}

const BOX_ARMS: Record<string, Arms> = {};
function addArms(characters: string, arms: Arms): void {
  for (const character of characters) BOX_ARMS[character] = arms;
}
addArms("─", { left: true, right: true });
addArms("│", { up: true, down: true });
addArms("╌┄┈", { left: true, right: true, dashed: true });
addArms("╎┆┊", { up: true, down: true, dashed: true });
addArms("━", { left: true, right: true, heavy: true });
addArms("┃", { up: true, down: true, heavy: true });
addArms("┌", { right: true, down: true });
addArms("┐", { left: true, down: true });
addArms("└", { right: true, up: true });
addArms("┘", { left: true, up: true });
addArms("╭", { right: true, down: true, rounded: true });
addArms("╮", { left: true, down: true, rounded: true });
addArms("╰", { right: true, up: true, rounded: true });
addArms("╯", { left: true, up: true, rounded: true });
addArms("├", { right: true, up: true, down: true });
addArms("┤", { left: true, up: true, down: true });
addArms("┬", { left: true, right: true, down: true });
addArms("┴", { left: true, right: true, up: true });
addArms("┼", { left: true, right: true, up: true, down: true });

function roleClass(role: MermaidRole): string {
  if (role === "text") return "mm-text";
  if (role === "edge" || role === "edgeLabel") return "mm-edge";
  return "mm-border";
}

function spanColumns(cells: MermaidCell[]): number {
  return cells.reduce((sum, cell) => sum + cell.width, 0);
}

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
  let d = "";
  if (arms.left || arms.right) d += `M${round(arms.left ? minX : cx)} ${cy}H${round(arms.right ? maxX : cx)}`;
  if (arms.up || arms.down) d += `M${cx} ${round(arms.up ? top : cy)}V${round(arms.down ? bottom : cy)}`;
  return d;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

/** The diagram as SVG VNodes. Pure, so tests can call it directly. */
export function MermaidDiagram({ layout, label }: { layout: MermaidLayout; label: string }): JSX.Element {
  const strokes = new Map<string, string>();
  const texts: ComponentChildren[] = [];
  layout.rows.forEach((row: MermaidSpan[], rowIndex) => {
    let column = 0;
    for (const span of row) {
      const roleName = roleClass(span.role);
      if (span.role === "text" || span.role === "edgeLabel") {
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
        for (const cell of span.cells) {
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
      {[...strokes].map(([className, d]) => (
        <path key={className} class={`mm-stroke ${className}`} d={d} />
      ))}
      {texts}
    </svg>
  );
}
