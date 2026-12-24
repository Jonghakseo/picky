/** A list of named checks on one browser tab: each says what broke, all of them run, and any failure fails the script. */
import { deepStrictEqual, ok } from "node:assert/strict";
import { driver, openCheckTab } from "./browser.mjs";

export type Page = ReturnType<typeof driver>;

export { deepStrictEqual as same, ok };

export function near(actual: number, expected: number, slack: number, what: string): void {
  if (!(Math.abs(actual - expected) <= slack)) throw new Error(`${what}: ${actual}, expected ${expected}`);
}

export async function runChecks(title: string, checks: ReadonlyArray<readonly [name: string, run: (page: Page) => Promise<void>]>): Promise<void> {
  // The pre-push gate hands every web check the phone's demo build, which these do not use.
  const only = process.argv.slice(2).filter((argument, index, all) => !argument.startsWith("--") && all[index - 1] !== "--demo-dir");
  const page = driver(await openCheckTab());
  let failed = 0;
  let ran = 0;
  try {
    await page.send("Emulation.setAutoDarkModeOverride", {}).catch(() => {});
    for (const [name, run] of checks) {
      if (only.length > 0 && !only.some((part) => name.includes(part))) continue;
      ran += 1;
      try {
        await run(page);
        console.log(`ok   ${name}`);
      } catch (error) {
        failed += 1;
        console.error(`FAIL ${name}\n     ${error instanceof Error ? error.message.split("\n").join("\n     ") : String(error)}`);
      }
    }
  } finally {
    await page.close();
  }
  console.log(`${title}: ${ran - failed} of ${ran} checks passed`);
  if (failed > 0 || ran === 0) process.exitCode = 1;
}
