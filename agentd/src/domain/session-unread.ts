import type { PickyAgentSession, SessionStatus } from "../protocol.js";
import { isAsyncRestartPlaceholder } from "./session-supervisor-projection-policy.js";

/**
 * Statuses the user is expected to look at: a finished reply, a failure, or a
 * question waiting for an answer.
 */
const ATTENTION_STATUSES: ReadonlySet<SessionStatus> = new Set(["completed", "failed", "waiting_for_input"]);

type UnreadInput = Pick<PickyAgentSession, "status" | "unread" | "archived" | "lastSummary" | "asyncWorkSummary">;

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
 * - A daemon restart is not a new result. Startup recovery holds an async
 *   Pickle as blocked until its new runtime reconciles, then restores the
 *   outcome of the cycle it had already finished; that return keeps the mark
 *   the session was saved with. The app never saw these restart states, and
 *   counting the return marked every settled Pickle unread after a restart.
 * - Otherwise the mark carries over, so a user's "read" survives later commits.
 *
 * A session created in an attention status is not unread: the commit pipeline
 * only consults this for an existing session, mirroring the app, which skipped
 * sessions it first saw already settled.
 */
export function unreadAfterCommit(before: UnreadInput, proposed: UnreadInput): true | undefined {
  if (proposed.archived === true) return undefined;
  if (returnsFromRestartRecovery(before, proposed)) return proposed.unread === true ? true : undefined;
  const attentionNow = ATTENTION_STATUSES.has(proposed.status);
  if (attentionNow && proposed.status !== before.status) return true;
  if (!attentionNow && ATTENTION_STATUSES.has(before.status)) return undefined;
  return proposed.unread === true ? true : undefined;
}

/** `before` is the restart placeholder and `proposed` the outcome its last finished cycle already had. */
function returnsFromRestartRecovery(before: UnreadInput, proposed: UnreadInput): boolean {
  const finished = before.asyncWorkSummary?.episode;
  return isAsyncRestartPlaceholder(before) && finished?.finalizedCycleId !== undefined
    && proposed.asyncWorkSummary?.episode?.finalizedCycleId === finished.finalizedCycleId
    && proposed.status === finished.outcome;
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
