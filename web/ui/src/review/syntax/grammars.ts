/**
 * Grammars, the queries that color them and the names embedded code goes by. Port of `PickySyntaxGrammar` and
 * `PickySyntaxCaptureMap` (Packages/PickySyntax/Sources/PickySyntax/PickySyntaxHighlighter.swift). The queries themselves are
 * that package's files, copied by tools/syntax/build.mjs, so both platforms color with the same ones.
 */
import type { SyntaxLanguage } from "./languages";
import { SYNTAX_TOKENS, type SyntaxToken } from "./spans";

/** Every language, and inline Markdown, which only appears inside Markdown blocks. */
export type GrammarName = SyntaxLanguage | "markdownInline";

/** The compiled parser a language uses. JavaScript is parsed with the TSX grammar, a superset. */
export function parserName(grammar: GrammarName): string {
  if (grammar === "markdownInline") return "markdown_inline";
  if (grammar === "javascript") return "tsx";
  return grammar === "csharp" ? "c_sharp" : grammar;
}

/** Highlight queries, joined in order: later patterns win. */
export function highlightQueries(grammar: GrammarName): readonly string[] {
  switch (grammar) {
    case "markdownInline": return ["markdown-inline/highlights"];
    case "javascript": return ["javascript/highlights", "javascript/highlights-jsx"];
    case "typescript": return ["javascript/highlights", "typescript/highlights"];
    case "tsx": return ["javascript/highlights", "javascript/highlights-jsx", "typescript/highlights"];
    case "json": return ["json/highlights", "picky/json-keys"];
    case "scss": return ["css/highlights", "scss/highlights"];
    case "objc": return ["c/highlights", "objc/highlights"];
    case "cpp": return ["c/highlights", "cpp/highlights"];
    case "csharp": return ["c-sharp/highlights"];
    case "lua": return ["lua/highlights", "picky/lua-fixes"];
    case "vue": return ["vue/html-tags-highlights", "vue/highlights"];
    case "toml": return ["toml/highlights", "picky/toml-keys"];
    case "kotlin": return ["kotlin/highlights", "picky/kotlin-fixes"];
    default: return [`${grammar}/highlights`];
  }
}

export function injectionQueries(grammar: GrammarName): readonly string[] {
  switch (grammar) {
    case "html": return ["html/injections"];
    case "markdown": return ["markdown/injections"];
    case "vue": return ["picky/vue-injections"];
    case "php": return ["php/injections", "picky/php-html-injections"];
    case "csharp": return ["c-sharp/injections", "picky/c-sharp-doc-injections"];
    case "cpp": return ["cpp/injections"];
    case "lua": return ["lua/injections"];
    default: return [];
  }
}

const ALIASES: Partial<Record<SyntaxLanguage, readonly string[]>> = {
  javascript: ["js", "jsx", "mjs", "cjs", "node"],
  typescript: ["ts", "mts", "cts"],
  json: ["jsonc", "json5"],
  bash: ["sh", "shell", "shellscript", "zsh", "console"],
  html: ["htm", "xhtml"],
  css: ["postcss"],
  scss: ["less"],
  yaml: ["yml"],
  python: ["py", "python3"],
  go: ["golang"],
  markdown: ["md"],
  dockerfile: ["docker", "containerfile"],
  hcl: ["terraform", "tf"],
  sql: ["postgresql", "postgres", "psql", "mysql", "sqlite", "plpgsql"],
  rust: ["rs"],
  objc: ["objective-c", "objectivec", "obj-c", "h"],
  kotlin: ["kt", "kts"],
  ruby: ["rb"],
  cpp: ["c++", "cc", "cxx", "hpp", "hh", "hxx"],
  csharp: ["c#", "cs"],
  xml: ["plist", "svg", "xsd", "xsl", "xslt", "xaml"],
};
const LANGUAGES: readonly SyntaxLanguage[] = [
  "swift", "javascript", "typescript", "tsx", "json", "bash", "html", "css", "scss", "yaml", "python", "go", "markdown", "toml", "dockerfile",
  "hcl", "sql", "rust", "java", "c", "objc", "vue", "kotlin", "ruby", "cpp", "csharp", "php", "lua", "xml",
];
export const GRAMMARS: readonly GrammarName[] = [...LANGUAGES, "markdownInline"];
const byName = new Map<string, GrammarName>([...LANGUAGES.flatMap((language) => [language, ...(ALIASES[language] ?? [])].map((name): [string, GrammarName] => [name, language])), ["markdown_inline", "markdownInline"]]);

/** The grammar a language name in an injection query or a Markdown fence (`ts`) means. */
export function grammarForInjection(name: string): GrammarName | undefined {
  return byName.get(name.trim().toLowerCase());
}

/** Formats whose keys are the main structure: their property captures take the key color, as JSON keys do. */
const COLORS_KEYS: ReadonlySet<GrammarName> = new Set(["yaml", "toml", "hcl", "css", "scss", "xml"]);
const NO_HIGHLIGHT = new Set(["", "spell", "nospell", "none", "conceal"]);

/** Captures that only help predicates or editors never override a color. */
export function isHighlight(capture: string): boolean {
  return !capture.startsWith("_") && !NO_HIGHLIGHT.has(capture.split(".", 1)[0]!);
}

/** The color a capture asks for. Undefined clears it: operators, punctuation, plain variables. */
export function captureToken(capture: string, grammar: GrammarName): number | undefined {
  const token = COLORS_KEYS.has(grammar) && ["property", "variable.member", "field"].includes(capture) ? "constant" : tokenOf(capture);
  return token === undefined ? undefined : SYNTAX_TOKENS.indexOf(token);
}

function tokenOf(name: string): SyntaxToken | undefined {
  switch (name.split(".", 1)[0]) {
    case "keyword": case "conditional": case "repeat": case "include": case "exception": case "storageclass": case "preproc": return "keyword";
    case "comment": return "comment";
    case "string": return name === "string.escape" || name === "string.special.key" ? "constant" : "string";
    case "character": return name === "character.special" ? "constant" : "string";
    case "escape": case "number": case "boolean": case "constant": case "float": case "attribute": return "constant";
    case "type": case "constructor": return "type";
    case "function": case "method": return "function";
    case "tag": return name === "tag.attribute" ? "constant" : name === "tag" ? "tag" : undefined;
    case "variable": return name === "variable.builtin" ? "constant" : undefined;
    case "text": return ({ "text.title": "keyword", "text.literal": "string", "text.uri": "constant", "text.reference": "function" } as const)[name];
    default: return undefined;
  }
}

/**
 * The opening tag a PHP fragment needs to parse as PHP: a hunk from the middle of a file has none. Undefined when the text
 * opens a block before closing one, and for a fragment that starts with an HTML tag.
 */
export function missingOpeningTag(text: string, grammar: GrammarName): string | undefined {
  if (grammar !== "php") return undefined;
  const [open, close] = [text.indexOf("<?"), text.indexOf("?>")];
  if (open >= 0) return close >= 0 && close < open ? "<?php\n" : undefined;
  if (close >= 0) return "<?php\n";
  const first = text.trimStart()[0];
  return first === undefined || first === "<" ? undefined : "<?php\n";
}
