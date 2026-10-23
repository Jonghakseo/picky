import type { PickyAgentSession } from "../protocol.js";

/**
 * How many finished operations a session keeps in `asyncControlJournal` (and the matching
 * `asyncControl.operations`). The journal answers three questions, and only the first needs
 * more than the latest entries:
 *
 * - Retries by request id. An archive writes at most three entries (`:prepare`, `:execute`,
 *   `:cancel`), a stop or a reconcile one, and the session's queue runs them one at a time, so
 *   a client retrying a request it never heard back from finds it among the last few entries.
 *   64 spans more than twenty archive cycles in a row.
 * - Release evidence: the entry the stored release approval names. It is kept by identity.
 * - Recovery: an unfinished entry, or one whose resolver is still needed. Both are kept by rule.
 *
 * Unfinished entries are never counted against the window, so the hard cap in the coordinator
 * only guards a session that is already full of them.
 */
export const FINISHED_ASYNC_CONTROL_RETENTION = 64;

type Journal = NonNullable<PickyAgentSession["asyncControlJournal"]>;
type JournalEntry = Journal[number];

/** An entry that still fences input or recovery: accepted, or blocked and not yet resolved. */
function unfinished(entry: JournalEntry, journal: Journal): boolean {
  const { outcome } = entry.result;
  if (outcome === "accepted") return true;
  if (outcome !== "blocked_cleanup" && outcome !== "blocked_delivery") return false;
  return !(entry.resolvedBy && journal.some((other) => other.result.operationId === entry.resolvedBy && other.result.outcome === "settled"));
}

/**
 * Drops the oldest finished journal entries and their operation records, past the retained
 * window. Keeps every unfinished entry, the entry the release approval references, the
 * resolver of every kept blocked entry, and the newest `retain` finished ones, in their
 * original order. Returns the same object when nothing is dropped, so applying it twice
 * changes nothing.
 */
export function retainAsyncControlRecords<S extends Pick<PickyAgentSession, "asyncControl" | "asyncControlJournal">>(session: S, retain = FINISHED_ASYNC_CONTROL_RETENTION): S {
  const journal = session.asyncControlJournal;
  if (!journal || journal.length <= retain) return session;
  const approved = session.asyncControl?.releasePrepared?.operationId;
  const pinned = new Set<string>();
  for (const entry of journal) {
    if (entry.result.operationId !== approved && !unfinished(entry, journal)) continue;
    pinned.add(entry.result.operationId);
    if (entry.resolvedBy) pinned.add(entry.resolvedBy);
  }
  const finished = journal.filter((entry) => !pinned.has(entry.result.operationId));
  const dropped = new Set(finished.slice(0, Math.max(0, finished.length - retain)).map((entry) => entry.result.operationId));
  if (dropped.size === 0) return session;
  const control = session.asyncControl;
  return {
    ...session,
    asyncControlJournal: journal.filter((entry) => !dropped.has(entry.result.operationId)),
    ...(control ? { asyncControl: { ...control, operations: control.operations.filter((operation) => !dropped.has(operation.operationId)) } } : {}),
  };
}

/** How many journal entries `retainAsyncControlRecords` would leave; the coordinator's capacity guard counts these. */
export function retainedAsyncControlJournalLength(session: Pick<PickyAgentSession, "asyncControl" | "asyncControlJournal">): number {
  return retainAsyncControlRecords(session).asyncControlJournal?.length ?? 0;
}
