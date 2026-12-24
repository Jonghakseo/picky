#!/usr/bin/env node
// Builds the remote PWA into agentd/dist/web (served by the gateway).
//
//   node web/phone/build.mjs            production build (minified, hashed assets)
//   node web/phone/build.mjs --dev      readable build with inline source maps
//   node web/phone/build.mjs --watch    dev build, rebuilt on change
//   node web/phone/build.mjs --demo     production build that keeps the ?demo=1 fixtures
//                                 (screenshot tooling only; --dev and --watch keep them too)
//   node web/phone/build.mjs --out DIR  write somewhere else
//
// Steps: generate the string catalog from Picky/Resources/Localizable.xcstrings
// plus web/phone/i18n/*.json and web/ui/i18n/*.json, bundle src/main.tsx (JS + CSS, hashed),
// bundle src/sw.ts to /sw.js with the precache list, copy web/phone/public, and fill
// web/phone/index.html with the hashed asset names. A production build then writes
// `.br` and `.gz` beside every text file (the gateway sends the one the browser
// accepts, src/gateway/http/static-files.ts) and fails when the first load grows
// past FIRST_LOAD_GZIP_BUDGET_BYTES.
//
// PICKY_WEB_ROOM=placeholder builds the shell against the stand-in room view
// even when web/ui/src/room/RoomView.tsx exists (used to keep the shell buildable
// while the conversation UI is mid-change).
import { build, context } from "esbuild";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";

const webDir = dirname(fileURLToPath(import.meta.url));
const repoDir = dirname(dirname(webDir));
const agentdDir = join(repoDir, "agentd");
/** The shared package the app is built from beside its own sources (web/ui). */
const uiDir = join(dirname(webDir), "ui");
const sourceRoots = [join(webDir, "src"), join(uiDir, "src")];
/** The desktop's folders of web/ui. The app never imports them, so its copy and its build id stay without them. One name per line, so branches that add one merge cleanly. */
const desktopOnly = new Set(
  [
    "review",
    "hub",
    "overlay",
    "quick-input",
    "hud-panels",
  ].map((name) => join(uiDir, "src", name)),
);
const isWebSource = (path) => sourceRoots.some((root) => path.startsWith(root + sep));
const args = process.argv.slice(2);
const watch = args.includes("--watch");
const dev = watch || args.includes("--dev");
// The ?demo=1 fixtures ship only in builds made for development or screenshots.
// A production bundle defines this false, so the demo entry point and its
// fixtures are dead-code eliminated and `?demo=1` is ignored.
const demo = dev || args.includes("--demo");
const outIndex = args.indexOf("--out");
const outDir = outIndex >= 0 ? args[outIndex + 1] : join(agentdDir, "dist", "web");
const generatedDir = join(webDir, ".generated");

/** Every source file the app bundles, for key scanning and the build id. */
function sourceFiles() {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (desktopOnly.has(path)) continue;
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|tsx|css)$/.test(entry.name)) files.push(path);
    }
  };
  sourceRoots.forEach(walk);
  return files.sort();
}

/**
 * Catalog keys the bundle actually uses. Any dotted string literal in the source
 * is a candidate; only the ones the Mac catalog defines are kept, so the phone
 * ships the HUD's own wording and nothing else (595 `hud.*` keys would be 40 KB).
 */
const KEY_LITERAL = /["'`]([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_]+)+)["'`]/g;

function referencedKeys(files) {
  const keys = new Set();
  for (const file of files) {
    if (file.endsWith(".css")) continue;
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(KEY_LITERAL)) keys.add(match[1]);
  }
  return keys;
}

/**
 * Splits the string table in two (`strings` is every key, as `generateStrings` returns it): the copy the first load's
 * own modules name, inlined as `__STRINGS__`, and the rest, which joins the tables when the first chunk loaded on first
 * use runs (`lazyStringsPlugin`). Settings, the room's sheets, and the share screen name most of the second
 * part, so a first open does not download their wording. A key some first-load module names stays inline, so nothing a
 * first open draws waits for a chunk.
 */
function splitStrings(strings, firstLoadFiles) {
  const firstLoadKeys = referencedKeys(firstLoadFiles);
  const inline = { ko: {}, en: {} };
  const later = {};
  for (const key of Object.keys(strings.en)) {
    if (firstLoadKeys.has(key)) {
      inline.ko[key] = strings.ko[key];
      inline.en[key] = strings.en[key];
    } else {
      later[key] = { ko: strings.ko[key], en: strings.en[key] };
    }
  }
  return { inline, later };
}

