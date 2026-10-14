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

export interface PickleListCursor {
  /** Short hashes of the ids shown on the first page. */
  lead: string[];
  /** Last row of the previous creation-ordered page; absent right after the first page. */
  anchor?: { createdAt: string; id: string };
}

export class PickleListCursorError extends Error {}

interface CursorPayload {
  v: 2;
  f: string;
  l: string[];
  c?: string;
  i?: string;
}

const CURSOR_MAX_CHARS = 8_192;
const LEAD_HASH_CHARS = 8;
/** First pages longer than this start the creation-order walk directly, keeping cursors short. */
const LEAD_MAX = 200;
const INVALID_CURSOR = "--cursor is not a valid pickle-list cursor";

/**
 * Order for every page after the first: creation time, newest first, with the
 * session id as a tie-breaker. Creation time never changes, so a cursor keyed
 * on it neither repeats nor skips a row that exists for the whole walk, even
 * while running Pickles move in the app's recent-activity order.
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

export function decodePickleListCursor(token: string, fingerprint: string): PickleListCursor {
  if (token.length === 0 || token.length > CURSOR_MAX_CHARS) throw new PickleListCursorError(INVALID_CURSOR);
  let payload: Partial<CursorPayload>;
  try {
    payload = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as Partial<CursorPayload>;
  } catch {
    throw new PickleListCursorError(INVALID_CURSOR);
  }
  const hasAnchor = typeof payload?.c === "string" && typeof payload.i === "string";
  const hasNoAnchor = payload?.c === undefined && payload?.i === undefined;
  if (payload?.v !== 2 || typeof payload.f !== "string" || !isLeadList(payload.l) || !(hasAnchor || hasNoAnchor)) {
    throw new PickleListCursorError(INVALID_CURSOR);
  }
  if (payload.f !== fingerprint) {
    throw new PickleListCursorError("--cursor was issued for different --archived/--include-archived/--query options; repeat the original options");
  }
  return { lead: payload.l, anchor: hasAnchor ? { createdAt: payload.c!, id: payload.i! } : undefined };
}

/**
 * The first page keeps the caller's order (the app sends recent activity
 * first), so the most relevant Pickles stay on top. Later pages walk the
 * remaining Pickles in creation order and skip the first page's ids, which
 * the cursor carries as short hashes.
 */
export function pagePickleList<T extends PickyAgentSession>(
  matching: T[],
  options: { limit: number; cursor?: PickleListCursor; fingerprint: string },
): PickleListPage<T> {
  const cursor = options.cursor ?? (options.limit > LEAD_MAX && matching.length > options.limit ? { lead: [] } : undefined);
  if (!cursor) {
    const sessions = matching.slice(0, options.limit);
    const hasMore = sessions.length < matching.length;
    return {
      sessions,
      total: matching.length,
      startIndex: 0,
      nextCursor: hasMore ? encodeCursor({ v: 2, f: options.fingerprint, l: sessions.map((session) => leadHash(session.id)) }) : null,
    };
  }

  const lead = new Set(cursor.lead);
  const leadShown = matching.filter((session) => lead.has(leadHash(session.id))).length;
  const remaining = matching.filter((session) => !lead.has(leadHash(session.id))).sort(comparePickleListOrder);
  const anchor = cursor.anchor;
  const offset = anchor ? remaining.filter((session) => comparePickleListOrder(session, anchorSession(anchor)) <= 0).length : 0;
  const sessions = remaining.slice(offset, offset + options.limit);
  const hasMore = offset + sessions.length < remaining.length;
  const last = sessions.at(-1);
  return {
    sessions,
    total: matching.length,
    startIndex: leadShown + offset,
    nextCursor: hasMore && last
      ? encodeCursor({ v: 2, f: options.fingerprint, l: cursor.lead, c: last.createdAt, i: last.id })
      : null,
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

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function leadHash(id: string): string {
  return createHash("sha256").update(id).digest("base64url").slice(0, LEAD_HASH_CHARS);
}

function isLeadList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= LEAD_MAX && value.every((entry) => typeof entry === "string" && entry.length === LEAD_HASH_CHARS);
}

function anchorSession(anchor: { createdAt: string; id: string }): PickyAgentSession {
  return { createdAt: anchor.createdAt, id: anchor.id } as PickyAgentSession;
}

function createdAtMillis(session: Pick<PickyAgentSession, "createdAt">): number {
  const parsed = Date.parse(session.createdAt);
  return Number.isFinite(parsed) ? parsed : 0;
}
