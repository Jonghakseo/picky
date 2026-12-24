/** Builds the conversation room's harness page (page.tsx), readable, with the Mac catalog's copy and the room's own inlined. */
import { build } from "esbuild";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewStrings } from "../review-harness/strings.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const uiDir = dirname(dirname(here));

function strings() {
  const tables = reviewStrings();
  for (const name of readdirSync(join(uiDir, "i18n")).filter((file) => file.endsWith(".json"))) {
    for (const [key, value] of Object.entries(JSON.parse(readFileSync(join(uiDir, "i18n", name), "utf8")))) if (!key.startsWith("$")) for (const lang of ["ko", "en"]) tables[lang][key] = value[lang];
  }
  return tables;
}

export async function buildRoom(outDir) {
  mkdirSync(outDir, { recursive: true });
  await build({
    absWorkingDir: uiDir, entryPoints: { page: join(here, "page.tsx") }, outdir: outDir, bundle: true, splitting: true, format: "esm", target: "chrome120", jsx: "automatic", jsxImportSource: "preact", sourcemap: "linked", logLevel: "warning",
    loader: { ".woff2": "file" }, define: { __STRINGS__: JSON.stringify(strings()) },
    plugins: [{ name: "page-answers", setup: (builder) => builder.onResolve({ filter: /^picky:(layout|navigation|platform)$/ }, ({ path }) => ({ path: join(uiDir, "src/standalone", `${path.slice("picky:".length)}.ts`) })) }],
  });
  writeFileSync(join(outDir, "index.html"), '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>Room harness</title><link rel="icon" href="data:,"><link rel="stylesheet" href="./page.css"></head><body><div id="root"></div><script type="module" src="./page.js"></script></body></html>');
}
