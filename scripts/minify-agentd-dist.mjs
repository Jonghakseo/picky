#!/usr/bin/env node
// Minify the tsc output that ships inside Picky.app (Contents/Resources/agentd/dist).
//
// Usage: node scripts/minify-agentd-dist.mjs <runtime-dir>
//
// Picky is proprietary (see LICENSE). Each .js file is transformed on its own,
// so the module graph, file paths, and dynamic imports stay exactly as tsc wrote
// them; only whitespace, comments, and local identifiers change. keepNames
// preserves Function/Class `.name`, which agentd reads for error kinds and logs.
// dist/web is skipped: web/phone/build.mjs already bundles and minifies the PWA.
// Third-party node_modules are left untouched.
import { createRequire } from "node:module";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const runtimeDir = process.argv[2];
if (!runtimeDir) {
  console.error("usage: node scripts/minify-agentd-dist.mjs <runtime-dir>");
  process.exit(64);
}
const distDir = resolve(runtimeDir, "dist");
const agentdDir = resolve(dirname(fileURLToPath(import.meta.url)), "../agentd");
const { transform } = createRequire(join(agentdDir, "package.json"))("esbuild");

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (path === join(distDir, "web")) continue;
      yield* walk(path);
    } else {
      yield path;
    }
  }
}

let minified = 0;
let removed = 0;
let before = 0;
let after = 0;
for await (const path of walk(distDir)) {
  if (path.endsWith(".map") || path.endsWith(".d.ts")) {
    await rm(path);
    removed += 1;
    continue;
  }
  if (!path.endsWith(".js")) continue;
  const source = await readFile(path, "utf8");
  // Keep a shebang (dist/cli.js is executed directly by the bundled `picky` CLI).
  const shebang = source.startsWith("#!") ? source.slice(0, source.indexOf("\n") + 1) : "";
  const body = shebang ? source.slice(shebang.length) : source;
  let result;
  try {
    result = await transform(body, {
      loader: "js",
      format: "esm",
      platform: "node",
      target: "node22",
      minify: true,
      keepNames: true,
      legalComments: "none",
      sourcefile: relative(distDir, path),
    });
  } catch (error) {
    console.error(`minify-agentd-dist: ${relative(distDir, path)}: ${error.message}`);
    process.exit(1);
  }
  await writeFile(path, shebang + result.code);
  minified += 1;
  before += source.length;
  after += shebang.length + result.code.length;
}
console.log(
  `minify-agentd-dist: ${minified} files, ${(before / 1024).toFixed(0)} KiB -> ${(after / 1024).toFixed(0)} KiB` +
    (removed ? `, removed ${removed} map/d.ts files` : ""),
);
