#!/usr/bin/env tsx
/** The Hub's window and pages on recorded topics: `pnpm --dir web/desktop exec tsx tools/hub-check.ts [part of a name ...]`. Each file in hub-checks/ brings its own. */
import { readdirSync } from "node:fs";
import { serveRecordings } from "./browser.mjs";
import { runChecks } from "./checks";
import { hubDriver, withoutErrors, type HubCheck } from "./hub-check-kit";

const folder = new URL("./hub-checks/", import.meta.url);
const checks: HubCheck[] = [];
for (const file of readdirSync(folder).filter((name) => name.endsWith(".ts")).sort()) checks.push(...((await import(new URL(file, folder).href)) as { checks: HubCheck[] }).checks);

const site = await serveRecordings();
try {
  await runChecks("Hub", checks.map(([name, run]) => [name, (page) => withoutErrors(page, () => run(page, hubDriver(page, site.origin)))] as const));
} finally {
  await site.close();
}
