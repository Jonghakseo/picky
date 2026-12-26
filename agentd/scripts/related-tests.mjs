#!/usr/bin/env node
/**
 * Prints the test files whose imports reach the given files, one per line, relative to agentd/.
 *
 *   node scripts/related-tests.mjs src/host/keep-awake.ts web/src/app/shortcuts.ts
 *
 * The same answer as `vitest related`, as a list: scripts/select-push-tests.py splits it into the phases of `test:ci`.
 * Only imports count. A test that reads a file from disk or starts a process is found by the rules in that script.
 */
import { relative, resolve } from "node:path";
import { createVitest } from "vitest/node";

const files = process.argv.slice(2).map((file) => resolve(file));
if (files.length === 0) process.exit(0);
const vitest = await createVitest("test", { watch: false, related: files, passWithNoTests: true });
try {
  for (const specification of await vitest.getRelevantTestSpecifications()) {
    console.log(relative(process.cwd(), specification.moduleId));
  }
} finally {
  await vitest.close();
}
