/**
 * The blocks the Mac reads out of a message or a report: a port of `PickyReportMarkdownRenderer.computeBlocks`
 * (Picky/HUD/Artifacts/PickyReportMarkdownModel.swift), held to it by contracts/markdown/. It knows headings, `- ` bullets, quotes, tables
 * and fenced code; numbered and nested lists, rules and everything else stay the text the agent wrote.
 *
 * One difference: the Mac takes the two characters of a Windows line ending for two line breaks. Here they are one.
 */
import { isLineBreakLine } from "./inline";
import { remembered } from "./remembered";

export type TableAlignment = "left" | "center" | "right";

export type MacBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph" | "bullet" | "code" | "mermaid" | "quote"; text: string }
  | { kind: "table"; headers: string[]; rows: string[][]; alignments: TableAlignment[] };

const trimBreaks = (text: string): string => text.replace(/^\n+|\n+$/g, "");

function pipeRow(line: string | undefined): string[] | undefined {
  const trimmed = line?.trim() ?? "";
  if (!trimmed.includes("|")) return undefined;
  const cells = trimmed.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
  return cells.length >= 2 ? cells : undefined;
}

const isDelimiterRow = (cells: string[]): boolean => cells.every((cell) => /^:?-+:?$/.test(cell.replaceAll(" ", "")));

function alignment(delimiter: string | undefined): TableAlignment {
  const cell = delimiter?.replaceAll(" ", "") ?? "";
  if (!cell.endsWith(":")) return "left";
  return cell.startsWith(":") ? "center" : "right";
}

/** Short rows get empty cells; what a long one has too much of joins its last cell. */
function fitted(cells: string[], count: number): string[] {
  if (cells.length <= count) return [...cells, ...Array<string>(count - cells.length).fill("")];
  return [...cells.slice(0, count - 1), cells.slice(count - 1).join(" | ")];
}

function tableAt(lines: string[], index: number): { block: MacBlock; next: number } | undefined {
  const header = pipeRow(lines[index]);
  const delimiters = header && pipeRow(lines[index + 1]);
  if (!header || !delimiters || !isDelimiterRow(delimiters)) return undefined;
  const count = Math.max(header.length, delimiters.length);
  const rows: string[][] = [];
  let next = index + 2;
  for (; next < lines.length; next += 1) {
    const cells = pipeRow(lines[next]);
    if (!cells || isDelimiterRow(cells)) break;
    rows.push(fitted(cells, count));
  }
  return { block: { kind: "table", headers: fitted(header, count), rows, alignments: Array.from({ length: count }, (_, column) => alignment(delimiters[column])) }, next };
}

/** The Mac keeps 256 texts, two megabytes of them. */
export const macBlocks = remembered(256, 2 * 1024 * 1024, readBlocks);

function readBlocks(markdown: string): readonly MacBlock[] {
  const lines = markdown.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/);
  const blocks: MacBlock[] = [];
  let paragraph: string[] = [];
  let fence: { length: number; kind: "code" | "mermaid"; lines: string[] } | undefined;
  const flush = (): void => {
    const text = paragraph.join("\n").trim();
    if (text !== "") blocks.push({ kind: "paragraph", text });
    paragraph = [];
  };
  const closeFence = (): void => {
    if (fence) blocks.push({ kind: fence.kind, text: fence.lines.join("\n") });
    fence = undefined;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    const line = raw.trim();
    if (fence) {
      if (/^`*$/.test(line) && line.length >= fence.length) closeFence();
      else fence.lines.push(raw);
      continue;
    }
    const opening = /^`{3,}/.exec(line)?.[0].length;
    if (opening !== undefined) {
      flush();
      fence = { length: opening, kind: line.slice(opening).trim().split(" ")[0]!.toLowerCase() === "mermaid" ? "mermaid" : "code", lines: [] };
      continue;
    }
    const table = tableAt(lines, index);
    if (table) {
      flush();
      blocks.push(table.block);
      index = table.next - 1;
      continue;
    }
    const heading = /^(#{1,6}) (.*)$/.exec(line);
    if (line === "" || isLineBreakLine(line)) flush();
    else if (heading && heading[2]!.trim() !== "") {
      flush();
      blocks.push({ kind: "heading", level: heading[1]!.length, text: heading[2]!.trim() });
    } else if (line.startsWith(">")) {
      flush();
      const quoted: string[] = [];
      for (; lines[index]?.trim().startsWith(">"); index += 1) quoted.push(lines[index]!.trim().slice(1).replace(/^ /, ""));
      index -= 1;
      blocks.push({ kind: "quote", text: trimBreaks(quoted.join("\n")) });
    } else if (line.startsWith("- ")) {
      flush();
      blocks.push({ kind: "bullet", text: line.slice(2) });
    } else paragraph.push(raw);
  }
  closeFence();
  flush();
  return blocks;
}

/** A quote as the agent wrote it, which is how a bubble shows it (`Block.quotedSource`). */
export const quotedSource = (text: string): string => text.split("\n").map((line) => (line === "" ? ">" : `> ${line}`)).join("\n");
