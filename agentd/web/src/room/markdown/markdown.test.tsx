import { describe, expect, it } from "vitest";
import type { ComponentChildren, VNode } from "preact";

import { Markdown, isMermaidFence } from "./Markdown";
import { MermaidBlock, MermaidDiagram } from "./MermaidBlock";
import { layoutMermaid } from "./mermaid-layout";

/** Flattens a rendered tree into the VNodes and the strings it contains. */
function walk(node: ComponentChildren, out: { types: unknown[]; text: string[] }): void {
  if (node === null || node === undefined || typeof node === "boolean") return;
  if (typeof node === "string" || typeof node === "number") {
    out.text.push(String(node));
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return;
  }
  const vnode = node as VNode<{ children?: ComponentChildren }>;
  out.types.push(vnode.type);
  walk(vnode.props?.children, out);
}

function render(text: string): { types: unknown[]; text: string[] } {
  const out = { types: [] as unknown[], text: [] as string[] };
  walk(Markdown({ text }), out);
  return out;
}

describe("markdown rendering", () => {
  it("keeps raw HTML as text instead of markup", () => {
    const result = render('<img src=x onerror="alert(1)">\n\n뒤 문단');
    expect(result.types).not.toContain("img");
    expect(result.types).not.toContain("script");
    expect(result.text.join("")).toContain('<img src=x onerror="alert(1)">');
  });

  it("keeps inline HTML as text too", () => {
    const result = render("앞 <b>굵게</b> 뒤");
    expect(result.types).not.toContain("b");
    expect(result.text.join("")).toContain("<b>");
  });

  it("still builds real elements for markdown structure", () => {
    const result = render("# 제목\n\n- 하나\n- 둘\n\n```ts\nconst a = 1;\n```\n");
    expect(result.types).toContain("h1");
    expect(result.types).toContain("ul");
    expect(result.types).toContain("code");
    expect(result.text.join("")).toContain("const a = 1;");
  });
});

describe("mermaid fences", () => {
  const sequence = [
    "sequenceDiagram",
    "  participant F as 프론트",
    "  participant R as Router",
    "  F->>R: 내 결제 내역",
    "  R-->>F: 합친 결과",
  ].join("\n");

  it("routes only mermaid fences to the diagram block", () => {
    const diagram = render("앞\n\n```mermaid\n" + sequence + "\n```");
    expect(diagram.types).toContain(MermaidBlock);
    expect(diagram.types).not.toContain("pre");

    const code = render("```js\nmermaid.init()\n```");
    expect(code.types).not.toContain(MermaidBlock);
    expect(code.types).toContain("pre");
    expect(isMermaidFence("Mermaid title=flow")).toBe(true);
  });

  it("lays Hangul out on two-column cells within the art width", () => {
    const layout = layoutMermaid(sequence);
    expect(layout?.kind).toBe("sequence");
    for (const row of layout!.rows) {
      expect(row.flatMap((span) => span.cells).reduce((sum, cell) => sum + cell.width, 0)).toBeLessThanOrEqual(layout!.columns);
    }
    const cells = layout!.rows.flat().flatMap((span) => span.cells);
    expect(cells).toContainEqual({ text: "프", width: 2 });
  });

  it("leaves undrawable sources to the code block", () => {
    expect(layoutMermaid('pie title Share\n  "A" : 1')).toBeNull();
    expect(layoutMermaid("  \n")).toBeNull();
  });

  it("draws labels as text and box rules as strokes, never as markup", () => {
    const layout = layoutMermaid(sequence)!;
    const out = { types: [] as unknown[], text: [] as string[] };
    walk(MermaidDiagram({ layout, label: "Sequence diagram" }), out);
    expect(out.types).toContain("svg");
    expect(out.types).toContain("path");
    const text = out.text.join("|");
    expect(text).toContain("프론트");
    expect(text).toContain("내 결제 내역");
    // Frames are strokes, so no box-drawing glyph reaches a <text> node.
    expect(text).not.toMatch(/[─│┌┐└┘]/);
  });
});