const LAZY_STRINGS_MODULE = "picky:lazy-strings";

/**
 * Every web/phone/src and web/ui/src module outside the first load (`lazyFiles`, absolute paths) imports the copy `splitStrings` left out of
 * it, before its own code runs: esbuild then puts that copy in a chunk of its own, loaded with whichever chunk comes
 * first, and precached by the service worker with the rest. The import is added on the module's first line, so source
 * maps keep their lines.
 */
function lazyStringsPlugin(lazyFiles, later) {
  return {
    name: "picky-lazy-strings",
    setup(builder) {
      builder.onResolve({ filter: /^picky:lazy-strings$/ }, () => ({ path: LAZY_STRINGS_MODULE, namespace: "picky-lazy-strings" }));
      builder.onLoad({ filter: /.*/, namespace: "picky-lazy-strings" }, () => ({
        contents: `import { addStrings } from ${JSON.stringify(join(uiDir, "src/i18n.ts"))};\naddStrings(${JSON.stringify(later)});\n`,
        loader: "js",
        resolveDir: webDir,
      }));
      builder.onLoad({ filter: /\.(ts|tsx)$/ }, ({ path }) => {
        if (!lazyFiles.has(path)) return undefined;
        return { contents: `import "${LAZY_STRINGS_MODULE}";${readFileSync(path, "utf8")}`, loader: path.endsWith(".tsx") ? "tsx" : "ts" };
      });
    },
  };
}

/** Copy outside the Mac catalog: the phone's own (web/phone/i18n) and the shared room's (web/ui/i18n). */
const copyDirs = [join(webDir, "i18n"), join(uiDir, "i18n")];

/** The JSON files of `subfolder` in both copy folders, each with the path its messages name. */
function copyFiles(subfolder = "") {
  return copyDirs.flatMap((root) => {
    const dir = join(root, subfolder);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((file) => file.endsWith(".json")).sort().map((name) => ({ path: join(dir, name), label: relative(repoDir, join(dir, name)) }));
  });
}

/**
 * Every JSON file directly in the copy folders, merged. Each owner keeps its own file (remote-strings.json for the
 * phone's shell, room-strings.json for the conversation) so parallel edits never collide. A key defined twice fails
 * the build instead of silently picking one.
 */
function extraStrings() {
  const merged = {};
  for (const { path, label } of copyFiles()) {
    const table = JSON.parse(readFileSync(path, "utf8"));
    for (const [key, value] of Object.entries(table)) {
      if (key.startsWith("$")) continue;
      if (key in merged) throw new Error(`web: ${key} in ${label} is also defined in another web/{phone,ui}/i18n/*.json file`);
      if (typeof value?.ko !== "string" || typeof value?.en !== "string") throw new Error(`web: ${key} in ${label} needs both ko and en`);
      merged[key] = value;
    }
  }
  return merged;
}

/**
 * Copy that travels with a chunk loaded on first use instead of the first load: `i18n/lazy/*.json` in either package, imported by the
 * chunk itself, which adds it to the tables when it runs (`addStrings` in web/ui/src/i18n.ts). Its keys use their own
 * prefix, so they are never taken for catalog or `remote.*` keys and never inlined here; this only checks the files.
 */
const LAZY_KEY_PREFIXES = ["capture", "originalPhoto", "pair", "pairApproval", "pushHelp", "pushKinds", "remoteLock", "shareConfirm"];
const isLazyKey = (key) => LAZY_KEY_PREFIXES.some((prefix) => key.startsWith(`${prefix}.`));

function lazyStrings() {
  const merged = {};
  for (const { path, label } of copyFiles("lazy")) {
    const table = JSON.parse(readFileSync(path, "utf8"));
    for (const [key, value] of Object.entries(table)) {
      if (key.startsWith("$")) continue;
      if (!isLazyKey(key)) throw new Error(`web: ${key} in ${label} must start with one of ${LAZY_KEY_PREFIXES.join(", ")}.`);
      if (key in merged) throw new Error(`web: ${key} in ${label} is also defined in another web/{phone,ui}/i18n/lazy/*.json file`);
      if (typeof value?.ko !== "string" || typeof value?.en !== "string") throw new Error(`web: ${key} in ${label} needs both ko and en`);
      merged[key] = value;
    }
  }
  return merged;
}

