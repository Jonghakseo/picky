#!/usr/bin/env node
// Runs the desktop pages' checks (tools/*-check.ts) one after another and says which passed.
//   node web/desktop/tools/check-all.mjs [name-part ...]      for example: check-all.mjs hub
// A new check file is found by its name, so adding one does not edit a line that every other branch edits too, and a check that
// fails does not stop the ones after it.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const tools = dirname(fileURLToPath(import.meta.url));
const tsx = createRequire(join(tools, "..", "package.json")).resolve("tsx/cli");
const wanted = process.argv.slice(2);
const files = readdirSync(tools)
  .filter((name) => name.endsWith("-check.ts"))
  .filter((name) => wanted.length === 0 || wanted.some((part) => name.startsWith(part)))
  .sort();

const results = [];
for (const file of files) {
  console.log(`\n=== ${file}`);
  const started = Date.now();
  const { status, stdout } = spawnSync(process.execPath, [tsx, join("tools", file)], { cwd: join(tools, ".."), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 });
  const lines = stdout.split("\n").filter(Boolean);
  // The whole output of a check that failed; of one that passed, only its last line.
  console.log(status === 0 ? lines.at(-1) ?? "" : stdout);
  results.push({ file, status, last: lines.at(-1) ?? "", seconds: Math.round((Date.now() - started) / 1000) });
}

console.log("\n=== summary");
for (const { file, status, last, seconds } of results) console.log(`${status === 0 ? "pass" : "FAIL"}  ${file}: ${last} (${seconds} s)`);
process.exit(results.length > 0 && results.every(({ status }) => status === 0) ? 0 : 1);
