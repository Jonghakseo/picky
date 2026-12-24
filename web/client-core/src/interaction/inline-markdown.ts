/**
 * The visible characters of inline Markdown, as `AttributedString(markdown:)` with `.inlineOnlyPreservingWhitespace` gives them on
 * macOS. That is cmark-gfm's inline pass without link references: emphasis, strikethrough, code, links, images, autolinks,
 * escapes and entities lose their syntax; raw HTML, bare addresses (with whatever is in them) and all white space stay. Follows cmark's `inlines.c`.
 */

interface Delimiter {
  readonly character: string;
  /** Length when read. `text[node]` shrinks as pairs are taken. */
  readonly length: number;
  readonly canOpen: boolean;
  readonly canClose: boolean;
  readonly node: number;
}

interface Bracket {
  readonly node: number;
  readonly kind: "link" | "image" | "attributes";
  readonly delimitersBelow: number;
  active: boolean;
}

const SPECIAL = /[\n`\\&<*_~[\]!^:w]/;
const ESCAPABLE = /^[!-/:-@[-`{-~]$/;
const PUNCTUATION = /^[\p{P}$+<=>^`|~]$/u;
const SPACE = /^[\t\n\f\r \u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]$/;
const AUTOLINK = /^<([A-Za-z][A-Za-z0-9.+-]{1,31}:[^\u0000-\u0020<>]*|[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)>/;
const ATTRIBUTE = "[ \\t\\v\\f\\r\\n]+[a-zA-Z_:][a-zA-Z0-9:._-]*(?:[ \\t\\v\\f\\r\\n]*=[ \\t\\v\\f\\r\\n]*(?:[^ \\t\\r\\n\\v\\f\"'=<>`\\u0000]+|'[^'\\u0000]*'|\"[^\"\\u0000]*\"))?";
const HTML = new RegExp(
  `^<(?:[A-Za-z][A-Za-z0-9-]*(?:${ATTRIBUTE})*[ \\t\\v\\f\\r\\n]*/?>|/[A-Za-z][A-Za-z0-9-]*[ \\t\\v\\f\\r\\n]*>|!--(?:>|->|[\\s\\S]*?-->)|\\?[\\s\\S]*?\\?>|![A-Za-z]+[ \\t\\v\\f\\r\\n]+[^>\\u0000]*>|!\\[CDATA\\[[\\s\\S]*?\\]\\]>)`,
);
const ENTITIES = /&(?:#[xX]([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([A-Za-z][A-Za-z0-9]{1,31}));/g;
const ENTITY = new RegExp(`^${ENTITIES.source}`);
const TITLE = /^(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\((?:\\[\s\S]|[^()\\])*\))/;
const LINK_SPACE = /^[ \t\v\f\r\n]*/;
const MAX_LINK_PARENTHESES = 32;
/** What an image without a description leaves in the text. */
const OBJECT_REPLACEMENT = "\uFFFC";

/** The named entities people and models write. HTML's other two thousand stay as they are written. */
const NAMED_ENTITIES = new Map(
  Object.entries({
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00A0", copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—", ndash: "–",
    lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", bull: "•", middot: "·", deg: "°", plusmn: "±", times: "×",
    divide: "÷", larr: "←", uarr: "↑", rarr: "→", darr: "↓", harr: "↔", rArr: "⇒", ne: "≠", le: "≤", ge: "≥", infin: "∞", sect: "§",
    para: "¶", cent: "¢", pound: "£", yen: "¥", euro: "€", frac12: "½", frac14: "¼", frac34: "¾", check: "✓", star: "☆",
  }),
);

/** The groups of `ENTITY`. */
function entityText([hex, decimal, name]: readonly (string | undefined)[]): string | undefined {
  if (name !== undefined) return NAMED_ENTITIES.get(name);
  const code = hex === undefined ? Number.parseInt(decimal ?? "", 10) : Number.parseInt(hex, 16);
  const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return valid ? String.fromCodePoint(code) : "\uFFFD";
}

/** The index after a link destination that starts at `start`, or undefined when none does. */
function linkDestinationEnd(source: string, start: number): number | undefined {
  if (source[start] === "<") {
    const match = /^<(?:\\[\s\S]|[^\n<>\\])*>/.exec(source.slice(start));
    return match ? start + match[0].length : undefined;
  }
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (character === "\\" && ESCAPABLE.test(source[index + 1] ?? "")) index += 1;
    else if (character === "(") {
      depth += 1;
      if (depth > MAX_LINK_PARENTHESES) return undefined;
    } else if (character === ")") {
      if (depth === 0) return index;
      depth -= 1;
    } else if (character <= " " || character === "\u007F") return index;
  }
  return undefined;
}

