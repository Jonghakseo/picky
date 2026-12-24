import { describe, expect, it } from "vitest";
import type { ComponentChildren, VNode } from "preact";

import { writeClipboard } from "../copy";
import { CodeBlock, CodeBlockView } from "./CodeBlock";
import type { MarkdownForm } from "./Markdown";
import { isMermaidFence, renderMarkdown } from "./markdown-render";
import { firstColumnIsIndex, MacTable, usesCards } from "./MacTable";
import { MermaidBlock, MermaidFallback } from "./MermaidBlock";
import { MermaidDiagram } from "./mermaid-diagram";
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
  walk(renderMarkdown({ text }), out);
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
    expect(result.types).toContain(CodeBlock);
  });
});

describe("line breaks", () => {
  const shown = (text: string, form: MarkdownForm) => {
    const out = { types: [] as unknown[], text: [] as string[] };
    walk(renderMarkdown({ text, form }), out);
    return { breaks: out.types.filter((type) => type === "br").length, paragraphs: out.types.filter((type) => type === "p").length, text: out.text.join("") };
  };

  // parity: P07-212
  it("come from <br>, and a line of it alone separates paragraphs", () => {
    expect(shown("first<br>second `<br>`", "document")).toEqual({ breaks: 1, paragraphs: 1, text: "firstsecond <br>" });
    expect(shown("one\n<br>\ntwo", "document")).toEqual({ breaks: 0, paragraphs: 2, text: "onetwo" });
    expect(shown("```\n<br>\n```", "document").breaks).toBe(0);
  });

  // parity: P07-216
  it("stay in a quote everywhere, and in a message's paragraphs, but not in a file's wrapped lines", () => {
    expect(shown("> one\n> two", "document").breaks).toBe(1);
    expect(shown("one\ntwo", "message").breaks).toBe(1);
    expect(shown("one\ntwo", "document")).toEqual({ breaks: 0, paragraphs: 1, text: "one\ntwo" });
  });
});

describe("the Mac's reading", () => {
  const types = (text: string, form: MarkdownForm) => {
    const out = { types: [] as unknown[], text: [] as string[] };
    walk(renderMarkdown({ text, form }), out);
    return out;
  };

  // parity: P01-061, P07-210
  it("shows a quote in a message as its source, and in a document as a quote", () => {
    expect(types("> a **b**\n> c", "macMessage").text.join("")).toBe("> a b> c");
    expect(types("> a", "macMessage").types).not.toContain("blockquote");
    expect(types("> a", "macDocument").types).toContain("blockquote");
  });

  // parity: P07-210
  it("puts neighboring bullets in one list and leaves numbers as text", () => {
    const { types: found, text } = types("- a\n- b\n1. c\n- d", "macMessage");
    expect(found.filter((type) => type === "ul").length).toBe(2);
    expect(found).not.toContain("ol");
    expect(text).toEqual(["a", "b", "1. c", "d"]);
  });

  it("draws tables with the Mac's table, and only a message's turn into cards", () => {
    const table = (form: MarkdownForm) => findElement(renderMarkdown({ text: "| a | b |\n|---|---|\n| 1 | 2 |", form }), (vnode) => vnode.type === MacTable);
    expect([table("macMessage"), table("macDocument"), table("message")].map((found) => (found?.props as { turnsIntoCards?: boolean } | undefined)?.turnsIntoCards)).toEqual([true, false, undefined]);
  });

  // parity: P01-087
  it("turns four columns into cards below 440 points or when a word would not fit", () => {
    expect([usesCards(4, 100, 439, 1), usesCards(4, 100, 440, 1), usesCards(4, 100, 440, 1.2), usesCards(4, 600, 500, 1), usesCards(3, 900, 100, 1)]).toEqual([true, false, true, true, false]);
  });

  // parity: P01-089
  it("takes a first column of one to three characters for a row number", () => {
    expect([firstColumnIsIndex([["1"], ["A2"]]), firstColumnIsIndex([["1"], [""]]), firstColumnIsIndex([["Name"]]), firstColumnIsIndex([])]).toEqual([true, false, false, false]);
  });
});

/** The first element in a rendered tree that matches. */
function findElement(node: ComponentChildren, match: (vnode: VNode) => boolean): VNode | undefined {
  if (node === null || node === undefined || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, match);
      if (found) return found;
    }
    return undefined;
  }
  const vnode = node as VNode<{ children?: ComponentChildren }>;
  if (match(vnode)) return vnode;
  return findElement(vnode.props?.children, match);
}

