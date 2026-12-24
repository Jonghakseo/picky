#!/usr/bin/env node
// Lists every icon the macOS app can show, from the Swift sources: SF Symbol names and asset catalog images, with where
// each is used and the size, weight and rendering the code states. The list is computed, never kept, so a new symbol in
// Swift is noticed by `check-map.mjs`.
// Usage: node web/ui/tools/icon/scan-symbols.mjs [--json]
//
// A string literal is a symbol when it is written where a symbol goes: an argument, call or declaration named after an
// icon (`systemName:`, `systemImage:`, `rowGlyph(...)`, `var symbolName`). Names that travel another way (a tuple, a
// helper called `button`) are found by comparing the remaining literals with macOS's own list of symbol names. Other
// systems do not have that list, so there only names already in the map are recognized in such places.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const SYSTEM_NAMES = "/System/Library/CoreServices/CoreGlyphs.bundle/Contents/Resources/name_availability.plist";
const SYMBOL_SHAPE = /^[a-z0-9]+(\.[a-z0-9]+)*$/;
const ICON_WORD = /symbol|icon|glyph|systemimage|systemname/i;
const OPENERS = { "(": ")", "[": "]", "{": "}" };

/** macOS's list of SF Symbol names, or undefined on another system. Needs no Xcode. */
export function systemSymbolNames() {
  if (process.platform !== "darwin" || !existsSync(SYSTEM_NAMES)) return undefined;
  const xml = execFileSync("plutil", ["-extract", "symbols", "xml1", "-o", "-", SYSTEM_NAMES], { encoding: "utf8", maxBuffer: 1 << 26 });
  return new Set([...xml.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]));
}

/**
 * Splits Swift into code and string literals. In the returned `code`, comments and the insides of strings are blanked
 * at equal length, so offsets and line numbers still match the source. Code inside `\( )` is kept.
 */
