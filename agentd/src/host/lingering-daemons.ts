import type { AdoptionDecision } from "./adoption.js";
import type { RegistryEntry } from "./registry.js";

/**
 * Daemons a starting Host found recorded and did not adopt, whose processes still run: another build's (the Host that started them
 * crashed after a version change), another app run's, or one that did not answer as recorded. Left running, such a primary would share
 * the session store with the one this Host starts, and such a child would write its session beside the child this Host starts for it.
 *
 * A retiring Host stops its daemons before it exits (`retireHost`), so this only happens after a crash. The starting Host gives them
 * `waitMs` to end by themselves (an app run's daemons follow their app within a second; an idle orphan ends by its own rule), then
 * stops them the way it stops a daemon that never became ready. Commands and the primary's start wait for this, so nothing new starts
 * beside them. A daemon cut off here is recovered like any interrupted Pickle.
 */
export const DEFAULT_LINGERING_WAIT_MS = 10_000;

/** The drops whose process may still be one of our daemons; a dead pid or a recycled one is left alone. */
export function lingeringEntries(
  decisions: readonly AdoptionDecision[],
  effects: { isPidAlive: (pid: number) => boolean; isAnyDaemonProcess: (pid: number) => boolean },
): RegistryEntry[] {
  return decisions.flatMap((decision) => {
    if (decision.action !== "drop" || decision.reason === "pid-not-running") return [];
    const { pid } = decision.entry;
    return effects.isPidAlive(pid) && effects.isAnyDaemonProcess(pid) ? [decision.entry] : [];
  });
}

export interface LingeringEffects {
  isPidAlive: (pid: number) => boolean;
  /** SIGTERM, then SIGKILL after the supervisor's grace; resolves once the process is gone. */
  terminate: (entry: RegistryEntry) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void;
}

/** Waits up to `waitMs` for the process to end by itself, then stops it. */
export async function settleLingering(entry: RegistryEntry, waitMs: number, effects: LingeringEffects, pollMs = 100): Promise<void> {
  const deadline = Date.now() + waitMs;
  while (effects.isPidAlive(entry.pid)) {
    if (Date.now() >= deadline) {
      effects.log?.("lingering daemon stopped", { role: entry.role, pid: entry.pid });
      await effects.terminate(entry);
      return;
    }
    await effects.sleep(pollMs);
  }
  effects.log?.("lingering daemon ended", { role: entry.role, pid: entry.pid });
}
