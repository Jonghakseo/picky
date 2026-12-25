#!/usr/bin/env node
// Builds the desktop pages (index.html is the HUD, hub.html the Hub, and one for each kind of window of a Pickle) into web/desktop/dist, one folder that client-core serves (`--page-root`) and a shell loads from its
// app folder. It stays out of agentd/dist, which ships with the macOS app.
//
//   node web/desktop/build.mjs            minified, hashed assets
//   node web/desktop/build.mjs --dev      readable, inline source maps, and the pages without client-core (`?recording=`)
//   node web/desktop/build.mjs --out DIR  write somewhere else
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { hubKeys } from "../ui/tools/hub-harness/strings.mjs";
import { buildSyntaxWorker } from "../ui/tools/syntax/build.mjs";
import { copyGuides, copySamplePages } from "./tools/copy-guides.mjs";

const desktopDir = dirname(fileURLToPath(import.meta.url));
const uiDir = join(dirname(desktopDir), "ui");
const repoDir = dirname(dirname(desktopDir));
const KEY_LITERAL = /["'`]([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_]+)+)["'`]/g;

/** Entry, document, source. A window of a Pickle is `web/client-core/src/page/protocol-documents.ts`. */
const PAGES = [
  ["hud", "index.html", "src/main.tsx"],
  ["hub", "hub.html", "src/hub/main.tsx"],
  ["review", "review.html", "src/review/main.tsx"],
  ["report", "report.html", "src/report/main.tsx"],
  ["tool-history", "tool-history.html", "src/tool-history/main.tsx"],
];

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
}

/** The Mac catalog's copy for every key the sources name, then the shared room's and the Hub's (web/ui/i18n), then what the desktop says otherwise. */
export function desktopStrings() {
  const wanted = new Set();
  for (const file of [desktopDir, uiDir].flatMap((dir) => walk(join(dir, "src")))) {
    if (/\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file)) for (const [, key] of readFileSync(file, "utf8").matchAll(KEY_LITERAL)) wanted.add(key);
  }
  const catalog = JSON.parse(readFileSync(join(repoDir, "Picky/Resources/Localizable.xcstrings"), "utf8")).strings;
  const strings = { ko: {}, en: {} };
  for (const key of [...wanted].sort()) {
    const plural = catalog[key] ? null : key.match(/^(.*)\.(one|other)$/);
    const entry = catalog[key] ?? (plural ? catalog[plural[1]] : undefined);
    for (const lang of entry ? ["ko", "en"] : []) {
      const { stringUnit, variations } = entry.localizations?.[lang] ?? {};
      const value = stringUnit?.value ?? (variations?.plural?.[plural?.[2] ?? "other"] ?? variations?.plural?.other)?.stringUnit?.value;
      if (typeof value !== "string") throw new Error(`desktop: catalog key ${key} has no ${lang} string`);
      strings[lang][key] = value;
    }
  }
  for (const dir of [join(uiDir, "i18n"), join(uiDir, "i18n/hub"), join(desktopDir, "i18n")]) {
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort()) {
      for (const [key, value] of Object.entries(JSON.parse(readFileSync(join(dir, name), "utf8")))) {
        if (key.startsWith("$")) continue;
        strings.ko[key] = value.ko;
        strings.en[key] = value.en;
      }
    }
  }
  const missing = [...wanted].filter((key) => key.startsWith("desktop.") && !(key in strings.en));
  if (missing.length > 0) throw new Error(`desktop: not in web/desktop/i18n: ${missing.join(", ")}`);
  const hubMissing = hubKeys().filter(({ key }) => !(key in strings.en));
  if (hubMissing.length > 0) throw new Error(`desktop: no words for ${hubMissing.map(({ key }) => key).join(", ")}`);
  return strings;
}

const plugin = {
  name: "picky-desktop",
  setup(builder) {
    // web/ui's questions to its page (web/ui/src/standalone/): a desktop page has the answers of a page without a shell.
    builder.onResolve({ filter: /^picky:(layout|navigation|platform)$/ }, ({ path }) => ({ path: join(uiDir, "src/standalone", `${path.slice("picky:".length)}.ts`) }));
    // The pointer feed drives hover (src/page/hover.ts); the shared room styles say `:hover`.
    builder.onLoad({ filter: /\.css$/ }, ({ path }) => ({ contents: readFileSync(path, "utf8").replaceAll(":hover", "[data-hover]"), loader: "css" }));
  },
};

export async function buildDesktop({ outDir = join(desktopDir, "dist"), dev = false } = {}) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const { metafile } = await build({
    absWorkingDir: desktopDir,
    entryPoints: Object.fromEntries(PAGES.map(([entry, , source]) => [entry, join(desktopDir, source)])),
    outdir: join(outDir, "assets"),
    bundle: true,
    splitting: true,
    format: "esm",
    target: "chrome120",
    jsx: "automatic",
    jsxImportSource: "preact",
    minify: !dev,
    sourcemap: dev ? "inline" : false,
    legalComments: "none",
    entryNames: "[name]-[hash]",
    chunkNames: "[name]-[hash]",
    metafile: true,
    logLevel: "warning",
    define: { __STRINGS__: JSON.stringify(desktopStrings()), __PICKY_RECORDINGS__: JSON.stringify(dev) },
    loader: { ".woff2": "file" },
    assetNames: "[name]-[hash]",
    plugins: [plugin],
  });
  const outputs = Object.keys(metafile.outputs).map((file) => relative(outDir, join(desktopDir, file)).split("\\").join("/"));
  // Shared styles are rewritten above; anything that slipped through would never light up under the shell.
  for (const file of outputs) if (file.endsWith(".css") && readFileSync(join(outDir, file), "utf8").search(/(?<!hover):hover/) >= 0) throw new Error(`desktop: ${file} still says :hover`);
  for (const [entry, document] of PAGES) {
    const pick = (extension) => outputs.find((file) => new RegExp(`^assets/${entry}-[A-Z0-9]+\\.${extension}$`, "i").test(file));
    writeFileSync(join(outDir, document), readFileSync(join(desktopDir, document), "utf8").replace("%JS%", pick("js")).replace("%CSS%", pick("css")));
  }
  copyGuides(outDir);
  // What colors code in the review window, beside its page.
  await buildSyntaxWorker(join(outDir, "syntax"), { minify: !dev });
  copySamplePages(outDir);
  const id = createHash("sha256").update(outputs.sort().join("\n")).digest("hex").slice(0, 8);
  return { outDir, id, files: outputs };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--out");
  const { outDir, id } = await buildDesktop({ dev: process.argv.includes("--dev"), ...(at > 0 ? { outDir: process.argv[at + 1] } : {}) });
  console.log(`desktop: built ${relative(process.cwd(), outDir) || outDir} (${id})`);
}
