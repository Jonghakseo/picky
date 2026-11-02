import type { PickyDatabase } from "../picky-db.js";
import type { PrRef, PrState } from "./pr-types.js";

/**
 * What the Host keeps about the pull requests it follows (docs/github-connector-plan.md 6): which Pickle follows which PR, the
 * per-PR switches, the guards' bookkeeping, the PRs a Pickle was unlinked from, and the ids of comments Pickles wrote. The Host is
 * the only writer. Sync like the other `picky.db` stores: every call is one small statement.
 */

export type FollowOrigin = "auto" | "manual";
export type ResponseMode = "ask" | "act";
export type HandlingState = "none" | "asking" | "acting";

export interface ActivityCounts {
  reviews: number;
  comments: number;
  ciFailures: number;
}

/** What is new on a PR since the user last looked or handed it over (the blue dot and the box at the top of the popover). */
export interface StoredActivity {
  counts: ActivityCounts;
  /** The part of `counts` already in a hand-off message. */
  sent: ActivityCounts;
  /** Who wrote the human reviews and comments, oldest first, each once. */
  actors: string[];
  failingJob?: string;
  /** How many heads in a row the same CI job failed, once it is more than one. */
  ciAttempts?: number;
  /** The first event of what is not handed over yet: the 2 minute window starts here. */
  firstAtMs: number;
  atMs: number;
  handling: HandlingState;
  handedAtMs?: number;
}

export interface FollowedPrRecord extends PrRef {
  sessionId: string;
  origin: FollowOrigin;
  /** The branch the auto link was made for; a changed branch looks the PR up again. */
  branch?: string;
  autoManage: boolean;
  responseMode: ResponseMode;
  state: PrState;
  /** After a merge or close: human comments are still taken until this time. */
  followUntilMs?: number;
  /** When the user last looked at or handed over the activity. */
  lastSeenAtMs?: number;
  lastWakeAtMs?: number;
  /** When each of the last 24 hours' hand-offs was made. */
  handoffTimesMs: number[];
  /** The head commit whose CI failure was last raised: a failure is raised once per head. */
  handedCiHead?: string;
  sameJobName?: string;
  sameJobFailCount: number;
  autoManagePaused: boolean;
  activity?: StoredActivity;
  /** Reviews and comments up to this time are accounted for. */
  cursorAtMs: number;
  followedAtMs: number;
}

export interface UnlinkedPr extends PrRef {
  sessionId: string;
  unlinkedAtMs: number;
  title?: string;
}

export interface GithubFollowStore {
  listFollowed(): FollowedPrRecord[];
  getFollowed(ref: PrRef): FollowedPrRecord | undefined;
  /** Inserts or replaces the record of the PR. */
  saveFollowed(record: FollowedPrRecord): void;
  removeFollowed(ref: PrRef): void;
  listUnlinked(sessionId?: string): UnlinkedPr[];
  isUnlinked(sessionId: string, ref: PrRef): boolean;
  addUnlinked(entry: UnlinkedPr): void;
  removeUnlinked(sessionId: string, ref: PrRef): void;
  recordOwnComment(id: string, atMs: number): void;
  hasOwnComment(id: string): boolean;
  pruneOwnComments(beforeMs: number): void;
}

export const OWN_COMMENT_KEEP_MS = 30 * 24 * 3_600_000;

export function newFollowedRecord(input: Pick<FollowedPrRecord, "repo" | "number" | "sessionId" | "origin"> & { branch?: string; state?: PrState; nowMs: number }): FollowedPrRecord {
  return {
    repo: input.repo,
    number: input.number,
    sessionId: input.sessionId,
    origin: input.origin,
    ...(input.branch === undefined ? {} : { branch: input.branch }),
    autoManage: false,
    responseMode: "ask",
    state: input.state ?? "open",
    handoffTimesMs: [],
    sameJobFailCount: 0,
    autoManagePaused: false,
    // What happened before the PR was followed is not news.
    cursorAtMs: input.nowMs,
    followedAtMs: input.nowMs,
  };
}

function lowerKey(ref: PrRef): string {
  return `${ref.repo.toLowerCase()}#${ref.number}`;
}

export class MemoryGithubFollowStore implements GithubFollowStore {
  private readonly followed = new Map<string, FollowedPrRecord>();
  private readonly unlinked = new Map<string, UnlinkedPr>();
  private readonly ownComments = new Map<string, number>();

