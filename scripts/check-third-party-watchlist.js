#!/usr/bin/env node
/* eslint-disable no-console */

// Keeps third-party/watchlist.json honest: every entry is well formed, every pinned version still matches
// the file that pins it, and nothing Picky depends on, vendors, or ports is missing from the list.
// Usage: node scripts/check-third-party-watchlist.js [--root <repo root>]

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const rootFlag = process.argv.indexOf("--root");
const root = rootFlag === -1 ? path.resolve(__dirname, "..") : path.resolve(process.argv[rootFlag + 1]);
const WATCHLIST = "third-party/watchlist.json";
const SWIFTPM_RESOLVED = "Picky.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved";
const NPM_MANIFESTS = [
  { path: "agentd/package.json", fields: ["dependencies", "devDependencies"], required: ["dependencies"] },
  { path: "web/phone/package.json", fields: ["dependencies", "devDependencies"], required: ["dependencies"] },
  { path: "web/client-core/package.json", fields: ["dependencies", "devDependencies"], required: ["dependencies"] },
  { path: "web/desktop/package.json", fields: ["dependencies", "devDependencies"], required: ["dependencies"] },
  { path: "web/ui/package.json", fields: ["dependencies", "devDependencies"], required: ["dependencies"] },
  { path: "windows/shell/package.json", fields: ["dependencies", "devDependencies"], required: ["dependencies"] },
  { path: "picky-backend/package.json", fields: ["dependencies"], required: ["dependencies"] },
];

const KINDS = ["package", "vendored", "port", "binary", "reference"];
const OWNERS = ["third-party", "first-party"];
const SURFACES = ["app", "pwa", "backend", "dev", "reference"];
const LEVELS = ["high", "normal", "low"];
const DETECTORS = ["renovate", "manual"];
const ENTRY_KEYS = new Set([
  "id", "name", "kind", "owner", "surface", "upstreams", "version", "pins", "packages",
  "provenance", "usedFor", "usedIn", "watchFor", "security", "detectedBy", "notes",
]);

const errors = [];

function exists(relativePath) {
  return fs.existsSync(path.join(root, relativePath));
}

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function nonEmptyArray(value) {
  return Array.isArray(value) && value.length > 0;
}

function checkEntryShape(entry, index) {
  const where = `entries[${index}]${nonEmptyString(entry?.id) ? ` (${entry.id})` : ""}`;
  const fail = (message) => errors.push(`${where}: ${message}`);
  if (entry === null || typeof entry !== "object") return fail("must be an object");

  for (const key of Object.keys(entry)) if (!ENTRY_KEYS.has(key)) fail(`unknown key "${key}"`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(entry.id ?? "")) fail("id must be a kebab-case slug");
  if (!nonEmptyString(entry.name)) fail("name is required");
  if (!KINDS.includes(entry.kind)) fail(`kind must be one of ${KINDS.join(", ")}`);
  if (!OWNERS.includes(entry.owner)) fail(`owner must be one of ${OWNERS.join(", ")}`);
  if (!SURFACES.includes(entry.surface)) fail(`surface must be one of ${SURFACES.join(", ")}`);
  if ((entry.kind === "reference") !== (entry.surface === "reference")) {
    fail('kind "reference" and surface "reference" go together');
  }
  if (!nonEmptyArray(entry.upstreams)) fail("upstreams needs at least one { repo }");
  for (const upstream of entry.upstreams ?? []) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(upstream?.repo ?? "")) {
      fail(`upstream repo "${upstream?.repo}" must be a GitHub owner/name`);
    }
    if (upstream?.npm !== undefined && !nonEmptyString(upstream.npm)) fail("upstream npm must be a package name");
    if (upstream?.tagPrefix !== undefined && !nonEmptyString(upstream.tagPrefix)) fail("upstream tagPrefix must be a string");
    for (const key of Object.keys(upstream ?? {})) {
      if (!["repo", "npm", "tagPrefix"].includes(key)) fail(`unknown upstream key "${key}"`);
    }
  }
  if (entry.version !== null && !nonEmptyString(entry.version)) fail("version must be a string or null");
  if (!nonEmptyArray(entry.pins)) fail("pins needs at least one { path, contains? } recording where it is pinned");
  if (entry.packages !== undefined && !nonEmptyArray(entry.packages)) fail("packages, when present, must not be empty");
  if (!nonEmptyString(entry.usedFor)) fail("usedFor must say what Picky uses it for");
  if (!nonEmptyArray(entry.usedIn)) fail("usedIn needs at least one path");
  if (!nonEmptyArray(entry.watchFor) || !entry.watchFor.every(nonEmptyString)) fail("watchFor needs at least one item");
  if (!LEVELS.includes(entry.security?.level) || !nonEmptyString(entry.security?.why)) {
    fail(`security needs { level: ${LEVELS.join("|")}, why }`);
  }
  if (!nonEmptyArray(entry.detectedBy) || !entry.detectedBy.every((d) => DETECTORS.includes(d))) {
    fail(`detectedBy must list ${DETECTORS.join(" and/or ")}`);
  }
}

