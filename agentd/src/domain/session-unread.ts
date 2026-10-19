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
 *   Pickle as blocked until its new runtime reconciles. Leaving that
 *   placeholder, whether for the settled outcome or for a question, keeps the
 *   mark the session was saved with unless a newly finished cycle arrives. The
 *   app never saw these restart states, and counting the return marked every
 *   settled Pickle unread after a restart.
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
  if (attentionNow && proposed.status !== before.status) return true;
  if (!attentionNow && ATTENTION_STATUSES.has(before.status)) return undefined;
  return kept;
}

/** `before` is the restart placeholder and `proposed` leaves it without a newly finished cycle. */
function returnsFromRestartRecovery(before: UnreadInput, proposed: UnreadInput): boolean {
  return isAsyncRestartPlaceholder(before)
    && proposed.asyncWorkSummary?.episode?.finalizedCycleId === before.asyncWorkSummary?.episode?.finalizedCycleId;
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
