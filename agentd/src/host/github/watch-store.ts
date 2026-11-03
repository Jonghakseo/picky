import type { PickyDatabase } from "../picky-db.js";
import { EMPTY_RATE_LIMIT_STATE, type RateLimitState } from "./rate-limit-policy.js";

/** The Host's one `github_watch` row: the watching account, the notification feed's position, the master switch, the request limit. */
export interface GithubWatchRecord {
  /** The `gh` account the watch started for; a different account starts the feed again. */
  login?: string;
  /** The notification feed's `Last-Modified`, sent back as `If-Modified-Since`. */
  lastModified?: string;
  /** The card's "PR 지켜보기" switch (default on). Off stops the watch and every auto-management. */
  enabled: boolean;
  rateLimit: RateLimitState;
  lastSuccessAtMs?: number;
  consecutiveFailures: number;
}

export interface GithubWatchStore {
  read(): GithubWatchRecord;
  update(patch: Partial<Omit<GithubWatchRecord, "login" | "lastModified" | "lastSuccessAtMs">> & { login?: string | null; lastModified?: string | null; lastSuccessAtMs?: number | null }): GithubWatchRecord;
}

export const DEFAULT_WATCH_RECORD: GithubWatchRecord = { enabled: true, rateLimit: EMPTY_RATE_LIMIT_STATE, consecutiveFailures: 0 };

type Patch = Parameters<GithubWatchStore["update"]>[0];

function apply(record: GithubWatchRecord, patch: Patch): GithubWatchRecord {
  const next: GithubWatchRecord = { ...record };
  if (patch.enabled !== undefined) next.enabled = patch.enabled;
  if (patch.rateLimit !== undefined) next.rateLimit = patch.rateLimit;
  if (patch.consecutiveFailures !== undefined) next.consecutiveFailures = patch.consecutiveFailures;
  for (const key of ["login", "lastModified"] as const) {
    const value = patch[key];
    if (value === null) delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  if (patch.lastSuccessAtMs === null) delete next.lastSuccessAtMs;
  else if (patch.lastSuccessAtMs !== undefined) next.lastSuccessAtMs = patch.lastSuccessAtMs;
  return next;
}

/** Without a `picky.db` the switch and the limit live as long as the Host does. */
export class MemoryGithubWatchStore implements GithubWatchStore {
  private record: GithubWatchRecord = { ...DEFAULT_WATCH_RECORD };
  read(): GithubWatchRecord {
    return this.record;
  }
  update(patch: Patch): GithubWatchRecord {
    this.record = apply(this.record, patch);
    return this.record;
  }
}

export class SqliteGithubWatchStore implements GithubWatchStore {
  constructor(private readonly database: PickyDatabase) {}

  read(): GithubWatchRecord {
    const row = this.database.db.prepare("SELECT login, last_modified, enabled, rate_limit, last_success_at, failures FROM github_watch WHERE id = 1").get() as
      | { login: string | null; last_modified: string | null; enabled: number; rate_limit: string | null; last_success_at: number | null; failures: number }
      | undefined;
    if (!row) return { ...DEFAULT_WATCH_RECORD };
    return {
      ...(row.login === null ? {} : { login: row.login }),
      ...(row.last_modified === null ? {} : { lastModified: row.last_modified }),
      enabled: row.enabled !== 0,
      rateLimit: parseRateLimit(row.rate_limit),
      ...(row.last_success_at === null ? {} : { lastSuccessAtMs: row.last_success_at }),
      consecutiveFailures: row.failures,
    };
  }

  update(patch: Patch): GithubWatchRecord {
    const next = apply(this.read(), patch);
    this.database.db
      .prepare("UPDATE github_watch SET login = ?, last_modified = ?, enabled = ?, rate_limit = ?, last_success_at = ?, failures = ? WHERE id = 1")
      .run(next.login ?? null, next.lastModified ?? null, next.enabled ? 1 : 0, JSON.stringify(next.rateLimit), next.lastSuccessAtMs ?? null, next.consecutiveFailures);
    return next;
  }
}

/** A saved state that does not read back as one is dropped: the limit is learned again from the next response. */
function parseRateLimit(text: string | null): RateLimitState {
  if (text === null) return EMPTY_RATE_LIMIT_STATE;
  try {
    const value = JSON.parse(text) as Partial<RateLimitState> | null;
    if (value === null || typeof value !== "object" || typeof value.backoffStep !== "number") return EMPTY_RATE_LIMIT_STATE;
    return value as RateLimitState;
  } catch {
    return EMPTY_RATE_LIMIT_STATE;
  }
}
