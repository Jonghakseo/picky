/**
 * The inline rules the Mac adds to its Markdown parser, on top of `marked`'s (PickyReportMarkdownModel.swift `PickyMarkdownLineBreakTag`
 * and `PickyInlineMarkdownSource`, PickyBareLinkBounds.swift). contracts/markdown/expected.json records what Swift makes of
 * contracts/markdown/cases.json; `inline.test.ts` holds this to it.
 */
import { Lexer, Tokenizer, type Token, type Tokens, type TokensList } from "marked";
import { remembered } from "./remembered";

/** U+2060. It goes between a `**` run and punctuation so the run counts as a delimiter beside CJK letters; it is never shown. */
const JOINER = "\u2060";

const LINE_BREAK_TAG = /<br\s*\/?>/gi;
const isLineBreakTag = (html: string): boolean => /^<br\s*\/?>$/i.test(html.trim());

/** A line made of `<br>` tags only, which separates blocks as a blank line does. */
export function isLineBreakLine(line: string): boolean {
  return /<br/i.test(line) && line.replace(LINE_BREAK_TAG, "").trim() === "";
}

/** Blanks such lines outside fenced code, for a parser that would read them as HTML. */
function blankLineBreakLines(text: string): string {
  if (!/<br/i.test(text)) return text;
  let fence: string | undefined;
  return text.split("\n").map((line) => {
    const run = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== undefined) {
      if (run && run.startsWith(fence) && line.trim() === run) fence = undefined;
      return line;
    }
    if (run) fence = run;
    return run || !isLineBreakLine(line) ? line : "";
  }).join("\n");
}

const isPunctuation = (character: string | undefined): boolean => character !== undefined && /^[\p{P}\p{S}]/u.test(character);
const isCJK = (character: string | undefined): boolean =>
  character !== undefined && /^[\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/.test(character);

/**
 * `**API(v2)**를`: with punctuation inside the run and a letter outside, CommonMark reads no emphasis. English has a space there; Korean
 * attaches the particle. Code spans and escapes stay as they are.
 */
function joined(text: string): string {
  if (!text.includes("*") && !text.includes("~~")) return text;
  const pieces = text.match(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)|`+|\\[\s\S]?|\*+|~+|[\s\S]/gu) ?? [];
  return pieces.map((piece, index) => {
    if (!/^(?:\*+|~~+)$/.test(piece)) return piece;
    const [before, after] = [pieces[index - 1]?.at(-1), pieces[index + 1]];
    return `${isPunctuation(before) && isCJK(after) ? JOINER : ""}${piece}${isCJK(before) && isPunctuation(after) ? JOINER : ""}`;
  }).join("");
}

export const withoutJoiners = (text: string): string => text.replaceAll(JOINER, "");

/** Particles and endings Korean writes straight after a word, alone or as `에서는`, `으로도`, `와의`. */
const PARTICLES = new Set([
  ..."의 에 에서 에게 한테 께 은 는 이 가 을 를 로 으로 와 과 도 만 까지 부터 처럼 보다 이나 나 랑 이랑 하고 조차 마저 라도 이라도 이에요 예요 입니다 이고 이며 이라는 라는 이란 란 인데 이지만 라고 이라고 에선 이면 이다 으로서 로서 으론".split(" "),
  ..."에 에서 에게 한테 로 으로 까지 부터 와 과".split(" ").flatMap((head) => ["는", "도", "만", "의"].map((tail) => head + tail)),
]);

/**
 * How much of `text`, an address written bare as the parser found it (up to the next space), is the address: `PickyBareLinkBounds`.
 * Letters outside ASCII belong to it (`/w/LG전자`) except after an unmatched `)`, where a host turns from ASCII into them, from an
 * unmatched closing mark on (`”`, `」`), and a Korean particle at the very end.
 */
export function bareLinkLength(text: string): number {
  const characters = [...text];
  const isASCII = (character: string | undefined): boolean => character !== undefined && character <= "\u007F";
  const cuts: number[] = [];

  let depth = 0;
  const unmatched = characters.findIndex((character, index) => {
    if (character === "(") depth += 1;
    if (character !== ")") return false;
    depth -= 1;
    return depth < 0 && index + 1 < characters.length && !isASCII(characters[index + 1]);
  });
  cuts.push(unmatched);

  const scheme = characters.findIndex((_, index) => characters.slice(index, index + 3).join("") === "://");
  const hostStart = scheme < 0 ? 0 : scheme + 3;
  const slash = characters.findIndex((character, index) => index >= hostStart && "/?#".includes(character));
  const hostEnd = slash < 0 ? characters.length : slash;
  const label = Math.max(hostStart, characters.lastIndexOf(".", hostEnd - 1) + 1);
  if (label < hostEnd && isASCII(characters[label])) cuts.push(characters.findIndex((character, index) => index > label && index < hostEnd && !isASCII(character)));

  let marks = 0;
  cuts.push(characters.findIndex((character) => {
    if (isASCII(character)) return false;
    if (/[\p{Ps}\p{Pi}]/u.test(character)) marks += 1;
    if (!/[\p{Pe}\p{Pf}]/u.test(character)) return false;
    marks -= 1;
    return marks < 0;
  }));

  let particle = characters.length - 1;
  while (particle > 0 && (isASCII(characters[particle]) || !isASCII(characters[particle - 1]))) particle -= 1;
  if (particle > 0 && !"=#?&_-+(~%:@".includes(characters[particle - 1]!) && PARTICLES.has(characters.slice(particle).join(""))) cuts.push(particle);

  let end = Math.min(characters.length, ...cuts.filter((cut) => cut >= 0));
  const count = (wanted: string): number => characters.slice(0, end).filter((character) => character === wanted).length;
  while (end > 0 && (`?!.,:*_~'"${JOINER}`.includes(characters[end - 1]!) || (characters[end - 1] === ")" && count(")") > count("(")))) end -= 1;
  return characters.slice(0, end).join("").length;
}