  listFollowed(): FollowedPrRecord[] {
    return [...this.followed.values()].map(clone);
  }
  getFollowed(ref: PrRef): FollowedPrRecord | undefined {
    const record = this.followed.get(lowerKey(ref));
    return record ? clone(record) : undefined;
  }
  saveFollowed(record: FollowedPrRecord): void {
    this.followed.set(lowerKey(record), clone(record));
  }
  removeFollowed(ref: PrRef): void {
    this.followed.delete(lowerKey(ref));
  }
  listUnlinked(sessionId?: string): UnlinkedPr[] {
    return [...this.unlinked.values()].filter((entry) => sessionId === undefined || entry.sessionId === sessionId).map((entry) => ({ ...entry }));
  }
  isUnlinked(sessionId: string, ref: PrRef): boolean {
    return this.unlinked.has(`${sessionId}|${lowerKey(ref)}`);
  }
  addUnlinked(entry: UnlinkedPr): void {
    this.unlinked.set(`${entry.sessionId}|${lowerKey(entry)}`, { ...entry });
  }
  removeUnlinked(sessionId: string, ref: PrRef): void {
    this.unlinked.delete(`${sessionId}|${lowerKey(ref)}`);
  }
  recordOwnComment(id: string, atMs: number): void {
    this.ownComments.set(id, atMs);
  }
  hasOwnComment(id: string): boolean {
    return this.ownComments.has(id);
  }
  pruneOwnComments(beforeMs: number): void {
    for (const [id, atMs] of this.ownComments) if (atMs < beforeMs) this.ownComments.delete(id);
  }
}

function clone(record: FollowedPrRecord): FollowedPrRecord {
  return structuredClone(record);
}

interface FollowedRow {
  repo: string;
  number: number;
  session_id: string;
  origin: string;
  branch: string | null;
  auto_manage: number;
  response_mode: string;
  state: string;
  follow_until: number | null;
  last_seen_at: number | null;
  last_wake_at: number | null;
  handoffs_24h: string;
  handed_ci_head: string | null;
  same_job_name: string | null;
  same_job_fail_count: number;
  auto_manage_paused: number;
  activity: string | null;
  cursor_at: number;
  followed_at: number;
}

export class SqliteGithubFollowStore implements GithubFollowStore {
  constructor(private readonly database: PickyDatabase) {}

  listFollowed(): FollowedPrRecord[] {
    return rowsOf<FollowedRow>(this.database.db.prepare("SELECT * FROM github_followed_pr ORDER BY followed_at, repo, number").all()).map(fromRow);
  }

  getFollowed(ref: PrRef): FollowedPrRecord | undefined {
    const row = this.database.db.prepare("SELECT * FROM github_followed_pr WHERE repo = ? AND number = ?").get(ref.repo, ref.number) as FollowedRow | undefined;
    return row ? fromRow(row) : undefined;
  }

