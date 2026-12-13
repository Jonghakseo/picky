/**
 * What the running Picky puts into the environment of its daemons and of every shell a Pickle runs: the app's support
 * folder and token, its pid and run id, the daemon mode, the Pickle's session and folder, model settings, and the CLI
 * caller context (`PICKY_*`), plus the Pi session id that caller context is checked against. Agentd tests start without
 * them (`setup.ts`, run by `vitest.config.ts`), and so does the dev Host (`gateway/dev/host-process.ts`). A test that spreads `process.env` into a CLI or a daemon would
 * otherwise act as that Pickle, and a result would depend on the shell the tests ran in: inside a Pickle an inherited
 * `PICKY_ARCHIVED_PICKLE_AUTO_DELETE=0` kept seeded archives alive that a terminal run purged.
 *
 * The Pi side leaves its own marks in a Pickle's shell: `PI_SUBAGENT_PI_BIN` (the vendored subagent runner launches its
 * children with that binary instead of `pi`, so a test that starts native subagent children inside a Pickle waits for
 * children that never connect; 10 of the 31 admission tests failed that way), `PI_SUBAGENT_AGENTS_DIR` and
 * `PI_SUBAGENT_DISABLED_FILE` (the roles and the off switch Picky owns: with them the runner looks for a test's agent
 * among the user's roles and finds none, which failed the same 10 tests again), the session file, the model, provider, and
 * reasoning level of the turn that started the shell, the todo folder, the coding-agent marker, and
 * `PI_CODING_AGENT_AUTH_PATH`: with it, the patched SDK opens the running Picky's credential file for every `auth.json`,
 * so a test that signs a temporary file out would sign the developer out. `PI_CODING_AGENT_DIR`
 * stays: it is where a developer points Pi on purpose, and the tests that care set their own.
 *
 * Kept: the switches and paths a developer sets for a test run on purpose (`PICKY_TEST_*` and the opt-in integration runs).
 */
const TEST_RUN_INPUTS: ReadonlySet<string> = new Set(["PICKY_RUN_PI_INTEGRATION", "PICKY_EDGE_TTS_LIVE_TEST", "PICKY_SDK_SPAWN_FENCE_TARGETS"]);

const RUNNING_PI_VARIABLES: ReadonlySet<string> = new Set([
  "PI_SESSION_ID",
  "PI_SESSION_FILE",
  "PI_SUBAGENT_PI_BIN",
  "PI_SUBAGENT_AGENTS_DIR",
  "PI_SUBAGENT_DISABLED_FILE",
  "PI_PROVIDER",
  "PI_MODEL",
  "PI_REASONING_LEVEL",
  "PI_TODO_PATH",
  "PI_CODING_AGENT",
  "PI_CODING_AGENT_AUTH_PATH",
]);

export function isRunningPickyVariable(name: string): boolean {
  if (RUNNING_PI_VARIABLES.has(name)) return true;
  return name.startsWith("PICKY_") && !name.startsWith("PICKY_TEST_") && !TEST_RUN_INPUTS.has(name);
}

/** Removes the running Picky's variables from `env` in place. */
export function clearRunningPickyEnvironment(env: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(env)) {
    if (isRunningPickyVariable(name)) Reflect.deleteProperty(env, name);
  }
}
