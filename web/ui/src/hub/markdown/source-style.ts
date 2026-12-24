/**
 * Which parts of the Markdown source look like what while it is written (`PickyMarkdownSourceStyle`). Line by line, as `document.ts` reads
 * it, so what the editor colors is what the reader shows. contracts/markdown/ holds it to the Mac's.
 */
import { linesOf, parseLine, RECORDING_TIME } from "./document";

/** `marker` is the syntax around the words: `#`, `-`, `1.`, `>`, `**`. */
export type SourceRole = "heading" | "marker" | "checkbox" | "done" | "time" | "bold" | "code" | "quote";

export type SourceRun = [role: SourceRole, start: number, length: number];

/** In the order they lie over each other. */
export function sourceRuns(text: string): SourceRun[] {
  const runs: SourceRun[] = [];
  let isCode = false;
  let at = 0;
  for (const line of linesOf(text)) {
    if (line.trim().startsWith("```")) {
      runs.push(["marker", at, line.length]);
      isCode = !isCode;
    } else if (isCode) runs.push(["code", at, line.length]);
    else for (const [role, start, length] of lineRuns(line)) runs.push([role, at + start, length]);
    at += line.length + 1;
  }
  return runs;
}

function lineRuns(line: string): SourceRun[] {
  const hashes = /^(#{1,6}) /.exec(line)?.[1]!.length;
  if (hashes !== undefined) return [["heading", 0, line.length], ["marker", 0, hashes]];
  const quote = /^[ \t]*>/.exec(line)?.[0].length;
  if (quote !== undefined) return [["quote", 0, line.length], ["marker", quote - 1, 1], ...inlineRuns(line, quote)];
  const { marker, indent, content } = parseLine(line);
  if (!marker) return inlineRuns(line, 0);
  const from = line.length - content.length;
  const runs: SourceRun[] = [];
  if (marker.kind === "task") {
    runs.push(["marker", indent.length, 2], ["checkbox", indent.length + 2, 3]);
    if (marker.isDone && content !== "") runs.push(["done", from, content.length]);
  } else runs.push(["marker", indent.length, from - indent.length]);
  const time = RECORDING_TIME.exec(content)?.[1];
  if (time) runs.push(["time", from, time.length]);
  return [...runs, ...inlineRuns(line, from)];
}

function inlineRuns(line: string, from: number): SourceRun[] {
  const text = line.slice(from);
  const bold = [...text.matchAll(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g)].flatMap(({ index, 1: words }): SourceRun[] => {
    const start = from + index;
    return [["bold", start + 2, words!.length], ["marker", start, 2], ["marker", start + 2 + words!.length, 2]];
  });
  return [...bold, ...[...text.matchAll(/`[^`\n]+`/g)].map(({ index, 0: code }): SourceRun => ["code", from + index, code.length])];
}

/** The same without overlaps: neighboring pieces, each with every role that covers it. */
export function sourcePieces(text: string): { from: number; to: number; roles: SourceRole[] }[] {
  const runs = sourceRuns(text).filter(([, , length]) => length > 0);
  const pieces: { from: number; to: number; roles: SourceRole[] }[] = [];
  // Runs of one line overlap only each other, and lines come in order.
  for (let first = 0; first < runs.length;) {
    let last = first;
    let end = 0;
    do {
      end = Math.max(end, runs[last]![1] + runs[last]![2]);
      last += 1;
    } while (last < runs.length && runs[last]![1] < end);
    const group = runs.slice(first, last);
    const edges = [...new Set(group.flatMap(([, start, length]) => [start, start + length]))].sort((one, other) => one - other);
    edges.slice(1).forEach((to, index) => {
      const from = edges[index]!;
      const roles = group.filter(([, start, length]) => start <= from && start + length >= to).map(([role]) => role);
      if (roles.length > 0) pieces.push({ from, to, roles });
    });
    first = last;
  }
  return pieces;
}
