import type { HostWork } from "./lifecycle-protocol.js";

/** How long `hostStatus` waits for the primary's answer about the main agent before it reports none. */
export const MAIN_AGENT_WORK_TIMEOUT_MS = 2_000;

/** A stored status that means a turn runs or waits to run; undefined (unreadable) is not. */
export function isTurnStatus(status: string | undefined): boolean | undefined {
  return status === undefined ? undefined : status === "running" || status === "queued";
}

export interface HostWorkSources {
  /** Sessions whose child is alive (`HostSupervisor.liveChildren`). */
  liveChildSessionIds(): string[];
  /** Children the Host is still starting: a creation or a wake not answered yet. */
  startingChildren(): number;
  /** Requests the Host handed to the primary and still waits on. */
  pendingPrimaryRequests(): number;
  /** Commands the Host took and has not answered that start work no other source sees yet (`AcceptedWork`). */
  acceptedWork?(): { pickles: number; tasks: number };
  /** Whether the stored session says the Pickle is busy; undefined when it cannot be read. */
  isPickleRunning(sessionId: string): Promise<boolean | undefined>;
  /** The primary's answer; rejects when it is not reachable or slow. */
  mainAgentWork(): Promise<{ mainTurnRunning: boolean; runningTasks: number }>;
}

/**
 * The work running under this Host, for `hostStatus`. A primary that does not answer counts as idle: the Pickles are still counted.
 * `strict` (a retiring Host deciding whether it may exit) rejects instead, so a primary that is slow to answer is never taken for idle.
 */
export async function collectHostWork(sources: HostWorkSources, options: { strict?: boolean } = {}): Promise<HostWork> {
  const [pickles, main] = await Promise.all([
    Promise.all(sources.liveChildSessionIds().map((sessionId) => sources.isPickleRunning(sessionId).catch(() => undefined))),
    options.strict ? sources.mainAgentWork() : sources.mainAgentWork().catch(() => ({ mainTurnRunning: false, runningTasks: 0 })),
  ]);
  const accepted = sources.acceptedWork?.() ?? { pickles: 0, tasks: 0 };
  return {
    runningPickles: pickles.filter((running) => running === true).length + sources.startingChildren() + accepted.pickles,
    mainTurnRunning: main.mainTurnRunning,
    runningTasks: main.runningTasks + sources.pendingPrimaryRequests() + accepted.tasks,
  };
}
