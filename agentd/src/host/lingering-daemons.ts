import type { MaybePromise } from "../platform/process-control.js";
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
 *
 * A recorded pid may belong to another program by now, so a process is only treated as ours when its command line runs a daemon entry
 * of this support folder: this Host's own entry, an entry under `<support>/Runtime/`, or the entry of a Picky.app bundle
 * (`isOurDaemon`). That is checked when the drop is found and again right before the process is signalled.
 */
export const DEFAULT_LINGERING_WAIT_MS = 10_000;

/** The drops whose process still runs one of our daemons; a dead pid or another program's is left alone. */
export function lingeringEntries(
  decisions: readonly AdoptionDecision[],
  effects: { isPidAlive: (pid: number) => boolean; isOurDaemon: (entry: RegistryEntry) => boolean },
): RegistryEntry[] {
  return decisions.flatMap((decision) => {
    if (decision.action !== "drop" || decision.reason === "pid-not-running") return [];
    return effects.isPidAlive(decision.entry.pid) && effects.isOurDaemon(decision.entry) ? [decision.entry] : [];
  });
}

/** `lingeringEntries` where asking a process takes time (Windows); the processes are asked side by side. */
export async function findLingeringEntries(
  decisions: readonly AdoptionDecision[],
  effects: Pick<LingeringEffects, "isPidAlive" | "isOurDaemon">,
): Promise<RegistryEntry[]> {
  const running = lingeringEntries(decisions, { isPidAlive: effects.isPidAlive, isOurDaemon: () => true });
  const ours = await Promise.all(running.map((entry) => effects.isOurDaemon(entry)));
  return running.filter((_, index) => ours[index]);
}

/** Whether a command line runs a daemon entry of this support folder (see the comment above). POSIX only: `daemon-identity.ts`. */
export function runsOurDaemonEntry(command: string, places: { daemonEntry: string; supportDir: string }): boolean {
  const entry = /(\S*(?:[/\\]dist[/\\]index\.js|[/\\]src[/\\]index\.ts))(?:\s|$)/;
  if (command.includes(places.daemonEntry)) return true;
  const runtimeEntry = `${places.supportDir}/Runtime/`;
  if (command.includes(runtimeEntry) && /[/\\]agentd[/\\]dist[/\\]index\.js(?:\s|$)/.test(command)) return true;
  return /\.app\/Contents\/Resources\/agentd\/dist\/index\.js(?:\s|$)/.test(command) && entry.test(command);
}

export interface LingeringEffects {
  isPidAlive: (pid: number) => boolean;
  /** Checked again right before a signal: the pid may have ended and been reused while it was waited for. */
  isOurDaemon: (entry: RegistryEntry) => MaybePromise<boolean>;
  /** SIGTERM, then SIGKILL after the supervisor's grace; registers the process with the supervisor before it returns its promise. */
  terminate: (entry: RegistryEntry) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void;
}

/** The lingering daemons a starting Host waits for. `stopNow` hands every one still waited for to the supervisor at once. */
export class LingeringDaemons {
  private readonly waiting = new Set<RegistryEntry>();
  /** Stops whose process is still being checked, so the supervisor does not know them yet (Windows). */
  private readonly checking = new Set<Promise<void>>();
  private stopping = false;

  constructor(private readonly effects: LingeringEffects, private readonly pollMs = 100) {}

  /** Waits up to `waitMs` for the process to end by itself, then stops it. */
  async settle(entry: RegistryEntry, waitMs: number): Promise<void> {
    if (this.stopping) return this.stop(entry);
    this.waiting.add(entry);
    const deadline = Date.now() + waitMs;
    try {
      while (this.effects.isPidAlive(entry.pid)) {
        // `stopNow` took it over.
        if (!this.waiting.has(entry)) return;
        if (Date.now() >= deadline) {
          this.waiting.delete(entry);
          await this.stop(entry);
          return;
        }
        await this.effects.sleep(this.pollMs);
      }
      this.effects.log?.("lingering daemon ended", { role: entry.role, pid: entry.pid });
    } finally {
      this.waiting.delete(entry);
    }
  }

  /**
   * The Host is stopping: every daemon still waited for is stopped now, and is in the supervisor's list by the time this returns (on
   * Windows, once `handedOver` resolves, which a hung daemon holds up for half a second), so the supervisor's shutdown waits for it and a daemon of another build never outlives the
   * Host that found it.
   */
  stopNow(): void {
    this.stopping = true;
    for (const entry of [...this.waiting]) {
      this.waiting.delete(entry);
      void this.stop(entry);
    }
  }

  /** Resolves when the supervisor has every daemon a stop was asked for; at once where checking a process takes no time. */
  async handedOver(): Promise<void> {
    await Promise.all(this.checking);
  }

  private async stop(entry: RegistryEntry): Promise<void> {
    if (!this.effects.isPidAlive(entry.pid)) return;
    const ours = this.effects.isOurDaemon(entry);
    if (typeof ours === "boolean") {
      if (ours) await this.terminate(entry);
      return;
    }
    let terminated: Promise<void> | undefined;
    const checked = ours.then((answer) => { if (answer) terminated = this.terminate(entry); });
    this.checking.add(checked);
    try {
      await checked;
    } finally {
      this.checking.delete(checked);
    }
    await terminated;
  }

  private terminate(entry: RegistryEntry): Promise<void> {
    this.effects.log?.("lingering daemon stopped", { role: entry.role, pid: entry.pid });
    return this.effects.terminate(entry);
  }
}
