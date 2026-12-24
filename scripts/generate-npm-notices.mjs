#!/usr/bin/env node
// Regenerates section 6 of THIRD_PARTY_NOTICES.md and licenses/npm-packages.txt from the npm packages Picky.app
// actually ships:
//   - agentd runtime: the production tree `pnpm deploy --prod` builds, as scripts/package-agentd-runtime.sh does,
//   - async provider capsule: agentd/async-task-provider-deps installed from its lockfile, plus the vendored sources,
//   - phone web app bundle: the packages web/phone/src and web/ui/src import, with their dependencies.
// Packages whose tarball has no license file take their text from third-party/npm-license-fallbacks.json.
//
// Usage: node scripts/generate-npm-notices.mjs [--check]
//   --check  exit 1 instead of writing when the files are out of date.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");
const workDir = path.join(root, "build", "npm-notices");
const NOTICES = "THIRD_PARTY_NOTICES.md";
const LICENSES = "licenses/npm-packages.txt";
const FALLBACKS = "third-party/npm-license-fallbacks.json";
const VENDORED = "agentd/vendor/async-task-providers/packages";

const PLACE = {
  runtime: "agentd runtime",
  capsule: "async provider capsule",
  vendored: "async provider capsule (vendored source)",
  web: "phone web app bundle",
};
const PLACE_ORDER = Object.values(PLACE);
const LICENSE_FILE = /^(licen[cs]e|copying|notice)([._-]|$)/i;
const RULE = "-".repeat(78);

const rel = (file) => path.relative(root, file).replaceAll(path.sep, "/");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function run(command, args, options = {}) {
  execFileSync(command, args, { cwd: root, stdio: ["ignore", "ignore", "inherit"], ...options });
}

function compareVersions(a, b) {
  const pa = a.split(/[.+-]/);
  const pb = b.split(/[.+-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] ?? "";
    const y = pb[i] ?? "";
    const nx = Number(x);
    const ny = Number(y);
    const diff = Number.isNaN(nx) || Number.isNaN(ny) ? x.localeCompare(y) : nx - ny;
    if (diff !== 0) return diff;
  }
  return 0;
}

function comparePackages(a, b) {
  if (a.name !== b.name) return `${a.name}@` < `${b.name}@` ? -1 : 1;
  return compareVersions(a.version, b.version);
}

function declaredLicense(manifest) {
  const value = manifest.license ?? manifest.licenses;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((item) => item.type ?? item).join(" OR ");
  if (value && typeof value === "object") return value.type ?? "UNKNOWN";
  return "UNKNOWN";
}

function licenseTexts(dir) {
  return fs
    .readdirSync(dir)
    .filter((file) => LICENSE_FILE.test(file) && fs.statSync(path.join(dir, file)).isFile())
    .sort()
    .map((file) => normalizeText(fs.readFileSync(path.join(dir, file), "utf8")));
}

/** Line endings and trailing spaces differ between copies of the same license; compare without them. */
function normalizeText(text) {
  return text.replaceAll("\r\n", "\n").replace(/[ \t]+$/gm, "").trim();
}

/** Every real package folder in a pnpm virtual store (symlinks point back into the store). */
function packagesInStore(store) {
  const found = [];
  for (const entry of fs.readdirSync(store)) {
    const modules = path.join(store, entry, "node_modules");
    if (!fs.existsSync(modules)) continue;
    for (const name of fs.readdirSync(modules)) {
      const first = path.join(modules, name);
      const dirs = name.startsWith("@") ? fs.readdirSync(first).map((scoped) => path.join(first, scoped)) : [first];
      for (const dir of dirs) {
        if (fs.lstatSync(dir).isSymbolicLink() || !fs.existsSync(path.join(dir, "package.json"))) continue;
        found.push(dir);
      }
    }
  }
  return found;
}

function findDependency(fromDir, name) {
  for (let dir = fromDir; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const candidate = path.basename(dir) === "node_modules" ? path.join(dir, name) : path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
  }
  throw new Error(`cannot resolve ${name} from ${rel(fromDir)}`);
}

/** Source of the Windows client alone: neither Picky.app nor the phone web app contains it (THIRD_PARTY_NOTICES.md names what it uses). */
const DESKTOP_ONLY = path.join(root, "web", "ui", "src", "review");

function webImports(packageDir) {
  const names = new Set();
  const stack = [path.join(packageDir, "src")];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (item.name !== "__tests__" && full !== DESKTOP_ONLY) stack.push(full);
        continue;
      }
      if (!/\.(ts|tsx|js|mjs)$/.test(item.name) || /\.test\./.test(item.name)) continue;
      const source = fs.readFileSync(full, "utf8");
      for (const match of source.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"'.][^"']*)["']/g)) {
        const specifier = match[1];
        // `@src/` is agentd/src and `@ui/` is web/ui/src (web/phone/tsconfig.json), not packages.
        if (/^(node|picky):|^@(src|ui)\//.test(specifier) || specifier === "vitest") continue;
        const parts = specifier.split("/");
        names.add(specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]);
      }
    }
  }
  return [...names].sort();
}

