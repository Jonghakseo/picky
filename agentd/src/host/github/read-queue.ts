import { GITHUB_HOST, firstLine } from "./gh-auth-policy.js";
import { parseGhApiResponse } from "./gh-api-response.js";
import {
  AutomaticBudget,
  DEFAULT_HOURLY_LIMIT,
  EMPTY_RATE_LIMIT_STATE,
  isRateLimitError,
  noteGraphqlRateLimit,
  noteLimitError,
  noteRestHeaders,
  noteSuccess,
  overallThrottle,
  throttleFor,
  type HeaderMap,
  type RateLimitState,
  type RateResource,
  type Throttle,
} from "./rate-limit-policy.js";

/**
 * The one door for every GitHub read the Host makes (docs/github-connector-plan.md 5.7): the watch, the PR chip, the popover. One
 * request is on the wire at a time, the same PR asked for twice at once is read once, and every response updates what is known of the
 * request limit. Reads the watch makes on its own (`automatic`) stay inside a share of the hourly limit and stop when little is
 * left; a read the user caused (`user`) skips that budget, but never a wait GitHub itself asked for.
 *
 * It runs `gh api` as the watching account (the runner passes the watch environment), so it never carries a Pickle's folder account.
 */

export type ReadPriority = "automatic" | "user";

export type GithubReadErrorKind =
  /** An automatic read was not sent: the budget or the throttle says to wait. Try again at `untilMs`. */
  | "deferred"
  /** GitHub answered with a rate limit error, or a recorded wait has not passed. Try again at `untilMs`. */
  | "rateLimited"
  | "failed"
  | "cancelled";

export class GithubReadError extends Error {
  constructor(readonly kind: GithubReadErrorKind, message: string, readonly untilMs?: number) {
    super(message);
    this.name = "GithubReadError";
  }
}

export interface GhApiRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string | undefined;
}

/** Runs `gh` with these arguments in the watch environment. */
export type GhApiRunner = (args: readonly string[], signal: AbortSignal | undefined) => Promise<GhApiRunResult>;

export interface ReadOptions {
  priority?: ReadPriority;
  /** Reads with the same key that are waiting or running share one request (and the more urgent priority wins). */
  key?: string;
  signal?: AbortSignal;
}

export interface RestReadOptions extends ReadOptions {
  headers?: Readonly<Record<string, string>>;
}

export interface RestRead {
  status: number;
  /** 2xx. A 304 and a 404 are answers, not errors: the caller decides. */
  ok: boolean;
  headers: HeaderMap;
  body: string;
}

export interface GraphqlError {
  type?: string;
  message?: string;
}

export interface GraphqlRead {
  status: number;
  headers: HeaderMap;
  data?: unknown;
  errors?: GraphqlError[];
}

export interface ReadQueueOptions {
  run: GhApiRunner;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** The state a restart restores. */
  state?: RateLimitState;
  /** The gap between two writes the Host sends: GitHub asks clients to space them. */
  minWriteGapMs?: number;
  /** The throttle changed (a new mode, a new wait, or it ended). `state` is what to keep across a restart. */
  onThrottleChange?: (throttle: Throttle, state: RateLimitState) => void;
}

export const MIN_WRITE_GAP_MS = 1_000;

interface Job {
  priority: ReadPriority;
  resource: RateResource;
  key: string | undefined;
  seq: number;
  signal: AbortSignal | undefined;
  execute: (signal: AbortSignal | undefined) => Promise<unknown>;
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  removeAbortListener: () => void;
}

export class GithubReadQueue {
  private state: RateLimitState;
  private readonly budget = new AutomaticBudget();
  private readonly waiting: Job[] = [];
  private readonly keyed = new Map<string, Job>();
  private running = false;
  private seq = 0;
  private lastThrottleKey = "";
  private writeChain: Promise<unknown> = Promise.resolve();
  private lastWriteAtMs = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly minWriteGapMs: number;

  constructor(private readonly options: ReadQueueOptions) {
    this.state = options.state ?? EMPTY_RATE_LIMIT_STATE;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.minWriteGapMs = options.minWriteGapMs ?? MIN_WRITE_GAP_MS;
    this.lastThrottleKey = throttleKey(this.throttle());
  }

  /** What the card shows, and what the watch asks `cadenceFor` about. */
  throttle(): Throttle {
    return overallThrottle(this.state, this.now());
  }

  /** The state to keep across a restart. */
  snapshot(): RateLimitState {
    return this.state;
  }

