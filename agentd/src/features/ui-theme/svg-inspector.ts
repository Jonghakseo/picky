/**
 * What an SVG file of a theme may contain (`PickyThemeSVGInspector.swift`): only its own elements, so nothing that reaches outside the file
 * or runs. It reads the file as XML, where a prefix or a character reference cannot hide a name the way it can from a search of the text,
 * and refuses for the first problem in the file, as the Mac's parser does.
 */

const NAME = String.raw`[\p{L}_:][\p{L}\p{N}\p{M}_:.·-]*`;
/** A blank before the declaration is a mistake, and any other instruction is refused below. */
const DECLARATION = /^<\?xml\s+version\s*=\s*(["'])1\.\d+\1(?:\s+encoding\s*=\s*(["'])[A-Za-z][\w.-]*\2)?(?:\s+standalone\s*=\s*(["'])(?:yes|no)\3)?\s*\?>/;
const PIECE = new RegExp([
  String.raw`<!--(?<comment>(?:(?!--)[^])*)-->`,
  String.raw`<!\[CDATA\[(?<cdata>(?:(?!\]\]>)[^])*)\]\]>`,
  String.raw`<\?(?<instruction>${NAME})(?:\s(?:(?!\?>)[^])*)?\?>`,
  String.raw`</(?<end>${NAME})\s*>`,
  String.raw`<(?<start>${NAME})(?<attributes>(?:\s+${NAME}\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(?<empty>/?)>`,
  String.raw`(?<text>[^<]+)`,
].join("|"), "uy");
const ATTRIBUTE = new RegExp(String.raw`\s+(${NAME})\s*=\s*(?:"([^"<]*)"|'([^'<]*)')`, "gu");
const REFERENCE = /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g;
const NAMED: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** Characters XML has no place for: controls but tab and line ends, and two that are none. */
const FORBIDDEN = /(?![\t\n\r\u007f-\u009f])\p{Cc}|[\ufffe\uffff]/u;

const NOT_WELL_FORMED = "The SVG is not well-formed XML.";
class Refusal extends Error {}
const refuse = (what: string): never => { throw new Refusal(`An SVG in a theme may only use its own elements. Remove ${what}.`); };
const malformed = (): never => { throw new Refusal(NOT_WELL_FORMED); };

/** The reason `data` is refused, as a sentence, or undefined when it may be drawn. */
export function svgRefusal(data: Uint8Array): string | undefined {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return "Save the SVG as UTF-8.";
  }
  try {
    // Entities and external subsets are declared there, and no icon needs one.
    if (/<!DOCTYPE/i.test(text)) refuse("the DOCTYPE");
    inspect(text);
    return undefined;
  } catch (error) {
    if (error instanceof Refusal) return error.message;
    throw error;
  }
}

function inspect(text: string): void {
  const reading = new Reading();
  PIECE.lastIndex = DECLARATION.exec(text)?.[0].length ?? 0;
  while (PIECE.lastIndex < text.length) reading.take(PIECE.exec(text)?.groups ?? malformed());
  reading.finish();
}

type Piece = Readonly<Record<string, string | undefined>>;

class Reading {
  private readonly open: string[] = [];
  private hasRoot = false;
  private styleDepth = 0;
  /** The text of the `<style>` being read, judged whole. */
  private styleText = "";

  take({ comment, cdata, instruction, end, start, attributes = "", empty, text }: Piece): void {
    if (FORBIDDEN.test(comment ?? cdata ?? text ?? attributes)) malformed();
    if (instruction !== undefined) this.instruction(instruction);
    else if (cdata !== undefined) this.words(cdata, false);
    else if (text !== undefined) this.words(text.includes("]]>") ? malformed() : unescaped(text), true);
    else if (end !== undefined) this.end(end);
    else if (start !== undefined) {
      this.start(start, attributesOf(attributes));
      if (empty) this.end(start);
    }
  }

  finish(): void {
    if (this.open.length > 0 || !this.hasRoot) malformed();
  }

  private instruction(target: string): void {
    if (target.toLowerCase() === "xml") malformed();
    refuse(`the <?${target}?> instruction`);
  }

  private words(words: string, mayBeBlank: boolean): void {
    if (this.open.length === 0 && !(mayBeBlank && words.trim() === "")) malformed();
    if (this.styleDepth > 0) this.styleText += words;
  }

  private start(name: string, values: ReadonlyMap<string, string>): void {
    if (this.open.length === 0 && this.hasRoot) malformed();
    this.hasRoot = true;
    checkElement(name.split(":").at(-1)!);
    if (localName(name) === "style") this.styleDepth += 1;
    checkAttributes(values);
    this.open.push(name);
  }

  private end(name: string): void {
    if (this.open.pop() !== name) malformed();
    if (localName(name) !== "style") return;
    this.styleDepth -= 1;
    if (this.styleDepth > 0) return;
    checkCss(this.styleText, true);
    this.styleText = "";
  }
}

const localName = (name: string): string => name.toLowerCase().split(":").at(-1)!;

function unescaped(text: string): string {
  if (text.replace(REFERENCE, "").includes("&")) malformed();
  return text.replace(REFERENCE, (_all, decimal?: string, hex?: string, name?: string) => {
    if (name !== undefined) return NAMED[name]!;
    const code = decimal === undefined ? parseInt(hex!, 16) : Number(decimal);
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) || FORBIDDEN.test(String.fromCodePoint(code))) malformed();
    return String.fromCodePoint(code);
  });
}

function attributesOf(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const [, name, double, single] of text.matchAll(ATTRIBUTE)) {
    if (values.has(name!)) malformed();
    values.set(name!, unescaped(double ?? single ?? ""));
  }
  return values;
}

function checkElement(name: string): void {
  if (["script", "foreignobject"].includes(name.toLowerCase())) refuse(`the ${name} element`);
}

/** In name order, so a file with several problems is refused for the same one every time. */
function checkAttributes(values: ReadonlyMap<string, string>): void {
  for (const name of [...values.keys()].sort()) {
    const value = values.get(name)!;
    const qualified = name.toLowerCase();
    // What declares a namespace is no attribute.
    if (qualified === "xmlns" || qualified.startsWith("xmlns:")) continue;
    const local = localName(name);
    if (qualified === "xml:base") refuse("xml:base, which moves its references outside the file");
    if (local.startsWith("on")) refuse(`the ${name} event handler`);
    if ((local === "href" || local === "src") && !value.trim().startsWith("#")) refuse(`the ${name} that points outside the file (only "#id" is allowed)`);
    checkCss(value, local === "style");
  }
}

/** Anything loaded from elsewhere, and an escape that could spell one. */
function checkCss(css: string, isStyleSheet: boolean): void {
  if (/url\((?!\s*["']?\s*#)/i.test(css)) refuse("a url() that is not url(#id)");
  if (!isStyleSheet) return;
  if (/@import/i.test(css)) refuse("an @import");
  if (css.includes("\\")) refuse("the backslash escape in its CSS");
}
