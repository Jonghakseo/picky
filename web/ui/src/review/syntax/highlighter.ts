/**
 * Parses code with tree-sitter and answers with colored ranges. Port of `PickySyntaxHighlighter`
 * (Packages/PickySyntax/Sources/PickySyntax/PickySyntaxHighlighter.swift), on the WebAssembly build of the same runtime.
 */
import { Parser, Query, type Language, type Node, type Range, type Tree } from "web-tree-sitter";
import { captureToken, grammarForInjection, isHighlight, missingOpeningTag, type GrammarName } from "./grammars";
import type { SyntaxLanguage } from "./languages";

/** A compiled grammar with the source of its queries. */
export interface GrammarSource {
  readonly language: Language;
  readonly highlights: string;
  readonly injections?: string;
}

/** Start, length and token in UTF-16 units of the text. */
export type Span = readonly [start: number, length: number, token: number];
type Stretch = readonly [start: number, end: number];

interface Setup {
  readonly parser: Parser;
  readonly highlights: Query;
  readonly injections?: Query;
}

interface Injection {
  readonly ranges: readonly Stretch[];
  readonly grammar: GrammarName;
  /** Parsed together as one document. */
  readonly parts?: Range[];
  /** The embedded grammar reads this stretch with everything outside `ranges` turned into spaces. */
  readonly whole?: Stretch;
  /** Drawn over the host's colors, which stay where the embedded grammar leaves the text plain. */
  readonly layered: boolean;
}

/** Larger texts stay plain: parsing them would hold up every other request (`PickyReviewSyntaxEngine.maximumLength`). */
export const MAX_HIGHLIGHTED_LENGTH = 1_500_000;
/** How deep embedded code is followed: Markdown, fenced HTML, its script. */
const MAX_DEPTH = 2;

/** Not reentrant: one call at a time. `load` answers undefined for a grammar that does not ship. */
export class SyntaxHighlighter {
  private readonly setups = new Map<GrammarName, Setup | undefined>();
  /** Grammars a run met without having them. */
  private missing = new Set<GrammarName>();

  constructor(private readonly load: (grammar: GrammarName) => Promise<GrammarSource | undefined>) {}

  /** Colored ranges, a nested one after the one around it. Grammars load the first time a text needs them. */
  async highlight(text: string, language: SyntaxLanguage): Promise<Span[]> {
    if (text.length > MAX_HIGHLIGHTED_LENGTH || (language === "xml" && text.startsWith("bplist"))) return [];
    await this.prepare(language);
    for (;;) {
      this.missing = new Set();
      const spans = this.spansIn(text, language, 0);
      if (this.missing.size === 0) return spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
      // Embedded code named another language: read again once it is here.
      for (const grammar of this.missing) await this.prepare(grammar);
    }
  }

  private async prepare(grammar: GrammarName): Promise<void> {
    if (this.setups.has(grammar)) return;
    let setup: Setup | undefined;
    try {
      const source = await this.load(grammar);
      if (source) {
        const parser = new Parser();
        parser.setLanguage(source.language);
        setup = { parser, highlights: new Query(source.language, source.highlights), ...(source.injections ? { injections: new Query(source.language, source.injections) } : {}) };
      }
    } catch (error) {
      // The language stays plain, as on the Mac. The console says why; a reader sees code without colors.
      console.error(`review: no colors for ${grammar}`, error);
    }
    this.setups.set(grammar, setup);
  }

  private spansIn(text: string, grammar: GrammarName, depth: number, parts?: Range[]): Span[] {
    const opening = parts ? undefined : missingOpeningTag(text, grammar);
    if (opening !== undefined) {
      const shift = opening.length;
      return this.spansIn(opening + text, grammar, depth).flatMap(([start, length, token]): Span[] => {
        const from = Math.max(start, shift);
        return start + length > shift ? [[from - shift, start + length - from, token]] : [];
      });
    }
    const setup = this.setups.get(grammar);
    if (text === "" || !setup) return [];
    const tree = setup.parser.parse(text, null, parts ? { includedRanges: parts } : undefined);
    if (!tree) return [];
    try {
      const host = this.colors(tree, setup.highlights, grammar);
      if (depth >= MAX_DEPTH || !setup.injections) return host;
      return this.withEmbedded(text, host, this.injections(tree, setup.injections, text), depth);
    } finally {
      tree.delete();
    }
  }

  /** The last matching pattern wins for a range: the queries list general patterns first. */
  private colors(tree: Tree, query: Query, grammar: GrammarName): Span[] {
    const winners = new Map<number, { pattern: number; start: number; length: number; token: number | undefined }>();
    const span = tree.rootNode.endIndex + 1;
    for (const { patternIndex, captures } of query.matches(tree.rootNode)) {
      for (const { name, node } of captures) {
        if (!isHighlight(name)) continue;
        const start = node.startIndex;
        const length = node.endIndex - start;
        if (length <= 0) continue;
        const key = start * span + length;
        const known = winners.get(key);
        if (known && known.pattern > patternIndex) continue;
        winners.set(key, { pattern: patternIndex, start, length, token: captureToken(name, grammar) });
      }
    }
    const spans: Span[] = [];
    for (const { start, length, token } of winners.values()) if (token !== undefined) spans.push([start, length, token]);
    return spans;
  }