  /** Reads waiting or running. */
  get pending(): number {
    return this.waiting.length + (this.running ? 1 : 0);
  }

  rest(path: string, options: RestReadOptions = {}): Promise<RestRead> {
    const args = ["api", "-i", "--hostname", GITHUB_HOST];
    for (const [name, value] of Object.entries(options.headers ?? {})) args.push("-H", `${name}: ${value}`);
    args.push(path);
    return this.enqueue<RestRead>("rest", options, async (signal) => {
      const response = await this.send(args, signal);
      const { status, headers, body } = response;
      this.settle("rest", { status, headers, bodyText: body }, options.priority ?? "automatic", status === 304 ? 0 : 1);
      return { status, ok: status >= 200 && status < 300, headers, body };
    });
  }

  /** `variables` that are strings are sent as `-f`, the rest as typed `-F`. Ask for `rateLimit { cost remaining resetAt }` to keep the count exact. */
  graphql(query: string, variables: Readonly<Record<string, string | number | boolean>> = {}, options: ReadOptions = {}): Promise<GraphqlRead> {
    const args = ["api", "graphql", "-i", "--hostname", GITHUB_HOST, "-f", `query=${query}`];
    for (const [name, value] of Object.entries(variables)) args.push(typeof value === "string" ? "-f" : "-F", `${name}=${String(value)}`);
    return this.enqueue<GraphqlRead>("graphql", options, async (signal) => {
      const response = await this.send(args, signal);
      let data: unknown;
      let errors: GraphqlError[] | undefined;
      try {
        const parsed = JSON.parse(response.body) as { data?: unknown; errors?: unknown } | null;
        data = parsed?.data;
        if (Array.isArray(parsed?.errors)) errors = parsed.errors as GraphqlError[];
      } catch {
        // A non-JSON body (an HTML error page): the status decides.
      }
      const rateLimit = (data as { rateLimit?: { limit?: unknown; remaining?: unknown; resetAt?: unknown; cost?: unknown } } | null | undefined)?.rateLimit;
      if (rateLimit && typeof rateLimit.remaining === "number" && typeof rateLimit.resetAt === "string") {
        this.setState(noteGraphqlRateLimit(this.state, { remaining: rateLimit.remaining, resetAt: rateLimit.resetAt, ...(typeof rateLimit.limit === "number" ? { limit: rateLimit.limit } : {}) }));
      }
      const cost = rateLimit && typeof rateLimit.cost === "number" ? rateLimit.cost : 1;
      this.settle("graphql", { status: response.status, headers: response.headers, bodyText: response.body, ...(errors ? { graphqlErrors: errors } : {}) }, options.priority ?? "automatic", cost);
      return { status: response.status, headers: response.headers, ...(data === undefined ? {} : { data }), ...(errors ? { errors } : {}) };
    });
  }

