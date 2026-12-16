import type { PickyDatabase } from "../picky-db.js";
import type { PrRef, PrState } from "./pr-types.js";
import { isBuiltInStyleId, type StoredResponseStyle, type StyleLanguage } from "./response-styles.js";

/**
 * What the Host keeps about the pull requests it follows (docs/github-connector-plan.md 6): which Pickle follows which PR, the
 * per-PR switches, the guards' bookkeeping, and the PRs a Pickle was unlinked from. The Host is the only writer. Sync like the other
 * `picky.db` stores: every call is one small statement.
 */

export type FollowOrigin = "auto" | "manual";
/**
 * What the Pickle is doing with a hand-off: nothing yet, asking the user (the unedited "ask" style), acting (the unedited "act"
 * style), or `handed`, which is any other style (the clients name it with `handedStyleName`).
 */
export type HandlingState = "none" | "asking" | "acting" | "handed";

export interface ActivityCounts {
  reviews: number;
  comments: number;
  ciFailures: number;
  /** Human approvals. Raised only while auto-management runs (docs/github-connector-plan.md 5.3). */
  approvals: number;
  /** Heads whose CI finished with every job passing. Raised only while auto-management runs. */
  ciPasses: number;
  /** Heads found in conflict with the base branch (`mergeStateStatus` DIRTY). Raised only while auto-management runs. */
  conflicts: number;
}

export const ACTIVITY_COUNT_KEYS = ["reviews", "comments", "ciFailures", "approvals", "ciPasses", "conflicts"] as const satisfies readonly (keyof ActivityCounts)[];

/** What is new on a PR since the user last looked or handed it over (the blue dot and the box at the top of the popover). */
export interface StoredActivity {
  counts: ActivityCounts;
  /** The part of `counts` already in a hand-off message. */
  sent: ActivityCounts;
  /** Who wrote the reviews and comments (people, and bots whose reviews came while auto-management ran), oldest first, each once. */
  actors: string[];
  /** Who approved, oldest first, each once. Absent when nobody did. */
  approvers?: string[];
  failingJob?: string;
  /** How many heads in a row the same CI job failed, once it is more than one. */
  ciAttempts?: number;
  /** The first event of what is not handed over yet: the 2 minute window starts here. */
  firstAtMs: number;
  atMs: number;
  handling: HandlingState;
  handedAtMs?: number;
  /** The name of the style the last hand-off used, when `handling` is `handed`. */
  handedStyleName?: string;
}

export interface FollowedPrRecord extends PrRef {
  sessionId: string;
  origin: FollowOrigin;
  /** The branch the auto link was made for; a changed branch looks the PR up again. */
  branch?: string;
  autoManage: boolean;
  /** The response style the user chose for this PR. Absent: the default style, whichever it is now (also when this one was deleted). */
  responseStyleId?: string;
  /** What the user wants added to every hand-off of this PR (0 to 500 characters; empty is absent). */
  note?: string;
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
  /** The head commit whose CI was last seen passing in full: a pass is raised once per head, and never for a head passed before auto-management was on. */
  passedCiHead?: string;
  /** The head commit whose conflict with the base branch was last raised: a conflict is raised once per head, until a read shows it gone. */
  conflictedHead?: string;
  sameJobName?: string;
  sameJobFailCount: number;
  autoManagePaused: boolean;
  activity?: StoredActivity;
  /** The title and address last read from GitHub: what a PR this account cannot see is still drawn with, also after a restart. */
  lastTitle?: string;
  lastUrl?: string;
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
  /** The response styles with a row: the custom ones in creation order, and the built-ins that are edited. */
  listStyles(): StoredResponseStyle[];
  /** Inserts a style, or replaces the name and instruction of the one with this id (its place in the list stays). */
  saveStyle(style: StoredResponseStyle): void;
  removeStyle(id: string): void;
  readStyleSettings(): StyleSettings;
  writeStyleSettings(settings: Partial<StyleSettings>): void;
}

/** The default response style, and the language the app last said it shows (the built-ins' unedited text follows it). */
export interface StyleSettings {
  defaultStyleId: string;
  language?: StyleLanguage;
}