  saveFollowed(record: FollowedPrRecord): void {
    this.database.db
      .prepare(
        `INSERT OR REPLACE INTO github_followed_pr
          (repo, number, session_id, origin, branch, auto_manage, response_mode, state, follow_until, last_seen_at, last_wake_at,
           handoffs_24h, handed_ci_head, same_job_name, same_job_fail_count, auto_manage_paused, activity, cursor_at, followed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.repo,
        record.number,
        record.sessionId,
        record.origin,
        record.branch ?? null,
        record.autoManage ? 1 : 0,
        record.responseMode,
        record.state,
        record.followUntilMs ?? null,
        record.lastSeenAtMs ?? null,
        record.lastWakeAtMs ?? null,
        JSON.stringify(record.handoffTimesMs),
        record.handedCiHead ?? null,
        record.sameJobName ?? null,
        record.sameJobFailCount,
        record.autoManagePaused ? 1 : 0,
        record.activity ? JSON.stringify(record.activity) : null,
        record.cursorAtMs,
        record.followedAtMs,
      );
  }

  removeFollowed(ref: PrRef): void {
    this.database.db.prepare("DELETE FROM github_followed_pr WHERE repo = ? AND number = ?").run(ref.repo, ref.number);
  }

  listUnlinked(sessionId?: string): UnlinkedPr[] {
    const rows = rowsOf<{ session_id: string; repo: string; number: number; unlinked_at: number; title: string | null }>(
      sessionId === undefined
        ? this.database.db.prepare("SELECT session_id, repo, number, unlinked_at, title FROM github_unlinked_pr ORDER BY unlinked_at").all()
        : this.database.db.prepare("SELECT session_id, repo, number, unlinked_at, title FROM github_unlinked_pr WHERE session_id = ? ORDER BY unlinked_at").all(sessionId),
    );
    return rows.map((row) => ({ sessionId: row.session_id, repo: row.repo, number: row.number, unlinkedAtMs: row.unlinked_at, ...(row.title === null ? {} : { title: row.title }) }));
  }

  isUnlinked(sessionId: string, ref: PrRef): boolean {
    return this.database.db.prepare("SELECT 1 AS found FROM github_unlinked_pr WHERE session_id = ? AND repo = ? AND number = ?").get(sessionId, ref.repo, ref.number) !== undefined;
  }

  addUnlinked(entry: UnlinkedPr): void {
    this.database.db
      .prepare("INSERT OR REPLACE INTO github_unlinked_pr (session_id, repo, number, unlinked_at, title) VALUES (?, ?, ?, ?, ?)")
      .run(entry.sessionId, entry.repo, entry.number, entry.unlinkedAtMs, entry.title ?? null);
  }

  removeUnlinked(sessionId: string, ref: PrRef): void {
    this.database.db.prepare("DELETE FROM github_unlinked_pr WHERE session_id = ? AND repo = ? AND number = ?").run(sessionId, ref.repo, ref.number);
  }

  recordOwnComment(id: string, atMs: number): void {
    this.database.db.prepare("INSERT OR REPLACE INTO github_own_comment (id, created_at) VALUES (?, ?)").run(id, atMs);
  }

  hasOwnComment(id: string): boolean {
    return this.database.db.prepare("SELECT 1 AS found FROM github_own_comment WHERE id = ?").get(id) !== undefined;
  }

  pruneOwnComments(beforeMs: number): void {
    this.database.db.prepare("DELETE FROM github_own_comment WHERE created_at < ?").run(beforeMs);
  }
}

/** The rows `node:sqlite` returned, as the shape of the statement that read them. */
function rowsOf<T>(rows: unknown): T[] {
  return rows as T[];
}

function fromRow(row: FollowedRow): FollowedPrRecord {
  return {
    repo: row.repo,
    number: row.number,
    sessionId: row.session_id,
    origin: row.origin === "manual" ? "manual" : "auto",
    ...(row.branch === null ? {} : { branch: row.branch }),
    autoManage: row.auto_manage !== 0,
    responseMode: row.response_mode === "act" ? "act" : "ask",
    state: row.state === "merged" ? "merged" : row.state === "closed" ? "closed" : "open",
    ...(row.follow_until === null ? {} : { followUntilMs: row.follow_until }),
    ...(row.last_seen_at === null ? {} : { lastSeenAtMs: row.last_seen_at }),
    ...(row.last_wake_at === null ? {} : { lastWakeAtMs: row.last_wake_at }),
    handoffTimesMs: parseTimes(row.handoffs_24h),
    ...(row.handed_ci_head === null ? {} : { handedCiHead: row.handed_ci_head }),
    ...(row.same_job_name === null ? {} : { sameJobName: row.same_job_name }),
    sameJobFailCount: row.same_job_fail_count,
    autoManagePaused: row.auto_manage_paused !== 0,
    ...parseActivity(row.activity),
    cursorAtMs: row.cursor_at,
    followedAtMs: row.followed_at,
  };
}

function parseTimes(text: string): number[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter((entry): entry is number => typeof entry === "number" && Number.isFinite(entry)) : [];
  } catch {
    return [];
  }
}

/** An activity that does not read back is dropped: the next read of the PR raises what is still true. */
function parseActivity(text: string | null): { activity?: StoredActivity } {
  if (text === null) return {};
  try {
    const value = JSON.parse(text) as Partial<StoredActivity> | null;
    if (value && typeof value === "object" && value.counts && value.sent && Array.isArray(value.actors) && typeof value.firstAtMs === "number") return { activity: value as StoredActivity };
  } catch {
    // Fall through.
  }
  return {};
}
