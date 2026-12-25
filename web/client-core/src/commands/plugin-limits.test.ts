/** How long the Plugins page waits for the daemon (`PickyCuratedPluginInstaller`): long enough for npm, short for a lookup. */
import { expect, it } from "vitest";
import { PLUGIN_ROWS } from "./plugins";

type Row = { run(args: object, context: unknown, signal: AbortSignal): Promise<unknown> };

/** Runs a row on a Host that never answers, and gives the seconds it is waited for. */
async function limitOf(name: keyof typeof PLUGIN_ROWS, args: object = {}): Promise<number> {
  let seconds = 0;
  const context = {
    host: { request: (_command: unknown, options: { timeoutMs: number }) => { seconds = options.timeoutMs / 1_000; return Promise.reject(new Error("no answer")); } },
    extensions: { plugins: { state: () => ({ catalog: {} }), beginInspection: () => () => {}, checkedSources: () => [] } },
  };
  await expect((PLUGIN_ROWS[name] as Row).run(args, context, new AbortController().signal)).rejects.toThrow("no answer");
  return seconds;
}

// parity: P19-174
it("gives a package command three minutes and an update seventeen", async () => {
  const limits = [];
  for (const operation of ["install", "remove", "setup", "update"]) limits.push([operation, await limitOf("plugins.runPackage", { operation, source: "npm:x" })]);
  expect(limits).toEqual([["install", 180], ["remove", 180], ["setup", 180], ["update", 1_020]]);
});

// parity: P19-176
it("gives a lookup nobody waits for half a minute", async () => {
  expect([await limitOf("plugins.checkUpdates"), await limitOf("plugins.inspectConflicts")]).toEqual([30, 30]);
});