describe("code blocks", () => {
  /** The props of every code block in the rendered tree, in order. */
  function codeBlocks(text: string): Array<{ text: string; lang?: string }> {
    const found: Array<{ text: string; lang?: string }> = [];
    const visit = (node: ComponentChildren): void => {
      if (node === null || node === undefined || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(visit);
      const vnode = node as VNode<{ children?: ComponentChildren; text?: string; lang?: string }>;
      if (vnode.type === CodeBlock) found.push({ text: vnode.props.text ?? "", lang: vnode.props.lang });
      visit(vnode.props?.children);
    };
    visit(renderMarkdown({ text }));
    return found;
  }

  it("gives each block a copy of only its own text", () => {
    const blocks = codeBlocks(["설명 문단", "", "```sh", "pnpm install", "pnpm test", "```", "", "사이 문단", "", "```", "echo done", "```"].join("\n"));
    expect(blocks).toEqual([
      { text: "pnpm install\npnpm test", lang: "sh" },
      { text: "echo done", lang: "" },
    ]);
  });

  it("writes exactly the given text to the clipboard", async () => {
    const written: string[] = [];
    expect(await writeClipboard("pnpm test", { writeText: async (text: string) => void written.push(text) })).toBe(true);
    expect(written).toEqual(["pnpm test"]);
  });

  it("puts this block's text on the clipboard when its button is pressed", async () => {
    const written: string[] = [];
    const clipboard = { writeText: async (text: string) => void written.push(text) };
    const view = CodeBlockView({ text: "pnpm test", lang: "sh", copied: false, onCopy: (text) => void writeClipboard(text, clipboard) });
    const button = findElement(view, (vnode) => vnode.type === "button");
    let stopped = false;
    (button?.props as unknown as { onClick: (event: { stopPropagation(): void }) => void }).onClick({ stopPropagation: () => (stopped = true) });
    await Promise.resolve();
    expect(written).toEqual(["pnpm test"]);
    // A tap on the button is not also a tap on the bubble around it.
    expect(stopped).toBe(true);
  });

  it("shows a diagram it cannot draw as a framed code block with the same copy button", () => {
    const fallback = MermaidFallback({ source: "gantt\n  title Plan" });
    expect(fallback.type).toBe(CodeBlock);
    const props = fallback.props as { text: string; lang?: string };
    expect(props.text).toBe("gantt\n  title Plan");
    const view = CodeBlockView({ ...props, copied: false, onCopy: () => {} });
    expect((view.props as { class?: string }).class).toBe("md-code");
    expect(findElement(view, (vnode) => vnode.type === "pre")).toBeDefined();
  });

  it("reports a refused or missing clipboard instead of claiming it copied", async () => {
    expect(await writeClipboard("x", { writeText: () => Promise.reject(new Error("NotAllowedError")) })).toBe(false);
    expect(await writeClipboard("x", undefined)).toBe(false);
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
    expect(code.types).toContain(CodeBlock);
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
    expect(layoutMermaid("gantt\n  title Plan\n  section A\n  Task : a1, 2026-01-01, 3d")).toBeNull();
    expect(layoutMermaid("  \n")).toBeNull();
  });

  /** The labels a layout draws as text, in reading order. */
  function labels(source: string): string[] {
    return layoutMermaid(source)!
      .rows.flat()
      .filter((span) => span.role === "text" || span.role === "edgeLabel")
      .map((span) => span.cells.map((cell) => cell.text).join("").trim())
      .filter((text) => text.length > 0);
  }

  it.each([
    ["pie", 'pie title Pets\n  "Dogs" : 386\n  "Cats" : 85', ["Dogs", "Cats"]],
    ["mindmap", "mindmap\n  root((Picky))\n    Mac\n      HUD\n    Phone", ["Picky", "HUD", "Phone"]],
    ["timeline", "timeline\n  title Release\n  2026-11 : beta\n  2026-12 : 1.0", ["beta", "1.0"]],
    ["gitgraph", "gitGraph\n  commit\n  branch feat\n  checkout feat\n  commit\n  checkout main\n  merge feat", ["(feat)"]],
  ])("draws a %s diagram", (kind, source, expected) => {
    expect(layoutMermaid(source)?.kind).toBe(kind);
    const drawn = labels(source).join(" ");
    for (const label of expected) expect(drawn).toContain(label);
  });

  it("keeps a kebab-case id as one node and the label of every parallel edge", () => {
    expect(labels("flowchart LR\n  step-1-->step-2")).toEqual(["step-1", "step-2"]);
    expect(labels("flowchart LR\n  A -->|one| B\n  A -->|two| B").join(" ")).toContain("one / two");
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

  it("strokes double lines and fills pie bars instead of drawing their glyphs", () => {
    const sources = [
      "flowchart TD\n  A{Ok?} -->|yes| B\n  A -->|no| C",
      "sequenceDiagram\n  A->>+B: hi\n  B-->>-A: ok",
      'pie title 화면별 키\n  "Dogs" : 386\n  "Cats" : 85',
    ];
    for (const source of sources) {
      const out = { types: [] as unknown[], text: [] as string[] };
      walk(MermaidDiagram({ layout: layoutMermaid(source)!, label: "Diagram" }), out);
      // Box drawing (U+2500-257F) and block elements (U+2580-259F) are all painted as shapes.
      expect(out.text.join("|")).not.toMatch(/[\u2500-\u259F]/);
      // A title is one run of text, so Hangul is not spread one syllable per two cells.
      if (source.startsWith("pie")) expect(out.text).toContain("화면별 키");
    }
  });
});