function checkPaths(entry) {
  const fail = (message) => errors.push(`${entry.id}: ${message}`);
  for (const pin of entry.pins ?? []) {
    if (!nonEmptyString(pin?.path)) {
      fail("pin without a path");
      continue;
    }
    if (!exists(pin.path)) {
      fail(`pinned file ${pin.path} does not exist`);
      continue;
    }
    if (pin.contains !== undefined && !read(pin.path).includes(pin.contains)) {
      fail(`${pin.path} no longer contains ${JSON.stringify(pin.contains)}; update the entry or the pin`);
    }
  }
  for (const used of entry.usedIn ?? []) if (!exists(used)) fail(`usedIn path ${used} does not exist`);
  if (entry.provenance !== undefined && !exists(entry.provenance)) fail(`provenance ${entry.provenance} does not exist`);
}

function manifestPackages() {
  const found = new Map(); // "npm:name" | "swiftpm:identity" -> where
  const required = new Set();
  for (const manifest of NPM_MANIFESTS) {
    if (!exists(manifest.path)) continue;
    const json = JSON.parse(read(manifest.path));
    for (const field of manifest.fields) {
      for (const name of Object.keys(json[field] ?? {})) {
        found.set(`npm:${name}`, manifest.path);
        if (manifest.required.includes(field)) required.add(`npm:${name}`);
      }
    }
  }
  if (exists(SWIFTPM_RESOLVED)) {
    for (const pin of JSON.parse(read(SWIFTPM_RESOLVED)).pins ?? []) {
      found.set(`swiftpm:${pin.identity}`, SWIFTPM_RESOLVED);
      required.add(`swiftpm:${pin.identity}`);
    }
  }
  return { found, required };
}

function checkCoverage(watchlist) {
  const listed = new Map();
  for (const entry of watchlist.entries) for (const pkg of entry.packages ?? []) listed.set(pkg, entry.id);
  const ignored = new Map((watchlist.ignored ?? []).map((item) => [item.package, item]));
  for (const item of watchlist.ignored ?? []) {
    if (!nonEmptyString(item?.package) || !nonEmptyString(item?.why)) errors.push("ignored items need { package, why }");
  }

  const { found, required } = manifestPackages();
  for (const pkg of required) {
    if (!listed.has(pkg) && !ignored.has(pkg)) {
      errors.push(`${pkg} (${found.get(pkg)}) is not in ${WATCHLIST}; add it to an entry's packages or to ignored`);
    }
  }
  for (const [pkg, id] of listed) {
    if (!found.has(pkg)) errors.push(`${id}: package ${pkg} is not in any manifest any more`);
  }
  for (const pkg of ignored.keys()) {
    if (!found.has(pkg)) errors.push(`ignored package ${pkg} is not in any manifest any more`);
    if (listed.has(pkg)) errors.push(`${pkg} is both listed (${listed.get(pkg)}) and ignored`);
  }

  // Vendored and ported code is recorded with a PROVENANCE file; each one must belong to an entry.
  const provenanceFiles = execFileSync("git", ["ls-files", "--", "*PROVENANCE*"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const referenced = new Set(watchlist.entries.map((entry) => entry.provenance).filter(Boolean));
  for (const file of provenanceFiles) {
    if (!referenced.has(file)) errors.push(`${file} records vendored or ported code but no entry points to it`);
  }
}

function main() {
  if (!exists(WATCHLIST)) {
    console.error(`❌ ${WATCHLIST} is missing`);
    process.exit(1);
  }
  const watchlist = JSON.parse(read(WATCHLIST));
  if (watchlist.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (!nonEmptyArray(watchlist.entries)) errors.push("entries must be a non-empty array");

  const ids = new Set();
  (watchlist.entries ?? []).forEach((entry, index) => {
    checkEntryShape(entry, index);
    if (ids.has(entry?.id)) errors.push(`duplicate id ${entry.id}`);
    ids.add(entry?.id);
  });
  for (const entry of watchlist.entries ?? []) checkPaths(entry);
  checkCoverage(watchlist);

  if (errors.length > 0) {
    console.error(`❌ ${WATCHLIST}: ${errors.length} problem(s)`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  console.log(`✅ ${WATCHLIST}: ${watchlist.entries.length} entries, pins and coverage match`);
}

main();