  private withEmbedded(text: string, host: Span[], injections: readonly Injection[], depth: number): Span[] {
    const embedded: Span[] = [];
    const replaced: Stretch[] = [];
    for (const { ranges, grammar, parts, whole, layered } of injections) {
      if (!this.setups.has(grammar)) {
        this.missing.add(grammar);
        continue;
      }
      // A language without a grammar here stays in the host's colors.
      if (!this.setups.get(grammar)) continue;
      if (parts) for (const span of this.spansIn(text, grammar, depth + 1, parts)) embedded.push(span);
      else {
        const [start, end] = whole ?? ranges[0]!;
        const source = whole ? blanked(text, ranges, whole) : text.slice(start, end);
        for (const [at, length, token] of this.spansIn(source, grammar, depth + 1)) embedded.push([at + start, length, token]);
      }
      // Inline Markdown layers on its block, so a heading keeps its color under emphasis.
      if (!layered && grammar !== "markdownInline") replaced.push(...ranges);
    }
    const removed = joined(replaced);
    const kept = removed.length === 0 ? host : host.flatMap((span) => carve(span, removed));
    return [...kept, ...embedded];
  }

  /**
   * Embedded code the injection query names. For one range the later pattern wins. Ranges marked `injection.combined` are parsed
   * as one document per language; `picky.exclude-children` and `picky.layered` serve doc comments.
   */
  private injections(tree: Tree, query: Query, text: string): Injection[] {
    const winners = new Map<string, { pattern: number; injection: Injection }>();
    const combined = new Map<GrammarName, Node[]>();
    for (const { patternIndex, captures, setProperties = {} } of query.matches(tree.rootNode)) {
      const content = captures.find((capture) => capture.name === "injection.content")?.node;
      if (!content || content.endIndex <= content.startIndex) continue;
      const named = captures.find((capture) => capture.name === "injection.language")?.node;
      const grammar = grammarForInjection(named ? text.slice(named.startIndex, named.endIndex) : (setProperties["injection.language"] ?? ""));
      if (!grammar) continue;
      if (setProperties["injection.combined"]) {
        combined.set(grammar, [...(combined.get(grammar) ?? []), content]);
        continue;
      }
      const range: Stretch = [content.startIndex, content.endIndex];
      const key = range.join();
      if ((winners.get(key)?.pattern ?? -1) > patternIndex) continue;
      const isAroundChildren = setProperties["picky.exclude-children"] !== undefined;
      const injection: Injection = { ranges: isAroundChildren ? betweenChildren(content) : [range], grammar, layered: setProperties["picky.layered"] !== undefined, ...(isAroundChildren ? { whole: range } : {}) };
      winners.set(key, { pattern: patternIndex, injection });
    }
    const single = [...winners.values()].map(({ injection }) => injection).filter(({ ranges }) => ranges.length > 0);
    return [...single, ...[...combined].map(([grammar, nodes]): Injection => {
      const ordered = nodes.sort((a, b) => a.startIndex - b.startIndex);
      return {
        grammar, layered: false, ranges: ordered.map((node): Stretch => [node.startIndex, node.endIndex]),
        parts: ordered.map(({ startIndex, endIndex, startPosition, endPosition }) => ({ startIndex, endIndex, startPosition, endPosition })),
      };
    })];
  }
}

function betweenChildren(node: Node): Stretch[] {
  const gaps: Stretch[] = [];
  let start = node.startIndex;
  for (const child of node.children) {
    if (!child) continue;
    if (child.startIndex > start) gaps.push([start, child.startIndex]);
    start = Math.max(start, child.endIndex);
  }
  if (node.endIndex > start) gaps.push([start, node.endIndex]);
  return gaps;
}

/** A stretch of the text with everything outside `kept` turned into spaces, so offsets stay. */
function blanked(text: string, kept: readonly Stretch[], [start, end]: Stretch): string {
  let result = "";
  for (const [from, to] of kept) result = result.padEnd(from - start) + text.slice(from, Math.min(to, end));
  return result.padEnd(end - start);
}

/** Sorted, with overlapping and touching ranges joined. */
function joined(ranges: readonly Stretch[]): Stretch[] {
  const result: [number, number][] = [];
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else if (end > start) result.push([start, end]);
  }
  return result;
}

/** The parts of a span outside `removed`, visiting only the ranges that reach it. */
function carve([start, length, token]: Span, removed: readonly Stretch[]): Span[] {
  let [low, high] = [0, removed.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (removed[middle]![1] <= start) low = middle + 1;
    else high = middle;
  }
  const end = start + length;
  const pieces: Span[] = [];
  let from = start;
  for (let index = low; index < removed.length && removed[index]![0] < end; index += 1) {
    const [gone, back] = removed[index]!;
    if (gone > from) pieces.push([from, gone - from, token]);
    from = Math.max(from, back);
  }
  if (from < end) pieces.push([from, end - from, token]);
  return pieces;
}
