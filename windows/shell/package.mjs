#!/usr/bin/env node
// Packages Picky for Windows from this Mac (or from Windows): a folder that runs as it is, and an installer for one user, both unsigned.
//
//   node windows/shell/package.mjs [--arch arm64|x64|all] [--dir] [--version 0.1.0] [--skip-agentd]
//
// --dir           the folder only, without the installer
// --skip-agentd   uses the agentd runtime of the last run
//
// Into windows/shell/dist/: `win-<arch>/` (Picky.exe) and `Picky-Setup-<version>-<arch>.exe`. Downloads (Node, Electron, NSIS) are checked
// against their published sums and kept in build/cache/.
//
// resources\runtime holds what client-core and the Host run on (src/paths.ts):
//   node\         node.exe and its npm, the version of agentd/package.json
//   client-core\  main.mjs, one bundle
//   pages\        web/desktop/dist
//   agentd\       what scripts/package-agentd-runtime.sh makes for the Mac app; it has no native module, so both architectures share it
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build as bundle } from "esbuild";
import { buildDesktop } from "../../web/desktop/build.mjs";
import { buildShell, NODE_BUNDLE } from "./build.mjs";

const shellDir = dirname(fileURLToPath(import.meta.url));
const repoDir = dirname(dirname(shellDir));
const distDir = join(shellDir, "dist");
const cacheDir = join(repoDir, "build", "cache");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

const { values } = parseArgs({
  options: { arch: { type: "string", default: "arm64" }, dir: { type: "boolean", default: false }, version: { type: "string" }, "skip-agentd": { type: "boolean", default: false } },
});
const version = values.version ?? readJson(join(shellDir, "package.json")).version;
const architectures = values.arch === "all" ? ["arm64", "x64"] : [values.arch];
if (!architectures.every((arch) => ["arm64", "x64"].includes(arch))) throw new Error(`--arch ${values.arch}: arm64, x64 or all`);

function run(program, args, options = {}) {
  const { status, error } = spawnSync(program, args, { cwd: repoDir, stdio: "inherit", ...options });
  if (error) throw error;
  if (status !== 0) throw new Error(`${program} ${args.join(" ")} ended with ${status}`);
}