function generateStrings(files) {
  const catalog = JSON.parse(readFileSync(join(repoDir, "Picky/Resources/Localizable.xcstrings"), "utf8")).strings;
  const wanted = referencedKeys(files);
  const strings = { ko: {}, en: {} };
  for (const key of wanted) {
    // A plural catalog key is read as `<key>.one` / `<key>.other`; the plain key gets the `other` form.
    const plural = catalog[key] ? null : key.match(/^(.*)\.(one|other)$/);
    const entry = catalog[key] ?? (plural ? catalog[plural[1]] : undefined);
    if (!entry) continue;
    for (const lang of ["ko", "en"]) {
      const localization = entry.localizations?.[lang];
      const forms = localization?.variations?.plural;
      const value = localization?.stringUnit?.value
        ?? (forms ? (forms[plural?.[2] ?? "other"] ?? forms.other)?.stringUnit?.value : undefined);
      if (typeof value !== "string") throw new Error(`web: catalog key ${key} has no ${lang} string the phone can show`);
      strings[lang][key] = value;
    }
  }
  const remote = extraStrings();
  const unusedRemote = [];
  for (const [key, value] of Object.entries(remote)) {
    if (key.startsWith("$")) continue;
    if (!wanted.has(key)) unusedRemote.push(key);
    strings.ko[key] = value.ko;
    strings.en[key] = value.en;
  }
  const missing = [...wanted].filter((key) => key.startsWith("remote.") && !(key in remote));
  if (missing.length > 0) throw new Error(`web: these remote.* keys are used but not in web/{phone,ui}/i18n/*.json: ${missing.join(", ")}`);
  const lazy = lazyStrings();
  const missingLazy = [...wanted].filter((key) => isLazyKey(key) && !(key in lazy));
  if (missingLazy.length > 0) throw new Error(`web: these lazy keys are used but not in web/{phone,ui}/i18n/lazy/*.json: ${missingLazy.join(", ")}`);
  if (unusedRemote.length > 0) console.warn(`web: unused remote.* keys: ${unusedRemote.join(", ")}`);
  // By key, not by where a key was found first: the bundle stays the same when a source or string file moves.
  for (const lang of ["ko", "en"]) strings[lang] = Object.fromEntries(Object.entries(strings[lang]).sort(([a], [b]) => (a < b ? -1 : 1)));
  mkdirSync(generatedDir, { recursive: true });
  const path = join(generatedDir, "strings.json");
  const next = JSON.stringify(strings);
  // Rewriting an unchanged file would retrigger the watcher forever.
  if (!existsSync(path) || readFileSync(path, "utf8") !== next) writeFileSync(path, next);
  return strings;
}

/**
 * `picky:room` and `picky:markdown` are the seams with the conversation UI
 * (web/ui/src/room/). Each resolves to the real file when it exists and to a stand-in in src/screens/ when it does not.
 */
function seamPlugin() {
  const placeholderOnly = process.env.PICKY_WEB_ROOM === "placeholder";
  const pick = (real, fallback) => {
    const path = join(uiDir, real);
    return !placeholderOnly && existsSync(path) ? path : join(webDir, fallback);
  };
  return {
    name: "picky-room-seam",
    setup(builder) {
      // What web/ui asks the page it runs in (web/ui/src/standalone/).
      builder.onResolve({ filter: /^picky:(layout|navigation|platform)$/ }, ({ path }) => ({ path: join(webDir, "src/app", `${path.slice("picky:".length)}.ts`) }));
      builder.onResolve({ filter: /^picky:room$/ }, () => ({ path: pick("src/room/RoomView.tsx", "src/screens/RoomUnavailable.tsx") }));
      builder.onResolve({ filter: /^picky:markdown$/ }, () => ({ path: pick("src/room/markdown/Markdown.tsx", "src/screens/MarkdownFallback.tsx") }));
    },
  };
}

/**
 * Names the build: settings shows it so a bug report can name the build, and
 * the gateway reads it from `<meta name="picky-build">` to tell a phone running
 * an older bundle to reload (src/gateway/web-bundle.ts). Hashed from the files
 * the browser loads, so a change anywhere in the bundle (strings, shared agentd
 * code, styles) gives a new id.
 */
