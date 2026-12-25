import { beforeAll, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { nodeHighlighter } from "../../../tools/syntax/node-highlighter.mjs";
import { hostHunk } from "../model/diff";
import type { DiffHunk } from "../model/types";
import { MAX_HIGHLIGHTED_LENGTH, type Span, type SyntaxHighlighter } from "./highlighter";
import type { SyntaxLanguage } from "./languages";
import { lineColors, spansByLine } from "./layout";
import type { ColorAnswer, ColorRequest } from "./protocol";
import { SyntaxService, type ColorWorker } from "./service";
import { SYNTAX_TOKENS, type SyntaxToken } from "./spans";

const samples = new URL("./samples/", import.meta.url);
/** What the Mac's PickySyntax answered for the samples (tools/syntax/compare-mac.mjs --update). */
const mac: Record<string, [number, number, SyntaxToken][]> = JSON.parse(readFileSync(new URL("mac-colors.json", samples), "utf8"));

let highlighter: SyntaxHighlighter;
beforeAll(async () => {
  highlighter = await nodeHighlighter();
}, 60_000);

const colors = async (text: string, language: SyntaxLanguage): Promise<[number, number, SyntaxToken][]> =>
  (await highlighter.highlight(text, language)).map(([start, length, token]) => [start, length, SYNTAX_TOKENS[token]!]);
/** The color of a fragment's first character: the last span over it, since a nested one paints later. */
const colorOf = (fragment: string, text: string, spans: [number, number, SyntaxToken][]): SyntaxToken | undefined =>
  spans.findLast(([start, length]) => text.indexOf(fragment) >= start && text.indexOf(fragment) < start + length)?.[2];

describe("colors", () => {
  // parity: P07-121, P07-124
  it.each(Object.keys(mac))("of the %s sample are the Mac's, span for span", async (name) => {
    const text = readFileSync(new URL(`${name}.txt`, samples), "utf8");
    const sort = (spans: [number, number, SyntaxToken][]) => spans.map((span) => span.join(" ")).sort();
    expect(mac[name]!.length).toBeGreaterThan(10);
    expect(sort(await colors(text, name as SyntaxLanguage))).toEqual(sort(mac[name]!));
  });

  // parity: P07-124
  it("of embedded code replace the host's, and an unknown language keeps the code color", async () => {
    const text = "Intro\n\n```ts\nconst a: number = 1;\n```\n\n```unknown\nplain words\n```\n\n```kotlin\nval x = 1\n```\n";
    const spans = await colors(text, "markdown");
    const of = (fragment: string) => colorOf(fragment, text, spans);
    expect([of("```ts"), of("const"), of("number"), of("1;"), of("a:"), of("plain words")]).toEqual(["string", "keyword", "type", "constant", undefined, "string"]);
    // A language whose grammar does not ship reads like an unknown one.
    expect(of("val x")).toBe("string");
  });

  it("stay off for a file whose grammar does not ship", async () => {
    expect(await colors("SELECT 1;", "sql")).toEqual([]);
  });

  // parity: P07-125
  it("stay off for very long text and binary property lists", async () => {
    expect(await colors(`// note\n${"x".repeat(MAX_HIGHLIGHTED_LENGTH)}`, "typescript")).toEqual([]);
    expect(await colors("bplist00<dict></dict>", "xml")).toEqual([]);
  });

  it("survive nesting that broke an earlier grammar", async () => {
    const text = `${"> ".repeat(300)}deep\n\n# Title\n`;
    expect(colorOf("Title", text, await colors(text, "markdown"))).toBe("keyword");
  });
});

describe("compiled grammars", () => {
  it("come from the versions the Mac builds", () => {
    const { $comment: _, ...versions } = JSON.parse(readFileSync(new URL("../../../syntax/versions.json", import.meta.url), "utf8")) as Record<string, string>;
    const shipped = readdirSync(new URL("../../../syntax/grammars/", import.meta.url)).map((name) => name.replace(".wasm", ""));
    expect(Object.keys(versions).sort()).toEqual(shipped.sort());
    const mac = ["Package.swift", "PROVENANCE.md"].map((name) => readFileSync(new URL(`../../../../../Packages/PickySyntax/${name}`, import.meta.url), "utf8")).join();
    for (const [name, version] of Object.entries(versions)) expect(mac, `${name}: compile it again with web/ui/tools/syntax/build-grammars.mjs`).toContain(version);
  });
});

describe("a hunk's lines", () => {
  // parity: P07-123
  it("take the colors of their own side, cut at line ends", async () => {
    const seen: string[] = [];
    const packed = await lineColors(["let a = 1", 'let b = "old', 'let b = "new'], ["context", "deletion", "addition"], async (text): Promise<Span[]> => {
      seen.push(text);
      return [[4, 9, 2], [text.indexOf("let b"), 3, 0]];
    });
    expect(seen).toEqual(['let a = 1\nlet b = "new\n', 'let a = 1\nlet b = "old\n']);
    const byLine = spansByLine(packed);
    expect([...byLine].map(([line, spans]) => [line, [...spans]])).toEqual([[0, [4, 5, 2]], [2, [0, 3, 2, 0, 3, 0]], [1, [0, 3, 2, 0, 3, 0]]]);
  });

  // parity: P07-123
  it("keep a comment's color over several lines on both sides", async () => {
    const lines = ["/* one", "two old", "two new", "three */", "x()"];
    const packed = await lineColors(lines, ["context", "deletion", "addition", "context", "context"], (text) => highlighter.highlight(text, "typescript"));
    const byLine = spansByLine(packed);
    for (const line of [0, 1, 2, 3]) expect([...byLine.get(line)!]).toEqual([0, lines[line]!.length, SYNTAX_TOKENS.indexOf("comment")]);
  });
});

/** Answers by hand, so a test decides when colors arrive. */
class StubWorker {
  onmessage: ((event: { data: ColorAnswer }) => void) | null = null;
  readonly asked: ColorRequest[] = [];
  postMessage(message: ColorRequest): void { this.asked.push(message); }
  terminate(): void {}
  answer(): void { this.onmessage!({ data: { id: this.asked.at(-1)!.id, spans: Uint32Array.from([0, 0, 3, 0]) } }); }
}

describe("asking for colors", () => {
  const hunk = (text: string): DiffHunk => hostHunk({ header: "@@ -0,0 +1 @@", oldStart: 0, newStart: 1, lines: [`+${text}`] });

  // parity: P07-122, P06-042
  it("answers later, the newest request first, and names what is ready", () => {
    const worker = new StubWorker();
    const service = new SyntaxService(worker as unknown as ColorWorker);
    const ready: unknown[] = [];
    service.onReady((content) => ready.push(content));
    const [first, second, third] = [hunk("a"), hunk("b"), hunk("c")];
    for (const item of [first, second, third]) expect(service.hunkSpans(item, "swift")).toBeUndefined();
    // Drawn again while it waits: back to the front.
    service.hunkSpans(second, "swift");
    for (let index = 0; index < 3; index += 1) worker.answer();
    expect(worker.asked.map((request) => request.lines[0])).toEqual(["a", "b", "c"]);
    expect(ready).toEqual([first.contentId, second.contentId, third.contentId]);
    expect([...service.hunkSpans(first, "swift")!.get(0)!]).toEqual([0, 3, 0]);
  });

  // parity: P07-126
  it("reuses colors for the same content read again, in hunks and files", () => {
    const worker = new StubWorker();
    const service = new SyntaxService(worker as unknown as ColorWorker);
    service.hunkSpans(hunk("same"), "swift");
    worker.answer();
    expect(service.hunkSpans(hunk("same"), "swift")).toBeDefined();
    expect(service.hunkSpans(hunk("same"), "python")).toBeUndefined();
    worker.answer();
    service.fileSpans(["one", "two"], "swift");
    worker.answer();
    expect(service.fileSpans(["one", "two"], "swift")).toBeDefined();
    expect(worker.asked).toHaveLength(3);
  });

  // parity: P07-126, P07-011
  it("keeps 4,000 hunks and 12 files, and nothing after the window closes", () => {
    const worker = new StubWorker();
    const service = new SyntaxService(worker as unknown as ColorWorker);
    const ask = (index: number) => service.hunkSpans(hunk(`h${index}`), "swift");
    for (let index = 0; index <= 4_000; index += 1) { ask(index); worker.answer(); }
    expect([ask(4_000) !== undefined, ask(1) !== undefined]).toEqual([true, true]);
    expect(ask(0)).toBeUndefined();
    worker.answer();
    const file = (index: number) => service.fileSpans([`f${index}`], "swift");
    for (let index = 0; index <= 12; index += 1) { file(index); worker.answer(); }
    expect([file(12) !== undefined, file(0) !== undefined]).toEqual([true, false]);
    service.clear();
    expect(ask(4_000)).toBeUndefined();
  });

  it("forgets what a fast scroll left behind", () => {
    const worker = new StubWorker();
    const service = new SyntaxService(worker as unknown as ColorWorker);
    for (let index = 0; index < 500; index += 1) service.hunkSpans(hunk(`h${index}`), "swift");
    let answers = 0;
    while (worker.asked.length > answers && answers < 500) { worker.answer(); answers += 1; }
    expect(answers).toBeLessThanOrEqual(65);
    expect(worker.asked[1]!.lines).toEqual(["h499"]);
  });
});
