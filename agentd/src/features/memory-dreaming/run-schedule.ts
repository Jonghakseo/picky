import { MAX_PENDING_ARCHIVES, MAX_PENDING_COMPACTIONS } from "./cleanup-plan.js";
import type { PersistedDreamingState } from "./dreaming-store.js";
import type { DreamSchedule } from "./schema.js";

const HOUR_MS = 60 * 60_000;
/** Automatic cleanup runs at most this often; after failures the wait doubles (6h, 12h, 24h). */
export const RUN_INTERVAL_MS = 6 * HOUR_MS;
/** Automatic cleanup waits until nothing happened in any conversation for this long and no Pickle is working. */
export const IDLE_MS = 30 * 60_000;
/** After this many automatic failures in a row, automatic cleanup tries again only at the deadline. */
export const MAX_CONSECUTIVE_FAILURES = 3;
/** This long after the last run ended, whatever its outcome, the next one starts at the next check if anything is queued. */
export const RUN_DEADLINE_MS = 24 * HOUR_MS;
export const TICK_MS = 10 * 60_000;

/**
 * When the next automatic run may and must start, from the stored state alone. A state that never ran counts from
 * when its first conversation was queued (`firstQueuedAt`).
 *
 * Until the deadline a run needs: the interval passed, no proposal waiting for review, no pause after failures, and a
 * quiet Picky. A full queue drops the last of these, since the next summary would push one out unread. The deadline
 * drops them all. Neither starts a run with nothing queued, or while the user has cleanup off.
 */
export function runTimes(state: PersistedDreamingState): { notBefore: number; dueAt: number } {
  const wait = RUN_INTERVAL_MS * 2 ** Math.min(state.consecutiveFailures, MAX_CONSECUTIVE_FAILURES - 1);
  if (state.lastRun) {
    const last = Date.parse(state.lastRun.finishedAt);
    return { notBefore: last + wait, dueAt: last + RUN_DEADLINE_MS };
  }
  return { notBefore: 0, dueAt: state.firstQueuedAt ? Date.parse(state.firstQueuedAt) + RUN_DEADLINE_MS : Number.POSITIVE_INFINITY };
}

export function isPaused(state: PersistedDreamingState): boolean {
  return state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES;
}

/** A queue is at its limit: the next summary would push its oldest one out unread. */
export function isQueueFull(state: PersistedDreamingState): boolean {
  return state.pendingCompactions.length >= MAX_PENDING_COMPACTIONS || state.pendingArchives.length >= MAX_PENDING_ARCHIVES;
}

/**
 * What an automatic run is waiting for, for the Hub. Needs no look at the conversations: once nothing else holds a
 * run back, quiet is the only thing left. `runBy` includes the time until the check that notices the deadline.
 */
export function scheduleOf(state: PersistedDreamingState, now: number): DreamSchedule {
  if (state.pendingCompactions.length + state.pendingArchives.length === 0) return { waitingFor: "conversations", notBefore: null, runBy: null };
  const { notBefore, dueAt } = runTimes(state);
  const runBy = Number.isFinite(dueAt) ? new Date(dueAt + TICK_MS).toISOString() : null;
  const waiting = (waitingFor: DreamSchedule["waitingFor"], after: string | null = null): DreamSchedule => ({ waitingFor, notBefore: after, runBy });
  if (now >= dueAt) return waiting("nextCheck");
  if (state.proposal) return waiting("review");
  if (isPaused(state)) return waiting("retry");
  if (now < notBefore) return waiting("interval", new Date(notBefore).toISOString());
  return waiting(isQueueFull(state) ? "nextCheck" : "quiet");
}
