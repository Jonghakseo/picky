/** The readers against what the Mac's own code makes of the same text (contracts/markdown, recorded by scripts/markdown-fixture/run.sh). */
import { Lexer, type Token, type Tokens } from "marked";
import { describe, expect, it } from "vitest";
import cases from "../../../../../contracts/markdown/cases.json";
import expected from "../../../../../contracts/markdown/expected.json";
import { bareLinkLength, isBareLink, isLineBreak, lexDocument, lexLine, LinkTokenizer, shownText } from "./inline";
import { macBlocks } from "./mac-blocks";

type Run = [text: string, styles: string, link: string];

/** Tokens as the recorder writes attributed text: neighbors that look the same are one run. */
function runs(tokens: readonly Token[], text = shownText, styles = "", link = ""): Run[] {
  const found = tokens.flatMap((token): Run[] => {
    const inside = (style: string, href = link): Run[] => runs((token as Tokens.Strong).tokens, text, [..."bisc"].filter((one) => (styles + style).includes(one)).join(""), href);
    if (isLineBreak(token)) return [["\n", styles, link]];
    switch (token.type) {
      case "strong": return inside("b");
      case "em": return inside("i");
      case "del": return inside("s");
      case "codespan": return [[(token as Tokens.Codespan).text, `${styles}c`, link]];
      case "link": return isBareLink(token as Tokens.Link) ? [[(token as Tokens.Link).text, styles, (token as Tokens.Link).href]] : inside("", (token as Tokens.Link).href);
      case "image": return [[(token as Tokens.Image).text, styles, link]];
      case "escape": return [[(token as Tokens.Escape).text, styles, link]];
      default: return [[text(token.raw), styles, link]];
    }
  });
  return joinedRuns(found);
}
function joinedRuns(found: readonly Run[]): Run[] {
  const joined: Run[] = [];
  for (const [text, styles, link] of found) {
    const last = joined.at(-1);
    if (last && last[1] === styles && last[2] === link) last[0] += text;
    else if (text !== "") joined.push([text, styles, link]);
  }
  return joined;
}
/** How an address is encoded, which the browser does itself when it opens, and spaces around a line break are no difference. */
const address = (link: string): string => { try { return link.includes("://") ? new URL(link).href : decodeURI(link); } catch { return link; } };
const seen = (list: readonly Run[]): Run[] => joinedRuns(list.map(([text, styles, link]): Run => [text.replace(/ *\n */g, "\n"), styles, address(link)]));

/** Where the web reads a line better than the Mac, or as well: what it shows, decided here and not by accident. */
const LINE_DIFFERENCES: Record<string, Run[]> = {
  // Foundation takes the closing `**` into the address, so the Mac shows the asterisks.
  "**https://github.com/org/repo/**를 참고": [["https://github.com/org/repo/", "b", "https://github.com/org/repo/"], ["를 참고", "", ""]],
  // Foundation wants a dot in the host.
  "https://localhost:3000에서": [["https://localhost:3000", "", "https://localhost:3000"], ["에서", "", ""]],
  // Foundation drops the bold of a link's words.
  "[**bold** label](https://example.com)": [["bold", "b", "https://example.com"], [" label", "", "https://example.com"]],
};

describe("a line of a message", () => {
  // parity: P07-212, P07-213, P07-214, P01-057, P01-058, P01-060, P01-068
  it.each(cases.lines.map((line, index) => ({ line, mac: expected.lines[index] as Run[] })))("reads as on the Mac: $line", ({ line, mac }) => {
    expect(seen(runs(lexLine(line)))).toEqual(seen(LINE_DIFFERENCES[line] ?? mac));
  });
});

describe("a line of a Hub note", () => {
  // parity: P12-173
  it.each(cases.lines.map((line, index) => ({ line, mac: expected.notes[index] as Run[] })).filter(({ line }) => /https?:|www\./i.test(line)))("ends its links as on the Mac: $line", ({ line, mac }) => {
    const tokens = new Lexer({ gfm: true, tokenizer: new LinkTokenizer() }).inlineTokens(line);
    const links = (list: readonly Run[]): Run[] => joinedRuns(seen(list).filter(([, , link]) => link !== "").map(([text, , link]) => [text, "", link]));
    expect(links(runs(tokens))).toEqual(links(LINE_DIFFERENCES[line] ?? mac));
  });

  it("keeps an address that has nothing to cut", () => {
    expect(bareLinkLength("https://ko.wikipedia.org/wiki/서울_(도시)")).toBe("https://ko.wikipedia.org/wiki/서울_(도시)".length);
  });
});

describe("an address written without marks", () => {
  // parity: P26-162, P26-163, P26-164, P26-165, P26-166
  it.each(cases.addresses.map((address, index) => ({ address, mac: expected.addresses[index]! })))("ends where the Mac ends it: $address", ({ address, mac }) => {
    expect(address.slice(0, bareLinkLength(address))).toBe(mac);
  });

  // parity: P26-167
  it("is left as it is between angle brackets and as a link's words, and shortening one changes nothing around it", () => {
    const seenAs = (line: string): Run[] => seen(runs(lexLine(line)));
    expect(seenAs("<https://a.com/b)의>")).toEqual([["https://a.com/b)의", "", address("https://a.com/b)의")]]);
    expect(seenAs("[https://a.com/b에서](https://a.com/b에서)")).toEqual([["https://a.com/b에서", "", address("https://a.com/b에서")]]);
    expect(seenAs("앞 https://a.com/%EC%84%9C%20x에서 **뒤**")).toEqual([["앞 ", "", ""], ["https://a.com/%EC%84%9C%20x", "", "https://a.com/%EC%84%9C%20x"], ["에서 ", "", ""], ["뒤", "b", ""]]);
  });
});

describe("the blocks of a message", () => {
  // parity: P07-210, P07-211, P07-212, P07-215, P07-216, P01-061, P01-091
  it.each(cases.documents.map((text, index) => ({ text, mac: expected.documents[index] })))("are the Mac's: $text", ({ text, mac }) => {
    // Swift breaks a Windows line ending twice; the port says why it does not.
    if (text.includes("\r\n")) expect(macBlocks(text)).toEqual(macBlocks(text.replaceAll("\r\n", "\n")));
    else expect(macBlocks(text)).toEqual(mac);
  });
});

describe("a CommonMark table", () => {
  const table = (text: string): Tokens.Table => lexDocument(text).find((token) => token.type === "table") as Tokens.Table;

  // parity: P07-215
  it("joins the cells past the last column to it, and keeps an escaped pipe in its cell", () => {
    const { rows } = table("| a | b |\n|---|---|\n| 1 | 2 | **3** | 4 |\n| x \\| y | z |\n| 5 |");
    expect(rows.map((row) => row.map((cell) => cell.text))).toEqual([["1", "2 | **3** | 4"], ["x | y", "z"], ["5", ""]]);
    expect(rows[0]![1]!.tokens.map((token) => token.type)).toEqual(["text", "strong", "text"]);
  });
});
