/** Builds the review window's harness page: every scene of page.tsx, readable, with the Mac catalog's copy inlined. */
import { build } from "esbuild";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewStrings } from "./strings.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const uiDir = dirname(dirname(here));
const scenarios = join(uiDir, "../../contracts/repository/scenarios");

/** The Host's recorded answers: every diff a window would ask for, by scenario. */
function recordedDiffs() {
  return readdirSync(scenarios).flatMap((name) => JSON.parse(readFileSync(join(scenarios, name), "utf8")).steps
    .filter((step) => step.query?.kind === "diff" && step.expect.files?.length > 0 && !step.digest && !step.query.limits)
    .map((step) => ({ scenario: name.replace(".json", ""), scope: step.query.scope, document: step.expect })));
}

export async function buildHarness(outDir) {
  mkdirSync(outDir, { recursive: true });
  const { metafile } = await build({
    absWorkingDir: uiDir,
    entryPoints: { page: join(here, "page.tsx") },
    outdir: outDir,
    bundle: true,
    splitting: true,
    format: "esm",
    target: "chrome120",
    jsx: "automatic",
    jsxImportSource: "preact",
    sourcemap: "linked",
    metafile: true,
    logLevel: "warning",
    loader: { ".woff2": "file" },
    define: { __STRINGS__: JSON.stringify(reviewStrings()), __RECORDED_DIFFS__: JSON.stringify(recordedDiffs()) },
    plugins: [{
      name: "page-answers",
      setup: (builder) => builder.onResolve({ filter: /^picky:(layout|navigation|platform)$/ }, ({ path }) => ({ path: join(uiDir, "src/standalone", `${path.slice("picky:".length)}.ts`) })),
    }],
  });
  writeFileSync(join(outDir, "index.html"), '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>Review harness</title><link rel="icon" href="data:,"><link rel="stylesheet" href="./page.css"></head><body><div id="root"></div><script type="module" src="./page.js"></script></body></html>');
  const syntax = join(uiDir, "src/review/syntax/build.mjs");
  if (existsSync(syntax)) await (await import(syntax)).buildSyntaxWorker(join(outDir, "syntax"));
  return metafile;
}
