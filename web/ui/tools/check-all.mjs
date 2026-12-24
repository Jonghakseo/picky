#!/usr/bin/env node
// Runs every harness's checks (tools/*-harness/check.mjs) one after another and says which passed.
// One command for a whole run on another system: a failing harness does not stop the ones after it.
//   node web/ui/tools/check-all.mjs [name-part ...]      for example: check-all.mjs hub overlay
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const tools = dirname(fileURLToPath(import.meta.url));
const wanted = process.argv.slice(2);
const harnesses = readdirSync(tools, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(tools, entry.name, "check.mjs")))
  .map((entry) => entry.name)
  .filter((name) => wanted.length === 0 || wanted.some((part) => name.includes(part)))
  .sort();

const results = [];
for (const name of harnesses) {
  console.log(`\n=== ${name}`);
  const started = Date.now();
  const { status, stdout } = spawnSync(process.execPath, [join(tools, name, "check.mjs")], { cwd: join(tools, ".."), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 });
  const lines = stdout.split("\n");
  // The whole output of a harness that failed; of one that passed, only its last line.
  console.log(status === 0 ? lines.filter(Boolean).at(-1) ?? "" : stdout);
  results.push({ name, status, passed: lines.filter((line) => /^\s*ok\b/.test(line)).length, failed: lines.filter((line) => /^\s*FAIL\b/.test(line)).length, seconds: Math.round((Date.now() - started) / 1000) });
}

console.log("\n=== summary");
for (const { name, status, passed, failed, seconds } of results) console.log(`${status === 0 ? "pass" : "FAIL"}  ${name}: ${passed} ok, ${failed} failed, ${seconds} s`);
process.exit(results.length > 0 && results.every(({ status }) => status === 0) ? 0 : 1);
