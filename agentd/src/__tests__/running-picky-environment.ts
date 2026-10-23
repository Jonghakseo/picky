/**
 * What the running Picky puts into the environment of its daemons and of every shell a Pickle runs: the app's support
 * folder and token, its pid and run id, the daemon mode, the Pickle's session and folder, model settings, and the CLI
 * caller context (`PICKY_*`), plus the Pi session id that caller context is checked against. Agentd tests start
 * without them (`setup.ts`, run by `vitest.config.ts`). A test that spreads `process.env` into a CLI or a daemon would
 * otherwise act as that Pickle, and a result would depend on the shell the tests ran in: inside a Pickle an inherited
 * `PICKY_ARCHIVED_PICKLE_AUTO_DELETE=0` kept seeded archives alive that a terminal run purged.
 *
 * Kept: the switches and paths a developer sets for a test run on purpose (`PICKY_TEST_*` and the opt-in integration runs).
 */
const TEST_RUN_INPUTS: ReadonlySet<string> = new Set(["PICKY_RUN_PI_INTEGRATION", "PICKY_EDGE_TTS_LIVE_TEST", "PICKY_SDK_SPAWN_FENCE_TARGETS"]);

export function isRunningPickyVariable(name: string): boolean {
  if (name === "PI_SESSION_ID") return true;
  return name.startsWith("PICKY_") && !name.startsWith("PICKY_TEST_") && !TEST_RUN_INPUTS.has(name);
}

/** Removes the running Picky's variables from `env` in place. */
export function clearRunningPickyEnvironment(env: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(env)) {
    if (isRunningPickyVariable(name)) Reflect.deleteProperty(env, name);
  }
}
