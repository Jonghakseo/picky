/** The Markdown of the Hub's documents: meeting context, memos, notes (`PickyMarkdownDocument.swift`). */

export type ListMarker = { kind: "bullet" } | { kind: "ordered"; number: number } | { kind: "task"; isDone: boolean };

export type MarkdownBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph" | "quote" | "code"; text: string }
  /** `indent` counts levels of two spaces or a tab. `time` is a recording time the item starts with. */
  | { kind: "item"; indent: number; marker: ListMarker; time?: string; text: string; line: number };

export interface MarkdownLine {
  /** White space at the start, as written. */
  indent: string;
  level: number;
  marker?: ListMarker;
  /** The bullet (`-`, `*`, `+`) or the delimiter after a number (`.`, `)`), as written. */
  symbol: string;
  content: string;
}

export function parseLine(line: string): MarkdownLine {
  const indent = /^[ \t]*/.exec(line)![0];
  const level = Math.floor([...indent].reduce((width, char) => width + (char === "\t" ? 2 : 1), 0) / 2);
  const rest = line.slice(indent.length);
  const bullet = /^([-*+])(?: (.*))?$/s.exec(rest);
  if (bullet) {
    const [, symbol, text = ""] = bullet;
    const task = /^\[([ xX])\](?: (.*))?$/s.exec(text);
    if (task) return { indent, level, symbol: symbol!, marker: { kind: "task", isDone: task[1] !== " " }, content: (task[2] ?? "").replace(/^ +/, "") };
    return { indent, level, symbol: symbol!, marker: { kind: "bullet" }, content: text };
  }
  const ordered = /^(\d{1,9})([.)])(?: (.*))?$/s.exec(rest);
  if (ordered) return { indent, level, symbol: ordered[2]!, marker: { kind: "ordered", number: Number(ordered[1]) }, content: ordered[3] ?? "" };
  return { indent, level, symbol: "-", content: rest };
}

/** A marker as it is written before the words, with its space: `- `, `- [ ] `, `3. `. */
export function markerText(marker: ListMarker, symbol: string): string {
  if (marker.kind === "ordered") return `${marker.number}${symbol === ")" ? ")" : "."} `;
  return marker.kind === "task" ? `${symbol} [${marker.isDone ? "x" : " "}] ` : `${symbol} `;
}

/** A recording time in front of an item's words, and the space after it. */
export const RECORDING_TIME = /^((?:\d{1,2}:)?\d{1,3}:\d{2}) /;

export const linesOf = (markdown: string): string[] => markdown.replace(/\r\n?/g, "\n").split("\n");

export function parseDocument(markdown: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  let quote: string[] = [];
  let code: string[] | undefined;
  const flush = (): void => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
    if (quote.length > 0) blocks.push({ kind: "quote", text: quote.join("\n") });
    [paragraph, quote] = [[], []];
  };
  linesOf(markdown).forEach((line, index) => {
    const trimmed = line.trim();
    const isFence = trimmed.startsWith("```");
    if (code) {
      if (!isFence) return void code.push(line);
      blocks.push({ kind: "code", text: code.join("\n") });
      code = undefined;
      return;
    }
    if (isFence) {
      flush();
      code = [];
      return;
    }
    if (trimmed === "") return flush();
    const heading = /^(#{1,6}) (.*)$/.exec(trimmed);
    const parsed = parseLine(line);
    if (heading || parsed.marker) flush();
    if (heading) blocks.push({ kind: "heading", level: heading[1]!.length, text: heading[2]!.trim() });
    else if (parsed.marker) {
      const time = RECORDING_TIME.exec(parsed.content);
      blocks.push({ kind: "item", indent: parsed.level, marker: parsed.marker, line: index, text: time ? parsed.content.slice(time[0].length) : parsed.content, ...(time ? { time: time[1]! } : {}) });
    } else if (trimmed.startsWith(">")) {
      if (paragraph.length > 0) flush();
      quote.push(trimmed.slice(1).trim());
    } else {
      if (quote.length > 0) flush();
      paragraph.push(trimmed);
    }
  });
  if (code) blocks.push({ kind: "code", text: (code as string[]).join("\n") });
  flush();
  return blocks;
}

/** The text with the check box on `line` ticked or cleared; undefined when there is none on it. */
export function toggledTask(markdown: string, line: number): string | undefined {
  const lines = linesOf(markdown);
  const parsed = lines[line] === undefined ? undefined : parseLine(lines[line]);
  if (parsed?.marker?.kind !== "task") return undefined;
  lines[line] = parsed.indent + markerText({ kind: "task", isDone: !parsed.marker.isDone }, parsed.symbol) + parsed.content;
  return lines.join("\n");
}
