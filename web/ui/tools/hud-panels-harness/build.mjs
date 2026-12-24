/** Builds and serves the HUD panels' harness page: every scene of page.tsx, readable, with the Mac catalog's copy inlined. */
import { build } from "esbuild";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewStrings } from "../review-harness/strings.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const uiDir = dirname(dirname(here));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };

/** The catalog's words for the keys web/ui names, and the shared room's own. A key of the panels without words fails the build. */
function strings() {
  const tables = reviewStrings();
  for (const name of readdirSync(join(uiDir, "i18n")).filter((file) => file.endsWith(".json"))) {
    for (const [key, value] of Object.entries(JSON.parse(readFileSync(join(uiDir, "i18n", name), "utf8")))) if (!key.startsWith("$")) for (const lang of ["ko", "en"]) tables[lang][key] = value[lang];
  }
  const symbols = readFileSync(join(uiDir, "src/icon/symbols.generated.ts"), "utf8");
  const sources = readdirSync(join(uiDir, "src/hud-panels"), { recursive: true }).filter((file) => /(?<!\.test)\.tsx?$/.test(file));
  for (const file of sources) {
    for (const [, key] of readFileSync(join(uiDir, "src/hud-panels", file), "utf8").matchAll(/["'`]((?:hud|meeting|alarm|vault|daemonHealth|common|dock|hub)(?:\.[A-Za-z0-9_]+)+)["'`]/g)) if (!(key in tables.en) && !symbols.includes(`"${key}"`)) throw new Error(`${file}: ${key} is not in the Mac catalog`);
  }
  return tables;
}

export async function serveHarness(port = 0) {
  const outDir = mkdtempSync(join(tmpdir(), "picky-hud-panels-"));
  await build({
    absWorkingDir: uiDir, entryPoints: { page: join(here, "page.tsx") }, outdir: outDir, bundle: true, splitting: true, format: "esm", target: "chrome120", jsx: "automatic", jsxImportSource: "preact", sourcemap: "linked", logLevel: "warning",
    loader: { ".woff2": "file" }, define: { __STRINGS__: JSON.stringify(strings()) },
    plugins: [{ name: "page-answers", setup: (builder) => builder.onResolve({ filter: /^picky:(layout|navigation|platform)$/ }, ({ path }) => ({ path: join(uiDir, "src/standalone", `${path.slice("picky:".length)}.ts`) })) }],
  });
  writeFileSync(join(outDir, "index.html"), '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>HUD panels</title><link rel="icon" href="data:,"><link rel="stylesheet" href="./page.css"></head><body><div id="root"></div><script type="module" src="./page.js"></script></body></html>');
  const server = createServer((request, response) => {
    const name = basename(new URL(request.url, "http://x").pathname) || "index.html";
    try {
      response.writeHead(200, { "Content-Type": TYPES[extname(name)] ?? "application/octet-stream" }).end(readFileSync(join(outDir, name)));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(outDir, { recursive: true, force: true });
    },
  };
}
