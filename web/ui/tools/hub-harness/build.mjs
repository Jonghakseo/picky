/** Builds the Hub's harness page (page.tsx), readable, with the Mac catalog's copy inlined. */
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hubStrings } from "./strings.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const uiDir = dirname(dirname(here));

export async function buildHub(outDir) {
  mkdirSync(outDir, { recursive: true });
  const { metafile } = await build({
    absWorkingDir: uiDir,
    entryPoints: { page: join(here, "page.tsx") },
    outdir: outDir,
    bundle: true,
    format: "esm",
    target: "chrome120",
    jsx: "automatic",
    jsxImportSource: "preact",
    sourcemap: "linked",
    metafile: true,
    logLevel: "warning",
    loader: { ".woff2": "file" },
    define: { __STRINGS__: JSON.stringify(hubStrings()) },
    plugins: [{
      name: "page-answers",
      setup: (builder) => builder.onResolve({ filter: /^picky:(layout|navigation|platform)$/ }, ({ path }) => ({ path: join(uiDir, "src/standalone", `${path.slice("picky:".length)}.ts`) })),
    }],
  });
  writeFileSync(join(outDir, "index.html"), '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>Hub harness</title><link rel="icon" href="data:,"><link rel="stylesheet" href="./page.css"></head><body><div id="root"></div><script type="module" src="./page.js"></script></body></html>');
  return metafile;
}
