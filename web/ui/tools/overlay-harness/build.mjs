/** Builds and serves the overlay's harness page: every scene of page.tsx with the Mac catalog's copy and the recorded turns inlined. */
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewStrings } from "../review-harness/strings.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const uiDir = dirname(dirname(here));
const TURNS = join(uiDir, "../../contracts/voice/turn/companion-manager-tests.turn.json");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };

async function buildPage(outDir) {
  const { scenarios } = JSON.parse(readFileSync(TURNS, "utf8"));
  await build({
    absWorkingDir: uiDir,
    entryPoints: { page: join(here, "page.tsx") },
    outdir: outDir,
    bundle: true,
    splitting: true,
    format: "esm",
    target: "chrome120",
    jsx: "automatic",
    jsxImportSource: "preact",
    logLevel: "warning",
    loader: { ".woff2": "file" },
    define: { __STRINGS__: JSON.stringify(reviewStrings()), __TURNS__: JSON.stringify(scenarios) },
    plugins: [{ name: "page-answers", setup: (builder) => builder.onResolve({ filter: /^picky:(layout|navigation|platform)$/ }, ({ path }) => ({ path: join(uiDir, "src/standalone", `${path.slice("picky:".length)}.ts`) })) }],
  });
  writeFileSync(join(outDir, "index.html"), '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>Overlay harness</title><link rel="icon" href="data:,"><link rel="stylesheet" href="./page.css"></head><body><div id="root"></div><script type="module" src="./page.js"></script></body></html>');
}

export async function serveHarness(port = 0) {
  const outDir = mkdtempSync(join(tmpdir(), "picky-overlay-harness-"));
  await buildPage(outDir);
  const server = createServer((request, response) => {
    const path = normalize(new URL(request.url, "http://x").pathname).replace(/^[/\\]+/, "") || "index.html";
    try {
      const body = readFileSync(join(outDir, path));
      response.writeHead(200, { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream" }).end(body);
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
