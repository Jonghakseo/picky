/**
 * One-line previews for the rewind picker. The daemon computes them so every client (the Mac HUD, a
 * later phone view) shows the same cleaned text. It is a pure function over a message's raw text and
 * stays cheap for very large input (a pasted log can be 10,000+ characters): the input is capped,
 * inline cleanup only reads the head of a line, and collection stops once a detail's worth is found.
 *
 * Rules, in order:
 *  1. User only: a Pickle task wrapper keeps its title and handoff instructions (else the original
 *     request); a `<skill ...>` expansion becomes `/skill:name` plus whatever the user typed after it;
 *     lines that are only an image path are removed and counted.
 *  2. Fenced code, table rows, rules and blank lines are skipped. `#` headings, list items and quotes
 *     keep their text.
 *  3. Inline markers go away: `**bold**`, `*italic*`, `~~x~~`, backticks, `[label](url)`, `![alt](url)`.
 *  4. Segments are joined: a heading is followed by " · ", list items are separated by " · " (a space
 *     after a line that ends with ":"), paragraphs by a space.
 *  5. Long ASCII runs (29+ chars, no space) shrink: a URL to its host, a path to `…/` plus as many
 *     trailing folders as fit in 36 chars, anything else to 10 chars + `…`.
 *  6. Nothing left: a table-only message reports its header cells, a code-only message its first line.
 *     The client words the "table" / "code" label, so this module stays language neutral.
 *  7. Hard cap at the requested length.
 */

export type RewindPreviewKind = "text" | "table" | "code" | "empty";

export interface RewindPreview {
  /** Cleaned text. For `table` the header cells, for `code` the first code line (may be empty). */
  text: string;
  kind: RewindPreviewKind;
  codeLanguage?: string;
  /** Image-path lines found in the text (user messages only). */
  imageCount: number;
}

export const REWIND_PREVIEW_LENGTH = 200;
export const REWIND_DETAIL_LENGTH = 400;

const MAX_RAW_LENGTH = 20_000;
const MAX_INLINE_LINE_LENGTH = 1_000;
const COLLECTED_TEXT_LIMIT = REWIND_DETAIL_LENGTH * 3;

type SegmentKind = "heading" | "item" | "para";
interface Segment { kind: SegmentKind; text: string }

interface Scan {
  segments: Segment[];
  tableHeader?: string[];
  firstCodeLine?: string;
  codeLanguage: string;
  sawCode: boolean;
}

export function makeRewindPreview(raw: string, role: "user" | "assistant", maxLength = REWIND_PREVIEW_LENGTH): RewindPreview {
  let source = trimmed(raw.length > MAX_RAW_LENGTH ? raw.slice(0, MAX_RAW_LENGTH) : raw).replace(/\r\n/g, "\n");
  let prefix = "";
  let imageCount = 0;
  if (role === "user") {
    source = unwrapPickleTask(source);
    const skill = unwrapSkill(source);
    if (skill) {
      prefix = skill.prefix;
      source = skill.rest;
    }
    const stripped = removeImageLines(source);
    source = stripped.text;
    imageCount = stripped.count;
  }

  const scan = scanLines(source);
  const text = shortenTokens(trimmed(joinSegments(scan.segments).replace(/\s+/g, " ")));
  const result = text.length > 0 ? { text, kind: "text" as RewindPreviewKind, language: undefined } : fallbackPreview(scan);
  // A skill name is more telling than the table or code that follows it.
  const withPrefix = prefix.length === 0 ? result : { text: result.kind === "text" ? `${prefix} ${result.text}` : prefix, kind: "text" as RewindPreviewKind, language: undefined };
  return {
    text: capLength(withPrefix.text, maxLength),
    kind: withPrefix.kind,
    ...(withPrefix.language ? { codeLanguage: withPrefix.language } : {}),
    imageCount,
  };
}

