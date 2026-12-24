/** The web's highlighter in Node, on the grammars and queries that ship. For tests and tools. */
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { GRAMMARS_DIR, syntaxManifest } from "./build.mjs";

export async function nodeHighlighter() {
  const require = createRequire(import.meta.url);
  const runtime = require("web-tree-sitter");
  await runtime.Parser.init();
  const { outputFiles } = await build({
    stdin: { contents: 'export * from "./highlighter"; export { parserName } from "./grammars";', resolveDir: join(GRAMMARS_DIR, "../../src/review/syntax") },
    bundle: true, format: "cjs", platform: "node", write: false, external: ["web-tree-sitter"],
  });
  const module = { exports: {} };
  new Function("module", "exports", "require", outputFiles[0].text)(module, module.exports, (name) => (name === "web-tree-sitter" ? runtime : require(name)));
  const manifest = await syntaxManifest();
  return new module.exports.SyntaxHighlighter(async (grammar) => {
    const file = manifest.parsers[module.exports.parserName(grammar)];
    return file && { language: await runtime.Language.load(readFileSync(join(GRAMMARS_DIR, file))), ...manifest.grammars[grammar] };
  });
}