function buildId(outputs) {
  const hash = createHash("sha256");
  for (const file of outputs.filter((name) => !name.endsWith(".map")).sort()) {
    hash.update(file).update(readFileSync(join(outDir, file)));
  }
  return hash.digest("hex").slice(0, 8);
}

const shared = {
  absWorkingDir: agentdDir,
  bundle: true,
  format: "esm",
  target: ["safari16.4", "chrome120"],
  platform: "browser",
  jsx: "automatic",
  jsxImportSource: "preact",
  minify: !dev,
  sourcemap: dev ? "inline" : false,
  legalComments: "none",
  define: { "process.env.NODE_ENV": JSON.stringify(dev ? "development" : "production"), __PICKY_DEMO__: JSON.stringify(demo) },
  logLevel: "warning",
};

/** Filled by buildAll before the app bundle runs. */
let appDefine = {};

function hashOf(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 10);
}

/** esbuild options both app passes share: the same graph, so the first pass tells which modules the second loads first. */
function appOptions(plugins) {
  return {
    ...shared,
    define: { ...shared.define, ...appDefine },
    plugins: [seamPlugin(), ...plugins],
    entryPoints: { app: join(webDir, "src/main.tsx") },
    outdir: join(outDir, "assets"),
    // Code splitting keeps `import()`ed code (the QR decoder) out of the first
    // load; index.html still has one entry and the service worker precaches
    // every chunk the metafile reports.
    splitting: true,
    entryNames: dev ? "[name]" : "[name]-[hash]",
    // Chunks always carry a hash: esbuild names anonymous ones "chunk", which
    // would collide in a dev build.
    chunkNames: "[name]-[hash]",
    assetNames: dev ? "[name]" : "[name]-[hash]",
    loader: { ".png": "file", ".svg": "file", ".woff2": "file" },
    metafile: true,
  };
}

/**
 * Which bundled modules the first load carries and which only chunks loaded on first use do (absolute paths), from an
 * unminified pass that writes nothing. Its string table is empty: the graph does not depend on it.
 */
async function moduleLoads() {
  const options = appOptions([]);
  const result = await build({ ...options, define: { ...options.define, __STRINGS__: "{}" }, minify: false, write: false });
  const closure = new Set(staticImportClosure(result.metafile, (file) => file, Object.keys(result.metafile.outputs).find((file) => /\/app(-[A-Z0-9]+)?\.js$/i.test(file))));
  const first = new Set();
  const all = new Set();
  if (closure.size === 0) throw new Error("web: the first pass found no app entry chunk");
  for (const [file, output] of Object.entries(result.metafile.outputs)) {
    for (const input of Object.keys(output.inputs)) {
      const path = join(agentdDir, input);
      all.add(path);
      if (closure.has(file)) first.add(path);
    }
  }
  return { first, later: new Set([...all].filter((path) => !first.has(path))) };
}

async function buildApp(strings) {
  const files = await moduleLoads();
  const { inline, later } = splitStrings(strings, [...files.first].filter(isWebSource));
  const lazyFiles = new Set([...files.later].filter((path) => isWebSource(path) && /\.(ts|tsx)$/.test(path)));
  if (lazyFiles.size === 0 && Object.keys(later).length > 0) throw new Error("web: copy left out of the first load has no chunk loaded on first use to carry it");
  appDefine = { __STRINGS__: JSON.stringify(inline) };
  rmSync(join(outDir, "assets"), { recursive: true, force: true });
  mkdirSync(join(outDir, "assets"), { recursive: true });
  const result = await build(appOptions([lazyStringsPlugin(lazyFiles, later)]));
  const toWebPath = (file) => relative(outDir, join(agentdDir, file)).split("\\").join("/");
  const outputs = Object.keys(result.metafile.outputs).map(toWebPath);
  const js = outputs.find((file) => /^assets\/app(-[A-Z0-9]+)?\.js$/i.test(file));
  const css = outputs.find((file) => /^assets\/app(-[A-Z0-9]+)?\.css$/i.test(file));
  const firstLoad = staticImportClosure(result.metafile, toWebPath, js);
  // The left-out copy must never reach the first load: it would ship twice there.
  const byWebPath = new Map(Object.entries(result.metafile.outputs).map(([file, output]) => [toWebPath(file), output]));
  if (firstLoad.some((file) => Object.keys(byWebPath.get(file)?.inputs ?? {}).some((input) => input.includes(LAZY_STRINGS_MODULE)))) {
    throw new Error("web: the copy for chunks loaded on first use ended up in the first load (lazyStringsPlugin)");
  }
  return { js, css, outputs, firstLoad };
}

