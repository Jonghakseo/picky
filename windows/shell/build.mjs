#!/usr/bin/env node
// Bundles the shell into windows/shell/dist/app: the folder Electron runs, without Electron and without the runtime beside it
// (package.mjs puts those together).
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const shellDir = dirname(fileURLToPath(import.meta.url));
const repoDir = dirname(dirname(shellDir));
const packageOf = (name) => join(shellDir, "node_modules", name);

/** `require` for what is bundled from CommonJS packages (ws). */
const REQUIRE = 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);';
export const NODE_BUNDLE = { bundle: true, platform: "node", format: "esm", banner: { js: REQUIRE }, legalComments: "none", logLevel: "warning", sourcemap: false };

/** `arch`: whose koffi goes along. */
export async function buildShell({ outDir = join(shellDir, "dist", "app"), arch, version }) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const alias = { "@src": join(repoDir, "agentd/src"), "@ui": join(repoDir, "web/ui/src") };
  await build({
    ...NODE_BUNDLE, alias, outdir: outDir, outExtension: { ".js": ".mjs" }, target: "node24", external: ["electron", "koffi", "bufferutil", "utf-8-validate"],
    entryPoints: { main: join(shellDir, "src/main.ts"), "pointer-worker": join(shellDir, "src/native/pointer-worker.ts") },
  });
  // A sandboxed preload script is one CommonJS file that can load `electron` only.
  await build({
    bundle: true, platform: "browser", format: "cjs", target: "chrome140", external: ["electron"], outdir: outDir, outExtension: { ".js": ".cjs" }, legalComments: "none", logLevel: "warning",
    entryPoints: { "preload-hud": join(shellDir, "src/preload/hud.ts"), "preload-hub": join(shellDir, "src/preload/hub.ts") },
  });
  const icons = join(repoDir, "Picky/Assets.xcassets/AppIcon.appiconset");
  for (const [size, name] of [[16, "tray.png"], [32, "tray@2x.png"], [64, "tray@4x.png"]]) cpSync(join(icons, `${size}-mac.png`), join(outDir, name));
  const modules = join(outDir, "node_modules");
  for (const file of ["package.json", "index.js", "src", "LICENSE.txt"]) cpSync(join(packageOf("koffi"), file), join(modules, "koffi", file), { recursive: true, dereference: true });
  const native = `@koromix/koffi-win32-${arch}`;
  for (const file of ["package.json", "index.js", `win32_${arch}/koffi.node`]) cpSync(join(packageOf(native), file), join(modules, native, file), { dereference: true });
  writeFileSync(join(outDir, "package.json"), `${JSON.stringify({ name: "picky", productName: "Picky", version, description: "Picky", author: "Jonghak Seo", type: "module", main: "main.mjs" }, null, 2)}\n`);
  return outDir;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outDir = await buildShell({ arch: process.argv.includes("--x64") ? "x64" : "arm64", version: "0.0.0-dev" });
  console.log(`shell: built ${outDir}`);
}
