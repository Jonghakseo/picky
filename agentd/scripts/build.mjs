// `pnpm run build`: compiles agentd into dist, deletes the compiled files that no source produces any more, then builds the
// PWA into dist/web.
//
// tsc never removes the output of a source that was deleted or moved, so dist kept them (82 files in October 2026) and
// scripts/package-agentd-runtime.sh copied them into the app. dist is still compiled in place, not into an emptied folder:
// the pre-push gateway test and PICKY_AGENTD_ROOT runs start from dist while another session may be building, and an
// emptied dist would fail them for the whole compile.
//
// A step that puts other files in dist must run after the prune, or the prune deletes them (build-info.json is written after it).
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const agentdDir = dirname(dirname(fileURLToPath(import.meta.url)));
const distDir = join(agentdDir, "dist");
/** web/phone/build.mjs owns it and clears its own assets. */
const webDir = join(distDir, "web");
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");

const compile = spawnSync(
  process.execPath,
  [tsc, "-p", "tsconfig.json", "--listEmittedFiles", ...(process.stdout.isTTY ? ["--pretty"] : [])],
  { cwd: agentdDir, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 },
);
if (compile.error) throw compile.error;
const emitted = new Set();
for (const line of compile.stdout.split("\n")) {
  if (line.startsWith("TSFILE: ")) emitted.add(resolve(agentdDir, line.slice("TSFILE: ".length).trim()));
  else if (line.trim() !== "") console.log(line);
}
if (compile.status !== 0) process.exit(compile.status ?? 1);
// A compile that wrote nothing (a tsconfig with noEmit, say), or that names its files by another path to dist (a symlink),
// must not empty dist.
const outside = [...emitted].find((file) => !file.startsWith(distDir + sep));
if (emitted.size === 0 || outside !== undefined) {
  console.error(`build: tsc reported ${outside ? `a file outside ${distDir}: ${outside}` : "no emitted files"}, so dist was not pruned`);
  process.exit(1);
}

let removed = 0;
/** Deletes the files under `dir` that this compile did not write, and the folders that leaves empty. */
function prune(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const entryPath = join(dir, entry.name);
    if (entryPath === webDir) continue;
    if (entry.isDirectory()) {
      prune(entryPath);
      if (readdirSync(entryPath).length === 0) rmdirSync(entryPath);
    } else if (!emitted.has(entryPath)) {
      rmSync(entryPath, { force: true });
      removed += 1;
    }
  }
}
prune(distDir);
if (removed > 0) console.log(`build: removed ${removed} file${removed === 1 ? "" : "s"} from dist that no source compiles to any more`);

// The build id a Host of this compile reports and records with its daemons (docs/host-background-mode.md). A local compile gets a `dev-`
// id of its own; scripts/package-signed-app.sh replaces the file in the bundled copy with the release's id, which it also writes into
// the app's Info.plist (`PickyBuildId`).
writeFileSync(join(distDir, "build-info.json"), `${JSON.stringify({ buildId: localBuildId() })}\n`);

function localBuildId() {
  const version = JSON.parse(readFileSync(join(agentdDir, "package.json"), "utf8")).version;
  const sha = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: agentdDir, encoding: "utf8" });
  const commit = sha.status === 0 && sha.stdout.trim() ? sha.stdout.trim() : "nogit";
  return `dev-${version}+${commit}.${Date.now()}`;
}

const web = spawnSync(process.execPath, [join(agentdDir, "..", "web", "phone", "build.mjs")], { cwd: agentdDir, stdio: "inherit" });
if (web.error) throw web.error;
process.exit(web.status ?? 1);