export function lexSwift(source) {
  const code = source.split("");
  const literals = [];
  const blank = (from, to) => {
    for (let i = from; i < to; i += 1) if (code[i] !== "\n") code[i] = " ";
  };
  let at = 0;
  function string() {
    let hashes = 0;
    while (source[at] === "#") {
      hashes += 1;
      at += 1;
    }
    const quote = source.startsWith('"""', at) ? '"""' : '"';
    const close = quote + "#".repeat(hashes);
    const escape = `\\${"#".repeat(hashes)}`;
    const start = at + quote.length;
    let plain = true;
    let from = start;
    at = start;
    while (at < source.length && !source.startsWith(close, at)) {
      if (source.startsWith(`${escape}(`, at)) {
        plain = false;
        blank(from, at + escape.length);
        at += escape.length + 1;
        run(")");
        from = at;
      } else if (source.startsWith(escape, at)) at += escape.length + 1;
      else if (quote === '"' && source[at] === "\n") break;
      else at += 1;
    }
    blank(from, at);
    if (plain) literals.push({ text: source.slice(start, at), start: start - quote.length, end: at + close.length });
    at += close.length;
  }
  /** Reads code up to the closing parenthesis of an interpolation, or to the end. */
  function run(until) {
    let depth = 0;
    while (at < source.length) {
      const char = source[at];
      if (source.startsWith("//", at)) {
        const end = source.indexOf("\n", at);
        const stop = end === -1 ? source.length : end;
        blank(at, stop);
        at = stop;
      } else if (source.startsWith("/*", at)) {
        const start = at;
        let level = 0;
        do {
          if (source.startsWith("/*", at)) { level += 1; at += 2; }
          else if (source.startsWith("*/", at)) { level -= 1; at += 2; }
          else at += 1;
        } while (level > 0 && at < source.length);
        blank(start, at);
      } else if (char === '"' || /^#+"/.test(source.slice(at, at + 4))) string();
      else {
        at += 1;
        if (char === "(") depth += 1;
        else if (char === ")") {
          if (until === ")" && depth === 0) return;
          depth -= 1;
        }
      }
    }
  }
  run();
  return { code: code.join(""), literals };
}

/** Offset just after the bracket that closes the one at `open`. */
function closing(code, open) {
  const stack = [];
  for (let i = open; i < code.length; i += 1) {
    if (OPENERS[code[i]]) stack.push(OPENERS[code[i]]);
    else if (code[i] === stack.at(-1)) {
      stack.pop();
      if (stack.length === 0) return i + 1;
    }
  }
  return code.length;
}

/** For each offset asked: the brackets open around it, innermost last. Offsets must ascend. */
function bracketsAt(code, offsets) {
  const result = [];
  const stack = [];
  let next = 0;
  for (let i = 0; i <= code.length && next < offsets.length; i += 1) {
    while (offsets[next] === i) {
      result.push([...stack]);
      next += 1;
    }
    if (OPENERS[code[i]]) stack.push({ char: code[i], at: i });
    else if (")]}".includes(code[i] ?? " ")) stack.pop();
  }
  return result;
}

/** The call and argument label a literal is written in, through nested tuples and arrays: `Image` and `systemName`. */
function argumentOf(code, stack, offset) {
  for (let depth = stack.length - 1; depth >= 0 && stack[depth].char !== "{"; depth -= 1) {
    const open = stack[depth].at;
    if (stack[depth].char !== "(") continue;
    const callee = /([A-Za-z_][\w.]*)\s*(?:<[^<>()]*>)?$/.exec(code.slice(Math.max(0, open - 120), open))?.[1]?.split(".").at(-1);
    if (!callee) continue;
    // The last top-level comma before the literal starts its argument.
    let start = open + 1;
    for (let i = open + 1, level = 0; i < offset; i += 1) {
      if (OPENERS[code[i]]) level += 1;
      else if (")]}".includes(code[i])) level -= 1;
      else if (code[i] === "," && level === 0) start = i + 1;
    }
    return { callee, label: /^\s*([A-Za-z_]\w*)\s*:/.exec(code.slice(start, offset))?.[1], open };
  }
  return undefined;
}

/** The `var`, `let` or `func` whose value or body holds the offset: the head of an open brace, or the same statement. */
function declarationOf(code, stack, offset) {
  const heads = [];
  const lineStart = code.lastIndexOf("\n", offset) + 1;
  heads.push(code.slice(lineStart, offset));
  // A value written over several lines (`? "a" :`, `: "b"`) belongs to the statement above it.
  let start = lineStart;
  for (let i = 0; i < 4 && start > 0 && /^\s*[?:]/.test(code.slice(start)); i += 1) {
    start = code.lastIndexOf("\n", start - 2) + 1;
    heads.push(code.slice(start, offset));
  }
  for (let depth = stack.length - 1; depth >= 0; depth -= 1) {
    if (stack[depth].char !== "{") continue;
    const open = stack[depth].at;
    heads.push(code.slice(Math.max(code.lastIndexOf("}", open), code.lastIndexOf("{", open - 1), 0), open));
  }
  for (const head of heads) {
    const names = [...head.matchAll(/\b(?:var|let|func)\s+`?(\w+)|(?:^|[\s;.])(\w+)\s*=(?!=)/g)].map((match) => match[1] ?? match[2]);
    if (names.length > 0) return names.at(-1);
  }
  return undefined;
}

/** Size, weight and rendering written on an image, from the modifiers that follow it. */
function styleAfter(code, source, open) {
  let at = closing(code, open);
  const chain = [];
  for (;;) {
    // `Text(Image(...))` passes the modifiers of the outer view on.
    const close = /^\s*\)(?=\s*\.)/.exec(code.slice(at, at + 200));
    if (close && chain.length === 0) at += close[0].length;
    const next = /^\s*[?!]?\s*\.(\w+)\s*\(/.exec(code.slice(at, at + 400));
    if (!next) break;
    const end = closing(code, at + next[0].length - 1);
    chain.push(source.slice(at, end).trim());
    at = end;
  }
  const text = chain.join(" ");
  const style = {};
  const size = /\b(?:size|pointSize):\s*([^,()]+)/.exec(/\.(?:pickyFont|font|withSymbolConfiguration)\([^]*/.exec(text)?.[0] ?? "")?.[1]?.trim();
  if (size) style.size = size;
  else {
    const font = /\.(?:pickyFont|font)\(((?:[^()]|\([^()]*\))*)\)/.exec(text)?.[1].trim();
    if (font) style.font = font;
  }
  const weight = /\bweight:\s*\.(\w+)/.exec(text)?.[1];
  if (weight) style.weight = weight;
  const rendering = /\.symbolRenderingMode\(\.(\w+)/.exec(text)?.[1];
  if (rendering) style.rendering = rendering;
  if (/\.symbolEffect\(/.test(text)) style.animated = true;
  return style;
}

/**
 * The symbol literals of one Swift file. `mapped` and `system` tell the names of the map and of macOS (`system` is
 * undefined where macOS's list is missing), `ignored` the words the map declares not to be symbols.
 */
export function symbolsInSwift(source, { mapped = () => false, system, ignored = () => false } = {}) {
  const { code, literals } = lexSwift(source);
  const names = literals.filter((literal) => SYMBOL_SHAPE.test(literal.text));
  const stacks = bracketsAt(code, names.map((literal) => literal.start));
  const found = [];
  names.forEach((literal, index) => {
    const stack = stacks[index];
    const argument = argumentOf(code, stack, literal.start);
    const declaration = declarationOf(code, stack, literal.start);
    // A label says what the literal is; the call or declaration around it only counts when there is none.
    const place = argument?.label ?? argument?.callee ?? declaration;
    const inPlace = ICON_WORD.test(place ?? "") && !/\bcase\b[^:]*$/.test(code.slice(code.lastIndexOf("\n", literal.start) + 1, literal.start));
    const explicit = /^system(Name|Image|SymbolName)$/.test(argument?.label ?? "");
    if (!explicit) {
      if (ignored(literal.text)) return;
      const dotted = literal.text.includes(".");
      const isName = mapped(literal.text) || (system?.(literal.text) ?? false);
      // A plain word where a symbol goes may be a brand or an id; a dotted one is a symbol, even one too new for this Mac.
      if (!isName && !(inPlace && dotted)) return;
    }
    const via = argument ? `${argument.callee}${argument.label ? `(${argument.label}:)` : "()"}` : place;
    found.push({
      name: literal.text,
      line: source.slice(0, literal.start).split("\n").length,
      via: via ?? "literal",
      inPlace,
      ...(argument && /^(Image|NSImage)$/.test(argument.callee) ? styleAfter(code, source, argument.open) : {}),
    });
  });
  return found;
}

/** Images drawn from a name the code computes, whose modifiers give the size of every name passed there. */
function renderersInSwift(source) {
  const { code, literals } = lexSwift(source);
  return [...code.matchAll(/\bImage\s*\(\s*(systemName|systemSymbolName)\s*:/g)].flatMap((match) => {
    const open = code.indexOf("(", match.index);
    const end = closing(code, open);
    if (literals.some((literal) => literal.start > open && literal.end < end && SYMBOL_SHAPE.test(literal.text))) return [];
    const expression = source.slice(match.index + match[0].length, end - 1).replace(/\s+/g, " ").trim();
    return [{ expression, line: source.slice(0, match.index).split("\n").length, ...styleAfter(code, source, open) }];
  });
}

function filesUnder(dir, extension) {
  return readdirSync(dir, { recursive: true }).filter((file) => file.endsWith(extension)).map((file) => path.join(dir, file)).sort();
}

/** Every icon use under `Picky/`. `map` is web/ui/icon/map.json. */
export function scanMacApp(map, systemNames = systemSymbolNames()) {
  const rules = {
    mapped: (name) => Object.hasOwn(map.symbols, name),
    system: systemNames && ((name) => systemNames.has(name)),
    ignored: (name) => Object.hasOwn(map.notSymbols, name),
  };
  const symbols = new Map();
  const renderers = [];
  const assetNames = readdirSync(path.join(repoRoot, "Picky/Assets.xcassets")).filter((name) => name.endsWith(".imageset")).map((name) => name.slice(0, -9));
  const assets = new Map(assetNames.map((name) => [name, []]));
  for (const file of filesUnder(path.join(repoRoot, "Picky"), ".swift")) {
    const source = readFileSync(file, "utf8");
    const relative = path.relative(repoRoot, file).replaceAll(path.sep, "/");
    for (const { name, ...use } of symbolsInSwift(source, rules)) {
      if (!symbols.has(name)) symbols.set(name, []);
      symbols.get(name).push({ file: relative, ...use });
    }
    for (const renderer of renderersInSwift(source)) renderers.push({ file: relative, ...renderer });
    for (const match of source.matchAll(/"([\w-]+)"/g)) assets.get(match[1])?.push(`${relative}:${source.slice(0, match.index).split("\n").length}`);
  }
  // A word such as "calendar" is also an id or a route. Where it is a symbol elsewhere, its other uses are not listed.
  for (const [name, uses] of symbols) {
    if (!name.includes(".") && uses.some((use) => use.inPlace)) symbols.set(name, uses.filter((use) => use.inPlace));
  }
  const sorted = (entries) => Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : 1)));
  return { symbols: sorted(symbols), renderers, assets: sorted(assets) };
}

export function readMap() {
  return JSON.parse(readFileSync(path.join(repoRoot, "web/ui/icon/map.json"), "utf8"));
}

function describe({ size, font, weight, rendering, animated }) {
  return [size && `size ${size}`, font, weight, rendering, animated && "animated"].filter(Boolean).join(", ");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { symbols, renderers, assets } = scanMacApp(readMap());
  if (process.argv.includes("--json")) console.log(JSON.stringify({ symbols, renderers, assets }, null, 2));
  else {
    for (const [name, uses] of Object.entries(symbols)) {
      console.log(`${name}  (${name.endsWith(".fill") || name.includes(".fill.") ? "filled" : "regular"})`);
      for (const use of uses) console.log(`    ${use.file}:${use.line}  ${use.via}${describe(use) && `  [${describe(use)}]`}`);
    }
    console.log("\nImages drawn from a computed name");
    for (const use of renderers) console.log(`    ${use.file}:${use.line}  ${use.expression}${describe(use) && `  [${describe(use)}]`}`);
    console.log("\nAsset catalog images");
    for (const [name, uses] of Object.entries(assets)) console.log(`${name}\n    ${uses.join("\n    ") || "(not named in Swift)"}`);
    console.log(`\n${Object.keys(symbols).length} symbols, ${renderers.length} computed names, ${Object.keys(assets).length} assets`);
  }
}