/** Node for Windows with its npm, as nodejs.org publishes it. */
async function windowsNode(arch) {
  const nodeVersion = readJson(join(repoDir, "agentd/package.json")).engines.node;
  const name = `node-v${nodeVersion}-win-${arch}`;
  const folder = join(cacheDir, "node", name);
  if (existsSync(join(folder, "node.exe"))) return folder;
  const base = `https://nodejs.org/dist/v${nodeVersion}`;
  const fetched = async (file) => {
    const response = await fetch(`${base}/${file}`);
    if (!response.ok) throw new Error(`${base}/${file}: ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const [archive, sums] = await Promise.all([fetched(`${name}.zip`), fetched("SHASUMS256.txt")]);
  const expected = sums.toString("utf8").split("\n").find((line) => line.endsWith(`  ${name}.zip`))?.split(" ")[0];
  if (createHash("sha256").update(archive).digest("hex") !== expected) throw new Error(`${name}.zip is not what nodejs.org published`);
  mkdirSync(dirname(folder), { recursive: true });
  const zip = `${folder}.zip`;
  writeFileSync(zip, archive);
  rmSync(folder, { recursive: true, force: true });
  // tar reads zip on macOS and on Windows.
  run("tar", ["-xf", zip, "-C", dirname(folder)]);
  rmSync(zip);
  return folder;
}

/** The Mac's own packaging script, with a flat node_modules: pnpm's links do not survive the way to Windows. */
function agentdRuntime() {
  const folder = join(distDir, "agentd");
  if (values["skip-agentd"] && existsSync(join(folder, "dist/host/index.js"))) return folder;
  run("bash", [join(repoDir, "scripts/package-agentd-runtime.sh")], { env: { ...process.env, PICKY_AGENTD_RUNTIME_DIR: folder, PICKY_AGENTD_SKIP_INSTALL: "1", npm_config_node_linker: "hoisted" } });
  const linked = [];
  const walk = (at) => {
    for (const entry of readdirSync(at)) {
      const file = join(at, entry);
      const stat = lstatSync(file);
      if (stat.isSymbolicLink()) linked.push(file);
      else if (stat.isDirectory()) walk(file);
    }
  };
  walk(folder);
  // `.bin` holds the names of commands and nothing starts them from there.
  for (const file of linked) {
    if (dirname(file).endsWith(".bin")) rmSync(file);
    else throw new Error(`the agentd runtime has a link, which Windows would not follow: ${file}`);
  }
  return folder;
}

async function runtimeFor(arch, shared) {
  const folder = join(distDir, `runtime-${arch}`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const node = await windowsNode(arch);
  for (const file of ["node.exe", "LICENSE", "node_modules"]) cpSync(join(node, file), join(folder, "node", file), { recursive: true });
  for (const [name, source] of Object.entries(shared)) cpSync(source, join(folder, name), { recursive: true });
  return folder;
}

async function clientCore() {
  const folder = join(distDir, "client-core");
  rmSync(folder, { recursive: true, force: true });
  await bundle({ ...NODE_BUNDLE, alias: { "@src": join(repoDir, "agentd/src") }, target: "node24", external: ["bufferutil", "utf-8-validate"], entryPoints: [join(repoDir, "web/client-core/src/main.ts")], outfile: join(folder, "main.mjs") });
  return folder;
}

const { build, Arch, Platform } = await import("electron-builder");
const electron = readJson(join(shellDir, "node_modules/electron/package.json")).version;
// Its default is the highest level, which took over 15 minutes for the 20,000 files.
process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ??= "5";
process.env.ELECTRON_BUILDER_CACHE ??= join(cacheDir, "electron-builder");
const shared = { "client-core": await clientCore(), pages: (await buildDesktop({ outDir: join(distDir, "pages") })).outDir, agentd: agentdRuntime() };

for (const arch of architectures) {
  const appDir = await buildShell({ arch, version, outDir: join(distDir, `app-${arch}`) });
  const runtime = await runtimeFor(arch, shared);
  const out = join(distDir, `out-${arch}`);
  rmSync(out, { recursive: true, force: true });
  await build({
    targets: Platform.WINDOWS.createTarget(values.dir ? "dir" : ["dir", "nsis"], Arch[arch]),
    projectDir: appDir,
    publish: "never",
    config: {
      appId: "com.jonghakseo.picky",
      productName: "Picky",
      copyright: "Copyright Jonghak Seo",
      electronVersion: electron,
      electronDownload: { cache: join(cacheDir, "electron") },
      directories: { output: out, buildResources: appDir },
      // The default NSIS has no program for a Mac with Apple silicon.
      toolsets: { nsis: "1.2.1" },
      npmRebuild: false,
      nodeGypRebuild: false,
      // The mouse hook's thread loads its files and koffi's library from the disk.
      asar: false,
      files: ["**/*", { from: "node_modules", to: "node_modules" }],
      extraResources: [{ from: runtime, to: "runtime", filter: ["**/*"] }, { from: join(repoDir, "THIRD_PARTY_NOTICES.md"), to: "THIRD_PARTY_NOTICES.md" }, { from: join(repoDir, "licenses"), to: "licenses" }],
      electronLanguages: ["en-US", "ko"],
      electronFuses: { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, enableCookieEncryption: false },
      win: { icon: join(repoDir, "Picky/Assets.xcassets/AppIcon.appiconset/1024-mac.png"), signAndEditExecutable: true, executableName: "Picky" },
      // For one user, without a question for an administrator. The user's Pickles stay when Picky is removed.
      nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false, artifactName: "Picky-Setup-${version}-${arch}.exe", differentialPackage: false },
    },
  });
  const folder = join(distDir, `win-${arch}`);
  rmSync(folder, { recursive: true, force: true });
  const unpacked = readdirSync(out).find((name) => name.endsWith("unpacked"));
  renameSync(join(out, unpacked), folder);
  for (const name of readdirSync(out)) if (name.endsWith(".exe")) renameSync(join(out, name), join(distDir, name));
  rmSync(out, { recursive: true, force: true });
  console.log(`shell: packaged ${folder}`);
}