  /**
   * A write the Host sends (the popover's merge and the rest run `gh` in the Pickle's folder with its own environment, so the work
   * is the caller's). It skips every read budget and keeps `minWriteGapMs` between one write's end and the next one's start.
   */
  write<T>(work: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const wait = this.lastWriteAtMs + this.minWriteGapMs - this.now();
      if (wait > 0) await this.sleep(wait);
      try {
        return await work();
      } finally {
        this.lastWriteAtMs = this.now();
      }
    };
    const result = this.writeChain.then(run, run);
    this.writeChain = result.catch(() => undefined);
    return result;
  }

  /** Tells the queue what a write's (or any other `gh` run's) answer said, so a limit error on one of them slows the reads too. */
  noteExternalLimit(headers: HeaderMap): void {
    this.setState(noteLimitError(this.state, headers, this.now()));
  }

  private enqueue<T>(resource: RateResource, options: ReadOptions, execute: Job["execute"]): Promise<T> {
    const priority = options.priority ?? "automatic";
    if (options.key !== undefined) {
      const existing = this.keyed.get(options.key);
      if (existing) {
        if (priority === "user" && existing.priority === "automatic" && this.waiting.includes(existing)) existing.priority = "user";
        return existing.promise as Promise<T>;
      }
    }
    let resolve: Job["resolve"] = () => {};
    let reject: Job["reject"] = () => {};
    const promise = new Promise<unknown>((res, rej) => { resolve = res; reject = rej; });
    const job: Job = { priority, resource, key: options.key, seq: (this.seq += 1), signal: options.signal, execute, promise, resolve, reject, removeAbortListener: () => {} };
    if (options.signal) {
      if (options.signal.aborted) {
        reject(new GithubReadError("cancelled", "The read was cancelled."));
        return promise as Promise<T>;
      }
      const onAbort = (): void => {
        const index = this.waiting.indexOf(job);
        if (index < 0) return;
        this.waiting.splice(index, 1);
        this.finish(job, new GithubReadError("cancelled", "The read was cancelled."));
      };
      options.signal.addEventListener("abort", onAbort, { once: true });
      job.removeAbortListener = () => options.signal?.removeEventListener("abort", onAbort);
    }
    if (options.key !== undefined) this.keyed.set(options.key, job);
    this.waiting.push(job);
    void this.pump();
    return promise as Promise<T>;
  }

  private finish(job: Job, error?: unknown, value?: unknown): void {
    job.removeAbortListener();
    if (job.key !== undefined && this.keyed.get(job.key) === job) this.keyed.delete(job.key);
    if (error === undefined) job.resolve(value);
    else job.reject(error);
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let job = this.next(); job; job = this.next()) {
        const refusal = this.refusal(job);
        if (refusal) {
          this.finish(job, refusal);
          continue;
        }
        try {
          this.finish(job, undefined, await job.execute(job.signal));
        } catch (error) {
          this.finish(job, error);
        }
        this.noteThrottle();
      }
    } finally {
      this.running = false;
    }
  }

  /** User reads first, each group in arrival order. */
  private next(): Job | undefined {
    let best = -1;
    for (let index = 0; index < this.waiting.length; index += 1) {
      const job = this.waiting[index];
      const current = this.waiting[best];
      if (!job) continue;
      if (!current || (job.priority === "user" && current.priority !== "user")) best = index;
    }
    return best < 0 ? undefined : this.waiting.splice(best, 1)[0];
  }

  /** Why this read is not sent now, if it is not. */
  private refusal(job: Job): GithubReadError | undefined {
    const now = this.now();
    const blockedUntil = this.state.blockedUntilMs;
    if (blockedUntil !== undefined && blockedUntil > now) return new GithubReadError("rateLimited", "GitHub asked to wait before the next request.", blockedUntil);
    if (job.signal?.aborted) return new GithubReadError("cancelled", "The read was cancelled.");
    if (job.priority === "user") return undefined;
    const throttle = throttleFor(this.state, job.resource, now);
    if (throttle.mode === "stopped") return new GithubReadError("deferred", "Few GitHub requests are left; automatic reads wait for the reset.", throttle.untilMs);
    const limit = this.state[job.resource]?.limit ?? DEFAULT_HOURLY_LIMIT;
    const allowance = this.budget.check(job.resource, limit, now);
    if (!allowance.allowed) return new GithubReadError("deferred", "Picky has used its share of the hourly GitHub limit.", allowance.untilMs);
    return undefined;
  }

  private async send(args: readonly string[], signal: AbortSignal | undefined): Promise<{ status: number; headers: HeaderMap; body: string }> {
    const result = await this.options.run(args, signal);
    if (result.cancelled) throw new GithubReadError("cancelled", "The read was cancelled.");
    if (result.spawnError !== undefined) throw new GithubReadError("failed", `gh could not start: ${result.spawnError}`);
    if (result.timedOut) throw new GithubReadError("failed", "gh did not answer in time.");
    const parsed = parseGhApiResponse(result.stdout);
    if (!parsed) throw new GithubReadError("failed", firstLine(result.stderr) || "gh returned no response.");
    return parsed;
  }

  /** Records what a response said about the limit; throws when it was a limit error. */
  private settle(
    resource: RateResource,
    response: { status: number; headers: HeaderMap; bodyText: string; graphqlErrors?: GraphqlError[] },
    priority: ReadPriority,
    cost: number,
  ): void {
    const now = this.now();
    this.setState(noteRestHeaders(this.state, response.headers));
    if (isRateLimitError(response)) {
      this.setState(noteLimitError(this.state, response.headers, now));
      throw new GithubReadError("rateLimited", "GitHub is limiting requests.", this.state.blockedUntilMs);
    }
    this.setState(noteSuccess(this.state, now));
    if (priority === "automatic") this.budget.record(resource, cost, now);
  }

  private setState(next: RateLimitState): void {
    this.state = next;
  }

  private noteThrottle(): void {
    const throttle = this.throttle();
    const key = throttleKey(throttle);
    if (key === this.lastThrottleKey) return;
    this.lastThrottleKey = key;
    this.options.onThrottleChange?.(throttle, this.state);
  }
}

function throttleKey(throttle: Throttle): string {
  return `${throttle.mode}:${throttle.untilMs ?? ""}`;
}
