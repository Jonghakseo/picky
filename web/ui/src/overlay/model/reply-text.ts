/** The reply's inline Markdown and the sentence being read in it: `PickyBubbleMarkdown`, `PickyResponseReadingHighlight`. */
import type { ReadingPosition } from "@picky/client-core/interaction/interaction-projection";
import { Lexer, type Token } from "marked";

export interface RunStyle {
  readonly isBold?: boolean;
  readonly isItalic?: boolean;
  readonly isCode?: boolean;
  readonly isStruck?: boolean;
  readonly isLink?: boolean;
}

export interface Run extends RunStyle {
  readonly text: string;
}

const INLINE = { gfm: true } as const;

function runsOf(tokens: readonly Token[], style: RunStyle): Run[] {
  return tokens.flatMap((token): Run[] => {
    switch (token.type) {
      case "strong": return runsOf(token.tokens ?? [], { ...style, isBold: true });
      case "em": return runsOf(token.tokens ?? [], { ...style, isItalic: true });
      case "del": return runsOf(token.tokens ?? [], { ...style, isStruck: true });
      case "codespan": return [{ ...style, isCode: true, text: token.text }];
      case "escape": return [{ ...style, text: token.text }];
      // An address on its own is text. The card cannot be clicked, so a link into Picky looks like text too.
      case "link": return token.raw === token.href || token.raw === token.text ? [{ ...style, text: token.raw }] : runsOf(token.tokens ?? [], /^picky:/i.test(token.href) ? style : { ...style, isLink: true });
      case "image": return token.text ? [{ ...style, text: token.text }] : [];
      default: return [{ ...style, text: "tokens" in token && token.tokens?.length && token.type === "text" ? token.tokens.map(({ raw }: Token) => raw).join("") : token.raw }];
    }
  });
}

/** Block syntax (lists, headings) stays as written: only inline marks are drawn. */
export function inlineRuns(text: string): Run[] {
  const same = (a: Run, b: Run): boolean => a.isBold === b.isBold && a.isItalic === b.isItalic && a.isCode === b.isCode && a.isStruck === b.isStruck && a.isLink === b.isLink;
  return runsOf(Lexer.lexInline(text, INLINE), {}).reduce<Run[]>((runs, run) => {
    const last = runs.at(-1);
    if (last && same(last, run)) runs[runs.length - 1] = { ...last, text: last.text + run.text };
    else if (run.text !== "") runs.push(run);
    return runs;
  }, []);
}

export function plainText(runs: readonly Run[]): string {
  return runs.map(({ text }) => text).join("");
}

/** Blank lines separate paragraphs; a single line break stays inside one. */
export function paragraphsOf(text: string): string[] {
  const paragraphs = text.split("\n").reduce<string[][]>((groups, line) => {
    if (line.trim() === "") groups.push([]);
    else groups[groups.length - 1].push(line);
    return groups;
  }, [[]]).filter((lines) => lines.length > 0).map((lines) => lines.join("\n"));
  return paragraphs.length > 0 ? paragraphs : [text];
}

export interface TextRange {
  readonly from: number;
  readonly to: number;
}

const IS_KEY = /[\p{L}\p{N}]/u;
const keysOf = (source: string): string => [...plainText(inlineRuns(source))].filter((character) => IS_KEY.test(character)).join("");
const ENDS_SENTENCE = new Set(".!?。！？…,;:)]}”’");

/** The match covers letters and digits; the sentence's own marks around it belong to it, the end of the one before does not. */
function withPunctuation(text: string, { from, to }: TextRange): TextRange {
  const isMark = (character: string | undefined): boolean => character !== undefined && !/\s/.test(character) && !IS_KEY.test(character);
  while (isMark(text[to])) to += 1;
  while (isMark(text[from - 1]) && !ENDS_SENTENCE.has(text[from - 1])) from -= 1;
  return { from, to };
}

/**
 * Where the sentence being read is, per paragraph; undefined when it is not there or is all there is. Speech and card differ in
 * spaces and Markdown, so only letters and digits are compared. A sentence that occurs twice is told apart by those that follow it.
 */
export function readingRanges(paragraphs: readonly string[], { current, upcoming }: ReadingPosition): (TextRange | undefined)[] | undefined {
  let keys = "";
  /** For each UTF-16 unit of `keys`: its paragraph and place there. */
  const places: { paragraph: number; at: number }[] = [];
  for (const [paragraph, text] of paragraphs.entries()) {
    let at = 0;
    for (const character of text) {
      if (IS_KEY.test(character)) {
        keys += character;
        for (let unit = 0; unit < character.length; unit += 1) places.push({ paragraph, at: at + unit });
      }
      at += character.length;
    }
  }
  const sentence = keysOf(current);
  if (sentence === "" || sentence.length >= keys.length) return undefined;
  const following = upcoming.map(keysOf);
  let start = -1;
  // Fewer followers each round: the final reply can hold text between two sentences that speech skips, such as a table.
  for (let count = following.length; count >= 0 && start < 0; count -= 1) start = keys.lastIndexOf(sentence + following.slice(0, count).join(""));
  if (start < 0) return undefined;
  const ranges: (TextRange | undefined)[] = paragraphs.map(() => undefined);
  for (const { paragraph, at } of places.slice(start, start + sentence.length)) {
    const known = ranges[paragraph];
    ranges[paragraph] = { from: Math.min(known?.from ?? at, at), to: Math.max(known?.to ?? 0, at + 1) };
  }
  return ranges.map((range, paragraph) => range && withPunctuation(paragraphs[paragraph], range));
}