/** The address itself is the link: no `[words](address)` and no `<address>`. It is shown as it is written. */
export const isBareLink = (link: Tokens.Link): boolean => link.raw === link.text;

/** The address a bare link opens: its `text`, with the scheme the parser gives `www.`; undefined when nothing but a scheme is left. */
function boundedLink(link: Tokens.Link): Tokens.Link | undefined {
  // An e-mail address, and a link whose address is not its own words, keep what they were given.
  if (!/^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i.test(link.text)) return link;
  const length = bareLinkLength(link.text);
  if (length === link.text.length) return link;
  const text = link.text.slice(0, length);
  if (!/^(?:[a-z][a-z0-9+.-]*:\/\/)?[^/?#]/i.test(text)) return undefined;
  const href = `${link.href.slice(0, link.href.length - link.text.length)}${text}`;
  return { ...link, raw: link.raw.slice(0, length), text, href, tokens: [{ type: "text", raw: text, text }] };
}

/** Bare links bounded as on the Mac, and nothing else changed: what the Hub's notes are read with. */
export class LinkTokenizer extends Tokenizer {
  override url(src: string): Tokens.Link | undefined {
    const link = super.url(src);
    return link && boundedLink(link);
  }
}

/** A table row's cells: `\|` is a pipe inside a cell, and cells past the last column join it, so nothing the row says is lost. */
function rowCells(row: string, count: number): string[] {
  const cells = row.trim().replaceAll("\\|", "\0").replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.replaceAll("\0", "|").trim());
  return cells.length > count ? [...cells.slice(0, count - 1), cells.slice(count - 1).join(" | ")] : cells;
}

class RoomTokenizer extends LinkTokenizer {
  /** One `~` is a range (`11~12%`), never a strike. */
  override del(src: string, maskedSrc: string, prevChar?: string): Tokens.Del | undefined {
    return src.startsWith("~~") ? super.del(src, maskedSrc, prevChar) : undefined;
  }

  override table(src: string): Tokens.Table | undefined {
    const table = super.table(src);
    if (!table) return undefined;
    const last = table.header.length - 1;
    table.raw.trim().split("\n").slice(2).forEach((line, index) => {
      const text = rowCells(line, last + 1)[last];
      const cell = table.rows[index]?.[last];
      if (cell && text !== undefined && text !== cell.text) Object.assign(cell, { text, tokens: this.lexer.inline(text) });
    });
    return table;
  }
}

class RoomLexer extends Lexer {
  override inlineTokens(src: string, tokens?: Token[]): Token[] {
    return super.inlineTokens(joined(src), tokens);
  }
}

const roomLexer = (): RoomLexer => new RoomLexer({ gfm: true, tokenizer: new RoomTokenizer() });

/** A whole document as CommonMark blocks. */
export const lexDocument = (text: string): TokensList => roomLexer().lex(blankLineBreakLines(text));

/** One line or paragraph, without block syntax. The Mac keeps 1,024 of them, one megabyte. */
export const lexLine = remembered(1_024, 1024 * 1024, (text): Token[] => withoutOuterBreaks(roomLexer().inlineTokens(text)));

export const isLineBreak = (token: Token): boolean => token.type === "br" || (token.type === "html" && isLineBreakTag((token as Tokens.HTML).text));

/** A `<br>` that starts or ends a paragraph or a cell breaks nothing. */
export function withoutOuterBreaks(tokens: Token[]): Token[] {
  let [start, end] = [0, tokens.length];
  while (start < end && isLineBreak(tokens[start]!)) start += 1;
  while (end > start && isLineBreak(tokens[end - 1]!)) end -= 1;
  return start === 0 && end === tokens.length ? tokens : tokens.slice(start, end);
}

/** The references an agent writes; any other stays as written. */
const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00A0", copy: "\u00A9", reg: "\u00AE", trade: "\u2122", hellip: "\u2026", mdash: "\u2014", ndash: "\u2013",
  lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201C", rdquo: "\u201D", laquo: "\u00AB", raquo: "\u00BB", middot: "\u00B7", bull: "\u2022", larr: "\u2190", uarr: "\u2191",
  rarr: "\u2192", darr: "\u2193", harr: "\u2194", times: "\u00D7", divide: "\u00F7", plusmn: "\u00B1", deg: "\u00B0", ne: "\u2260", le: "\u2264", ge: "\u2265", infin: "\u221E",
  sect: "\u00A7", para: "\u00B6", euro: "\u20AC", pound: "\u00A3", yen: "\u00A5", cent: "\u00A2",
};

/** What running text shows: character references read, and the joiners gone. */
export function shownText(text: string): string {
  return withoutJoiners(text).replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (written, decimal?: string, hex?: string, name?: string) => {
    if (name !== undefined) return ENTITIES[name] ?? written;
    const code = decimal === undefined ? Number.parseInt(hex!, 16) : Number(decimal);
    return code > 0 && code <= 0x10FFFF && (code < 0xD800 || code > 0xDFFF) ? String.fromCodePoint(code) : "\uFFFD";
  });
}
