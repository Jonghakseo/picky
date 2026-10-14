import { createHash } from "node:crypto";
import type { PickyAgentSession } from "../protocol.js";

export type PickleListScope = "active" | "archived" | "all";

export interface PickleListPage<T extends PickyAgentSession> {
  /** Sessions on this page, in list order. */
  sessions: T[];
  /** Every session matching the scope and query at the moment of this call, across all pages. */
  total: number;
  /** Zero-based position of the first row of this page within the matching set. */
  startIndex: number;
  /** Opaque token for the next page, or null when this page reaches the end of the list. */
  nextCursor: string | null;
}

export class PickleListCursorError extends Error {}

interface CursorPayload {
  v: 1;
  f: string;
  c: string;
  i: string;
}

const CURSOR_MAX_CHARS = 2_048;

/**
 * Pickle lists are paged by creation time, newest first, with the session id
 * as a tie-breaker. The app snapshot is ordered by `updatedAt`, which moves
 * running Pickles between pages; creation time never changes, so a cursor
 * keyed on it neither repeats nor skips a row that exists for the whole walk.
 */
export function comparePickleListOrder(left: PickyAgentSession, right: PickyAgentSession): number {
  const byCreated = createdAtMillis(right) - createdAtMillis(left);
  if (byCreated !== 0) return byCreated;
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export function pickleListFilterFingerprint(scope: PickleListScope, query: string | undefined): string {
  const normalizedQuery = query?.trim().toLowerCase() ?? "";
  return createHash("sha256").update(`${scope}\n${normalizedQuery}`).digest("base64url").slice(0, 12);
}

export function decodePickleListCursor(token: string, fingerprint: string): { createdAt: string; id: string } {
  if (token.length === 0 || token.length > CURSOR_MAX_CHARS) throw new PickleListCursorError("--cursor is not a valid pickle-list cursor");
  let payload: Partial<CursorPayload>;
  try {
    payload = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as Partial<CursorPayload>;
  } catch {
    throw new PickleListCursorError("--cursor is not a valid pickle-list cursor");
  }
  if (payload?.v !== 1 || typeof payload.f !== "string" || typeof payload.c !== "string" || typeof payload.i !== "string") {
    throw new PickleListCursorError("--cursor is not a valid pickle-list cursor");
  }
  if (payload.f !== fingerprint) {
    throw new PickleListCursorError("--cursor was issued for different --archived/--include-archived/--query options; repeat the original options");
  }
  return { createdAt: payload.c, id: payload.i };
}

function encodePickleListCursor(session: PickyAgentSession, fingerprint: string): string {
  const payload: CursorPayload = { v: 1, f: fingerprint, c: session.createdAt, i: session.id };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/** Orders the already-filtered sessions and cuts the page that follows `cursor`. */
export function pagePickleList<T extends PickyAgentSession>(
  matching: T[],
  options: { limit: number; cursor?: { createdAt: string; id: string }; fingerprint: string },
): PickleListPage<T> {
  const ordered = [...matching].sort(comparePickleListOrder);
  const anchor = options.cursor;
  const startIndex = anchor
    ? ordered.filter((session) => comparePickleListOrder(session, anchorSession(anchor)) <= 0).length
    : 0;
  const sessions = ordered.slice(startIndex, startIndex + options.limit);
  const hasMore = startIndex + sessions.length < ordered.length;
  const last = sessions.at(-1);
  return {
    sessions,
    total: ordered.length,
    startIndex,
    nextCursor: hasMore && last ? encodePickleListCursor(last, options.fingerprint) : null,
  };
}

export function describePickleListScope(scope: PickleListScope): string {
  switch (scope) {
    case "active": return "not archived";
    case "archived": return "archived only";
    case "all": return "archived included";
  }
}

/**
 * One trailing line that states the count basis and how to continue. It starts
 * with `#` so row parsers can skip it; rows never start with `#` because the
 * first column is a session id.
 */
export function formatPickleListFooter(page: PickleListPage<PickyAgentSession>, scope: PickleListScope, queryApplied: boolean): string {
  const basis = `scope=${scope} (${describePickleListScope(scope)})${queryApplied ? " query=applied" : ""}`;
  const range = page.sessions.length > 0
    ? `showing=${page.startIndex + 1}-${page.startIndex + page.sessions.length}`
    : "showing=none";
  const next = page.nextCursor
    ? `next: repeat the same options with --cursor ${page.nextCursor}`
    : "end of list";
  return `# total=${page.total} ${basis} ${range}; ${next}`;
}

function anchorSession(anchor: { createdAt: string; id: string }): PickyAgentSession {
  return { createdAt: anchor.createdAt, id: anchor.id } as PickyAgentSession;
}

function createdAtMillis(session: Pick<PickyAgentSession, "createdAt">): number {
  const parsed = Date.parse(session.createdAt);
  return Number.isFinite(parsed) ? parsed : 0;
}