function webPackageDirs() {
  const seen = new Set();
  const queue = ["web/phone", "web/ui"].flatMap((name) => {
    const packageDir = path.join(root, name);
    return webImports(packageDir).map((dependency) => findDependency(packageDir, dependency));
  });
  while (queue.length > 0) {
    const dir = queue.shift();
    if (seen.has(dir)) continue;
    seen.add(dir);
    for (const dependency of Object.keys(readJson(path.join(dir, "package.json")).dependencies ?? {})) {
      queue.push(findDependency(dir, dependency));
    }
  }
  return [...seen];
}

function buildTrees() {
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  const runtime = path.join(workDir, "runtime");
  console.log("Building the production agentd tree (pnpm deploy --prod)...");
  run("pnpm", ["--filter", "picky-agentd", "deploy", "--prod", "--legacy", runtime]);
  const capsule = path.join(workDir, "capsule");
  fs.mkdirSync(capsule);
  for (const file of ["package.json", "pnpm-lock.yaml"]) {
    fs.copyFileSync(path.join(root, "agentd/async-task-provider-deps", file), path.join(capsule, file));
  }
  console.log("Installing the async provider capsule from its lockfile...");
  run("pnpm", ["--dir", capsule, "install", "--ignore-workspace", "--prod", "--frozen-lockfile", "--ignore-scripts"]);
  return { runtime, capsule };
}

function collect() {
  const { runtime, capsule } = buildTrees();
  const packages = new Map(); // name@version -> { name, version, license, texts, places }
  const add = (dir, place) => {
    const manifest = readJson(path.join(dir, "package.json"));
    if (manifest.name === "picky-agentd") return;
    const key = `${manifest.name}@${manifest.version}`;
    const existing = packages.get(key);
    if (existing) {
      existing.places.add(place);
      return;
    }
    packages.set(key, {
      name: manifest.name,
      version: manifest.version,
      license: declaredLicense(manifest),
      texts: licenseTexts(dir),
      places: new Set([place]),
    });
  };
  for (const dir of packagesInStore(path.join(runtime, "node_modules/.pnpm"))) add(dir, PLACE.runtime);
  for (const dir of packagesInStore(path.join(capsule, "node_modules/.pnpm"))) add(dir, PLACE.capsule);
  for (const name of fs.readdirSync(path.join(root, VENDORED))) add(path.join(root, VENDORED, name), PLACE.vendored);
  for (const dir of webPackageDirs()) add(dir, PLACE.web);
  return [...packages.values()].sort(comparePackages);
}

function fallbackFor(name, fallbacks) {
  if (fallbacks[name]) return fallbacks[name];
  const scope = name.startsWith("@") ? `${name.split("/")[0]}/*` : undefined;
  return scope ? fallbacks[scope] : undefined;
}

function applyFallbacks(packages) {
  const fallbacks = readJson(path.join(root, FALLBACKS)).packages;
  const unused = new Set(Object.keys(fallbacks));
  const missing = [];
  for (const pkg of packages) {
    if (pkg.texts.length > 0) continue;
    const fallback = fallbackFor(pkg.name, fallbacks);
    if (!fallback) {
      missing.push(`${pkg.name}@${pkg.version}`);
      continue;
    }
    unused.delete(fallbacks[pkg.name] ? pkg.name : `${pkg.name.split("/")[0]}/*`);
    if (fallback.file) {
      pkg.texts = [normalizeText(fs.readFileSync(path.join(root, fallback.file), "utf8"))];
    } else {
      const donor = packages.find((other) => other.name === fallback.sameTextAs && other.texts.length > 0 && !other.fallback);
      if (!donor) throw new Error(`${pkg.name}: no shipped ${fallback.sameTextAs} with a license file to borrow from`);
      pkg.texts = donor.texts;
    }
    pkg.fallback = fallback;
    if (fallback.license) pkg.license = fallback.license;
  }
  if (missing.length > 0) {
    throw new Error(`no license file and no entry in ${FALLBACKS}: ${missing.join(", ")}`);
  }
  for (const key of unused) console.warn(`warning: ${FALLBACKS} entry ${key} matched no shipped package`);
}