/** Length of the bare address at the start of `text`, or 0: GFM's autolink extension. `text` starts at `www.` or at the `:` behind a scheme. */
function bareAddressLength(text: string, isSchemeKnown: boolean): number {
  const host = isSchemeKnown ? text.slice(3) : text;
  // cmark reads the host byte by byte, so it ends at the first character outside ASCII.
  const labels = (/^.(?:\\?[A-Za-z0-9._-])*/s.exec(host)?.[0] ?? "").split(".");
  if (!isSchemeKnown && labels.length === 1) return 0;
  // An underscore in the last two labels is no host name.
  if (labels.length <= 11 && labels.slice(-2).join("").includes("_")) return 0;
  let end = /^[^\t\n\v\f\r <]*/.exec(text)?.[0].length ?? 0;
  // Punctuation at the end belongs to the sentence, and so does a parenthesis the address did not open.
  for (;;) {
    const address = text.slice(0, end);
    const last = address.at(-1) ?? "";
    if (last === ";") end -= /&[A-Za-z]+;$/.exec(address)?.[0].length ?? 1;
    else if (/[?!.,:*_~'"]/.test(last) || (last === ")" && address.split(")").length > address.split("(").length)) end -= 1;
    else return end;
  }
}

/** A run of marks belongs to the text on its `inner` side. */
function isFlanking(inner: string, outer: string): boolean {
  return !SPACE.test(inner) && (!PUNCTUATION.test(inner) || SPACE.test(outer) || PUNCTUATION.test(outer));
}

class InlineText {
  private readonly text: string[] = [];
  private delimiters: Delimiter[] = [];
  private readonly brackets: Bracket[] = [];
  /** Nodes that leave nothing once a link or an image closes around them: escaped line breaks and images without a description. */
  private readonly outsideLinksOnly = new Set<number>();
  private position = 0;

  constructor(private readonly source: string) {}

  read(): string {
    while (this.position < this.source.length) this.readNext();
    this.pairDelimiters(0);
    return this.text.join("");
  }

  private emit(text: string, consumed: number): void {
    this.text.push(text);
    this.position += consumed;
  }

  private readNext(): void {
    const character = this.source[this.position];
    switch (character) {
      case "`":
        return this.readCode();
      case "\\":
        return this.readEscape();
      case "&":
        return this.readEntity();
      case "<":
        return this.readAngle();
      case "*":
      case "_":
      case "~":
        return this.readDelimiters(character);
      case "[":
        return this.openBracket("link", "[");
      case "!":
        return this.source[this.position + 1] === "[" ? this.openBracket("image", "![") : this.emit("!", 1);
      case "^":
        return this.source[this.position + 1] === "[" ? this.openBracket("attributes", "^[") : this.emit("^", 1);
      case "]":
        return this.closeBracket();
      case "\n":
        return this.emit("\n", 1);
      case ":":
      case "w":
        return this.readAddress();
      default: {
        const next = this.source.slice(this.position).search(SPECIAL);
        const length = next === -1 ? this.source.length - this.position : next;
        return this.emit(this.source.slice(this.position, this.position + length), length);
      }
    }
  }

  private readCode(): void {
    const rest = this.source.slice(this.position);
    const ticks = /^`+/.exec(rest)?.[0] ?? "`";
    for (const run of rest.slice(ticks.length).matchAll(/`+/g)) {
      if (run[0].length !== ticks.length) continue;
      const code = rest.slice(ticks.length, ticks.length + run.index).replaceAll("\n", " ");
      const padded = code.startsWith(" ") && code.endsWith(" ") && /[^ ]/.test(code);
      return this.emit(padded ? code.slice(1, -1) : code, ticks.length * 2 + run.index);
    }
    return this.emit(ticks, ticks.length);
  }

  private readEscape(): void {
    const next = this.source[this.position + 1] ?? "";
    if (next === "\n") this.outsideLinksOnly.add(this.text.length);
    return next === "\n" || ESCAPABLE.test(next) ? this.emit(next, 2) : this.emit("\\", 1);
  }

  private readEntity(): void {
    const match = ENTITY.exec(this.source.slice(this.position, this.position + 40));
    const text = match ? entityText(match.slice(1)) : undefined;
    return match && text !== undefined ? this.emit(text, match[0].length) : this.emit("&", 1);
  }

  private readAngle(): void {
    const rest = this.source.slice(this.position);
    const link = AUTOLINK.exec(rest);
    if (link) return this.emit(link[1].replace(ENTITIES, (written, ...groups) => entityText(groups) ?? written), link[0].length);
    const html = HTML.exec(rest);
    return html ? this.emit(html[0], html[0].length) : this.emit("<", 1);
  }

  private readDelimiters(character: "*" | "_" | "~"): void {
    let end = this.position;
    while (this.source[end] === character) end += 1;
    const length = end - this.position;
    // Emphasis looks past strikethrough marks at what is around it.
    const isStrike = character === "~";
    const before = (isStrike ? /.$/su : /[^~](?=~*$)/u).exec(this.source.slice(0, this.position))?.[0] ?? "\n";
    const after = (isStrike ? /^./su : /(?<=^~*)[^~]/u).exec(this.source.slice(end))?.[0] ?? "\n";
    const left = isFlanking(after, before);
    const right = isFlanking(before, after);
    // An underscore inside a word marks nothing.
    const canOpen = left && (character !== "_" || !right || PUNCTUATION.test(before));
    const canClose = right && (character !== "_" || !left || PUNCTUATION.test(after));
    if ((canOpen || canClose) && (character !== "~" || length <= 2)) this.delimiters.push({ character, length, canOpen, canClose, node: this.text.length });
    this.emit(character.repeat(length), length);
  }

  private openBracket(kind: Bracket["kind"], syntax: string): void {
    this.brackets.push({ kind, node: this.text.length, delimitersBelow: this.delimiters.length, active: true });
    this.emit(syntax, syntax.length);
  }

  private closeBracket(): void {
    const opener = this.brackets.pop();
    const end = opener?.active ? this.linkTargetEnd(opener.kind) : undefined;
    if (!opener || end === undefined) return this.emit("]", 1);
    this.text[opener.node] = "";
    this.pairDelimiters(opener.delimitersBelow);
    for (const node of this.outsideLinksOnly) if (node > opener.node) this.text[node] = "";
    if (opener.kind === "image" && this.text.slice(opener.node).join("") === "") {
      this.outsideLinksOnly.add(opener.node);
      this.text[opener.node] = OBJECT_REPLACEMENT;
    }
    // A link holds no other link.
    if (opener.kind === "link") for (const bracket of this.brackets) if (bracket.kind === "link") bracket.active = false;
    this.position = end;
  }

  /** The index after `(destination "title")` behind the bracket that closes here, or undefined when that does not follow. */
  private linkTargetEnd(kind: Bracket["kind"]): number | undefined {
    const skipSpace = (index: number): number => index + (LINK_SPACE.exec(this.source.slice(index))?.[0].length ?? 0);
    if (this.source[this.position + 1] !== "(") return undefined;
    if (kind === "attributes") {
      const close = this.source.indexOf(")", this.position + 2);
      return close === -1 ? undefined : close + 1;
    }
    const destinationEnd = linkDestinationEnd(this.source, skipSpace(this.position + 2));
    if (destinationEnd === undefined) return undefined;
    const titleStart = skipSpace(destinationEnd);
    const title = titleStart === destinationEnd ? undefined : TITLE.exec(this.source.slice(titleStart))?.[0];
    const end = skipSpace(titleStart + (title?.length ?? 0));
    return this.source[end] === ")" ? end + 1 : undefined;
  }

  /** The rest of a bare address is text as it stands: its marks, escapes and entities mean nothing. */
  private readAddress(): void {
    const rest = this.source.slice(this.position);
    const scheme = /[A-Za-z]*$/.exec(this.source.slice(Math.max(0, this.position - 10), this.position))?.[0].toLowerCase();
    const isScheme = /^:\/\/[A-Za-z0-9]/.test(rest) && (scheme === "http" || scheme === "https" || scheme === "ftp");
    const isHost = rest.startsWith("www.") && (this.position === 0 || /[*_~( \t\n\v\f\r]/.test(this.source[this.position - 1]));
    const length = (isScheme || isHost) && this.brackets.length === 0 ? bareAddressLength(rest, isScheme) : 0;
    this.emit(rest.slice(0, length || 1), length || 1);
  }

  /** cmark's `process_emphasis`: pairs the delimiters above `bottom`, takes their characters away, and forgets them all. */
  private pairDelimiters(bottom: number): void {
    const known = this.delimiters.slice(0, bottom);
    const open = this.delimiters.slice(bottom);
    /** Below this index of `open`, nothing opens for a closer of the same sort. */
    const searched = new Map<string, Delimiter | undefined>();
    let index = 0;
    while (index < open.length) {
      const closer = open[index];
      if (!closer.canClose) {
        index += 1;
        continue;
      }
      const sort = `${closer.character}${closer.canOpen}${closer.length % 3}`;
      const floor = searched.has(sort) ? open.indexOf(searched.get(sort) as Delimiter) : -1;
      let opener = index - 1;
      while (opener > floor && !this.pairs(open[opener], closer)) opener -= 1;
      if (opener <= floor) {
        searched.set(sort, open[index - 1]);
        if (closer.canOpen) index += 1;
        else open.splice(index, 1);
        continue;
      }
      index = this.takePair(open, opener, index);
    }
    this.delimiters = known;
  }

  private pairs(opener: Delimiter, closer: Delimiter): boolean {
    if (!opener.canOpen || opener.character !== closer.character) return false;
    return !(closer.canOpen || opener.canClose) || closer.length % 3 === 0 || (opener.length + closer.length) % 3 !== 0;
  }

  /** Returns the index in `open` to go on from. */
  private takePair(open: Delimiter[], opener: number, closer: number): number {
    const [from, to] = [open[opener].node, open[closer].node];
    if (open[closer].character === "~") {
      if (this.text[from].length === this.text[to].length) this.text[from] = this.text[to] = "";
      open.splice(opener, closer - opener + 1);
      return opener;
    }
    const taken = this.text[from].length >= 2 && this.text[to].length >= 2 ? 2 : 1;
    this.text[from] = this.text[from].slice(taken);
    this.text[to] = this.text[to].slice(taken);
    const keepsOpener = this.text[from] !== "";
    const keepsCloser = this.text[to] !== "";
    const start = opener + (keepsOpener ? 1 : 0);
    open.splice(start, closer - start + (keepsCloser ? 0 : 1));
    return start;
  }
}

export function inlineMarkdownText(source: string): string {
  return new InlineText(source).read();
}
