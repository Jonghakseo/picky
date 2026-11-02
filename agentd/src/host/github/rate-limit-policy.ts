/**
 * What the Host does about GitHub's request limit (docs/github-connector-plan.md 5.7). Pure: the state goes in, the next state or a
 * decision comes out, and the clock is an argument. One user's token has 5,000 REST requests and 5,000 GraphQL points an hour,
 * shared with every Pickle's `gh` and the user's own, so the Host reads the numbers off each response and backs away early.
 */

export type RateResource = "rest" | "graphql";

export interface RateBucket {
  limit: number;
  remaining: number;
  resetAtMs: number;
}

export interface RateLimitState {
  rest?: RateBucket;
  graphql?: RateBucket;
  /** GitHub said to wait (a 403, 429, or GraphQL limit error): nothing is sent before this. */
  blockedUntilMs?: number;
  /** How many limit errors in a row had no `retry-after` and no reset time: the next wait is a minute doubled this many times. */
  backoffStep: number;
}

export const EMPTY_RATE_LIMIT_STATE: RateLimitState = { backoffStep: 0 };

export const DEFAULT_HOURLY_LIMIT = 5_000;
/** Automatic reads (the watch) may use this share of an hour's limit. */
export const AUTOMATIC_SHARE = 0.2;
/** Below this share left, the watch slows down. */
export const SLOW_BELOW = 0.25;
/** Below this share left, automatic reads stop until the reset. */
export const STOP_BELOW = 0.05;
export const HOUR_MS = 3_600_000;
export const BACKOFF_START_MS = 60_000;
export const BACKOFF_MAX_MS = HOUR_MS;

export type ThrottleMode = "normal" | "slow" | "stopped";

export interface Throttle {
  mode: ThrottleMode;
  /** When `mode` is not normal: the time automatic reads are back to normal (or may be sent again). */
  untilMs?: number;
}

export type HeaderMap = Readonly<Record<string, string>>;

/** A bucket whose window has passed is full again. */
function effective(bucket: RateBucket | undefined, nowMs: number): RateBucket | undefined {
  if (!bucket) return undefined;
  return nowMs >= bucket.resetAtMs ? { ...bucket, remaining: bucket.limit } : bucket;
}

/** The `x-ratelimit-*` headers of a REST response (header names lower-case). */
export function noteRestHeaders(state: RateLimitState, headers: HeaderMap): RateLimitState {
  const remaining = toInt(headers["x-ratelimit-remaining"]);
  const reset = toInt(headers["x-ratelimit-reset"]);
  if (remaining === undefined || reset === undefined) return state;
  const resource = headers["x-ratelimit-resource"];
  // `search`, `code_search`, and the rest have their own windows; the budget here is for the REST core pool and GraphQL.
  const target: RateResource = resource === "graphql" ? "graphql" : "rest";
  if (resource !== undefined && resource !== "core" && resource !== "graphql") return state;
  const limit = toInt(headers["x-ratelimit-limit"]) ?? DEFAULT_HOURLY_LIMIT;
  return { ...state, [target]: { limit, remaining, resetAtMs: reset * 1000 } };
}

/** The `rateLimit { limit remaining resetAt }` a GraphQL query asked for. */
export function noteGraphqlRateLimit(state: RateLimitState, rateLimit: { limit?: number; remaining: number; resetAt: string }): RateLimitState {
  const resetAtMs = Date.parse(rateLimit.resetAt);
  if (!Number.isFinite(resetAtMs)) return state;
  return { ...state, graphql: { limit: rateLimit.limit ?? state.graphql?.limit ?? DEFAULT_HOURLY_LIMIT, remaining: rateLimit.remaining, resetAtMs } };
}

/** The throttle of one pool, and the one that applies to a read of it right now. */
export function throttleFor(state: RateLimitState, resource: RateResource, nowMs: number): Throttle {
  const bucket = effective(state[resource], nowMs);
  if (!bucket || bucket.limit <= 0) return { mode: "normal" };
  const share = bucket.remaining / bucket.limit;
  if (share < STOP_BELOW) return { mode: "stopped", untilMs: bucket.resetAtMs };
  if (share < SLOW_BELOW) return { mode: "slow", untilMs: bucket.resetAtMs };
  return { mode: "normal" };
}

/** What the card's status line shows: the worst of both pools and any wait GitHub asked for. */
export function overallThrottle(state: RateLimitState, nowMs: number): Throttle {
  const rank: Record<ThrottleMode, number> = { normal: 0, slow: 1, stopped: 2 };
  let worst: Throttle = { mode: "normal" };
  for (const resource of ["rest", "graphql"] as const) {
    const candidate = throttleFor(state, resource, nowMs);
    if (rank[candidate.mode] > rank[worst.mode] || (candidate.mode === worst.mode && (candidate.untilMs ?? 0) > (worst.untilMs ?? 0))) worst = candidate;
  }
  if (state.blockedUntilMs !== undefined && state.blockedUntilMs > nowMs) {
    if (worst.mode === "normal" || (worst.untilMs ?? 0) < state.blockedUntilMs) return { mode: "stopped", untilMs: state.blockedUntilMs };
  }
  return worst;
}

