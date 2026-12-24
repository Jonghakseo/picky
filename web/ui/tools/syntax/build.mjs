/**
 * Writes the folder the review window's colors come from: the worker, the tree-sitter runtime, the compiled grammars of
 * web/ui/syntax/grammars, and the Mac's own queries. A page's build calls it and starts `new Worker("<folder>/worker.js", { type: "module" })`.
 */
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const uiDir = join(dirname(fileURLToPath(import.meta.url)), "../..");
const source = join(uiDir, "src/review/syntax");
export const GRAMMARS_DIR = join(uiDir, "syntax/grammars");
const QUERIES = join(uiDir, "../../Packages/PickySyntax/Sources/PickySyntax/Queries");

/** The grammar tables of grammars.ts, which Node cannot import as they are. */
async function grammarTables() {
  const { outputFiles } = await build({ entryPoints: [join(source, "grammars.ts")], bundle: true, format: "esm", write: false });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
}

export async function syntaxManifest() {
  const { GRAMMARS, highlightQueries, injectionQueries, parserName } = await grammarTables();
  const parsers = Object.fromEntries(readdirSync(GRAMMARS_DIR).filter((name) => name.endsWith(".wasm")).sort().map((name) => [name.slice(0, -".wasm".length), name]));
  const read = (names) => names.map((name) => readFileSync(join(QUERIES, `${name}.scm`), "utf8")).join("\n");
  const grammars = Object.fromEntries(GRAMMARS.filter((grammar) => parsers[parserName(grammar)]).map((grammar) => {
    const injections = injectionQueries(grammar);
    return [grammar, { highlights: read(highlightQueries(grammar)), ...(injections.length > 0 ? { injections: read(injections) } : {}) }];
  }));
  return { parsers, grammars };
}

export async function buildSyntaxWorker(outDir, { minify = false } = {}) {
  mkdirSync(outDir, { recursive: true });
  await build({ entryPoints: [join(source, "worker.ts")], outfile: join(outDir, "worker.js"), bundle: true, format: "esm", target: "chrome120", minify, external: ["fs/promises", "module"], logLevel: "warning" });
  const manifest = await syntaxManifest();
  for (const name of Object.values(manifest.parsers)) copyFileSync(join(GRAMMARS_DIR, name), join(outDir, name));
  copyFileSync(createRequire(import.meta.url).resolve("web-tree-sitter/tree-sitter.wasm"), join(outDir, "tree-sitter.wasm"));
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest));
}
