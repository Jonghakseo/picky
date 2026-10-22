/**
 * Mermaid layout for the phone, the same engine and cell model as the Mac.
 *
 * grok-mermaid (the renderer Pi's TUI uses) lays a diagram out as box-drawing
 * text. Each styled span is split into grapheme clusters with their display
 * width, so `MermaidDiagram` can place them on a cell grid. The Mac runs the
 * same calls from `Picky/Resources/picky-mermaid.js`
 * (`agentd/scripts/build-mermaid-bundle.mjs`) and paints them in
 * `Picky/HUD/Mermaid/PickyMermaidDiagramView.swift`.
 *
 * This module is loaded with `import()` the first time a reply contains a
 * mermaid fence, so the engine stays out of the first page load.
 */
import { diagramKind, render } from "grok-mermaid";
// The width helpers are not in the package's export map; import the file directly.
import { measured } from "../../../../node_modules/grok-mermaid/dist/width.js";

export type MermaidRole = "border" | "text" | "edge" | "edgeLabel" | "title" | "none";
export type MermaidKind = "flowchart" | "sequence" | "state" | "class" | "er";

export interface MermaidCell {
  text: string;
  /** Grid columns the cluster occupies: 0, 1 or 2 (Hangul and other wide text). */
  width: number;
}

export interface MermaidSpan {
  role: MermaidRole;
  cells: MermaidCell[];
}

export interface MermaidLayout {
  kind: MermaidKind | null;
  /** Width of the art in grid columns. Rows drop trailing blanks, so they can be shorter. */
  columns: number;
  rows: MermaidSpan[][];
}

/** Sources longer than this stay code blocks, as on the Mac. */
export const MAX_MERMAID_SOURCE_LENGTH = 20_000;

/**
 * The diagram for a mermaid source, or null when it cannot be drawn: an
 * unsupported type, an empty or unreadable source, or a refused layout.
 * Callers show null as the plain code block.
 */
export function layoutMermaid(source: string): MermaidLayout | null {
  if (source.length > MAX_MERMAID_SOURCE_LENGTH || source.trim().length === 0) return null;
  let art: ReturnType<typeof render>;
  try {
    art = render(source);
  } catch {
    return null;
  }
  if (!art) return null;
  const rows = art.styled.map((row) =>
    row.map((span) => ({
      role: span.cls as MermaidRole,
      cells: [...measured(span.text)].map(([text, width]) => ({ text, width })),
    })),
  );
  return { kind: diagramKind(source) as MermaidKind | null, columns: art.width, rows };
}
