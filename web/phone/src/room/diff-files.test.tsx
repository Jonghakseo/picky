/**
 * The Changes tab draws a folded file's header only: a large diff costs what its open files cost. Rendered the way
 * `message-list-question.test.ts` does it: the component is called and the tree it returns is searched.
 */
import { describe, expect, it } from "vitest";
import type { ComponentChildren, VNode } from "preact";

import { DiffFileView } from "./DiffFiles";
import { clampDrawerWidth, draggedWidth, readDrawerWidth } from "./DrawerResize";
import type { DiffFile } from "@ui/room/policy/diff";

const file: DiffFile = {
  path: "agentd/src/queue/schedule.ts",
  status: "modified",
  additions: 2,
  deletions: 1,
  isBinary: false,
  isUnreadable: false,
  isTruncated: false,
  hunks: [
    { header: "@@ -18,3 +18,4 @@", lines: ["-  queue.push({ at });", "+  queue.push({ at, attempts: 0 });", "+  trim();", "   notify();"] },
    { header: "@@ -40,1 +41,1 @@", lines: [" }"] },
  ],
};

/** Every host element's class and data attributes, in order. */
function elements(node: ComponentChildren, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) elements(child, out);
    return out;
  }
  const vnode = node as VNode<Record<string, unknown> & { children?: ComponentChildren }>;
  if (typeof vnode.type === "string") out.push(vnode.props);
  return elements(vnode.props?.children, out);
}

const draw = (open: boolean) => elements(DiffFileView({ id: "diff-file-0", file, open, wrap: false, onToggle: () => {} }));
const lineRows = (drawn: Array<Record<string, unknown>>) => drawn.filter((props) => String(props.class ?? "").startsWith("diff-line"));

describe("a file in the Changes tab", () => {
  it("draws none of its lines while folded, only its header", () => {
    const folded = draw(false);
    expect(lineRows(folded)).toHaveLength(0);
    expect(folded.find((props) => props["aria-expanded"] === false)).toBeDefined();
  });

  it("draws each hunk's header and numbered lines when open", () => {
    const rows = lineRows(draw(true));
    // Two hunk headers and five lines.
    expect(rows.map((props) => props.class)).toEqual([
      "diff-line is-meta",
      "diff-line is-remove",
      "diff-line is-add",
      "diff-line is-add",
      "diff-line is-context",
      "diff-line is-meta",
      "diff-line is-context",
    ]);
    const gutters = draw(true).filter((props) => props.class === "diff-gutter").map((props) => `${String(props["data-old"])}:${String(props["data-new"])}`);
    expect(gutters).toEqual(["18:", ":18", ":19", "19:20", "40:41"]);
  });
});

describe("the drawer's width", () => {
  it("keeps the conversation at least 360px beside a column, and a strip beside an overlay", () => {
    expect(clampDrawerWidth(900, 1100, true)).toBe(740);
    expect(clampDrawerWidth(900, 900, false)).toBe(852);
    expect(clampDrawerWidth(200, 1100, true)).toBe(320);
  });

  it("saves nothing for a press without a sideways move, so the window's default keeps applying", () => {
    const start = { width: 440, room: 1120, column: true };
    expect(draggedWidth(start, 900, undefined)).toBeUndefined();
    expect(draggedWidth(start, 900, 900)).toBeUndefined();
  });

  it("saves where a drag ends, wider to the left", () => {
    const start = { width: 440, room: 1120, column: true };
    expect(draggedWidth(start, 900, 800)).toBe(540);
    expect(draggedWidth(start, 900, 1000)).toBe(340);
    expect(draggedWidth(start, 900, 100)).toBe(760);
  });

  it("reads back only a stored width it could use", () => {
    expect(readDrawerWidth("512")).toBe(512);
    expect(readDrawerWidth("100")).toBeUndefined();
    expect(readDrawerWidth("wide")).toBeUndefined();
    expect(readDrawerWidth(null)).toBeUndefined();
  });
});
