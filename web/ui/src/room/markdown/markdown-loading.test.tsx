import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentChildren, VNode } from "preact";

/** The element types and the text in a rendered tree. */
function flatten(node: ComponentChildren, out: { types: unknown[]; text: string[] } = { types: [], text: [] }): { types: unknown[]; text: string[] } {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.text.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) flatten(child, out);
    return out;
  }
  const vnode = node as VNode<{ children?: ComponentChildren }>;
  out.types.push(vnode.type);
  flatten(vnode.props?.children, out);
  return out;
}

const DOCUMENT = "# 제목\n\n- 하나\n- 둘\n\n<b>굵게</b>";

describe("markdown renderer loaded on first use", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.doUnmock("./markdown-render");
    vi.useRealTimers();
  });

  it("shows a document as its whole plain text until the renderer arrives, then renders it", async () => {
    const { Markdown, loadMarkdownRenderer, markdownRendererState } = await import("./Markdown");
    const before = flatten(Markdown({ form: "document", text: DOCUMENT }));
    expect(before.types).toEqual(["div", "p"]);
    expect(before.text.join("")).toBe(DOCUMENT);

    expect(await loadMarkdownRenderer()).toBe(true);
    expect(markdownRendererState.value).toBe("ready");
    const after = flatten(Markdown({ form: "document", text: DOCUMENT }));
    expect(after.types).toContain("h1");
    expect(after.types).toContain("ul");
    expect(after.types).not.toContain("b");
  });

  it("keeps the plain text when the renderer does not arrive, and asks again only after a pause", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.doMock("./markdown-render", () => {
      throw new Error("offline");
    });
    const { Markdown, MARKDOWN_RETRY_MS, loadMarkdownRenderer, markdownRendererState } = await import("./Markdown");

    expect(await loadMarkdownRenderer()).toBe(false);
    expect(markdownRendererState.value).toBe("plain");
    expect(flatten(Markdown({ form: "document", text: DOCUMENT })).text.join("")).toBe(DOCUMENT);

    vi.doUnmock("./markdown-render");
    expect(await loadMarkdownRenderer()).toBe(false);
    vi.advanceTimersByTime(MARKDOWN_RETRY_MS);
    expect(await loadMarkdownRenderer()).toBe(true);
    expect(markdownRendererState.value).toBe("ready");
    expect(flatten(Markdown({ form: "document", text: DOCUMENT })).types).toContain("h1");
  });

  it("lets a room open with the plain text when the renderer is slow", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.doMock("./markdown-render", () => new Promise(() => {}));
    const { MARKDOWN_WAIT_MS, loadMarkdownRenderer, markdownRendererState } = await import("./Markdown");

    void loadMarkdownRenderer();
    vi.advanceTimersByTime(MARKDOWN_WAIT_MS - 1);
    expect(markdownRendererState.value).toBe("loading");
    vi.advanceTimersByTime(1);
    expect(markdownRendererState.value).toBe("plain");
  });
});
