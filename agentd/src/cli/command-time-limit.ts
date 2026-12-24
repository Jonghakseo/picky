/**
 * How long a `picky` command waits for its answer when it names no limit of its own. The limit follows what the Host may do before it
 * answers, so that the Host's own answer, a refusal with its reason included, always comes first: a command given up earlier is still
 * carried out, and the user who sends it again runs it twice.
 *
 * Numbers instead of imports: the Host's modules build every protocol schema when they load, on each CLI call.
 * `command-time-limit.test.ts` holds them against the Host's bounds.
 */
const DEFAULT_LIMIT_MS = 10_000;
/** A command for one Pickle waits while its child starts or its write lease moves, 40 s at most (`childStartingHoldMs`). */
const SESSION_COMMAND_LIMIT_MS = 60_000;
/** The desktop context (10 s), then the new child's start and the creation (60 s, `PICKLE_CREATION_TIMEOUT_MS`). */
const CREATION_LIMIT_MS = 75_000;
/** The Host looks for a complete list for 15 s (`listConsistencyMs`). */
const LIST_LIMIT_MS = 20_000;

export function commandTimeLimitMs(command: { type: string; [key: string]: unknown }): number {
  if (command.type === "createPickleFromExternal") return CREATION_LIMIT_MS;
  if (command.type === "listPickles") return LIST_LIMIT_MS;
  return typeof command.sessionId === "string" ? SESSION_COMMAND_LIMIT_MS : DEFAULT_LIMIT_MS;
}