/** Whether `retry-after`, the status, or the body says GitHub is limiting this client. */
export function isRateLimitError(response: { status?: number; headers: HeaderMap; bodyText?: string; graphqlErrors?: ReadonlyArray<{ type?: unknown; message?: unknown }> }): boolean {
  const { status, headers } = response;
  for (const error of response.graphqlErrors ?? []) {
    if (error.type === "RATE_LIMITED" || (typeof error.message === "string" && /rate limit/i.test(error.message))) return true;
  }
  if (status === 429) return true;
  if (status !== 403) return false;
  if (headers["retry-after"] !== undefined || headers["x-ratelimit-remaining"] === "0") return true;
  return /rate limit|abuse detection|secondary rate/i.test(response.bodyText ?? "");
}

/**
 * Records a limit error: wait for `retry-after`, else until the reset time when nothing is left, else a minute, doubling with each
 * error in a row.
 */
export function noteLimitError(state: RateLimitState, headers: HeaderMap, nowMs: number): RateLimitState {
  const retryAfter = toInt(headers["retry-after"]);
  const reset = toInt(headers["x-ratelimit-reset"]);
  let waitUntil: number;
  let step = state.backoffStep;
  if (retryAfter !== undefined) {
    waitUntil = nowMs + retryAfter * 1000;
  } else if (headers["x-ratelimit-remaining"] === "0" && reset !== undefined && reset * 1000 > nowMs) {
    waitUntil = reset * 1000;
  } else {
    waitUntil = nowMs + Math.min(BACKOFF_START_MS * 2 ** state.backoffStep, BACKOFF_MAX_MS);
    step += 1;
  }
  const blockedUntilMs = Math.max(waitUntil, state.blockedUntilMs ?? 0);
  return { ...state, blockedUntilMs, backoffStep: step };
}

/** A response that was not a limit error ends the doubling and drops a wait that has passed. */
export function noteSuccess(state: RateLimitState, nowMs: number): RateLimitState {
  const expired = state.blockedUntilMs !== undefined && state.blockedUntilMs <= nowMs;
  if (state.backoffStep === 0 && !expired) return state;
  const next: RateLimitState = { ...state, backoffStep: 0 };
  if (expired) delete next.blockedUntilMs;
  return next;
}

/** How often the watch reads, by the throttle (the cadence of docs/github-connector-plan.md 5.2 and 5.7). */
export interface WatchCadence {
  /** Whether the watch may send its own reads at all. */
  automaticReads: boolean;
  /** The notification feed is the cheap signal (a 304 costs nothing): it stays on unless reads are stopped. */
  notificationFeed: boolean;
  fullBatchMs: number;
  ciRunningMs: number;
  /** A PR whose popover is open. */
  detailOpenMs: number;
}

export function cadenceFor(mode: ThrottleMode): WatchCadence {
  switch (mode) {
    case "normal": return { automaticReads: true, notificationFeed: true, fullBatchMs: 5 * 60_000, ciRunningMs: 60_000, detailOpenMs: 30_000 };
    case "slow": return { automaticReads: true, notificationFeed: true, fullBatchMs: 15 * 60_000, ciRunningMs: 5 * 60_000, detailOpenMs: 30_000 };
    case "stopped": return { automaticReads: false, notificationFeed: false, fullBatchMs: 0, ciRunningMs: 0, detailOpenMs: 0 };
  }
}

/** How much the watch itself has read in the last hour, per pool. Reads it asks for on a button press are not counted against it. */
export class AutomaticBudget {
  private readonly spent: Record<RateResource, Array<{ atMs: number; cost: number }>> = { rest: [], graphql: [] };

  record(resource: RateResource, cost: number, nowMs: number): void {
    if (cost > 0) this.spent[resource].push({ atMs: nowMs, cost });
    this.prune(resource, nowMs);
  }

  /** Whether one more automatic read fits in the hour's share; if not, when the oldest spending leaves the window. */
  check(resource: RateResource, limit: number, nowMs: number): { allowed: true } | { allowed: false; untilMs: number } {
    this.prune(resource, nowMs);
    const entries = this.spent[resource];
    const allowance = limit * AUTOMATIC_SHARE;
    let total = entries.reduce((sum, entry) => sum + entry.cost, 0);
    if (total + 1 <= allowance) return { allowed: true };
    for (const entry of entries) {
      total -= entry.cost;
      if (total + 1 <= allowance) return { allowed: false, untilMs: entry.atMs + HOUR_MS };
    }
    return { allowed: false, untilMs: nowMs + HOUR_MS };
  }

  private prune(resource: RateResource, nowMs: number): void {
    const entries = this.spent[resource];
    while (entries.length > 0 && entries[0] !== undefined && entries[0].atMs <= nowMs - HOUR_MS) entries.shift();
  }
}

function toInt(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : undefined;
}