function scanLines(source: string): Scan {
  const scan: Scan = { segments: [], codeLanguage: "", sawCode: false };
  let inFence = false;
  let collected = 0;
  for (const line of source.split("\n")) {
    const t = trimmed(line);
    if (t.startsWith("```") || t.startsWith("~~~")) {
      if (!inFence && !scan.sawCode) scan.codeLanguage = trimmed(t.replace(/^[`~]+/, ""));
      inFence = !inFence;
      scan.sawCode = true;
    } else if (inFence) {
      if (scan.firstCodeLine === undefined && t.length > 0) scan.firstCodeLine = t;
    } else if (t.startsWith("|")) {
      scan.tableHeader ??= t.split("|").map((cell) => inline(cell)).filter((cell) => cell.length > 0);
    } else if (t.length > 0 && !isRule(t)) {
      const segment = classifyLine(t);
      scan.segments.push(segment);
      collected += segment.text.length;
      if (collected >= COLLECTED_TEXT_LIMIT) break;
    }
  }
  return scan;
}

function classifyLine(t: string): Segment {
  const heading = /^#{1,6}\s+(.+)$/.exec(t);
  if (heading?.[1] !== undefined) return { kind: "heading", text: inline(heading[1]) };
  const item = /^(?:[-*+•]|\d+[.)])\s+(.+)$/.exec(t);
  if (item?.[1] !== undefined) return { kind: "item", text: inline(item[1]) };
  const quote = /^>\s?(.*)$/.exec(t);
  return { kind: "para", text: inline(quote ? (quote[1] ?? "") : t) };
}

function joinSegments(segments: readonly Segment[]): string {
  let text = "";
  let previous: Segment | undefined;
  for (const segment of segments) {
    if (segment.text.length === 0) continue;
    if (previous) {
      if (previous.kind === "heading") text += " · ";
      else if (segment.kind === "item") text += previous.text.endsWith(":") ? " " : " · ";
      else text += " ";
    }
    text += segment.text;
    previous = segment;
  }
  return text;
}

/** No prose survived: say what the message held instead. */
function fallbackPreview(scan: Scan): { text: string; kind: RewindPreviewKind; language: string | undefined } {
  if (scan.tableHeader && scan.tableHeader.length > 0) return { text: scan.tableHeader.join(" · "), kind: "table", language: undefined };
  if (scan.sawCode) {
    return {
      text: scan.firstCodeLine === undefined ? "" : shortenTokens(scan.firstCodeLine),
      kind: "code",
      language: scan.codeLanguage.length > 0 ? scan.codeLanguage : undefined,
    };
  }
  return { text: "", kind: "empty", language: undefined };
}

function capLength(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  // Count code points so an emoji at the cut is not split in half.
  const points = Array.from(text);
  if (points.length <= maxLength) return text;
  return `${trimmed(points.slice(0, maxLength).join(""))}…`;
}

function trimmed(value: string): string {
  return value.trim();
}

function unwrapPickleTask(s: string): string {
  if (!s.startsWith("# Picky Pickle task")) return s;
  const body = (title: string, ends: string[]): string => {
    const start = s.indexOf(`${title}\n`);
    if (start < 0) return "";
    const rest = s.slice(start + title.length + 1);
    const cuts = ends.map((end) => rest.indexOf(end)).filter((index) => index >= 0);
    const end = cuts.length > 0 ? Math.min(...cuts) : rest.length;
    return trimmed(rest.slice(0, end).split("\n")
      .filter((line) => line.length > 0 && !line.startsWith("- Source:") && !line.startsWith("- Channel:") && !line.startsWith("(no transcript"))
      .join("\n"));
  };
  const title = body("## Handoff title", ["\n## "]).split("\n")[0] ?? "";
  const instructions = body("## Picky handoff instructions", ["\n## Original user request", "\n## Captured context"]);
  const original = body("## Original user request", ["\n## Captured context"]);
  const task = instructions.length > 0 ? instructions : original;
  if (task.length === 0) return title.length === 0 ? s : title;
  // As a heading, so " · " follows the title.
  return title.length === 0 ? task : `## ${title}\n${task}`;
}

function unwrapSkill(s: string): { prefix: string; rest: string } | undefined {
  if (!s.startsWith("<skill name=\"")) return undefined;
  const end = s.indexOf("</skill>");
  if (end < 0) return undefined;
  const name = /^[^"]*/.exec(s.slice(13))?.[0] ?? "";
  return { prefix: `/skill:${name}`, rest: trimmed(s.slice(end + "</skill>".length)) };
}

function removeImageLines(s: string): { text: string; count: number } {
  let count = 0;
  const kept = s.split("\n").filter((line) => {
    if (!/^(?:\/|~\/)\S+\.(?:png|jpe?g|gif|webp|heic)$/i.test(trimmed(line))) return true;
    count += 1;
    return false;
  });
  return { text: trimmed(kept.join("\n")), count };
}

function isRule(t: string): boolean {
  return /^(?:[-*_]\s*){3,}$/.test(t);
}

function inline(input: string): string {
  let t = input.length > MAX_INLINE_LINE_LENGTH ? input.slice(0, MAX_INLINE_LINE_LENGTH) : input;
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  t = t.replace(/(\*\*|__)(.+?)\1/g, "$2");
  t = t.replace(/~~(.+?)~~/g, "$1");
  t = t.replace(/(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])/g, "$1");
  t = t.replace(/`([^`]*)`/g, "$1");
  return trimmed(t);
}

function shortenTokens(s: string): string {
  return s.replace(/[A-Za-z0-9_.~@%+=:#?&,;/-]{29,}/g, (token) => shorten(token));
}

function shorten(raw: string): string {
  let token = raw;
  let tail = "";
  while (token.length > 0 && ".,;:)".includes(token[token.length - 1] ?? "")) {
    tail = `${token[token.length - 1]}${tail}`;
    token = token.slice(0, -1);
  }
  const scheme = token.indexOf("://");
  if (scheme >= 0) {
    const afterScheme = token.slice(scheme + 3);
    const host = /^[^/?]*/.exec(afterScheme)?.[0] ?? "";
    return `${host}${afterScheme.length > host.length ? "/…" : ""}${tail}`;
  }
  if (token.includes("/")) {
    if (token.length <= 36) return token + tail;
    const parts = token.split("/").filter((part) => part.length > 0);
    let name = parts.pop() ?? "";
    if (name.length > 30) name = `${name.slice(0, 16)}…${name.slice(-10)}`;
    // Keep leading folders while the tail stays short: `index.html` alone says nothing,
    // `plugins-landing-proposal/index.html` does.
    for (let folder = parts[parts.length - 1]; folder !== undefined && name.length + folder.length + 1 <= 36; folder = parts[parts.length - 1]) {
      name = `${folder}/${name}`;
      parts.pop();
    }
    return `…/${name}${tail}`;
  }
  return `${token.slice(0, 10)}…${tail}`;
}
