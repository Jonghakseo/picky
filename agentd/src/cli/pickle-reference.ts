import type { PickyAgentSession } from "../protocol.js";

/**
 * How a `<pickle>` argument names a Pickle, in this order:
 * 1. its exact session id (archived Pickles too);
 * 2. `latest`: the Pickle that is not archived and was created last (`createdAt`), so it does not move while Pickles run. When
 *    that is `callerSessionId`, the Pickle the call comes from, nothing is picked in its place (`self`): the caller names another
 *    Pickle by id or title;
 * 3. a title: the one Pickle that is not archived whose title equals the argument ignoring case and surrounding spaces, or,
 *    when none does, the one whose title contains it ignoring case.
 * Several matches are never narrowed down to one: the caller lists them and asks again. Archived Pickles are named by id only.
 */
export type PickleReferenceResult<S> =
  | { kind: "found"; session: S }
  | { kind: "none" }
  | { kind: "ambiguous"; candidates: S[] }
  | { kind: "self"; session: S };

type ReferenceSession = Pick<PickyAgentSession, "id" | "title" | "createdAt" | "archived">;

export const LATEST_PICKLE_REFERENCE = "latest";

export function resolvePickleReference<S extends ReferenceSession>(reference: string, sessions: readonly S[], callerSessionId?: string): PickleReferenceResult<S> {
  const byId = sessions.find((session) => session.id === reference);
  if (byId) return { kind: "found", session: byId };
  const visible = sessions.filter((session) => session.archived !== true);
  if (reference === LATEST_PICKLE_REFERENCE) {
    const latest = visible.reduce<S | undefined>((best, session) => (best === undefined || session.createdAt > best.createdAt ? session : best), undefined);
    if (!latest) return { kind: "none" };
    return latest.id === callerSessionId ? { kind: "self", session: latest } : { kind: "found", session: latest };
  }
  const wanted = reference.trim().toLowerCase();
  if (!wanted) return { kind: "none" };
  const exact = visible.filter((session) => session.title.trim().toLowerCase() === wanted);
  if (exact.length > 0) return pick(exact);
  return pick(visible.filter((session) => session.title.toLowerCase().includes(wanted)));
}

function pick<S>(matches: S[]): PickleReferenceResult<S> {
  if (matches.length === 0) return { kind: "none" };
  if (matches.length === 1) return { kind: "found", session: matches[0]! };
  return { kind: "ambiguous", candidates: matches };
}

/** The error for several matches: one `<id>\t<title>` line per candidate. */
export function ambiguousPickleMessage(reference: string, candidates: readonly Pick<PickyAgentSession, "id" | "title">[]): string {
  const lines = candidates.map((session) => `${session.id}\t${session.title.replaceAll(/\s+/g, " ").trim()}`);
  return `Several Pickles match "${reference}"; pass one of these ids:\n${lines.join("\n")}`;
}

/** The error for `latest` when it is the Pickle the call comes from. */
export function latestIsCallerMessage(sessionId: string): string {
  return `${LATEST_PICKLE_REFERENCE} is the Pickle this command runs in (${sessionId}); name another Pickle by its id or title.`;
}

/** The line written to standard error when `reference` was not the session's id, so the caller sees which Pickle it named. */
export function resolvedReferenceNote(reference: string, session: Pick<PickyAgentSession, "id" | "title">): string {
  const name = reference === LATEST_PICKLE_REFERENCE ? LATEST_PICKLE_REFERENCE : JSON.stringify(reference);
  return `picky: ${name} is ${session.id} (${session.title.replaceAll(/\s+/g, " ").trim()})`;
}

/** The error for no match. `latest` and titles never name an archived Pickle, so the line says how to name one. */
export function pickleNotFoundMessage(reference: string): string {
  return `Pickle session not found: ${reference}. Archived Pickles are named by session id; \`picky pickle-list --archived\` lists them.`;
}