function renderLicenses(packages) {
  const blocks = new Map(); // text -> { text, members: Set }
  for (const pkg of packages) {
    const label = `${pkg.name}@${pkg.version}`;
    for (const text of pkg.texts) {
      if (!blocks.has(text)) blocks.set(text, { text, members: new Set(), sources: new Set() });
      blocks.get(text).members.add(label);
      if (pkg.fallback) blocks.get(text).sources.add(`${label}: ${pkg.fallback.source}`);
    }
  }
  const ordered = [...blocks.values()]
    .map((block) => ({ ...block, members: [...block.members].sort(), sources: [...block.sources].sort() }))
    .sort((a, b) => b.members.length - a.members.length || (a.members[0] < b.members[0] ? -1 : 1));
  const lines = [
    "Licenses of the npm packages shipped inside Picky.app",
    "=".repeat(60),
    "",
    "Picky bundles the npm packages listed in THIRD_PARTY_NOTICES.md under Contents/Resources/agentd, Contents/Resources/agentd/async-task-providers and the phone web app.",
    "Each block below gives the full license or notice text and the packages it applies to. Texts that are identical across packages are printed once.",
    "Where a published package ships no license file, the block says so and names the source of the text.",
    "Generated by scripts/generate-npm-notices.mjs; do not edit by hand.",
    "",
  ];
  ordered.forEach((block, index) => {
    lines.push(RULE, `[${index + 1}] Applies to:`, ...block.members.map((member) => `    ${member}`));
    if (block.sources.length > 0) {
      lines.push("", "No license file in the published package; the text below comes from:");
      lines.push(...block.sources.map((source) => `    ${source}`));
    }
    lines.push("", "", block.text, "");
  });
  return `${lines.join("\n").trimEnd()}\n`;
}

function renderSection(packages) {
  const fallbackNames = [];
  for (const pkg of packages.filter((item) => item.fallback)) {
    const label = pkg.name.startsWith("@earendil-works/") ? "the `@earendil-works/*` packages" : `\`${pkg.name}\` ${pkg.version}`;
    if (!fallbackNames.includes(label)) fallbackNames.push(label);
  }
  const declaredOverrides = packages.filter((pkg) => pkg.fallback?.license);
  const lines = [
    "## 6. npm packages inside the app",
    "",
    "Full license and notice texts for every package below are in `licenses/npm-packages.txt`. Both this section and that file are generated by `scripts/generate-npm-notices.mjs`; run it after a dependency changes.",
    "",
    "### Other notes",
    "",
    ...declaredOverrides.map((pkg) => `- \`${pkg.name}\` ${pkg.version}: ${pkg.license}. The upstream text is in \`licenses/npm-packages.txt\`.`),
    `- Some published packages ship no license file: ${fallbackNames.join(", ")}. \`licenses/npm-packages.txt\` states for each which source the text came from (\`${FALLBACKS}\`).`,
    "- Packages that appear in more than one place (the main runtime, the provider capsule, the phone web app) are listed once, with every place named.",
    "",
    "### Package list",
    "",
    "| Package | Version | License | Shipped in |",
    "| --- | --- | --- | --- |",
    ...packages.map((pkg) => {
      const places = [...pkg.places].sort((a, b) => PLACE_ORDER.indexOf(a) - PLACE_ORDER.indexOf(b)).join(", ");
      return `| ${pkg.name} | ${pkg.version} | ${pkg.license} | ${places} |`;
    }),
    "",
  ];
  return lines.join("\n");
}

function replaceSection(notices, section) {
  const start = notices.indexOf("## 6. npm packages inside the app");
  const end = notices.indexOf("\n## 7. ");
  if (start === -1 || end === -1) throw new Error(`${NOTICES}: cannot find sections 6 and 7`);
  return `${notices.slice(0, start)}${section}${notices.slice(end)}`;
}

function main() {
  const packages = collect();
  applyFallbacks(packages);
  const outputs = [
    [LICENSES, renderLicenses(packages)],
    [NOTICES, replaceSection(fs.readFileSync(path.join(root, NOTICES), "utf8"), renderSection(packages))],
  ];
  const stale = outputs.filter(([file, content]) => fs.readFileSync(path.join(root, file), "utf8") !== content);
  if (check) {
    if (stale.length > 0) {
      console.error(`❌ out of date: ${stale.map(([file]) => file).join(", ")}. Run node scripts/generate-npm-notices.mjs`);
      process.exit(1);
    }
    console.log(`✅ npm notices match the shipped trees (${packages.length} packages)`);
    return;
  }
  for (const [file, content] of stale) fs.writeFileSync(path.join(root, file), content);
  const counts = PLACE_ORDER.map((place) => `${place}: ${packages.filter((pkg) => pkg.places.has(place)).length}`);
  console.log(`✅ ${packages.length} packages (${counts.join(", ")}); updated ${stale.map(([file]) => file).join(", ") || "nothing"}`);
}

main();
