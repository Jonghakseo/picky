/** `sanitizedTextForSpeech` (`Picky/Companion/Speech/PickySpeechTextSanitizer.swift`): what the voice reads of a reply. The bubble keeps the Markdown. */
import { inlineMarkdownText } from "./inline-markdown";
import { linesOf, trimmed, trimmedSpaces } from "./text";

// Foundation's `\s`, written out because JavaScript's differs in U+0085 and U+FEFF.
const S = "\\t-\\r \\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000";
const STOPS = ",，。！？!?";

const BLOCK_SYNTAX: readonly RegExp[] = [
  new RegExp(`^#{1,6}[${S}]+`, "u"),
  new RegExp(`^(?:>[${S}]*)+`, "u"),
  new RegExp(`^(?:[-+*]|\\p{Nd}{1,9}[.)])[${S}]+`, "u"),
  new RegExp(`^\\[[ xX]\\][${S}]+`, "u"),
  new RegExp(`[${S}]+#+[${S}]*$`, "u"),
];

const PARENTHESES = /[(（][^()（）]*[)）]/gu;
const ADDRESS = new RegExp(`(?:https?://|www\\.)[^${S}${STOPS}]+`, "giu");
const PATH = new RegExp(`(?<![^${S}])(?:~/[^${S}${STOPS}]*|\\.{1,2}/[^${S}${STOPS}]*|/[^${S}${STOPS}]+)(?=[${S}${STOPS}]|$)`, "gu");
const WHITE_SPACE = new RegExp(`[${S}]+`, "gu");

function fenceOf(line: string): { readonly character: string; readonly length: number } | undefined {
  const fence = /^(?:`{3,}|~{3,})/.exec(line)?.[0];
  return fence === undefined ? undefined : { character: fence[0], length: fence.length };
}

function isHorizontalRule(line: string): boolean {
  return /^(?:\*{3,}|-{3,}|_{3,})$/.test(line.replaceAll(" ", ""));
}

function tableCells(line: string): string[] {
  return line.replace(/^\|+|\|+$/g, "").split("|").map(trimmedSpaces);
}

function isTableSeparator(line: string): boolean {
  if (!line.includes("|")) return false;
  const cells = tableCells(line);
  return cells.length >= 2 && cells.every((cell) => /^:*-{3,}:*$/.test(cell));
}

/** A table row is read as its cells, one after the other. */
function readableLine(line: string): string {
  const text = BLOCK_SYNTAX.reduce((rest, syntax) => rest.replace(syntax, ""), line);
  const cells = text.includes("|") ? tableCells(text).filter((cell) => cell !== "") : [];
  return cells.length >= 2 ? cells.join(", ") : text;
}

/** Drops fenced code, rules and table separators, and the marks that start a block. */
function blockText(markdown: string): string {
  const lines: string[] = [];
  let open: ReturnType<typeof fenceOf>;
  for (const raw of linesOf(markdown)) {
    const line = trimmedSpaces(raw);
    const fence = fenceOf(line);
    if (fence) {
      if (!open) open = fence;
      else if (fence.character === open.character && fence.length >= open.length && trimmedSpaces(line.slice(fence.length)) === "") open = undefined;
    } else if (!open && !isHorizontalRule(line) && !isTableSeparator(line)) lines.push(readableLine(line));
  }
  return lines.join("\n");
}

export function sanitizedTextForSpeech(text: string): string {
  const prose = inlineMarkdownText(blockText(text)).replace(PARENTHESES, "");
  // The stand-ins follow the reply's own language, not the app's.
  const korean = /[가-힣]/u.test(prose);
  const spoken = prose
    .replace(ADDRESS, korean ? "링크" : "a link")
    .replace(PATH, korean ? "해당 경로" : "that path")
    .replace(WHITE_SPACE, " ")
    .replace(/ ([,.!?。，！？])/gu, "$1")
    .replaceAll("해당 경로 에서", "해당 경로에서")
    .replaceAll("링크 에", "링크에");
  return trimmed(spoken);
}