/** The entry chunk and every chunk it imports statically: what a first open downloads before the app runs. */
function staticImportClosure(metafile, toWebPath, entry) {
  const byWebPath = new Map(Object.entries(metafile.outputs).map(([file, output]) => [toWebPath(file), output]));
  const seen = new Set();
  const visit = (file) => {
    if (!file || seen.has(file)) return;
    seen.add(file);
    for (const imported of byWebPath.get(file)?.imports ?? []) {
      if (imported.kind === "import-statement" && !imported.external) visit(toWebPath(imported.path));
    }
  };
  visit(entry);
  return [...seen];
}

function writeIndex(assets, id) {
  const template = readFileSync(join(webDir, "index.html"), "utf8");
  const html = template
    .replace("%BUILD_ID%", id)
    .replace("%APP_CSS%", assets.css ? `<link rel="stylesheet" href="/${assets.css}">` : "")
    .replace("%APP_JS%", `<script type="module" src="/${assets.js}"></script>`);
  writeFileSync(join(outDir, "index.html"), html);
}

function publicFiles() {
  const root = join(webDir, "public");
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.push(relative(root, path).split("\\").join("/"));
    }
  };
  if (existsSync(root)) walk(root);
  return files;
}

async function buildServiceWorker(assets) {
  const precache = ["/", ...assets.outputs.filter((file) => !file.endsWith(".map")).map((file) => `/${file}`), ...publicFiles().map((file) => `/${file}`)];
  const version = createHash("sha256").update(precache.join("\n") + hashOf(join(outDir, "index.html"))).digest("hex").slice(0, 12);
  await build({
    ...shared,
    format: "iife",
    entryPoints: [join(webDir, "src/sw.ts")],
    outfile: join(outDir, "sw.js"),
    define: { ...shared.define, __PRECACHE__: JSON.stringify(precache), __SW_VERSION__: JSON.stringify(version) },
  });
}

/** Text files worth compressing; images and fonts are compressed already. */
const COMPRESSIBLE = /\.(html|js|mjs|css|json|webmanifest|svg|txt|map)$/;
/** Below this a compressed copy saves less than its headers cost. */
const COMPRESS_MIN_BYTES = 512;

function walkFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.push(path);
    }
  };
  if (existsSync(root)) walk(root);
  return files;
}

/**
 * Writes `<file>.br` and `<file>.gz` next to each text file, after removing every one a previous build left: a copy
 * that outlived its file, or a dev build's file served with a production build's copy, would send old code.
 * Dev builds only remove them, so the gateway sends the plain file.
 */
function writeCompressedCopies(compress) {
  for (const file of walkFiles(outDir)) {
    if (file.endsWith(".br") || file.endsWith(".gz")) rmSync(file, { force: true });
  }
  if (!compress) return;
  for (const file of walkFiles(outDir)) {
    if (!COMPRESSIBLE.test(file)) continue;
    const body = readFileSync(file);
    if (body.byteLength < COMPRESS_MIN_BYTES) continue;
    const br = brotliCompressSync(body, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: body.byteLength },
    });
    const gz = gzipSync(body, { level: 9 });
    if (br.byteLength < body.byteLength) writeFileSync(`${file}.br`, br);
    if (gz.byteLength < body.byteLength) writeFileSync(`${file}.gz`, gz);
  }
}

