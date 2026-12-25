#!/usr/bin/env node
// Compares what the TypeScript ports were recorded against with what Picky's Swift code answers now: every
// scripts/<name>-fixture/run.sh, run with --check. Each one compiles the Swift files it names with swiftc; no Xcode project, no app,
// nothing on screen. Most take a few seconds; the voice machines take about two minutes when one of their inputs changed.
//   node scripts/check-swift-fixtures.mjs [name-part ...]      for example: check-swift-fixtures.mjs markdown
// A fixture is found by its folder's name, so a new one edits no line that another branch edits too, and one that differs does not
// stop the ones after it. Its own message names the command that records it again.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scripts = dirname(fileURLToPath(import.meta.url));
const wanted = process.argv.slice(2);
const fixtures = readdirSync(scripts)
  .filter((name) => name.endsWith("-fixture") && existsSync(join(scripts, name, "run.sh")))
  .filter((name) => wanted.length === 0 || wanted.some((part) => name.startsWith(part)))
  .sort();

const failed = [];
for (const name of fixtures) {
  console.log(`\n=== ${name}`);
  const started = Date.now();
  const { status, error } = spawnSync(join(scripts, name, "run.sh"), ["--check"], { cwd: join(scripts, ".."), stdio: "inherit" });
  if (error) console.error(`${name}: ${error.message}`);
  console.log(`${status === 0 ? "pass" : "FAIL"}  ${name} (${Math.round((Date.now() - started) / 1000)} s)`);
  if (status !== 0) failed.push(name);
}
if (fixtures.length === 0) console.error("No fixture matches.");
if (failed.length > 0) console.error(`\n❌ ${failed.length} of ${fixtures.length} differ from the Swift code: ${failed.join(", ")}`);
process.exit(fixtures.length > 0 && failed.length === 0 ? 0 : 1);