export function newFollowedRecord(input: Pick<FollowedPrRecord, "repo" | "number" | "sessionId" | "origin"> & { branch?: string; state?: PrState; nowMs: number }): FollowedPrRecord {
  return {
    repo: input.repo,
    number: input.number,
    sessionId: input.sessionId,
    origin: input.origin,
    ...(input.branch === undefined ? {} : { branch: input.branch }),
    autoManage: false,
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
  private styles: StoredResponseStyle[] = [];
  private settings: StyleSettings = { defaultStyleId: "ask" };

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
  listStyles(): StoredResponseStyle[] {
    return this.styles.map((style) => ({ ...style }));
  }
  saveStyle(style: StoredResponseStyle): void {
    const at = this.styles.findIndex((entry) => entry.id === style.id);
    if (at < 0) this.styles.push({ ...style });
    else this.styles[at] = { ...style };
  }
  removeStyle(id: string): void {
    this.styles = this.styles.filter((style) => style.id !== id);
  }
  readStyleSettings(): StyleSettings {
    return { ...this.settings };
  }
  writeStyleSettings(settings: Partial<StyleSettings>): void {
    this.settings = { ...this.settings, ...settings };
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
  response_style_id: string | null;
  note: string | null;
  state: string;
  follow_until: number | null;
  last_seen_at: number | null;
  last_wake_at: number | null;
  handoffs_24h: string;
  handed_ci_head: string | null;
  passed_ci_head: string | null;
  conflicted_head: string | null;
  same_job_name: string | null;
  same_job_fail_count: number;
  auto_manage_paused: number;
  activity: string | null;
  cursor_at: number;
  followed_at: number;
  last_title: string | null;
  last_url: string | null;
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
          (repo, number, session_id, origin, branch, auto_manage, response_style_id, note, state, follow_until, last_seen_at, last_wake_at,
           handoffs_24h, handed_ci_head, passed_ci_head, conflicted_head, same_job_name, same_job_fail_count, auto_manage_paused, activity, cursor_at, followed_at, last_title, last_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.repo,
        record.number,
        record.sessionId,
        record.origin,
        record.branch ?? null,
        record.autoManage ? 1 : 0,
        record.responseStyleId ?? null,
        record.note ?? null,
        record.state,
        record.followUntilMs ?? null,
        record.lastSeenAtMs ?? null,
        record.lastWakeAtMs ?? null,
        JSON.stringify(record.handoffTimesMs),
        record.handedCiHead ?? null,
        record.passedCiHead ?? null,
        record.conflictedHead ?? null,
        record.sameJobName ?? null,
        record.sameJobFailCount,
        record.autoManagePaused ? 1 : 0,
        record.activity ? JSON.stringify(record.activity) : null,
        record.cursorAtMs,
        record.followedAtMs,
        record.lastTitle ?? null,
        record.lastUrl ?? null,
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

  listStyles(): StoredResponseStyle[] {
    const rows = rowsOf<{ id: string; name: string | null; instruction: string | null }>(this.database.db.prepare("SELECT id, name, instruction FROM github_response_style ORDER BY position").all());
    return rows.map((row) => ({
      id: row.id,
      ...(isBuiltInStyleId(row.id) ? { builtIn: row.id } : {}),
      ...(row.name === null ? {} : { name: row.name }),
      ...(row.instruction === null ? {} : { instruction: row.instruction }),
    }));
  }

  saveStyle(style: StoredResponseStyle): void {
    const next = (this.database.db.prepare("SELECT COALESCE(MAX(position), 0) + 1 AS next FROM github_response_style").get() as { next: number }).next;
    // An upsert that leaves the place of an existing style alone.
    this.database.db
      .prepare(
        `INSERT INTO github_response_style (id, name, instruction, position) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, instruction = excluded.instruction`,
      )
      .run(style.id, style.name ?? null, style.instruction ?? null, next);
  }

  removeStyle(id: string): void {
    this.database.db.prepare("DELETE FROM github_response_style WHERE id = ?").run(id);
  }

  readStyleSettings(): StyleSettings {
    const row = this.database.db.prepare("SELECT default_style_id, language FROM github_style_settings WHERE id = 1").get() as { default_style_id: string; language: string | null } | undefined;
    return { defaultStyleId: row?.default_style_id ?? "ask", ...(row?.language === "ko" || row?.language === "en" ? { language: row.language } : {}) };
  }

  writeStyleSettings(settings: Partial<StyleSettings>): void {
    const current = this.readStyleSettings();
    const next = { ...current, ...settings };
    this.database.db.prepare("UPDATE github_style_settings SET default_style_id = ?, language = ? WHERE id = 1").run(next.defaultStyleId, next.language ?? null);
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
    ...(row.response_style_id === null ? {} : { responseStyleId: row.response_style_id }),
    ...(row.note === null ? {} : { note: row.note }),
    state: row.state === "merged" ? "merged" : row.state === "closed" ? "closed" : "open",
    ...(row.follow_until === null ? {} : { followUntilMs: row.follow_until }),
    ...(row.last_seen_at === null ? {} : { lastSeenAtMs: row.last_seen_at }),
    ...(row.last_wake_at === null ? {} : { lastWakeAtMs: row.last_wake_at }),
    handoffTimesMs: parseTimes(row.handoffs_24h),
    ...(row.handed_ci_head === null ? {} : { handedCiHead: row.handed_ci_head }),
    ...(row.passed_ci_head === null || row.passed_ci_head === undefined ? {} : { passedCiHead: row.passed_ci_head }),
    ...(row.conflicted_head === null || row.conflicted_head === undefined ? {} : { conflictedHead: row.conflicted_head }),
    ...(row.same_job_name === null ? {} : { sameJobName: row.same_job_name }),
    sameJobFailCount: row.same_job_fail_count,
    autoManagePaused: row.auto_manage_paused !== 0,
    ...parseActivity(row.activity),
    ...(row.last_title === null ? {} : { lastTitle: row.last_title }),
    ...(row.last_url === null ? {} : { lastUrl: row.last_url }),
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

function countsOf(value: Partial<ActivityCounts>): ActivityCounts {
  const counts = { reviews: 0, comments: 0, ciFailures: 0, approvals: 0, ciPasses: 0, conflicts: 0 };
  for (const key of ACTIVITY_COUNT_KEYS) {
    const count = value[key];
    if (typeof count === "number" && Number.isFinite(count)) counts[key] = count;
  }
  return counts;
}

/** An activity that does not read back is dropped: the next read of the PR raises what is still true. */
function parseActivity(text: string | null): { activity?: StoredActivity } {
  if (text === null) return {};
  try {
    const value = JSON.parse(text) as Partial<StoredActivity> | null;
    if (value && typeof value === "object" && value.counts && value.sent && Array.isArray(value.actors) && typeof value.firstAtMs === "number") {
      // An activity stored before approvals, CI passes, and conflicts were counted has no such counts: they are zero.
      return { activity: { ...(value as StoredActivity), counts: countsOf(value.counts), sent: countsOf(value.sent) } };
    }
  } catch {
    // Fall through.
  }
  return {};
}
