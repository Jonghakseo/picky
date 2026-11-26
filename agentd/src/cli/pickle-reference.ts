import type { PickyAgentSession } from "../protocol.js";

/**
 * How a `<pickle>` argument names a Pickle, in this order:
 * 1. its exact session id (archived Pickles too);
 * 2. `latest`: the Pickle that is not archived with the most recent `updatedAt`, never `callerSessionId`, the Pickle the call
 *    comes from (it is the most recently updated one while it runs);
 * 3. a title: the one Pickle that is not archived whose title equals the argument ignoring case and surrounding spaces, or,
 *    when none does, the one whose title contains it ignoring case.
 * Several matches are never narrowed down to one: the caller lists them and asks again. Archived Pickles are named by id only.
 */
export type PickleReferenceResult<S> =
  | { kind: "found"; session: S }
  | { kind: "none" }
  | { kind: "ambiguous"; candidates: S[] };

type ReferenceSession = Pick<PickyAgentSession, "id" | "title" | "updatedAt" | "archived">;

export const LATEST_PICKLE_REFERENCE = "latest";

export function resolvePickleReference<S extends ReferenceSession>(reference: string, sessions: readonly S[], callerSessionId?: string): PickleReferenceResult<S> {
  const byId = sessions.find((session) => session.id === reference);
  if (byId) return { kind: "found", session: byId };
  const visible = sessions.filter((session) => session.archived !== true);
  if (reference === LATEST_PICKLE_REFERENCE) {
    const latest = visible.filter((session) => session.id !== callerSessionId).reduce<S | undefined>((best, session) => (best === undefined || session.updatedAt > best.updatedAt ? session : best), undefined);
    return latest ? { kind: "found", session: latest } : { kind: "none" };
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

/** The error for no match. `latest` and titles never name an archived Pickle, so the line says how to name one. */
export function pickleNotFoundMessage(reference: string): string {
  return `Pickle session not found: ${reference}. Archived Pickles are named by session id; \`picky pickle-list --archived\` lists them.`;
}
