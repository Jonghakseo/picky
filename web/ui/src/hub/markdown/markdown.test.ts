/** The Hub's Markdown documents (`PickyMarkdownEditingTests`). */
import { describe, expect, it } from "vitest";
import cases from "../../../../../contracts/markdown/cases.json";
import expected from "../../../../../contracts/markdown/expected.json";
import { parseDocument, toggledTask } from "./document";
import { applyEdit, indented, insertTime, newline, toggleBold, toggleStyle, type MarkdownEdit } from "./editing";
import { sourcePieces, sourceRuns } from "./source-style";

/** The text after an edit, with the selection written into it as `|` or `[...]`. */
function result(text: string, edit: MarkdownEdit | undefined): string | undefined {
  if (!edit) return undefined;
  const { start, end } = edit.selection;
  const after = applyEdit(text, edit);
  return start === end ? `${after.slice(0, start)}|${after.slice(start)}` : `${after.slice(0, start)}[${after.slice(start, end)}]${after.slice(end)}`;
}
/** Reads the same notation. */
function marked(source: string): [text: string, selection: { start: number; end: number }] {
  const caret = source.indexOf("|");
  if (caret >= 0) return [source.replace("|", ""), { start: caret, end: caret }];
  const [start, end] = [source.indexOf("\u00ab"), source.indexOf("\u00bb") - 1];
  return [source.replace(/[\u00ab\u00bb]/g, ""), { start, end }];
}
const run = (edit: (text: string, selection: { start: number; end: number }) => MarkdownEdit | undefined, source: string): string | undefined => {
  const [text, selection] = marked(source);
  return result(text, edit(text, selection));
};

describe("reading", () => {
  // parity: P12-170
  it("sees headings, nested items, check boxes and recording times", () => {
    expect(parseDocument("# Plan\r\nfirst\nline\n\n- [ ] 04:12 Ask\n  - [x] done\n3) third\n> a\n> b\n####### seven")).toEqual([
      { kind: "heading", level: 1, text: "Plan" },
      { kind: "paragraph", text: "first\nline" },
      { kind: "item", indent: 0, marker: { kind: "task", isDone: false }, time: "04:12", text: "Ask", line: 4 },
      { kind: "item", indent: 1, marker: { kind: "task", isDone: true }, text: "done", line: 5 },
      { kind: "item", indent: 0, marker: { kind: "ordered", number: 3 }, text: "third", line: 6 },
      { kind: "quote", text: "a\nb" },
      { kind: "paragraph", text: "####### seven" },
    ]);
  });

  // parity: P12-170
  it("leaves fenced code as written, and a time needs the space after it", () => {
    expect(parseDocument("```\n- [ ] x\n  y\n```\n- 04:12")).toEqual([{ kind: "code", text: "- [ ] x\n  y" }, { kind: "item", indent: 0, marker: { kind: "bullet" }, text: "04:12", line: 4 }]);
    expect(parseDocument("```\nopen")).toEqual([{ kind: "code", text: "open" }]);
  });

  it("ticks a check box and nothing else", () => {
    expect(toggledTask("a\n* [ ] b\n- [ ] c", 1)).toBe("a\n* [x] b\n- [ ] c");
    expect(toggledTask("  - [X] b", 0)).toBe("  - [ ] b");
    expect(toggledTask("a", 0)).toBeUndefined();
    expect(toggledTask("a", 9)).toBeUndefined();
  });
});

describe("editing", () => {
  // parity: P11-091
  it("makes the selection bold and plain again", () => {
    expect(run(toggleBold, "a \u00abword\u00bb b")).toBe("a **[word]** b");
    expect(run(toggleBold, "a **\u00abword\u00bb** b")).toBe("a [word] b");
    expect(run(toggleBold, "a \u00ab**word**\u00bb b")).toBe("a [word] b");
    expect(run(toggleBold, "a |b")).toBe("a **|**b");
  });

  it("turns lines into items and back, with the caret in the same word", () => {
    const style = (name: "heading" | "bullet" | "task") => (source: string) => run((text, selection) => toggleStyle(name, text, selection), source);
    expect(style("task")("buy mi|lk")).toBe("- [ ] buy mi|lk");
    expect(style("task")("- [ ] buy mi|lk")).toBe("buy mi|lk");
    expect(style("bullet")("  2. two|")).toBe("  - two|");
    expect(style("heading")("- a|")).toBe("## a|");
    expect(style("bullet")("\u00aba\n\nb\u00bb")).toBe("[- a\n\n- b]");
    expect(style("bullet")("\u00ab- a\n- b\n\u00bbc")).toBe("[a\nb]\nc");
  });

  // parity: P11-091
  it("continues a list on Return and ends it on an empty item", () => {
    expect(run(newline, "- [x] a|")).toBe("- [x] a\n- [ ] |");
    expect(run(newline, "  9) a|b")).toBe("  9) a\n  10) |b");
    expect(run(newline, "* a\n* |")).toBe("* a\n|");
    expect(run(newline, "- a\n  - |")).toBe("- a\n- |");
    expect(run(newline, "plain|")).toBeUndefined();
    expect(run(newline, "|- a")).toBeUndefined();
  });

  // parity: P11-091
  it("moves list items with Tab and leaves plain text alone", () => {
    const tab = (isOutdent: boolean) => (source: string) => run((text, selection) => indented(text, selection, isOutdent), source);
    expect(tab(false)("- a|")).toBe("  - a|");
    expect(tab(true)("\t- a|")).toBe("- a|");
    expect(tab(false)("\u00ab- a\n- b\u00bb")).toBe("[  - a\n  - b]");
    expect(tab(false)("words|")).toBeUndefined();
    expect(tab(false)("\u00ab- a\nwords\u00bb")).toBeUndefined();
  });

  // parity: P11-092
  it("starts a timed item on an empty line, or writes the time where the caret is", () => {
    const clock = (source: string) => run((text, selection) => insertTime("04:12", text, selection), source);
    expect(clock("a\n|")).toBe("a\n- 04:12 |");
    expect(clock("- [ ] |ask")).toBe("- [ ] 04:12 |ask");
  });
});

describe("the look of the source", () => {
  // parity: P12-174
  it.each(cases.sources.map((text, index) => ({ text, mac: expected.sources[index] })))("is the Mac's: $text", ({ text, mac }) => {
    expect(sourceRuns(text)).toEqual(mac);
  });

  it.each(cases.sources)("has every role a character has on one piece: %j", (text) => {
    const pieces = sourcePieces(text);
    pieces.slice(1).forEach(({ from }, index) => expect(from).toBeGreaterThanOrEqual(pieces[index]!.to));
    const roles = (at: number): string[] => sourceRuns(text).filter(([, start, length]) => start <= at && at < start + length).map(([role]) => role);
    for (let at = 0; at < text.length; at += 1) expect(pieces.find(({ from, to }) => from <= at && at < to)?.roles ?? []).toEqual(roles(at));
  });
});
