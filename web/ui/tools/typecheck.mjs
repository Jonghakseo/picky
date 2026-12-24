#!/usr/bin/env node
// Type-checks web/ui and every harness under tools/ that has a tsconfig.json.
// A new harness is picked up by its folder, so adding one does not edit a line that every other branch edits too.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tsc = createRequire(join(root, "package.json")).resolve("typescript/bin/tsc");
const harnesses = readdirSync(join(root, "tools"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(root, "tools", entry.name, "tsconfig.json")))
  .map((entry) => join("tools", entry.name, "tsconfig.json"))
  .sort();

let failed = false;
for (const project of ["tsconfig.json", ...harnesses]) {
  const result = spawnSync(process.execPath, [tsc, "-p", project, "--noEmit"], { cwd: root, stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`typecheck failed: ${project}`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
