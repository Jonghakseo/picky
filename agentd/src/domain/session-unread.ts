import type { PickyAgentSession, SessionStatus } from "../protocol.js";
import { isAsyncRestartPlaceholder } from "./session-supervisor-projection-policy.js";

/**
 * Statuses the user is expected to look at: a finished reply, a failure, or a
 * question waiting for an answer.
 */
const ATTENTION_STATUSES: ReadonlySet<SessionStatus> = new Set(["completed", "failed", "waiting_for_input"]);

type UnreadInput = Pick<PickyAgentSession, "status" | "unread" | "archived" | "lastSummary" | "asyncWorkSummary" | "agentCycle" | "muteCompletionUnread">;

/**
 * The session's unread mark after a commit, decided by the daemon that owns the
 * session so the Mac app, the phone, and the CLI read one value
 * (docs/multi-platform-plan.md section 5.3). `undefined` means read.
 *
 * Same rules the Mac app applied in memory before step 1b
 * (`PickySessionViewModel.updateUnreadStateIfNeeded`):
 * - Moving into an attention status marks the session unread, including a move
 *   between two attention statuses (an answered question that then fails).
 * - Leaving the attention statuses clears it, for example when a follow-up turn
 *   puts the session back to work.
 * - An archived session is never unread.
 * - A Pickle whose completion dot the user muted (`muteCompletionUnread`) is
 *   not marked when it completes. A failure or a question still marks it: both
 *   wait on the user.
 * - A daemon restart is not a new result. Startup recovery holds an async
 *   Pickle as blocked until its new runtime reconciles. Leaving that
 *   placeholder for the outcome of a cycle that had already finished keeps the
 *   mark the session was saved with. The finished cycle is the episode's
 *   finalized one, or the settled cycle itself for a session whose episode
 *   never recorded it. A question or failure after the restart, or a newly
 *   finished cycle, is a new result and is marked. The app never saw the
 *   restart states, and counting the return marked every settled Pickle unread
 *   after a restart.
 * - Otherwise a commit may keep or clear the mark but never set it: only a
 *   move into an attention status does. A turn that ends while background work
 *   keeps the Pickle running proposes a mark the aggregation must not keep;
 *   the mark appears when that work settles. A user's "read" also survives
 *   later commits.
 *
 * A session created in an attention status is not unread: the commit pipeline
 * only consults this for an existing session, mirroring the app, which skipped
 * sessions it first saw already settled.
 */
export function unreadAfterCommit(before: UnreadInput, proposed: UnreadInput): true | undefined {
  if (proposed.archived === true) return undefined;
  const kept = before.unread === true && proposed.unread === true ? true : undefined;
  if (returnsFromRestartRecovery(before, proposed)) return kept;
  const attentionNow = ATTENTION_STATUSES.has(proposed.status);
  if (attentionNow && proposed.status !== before.status) return proposed.status === "completed" && proposed.muteCompletionUnread === true ? undefined : true;
  if (!attentionNow && ATTENTION_STATUSES.has(before.status)) return undefined;
  return kept;
}

/** The cycle whose answer the session already holds: the episode's finalized one, else the settled cycle itself. */
function finishedAnswer(session: UnreadInput): { cycleId: string; outcome: SessionStatus } | undefined {
  const episode = session.asyncWorkSummary?.episode;
  if (episode?.finalizedCycleId !== undefined && episode.outcome) return { cycleId: episode.finalizedCycleId, outcome: episode.outcome };
  const cycle = session.agentCycle;
  return cycle?.phase === "settled" && cycle.outcome ? { cycleId: cycle.cycleId, outcome: cycle.outcome } : undefined;
}

/** `before` is the restart placeholder and `proposed` the outcome its last finished cycle already had. */
function returnsFromRestartRecovery(before: UnreadInput, proposed: UnreadInput): boolean {
  if (!isAsyncRestartPlaceholder(before)) return false;
  const finished = finishedAnswer(before);
  return finished !== undefined && finishedAnswer(proposed)?.cycleId === finished.cycleId && proposed.status === finished.outcome;
}

/**
 * `proposed` with its unread mark settled by `unreadAfterCommit`. Returns the
 * same object when the mark does not change, so a no-op commit stays a no-op.
 */
export function withUnreadAfterCommit<T extends UnreadInput>(before: UnreadInput, proposed: T): T {
  const next = unreadAfterCommit(before, proposed);
  const current = proposed.unread === true ? true : undefined;
  if (next === current) return proposed;
  const { unread: _previous, ...rest } = proposed;
  return (next ? { ...rest, unread: next } : rest) as T;
}

/**
 * The patch for the per-Pickle "mark as unread when complete" toggle. Muting also clears the dot the last completion
 * already left, so the toggle takes effect at once; a failure's or a question's dot stays.
 */
export function muteCompletionUnreadPatch(session: Pick<PickyAgentSession, "unread" | "status">, muted: boolean): Partial<PickyAgentSession> {
  const clearsDot = muted && session.unread === true && session.status === "completed";
  return { muteCompletionUnread: muted ? true : undefined, ...(clearsDot ? { unread: undefined } : {}) };
}