/**
 * What a phone downloads on a first open, gzip-compressed (`gzipSync` level 9, which is what the gateway's `.gz` copy
 * holds; Brotli is smaller still): `index.html`, the entry chunk with the chunks it imports statically and its
 * stylesheet, the service worker, and the manifest. Code behind `import()` (QR scanner, markdown renderer, Mermaid
 * layout) is not counted.
 *
 * Budget: the first load was 161,377 bytes on 2026-12-13 (main after #66, plus connection diagnostics and photo
 * shrinking); 168,000 leaves about 4% for ordinary growth. Raise it only in a commit that says what grew and why it
 * has to be in the first load.
 *
 * 2026-12-14: 169,000. Replying to a message (the bubble action, the composer chip, the quote above a sent bubble and
 * their strings) added about 0.8 KB; it is part of every room's first screen, so it cannot wait for an import().
 *
 * 2026-12-19: 175,000. marked 18.0.11 -> 18.4.2 (ReDoS and quadratic-time fixes) grew marked itself by about 5.7 KB
 * gzip, taking the first load from 168,237 to 173,954 bytes. Every bubble renders through its lexer, so it is part of
 * the first screen; the new budget keeps the roughly 1 KB of headroom there was before.
 *
 * 2026-12-20: 158,000. The markdown renderer and marked moved to a chunk loaded on first use (web/ui/src/room/markdown/Markdown.tsx),
 * taking the first load from 173,074 to 153,155 bytes; the new budget leaves about 3% for ordinary growth.
 */
const FIRST_LOAD_GZIP_BUDGET_BYTES = 158_000;

/** Thrown for a first load over budget: printed without a stack, since the message says everything. */
class BudgetError extends Error {}

function checkFirstLoadBudget(assets) {
  const files = ["index.html", ...assets.firstLoad, assets.css, "sw.js", "manifest.webmanifest"].filter(Boolean);
  const sizes = files.map((file) => ({ file, gzip: gzipSync(readFileSync(join(outDir, file)), { level: 9 }).byteLength }));
  const total = sizes.reduce((sum, entry) => sum + entry.gzip, 0);
  const breakdown = sizes.map((entry) => `  ${entry.file.padEnd(36)} ${(entry.gzip / 1024).toFixed(1)} KB`).join("\n");
  if (total > FIRST_LOAD_GZIP_BUDGET_BYTES) {
    throw new BudgetError([
      `web: the first load is ${total} bytes gzip, over its budget of ${FIRST_LOAD_GZIP_BUDGET_BYTES} (FIRST_LOAD_GZIP_BUDGET_BYTES in web/phone/build.mjs).`,
      breakdown,
      "Look for what joined the first load: a runtime import from agentd/src/protocol.ts or remote/protocol.ts (zod and every",
      "schema; use `import type`), a library imported at the top of a screen that only one screen needs (load it with import()),",
      "or a large string table. `node web/phone/build.mjs --dev` and esbuild's metafile show which module grew.",
      "Raise the budget only with a reason in the comment above it.",
    ].join("\n"));
  }
  return `first load ${(total / 1024).toFixed(1)} KB gzip of ${(FIRST_LOAD_GZIP_BUDGET_BYTES / 1024).toFixed(1)} KB, ${FIRST_LOAD_GZIP_BUDGET_BYTES - total} bytes left`;
}

async function buildAll() {
  const started = Date.now();
  const files = sourceFiles();
  const strings = generateStrings(files);
  mkdirSync(outDir, { recursive: true });
  if (existsSync(join(webDir, "public"))) cpSync(join(webDir, "public"), outDir, { recursive: true });
  const assets = await buildApp(strings);
  writeIndex(assets, buildId(assets.outputs));
  await buildServiceWorker(assets);
  const sizes = [assets.js, assets.css]
    .filter(Boolean)
    .map((file) => `${file.split("/").pop()} ${(statSync(join(outDir, file)).size / 1024).toFixed(1)} KB`);
  // The budget is for what ships: dev and demo builds carry readable code and fixtures.
  if (!dev && !demo) sizes.push(checkFirstLoadBudget(assets));
  writeCompressedCopies(!dev);
  console.log(`web: built ${relative(process.cwd(), outDir) || outDir} in ${Date.now() - started} ms (${sizes.join(", ")})`);
}

if (watch) {
  await buildAll();
  // Rebuild everything on any source change; the app is small enough that this stays fast.
  const watcher = await context({ ...shared, entryPoints: [join(webDir, "src/main.tsx")], outdir: join(generatedDir, "watch"), plugins: [seamPlugin(), { name: "rebuild", setup(b) { b.onEnd(() => { buildAll().catch((error) => console.error(error)); }); } }] });
  await watcher.watch();
  console.log("web: watching for changes");
} else {
  await buildAll().catch((error) => {
    if (!(error instanceof BudgetError)) throw error;
    console.error(error.message);
    process.exit(1);
  });
}
