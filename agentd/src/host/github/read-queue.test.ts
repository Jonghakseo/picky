import { describe, expect, it } from "vitest";
import { GithubReadQueue, type GhApiRunResult, type GithubReadError } from "./read-queue.js";
import { cadenceFor, type RateLimitState } from "./rate-limit-policy.js";

const START = 1_700_000_000_000;
const unix = (ms: number) => String(Math.floor(ms / 1000));

/** What `gh api -i` prints: the head, a blank line, the body. */
function http(status: number, headers: Record<string, string> = {}, body = "{}"): GhApiRunResult {
  const head = [`HTTP/2.0 ${status} X`, ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`)].join("\r\n");
  return { exitCode: status < 400 ? 0 : 1, stdout: `${head}\r\n\r\n${body}`, stderr: "", timedOut: false, cancelled: false };
}

const rate = (remaining: number, resetAtMs: number, extra: Record<string, string> = {}) => ({ "x-ratelimit-limit": "5000", "x-ratelimit-remaining": String(remaining), "x-ratelimit-reset": unix(resetAtMs), ...extra });

/** A runner that answers from a script and records what it was asked and how many ran at once. */
function harness(options: { state?: RateLimitState } = {}) {
  const clock = { now: START };
  const calls: string[][] = [];
  const answers: Array<GhApiRunResult | (() => Promise<GhApiRunResult>)> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const throttles: Array<{ mode: string; untilMs?: number; state: RateLimitState }> = [];
  const queue = new GithubReadQueue({
    run: async (args) => {
      calls.push([...args]);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        const next = answers.shift() ?? http(200);
        return typeof next === "function" ? await next() : next;
      } finally {
        inFlight -= 1;
      }
    },
    now: () => clock.now,
    sleep: async (ms) => { clock.now += ms; },
    ...(options.state ? { state: options.state } : {}),
    onThrottleChange: (throttle, state) => throttles.push({ mode: throttle.mode, ...(throttle.untilMs === undefined ? {} : { untilMs: throttle.untilMs }), state }),
  });
  return { queue, clock, calls, answers, throttles, maxInFlight: () => maxInFlight };
}

describe("a REST read", () => {
  it("returns the status, headers, and body gh printed, and sends the conditional header", async () => {
    const h = harness();
    h.answers.push(http(200, { "x-poll-interval": "60", "last-modified": "Mon, 02 Nov 2026 05:00:00 GMT" }, '[{"id":"1"}]'));
    const result = await h.queue.rest("notifications", { headers: { "If-Modified-Since": "Mon, 02 Nov 2026 04:00:00 GMT" } });
    expect(result).toMatchObject({ status: 200, ok: true, body: '[{"id":"1"}]', headers: { "x-poll-interval": "60", "last-modified": "Mon, 02 Nov 2026 05:00:00 GMT" } });
    expect(h.calls[0]).toEqual(["api", "-i", "--hostname", "github.com", "-H", "If-Modified-Since: Mon, 02 Nov 2026 04:00:00 GMT", "notifications"]);
  });

  it("hands a 304 and a 404 back as answers, not errors", async () => {
    const h = harness();
    h.answers.push(http(304), http(404, {}, '{"message":"Not Found"}'));
    expect(await h.queue.rest("notifications")).toMatchObject({ status: 304, ok: false });
    expect(await h.queue.rest("repos/a/b")).toMatchObject({ status: 404, ok: false });
  });

  it("fails when gh cannot start, times out, or prints no response", async () => {
    const h = harness();
    h.answers.push({ exitCode: null, stdout: "", stderr: "", timedOut: false, cancelled: false, spawnError: "ENOENT" });
    await expect(h.queue.rest("user")).rejects.toMatchObject({ kind: "failed" });
    h.answers.push({ exitCode: 1, stdout: "", stderr: "error connecting to api.github.com\n", timedOut: false, cancelled: false });
    await expect(h.queue.rest("user")).rejects.toMatchObject({ kind: "failed", message: "error connecting to api.github.com" });
  });
});

describe("the queue", () => {
  it("sends one request at a time, in order", async () => {
    const h = harness();
    for (let index = 0; index < 4; index += 1) h.answers.push(async () => { await new Promise((resolve) => setTimeout(resolve, 2)); return http(200); });
    await Promise.all(["a", "b", "c", "d"].map((path) => h.queue.rest(path)));
    expect(h.maxInFlight()).toBe(1);
    expect(h.calls.map((call) => call.at(-1))).toEqual(["a", "b", "c", "d"]);
  });

  it("sends a read the user caused before the watch's waiting reads", async () => {
    const h = harness();
    let release: () => void = () => {};
    h.answers.push(() => new Promise<GhApiRunResult>((resolve) => { release = () => resolve(http(200)); }));
    const first = h.queue.rest("first");
    const watch = h.queue.rest("watch", { priority: "automatic" });
    const popover = h.queue.rest("popover", { priority: "user" });
    release();
    await Promise.all([first, watch, popover]);
    expect(h.calls.map((call) => call.at(-1))).toEqual(["first", "popover", "watch"]);
  });

  it("reads one thing once when it is asked for twice at the same time", async () => {
    const h = harness();
    let release: () => void = () => {};
    h.answers.push(() => new Promise<GhApiRunResult>((resolve) => { release = () => resolve(http(200, {}, "one")); }));
    const chip = h.queue.rest("pr-812", { key: "pr:812" });
    const popover = h.queue.rest("pr-812", { key: "pr:812", priority: "user" });
    release();
    expect((await chip).body).toBe("one");
    expect((await popover).body).toBe("one");
    expect(h.calls).toHaveLength(1);
  });

  it("does not send a read that was cancelled while it waited", async () => {
    const h = harness();
    let release: () => void = () => {};
    h.answers.push(() => new Promise<GhApiRunResult>((resolve) => { release = () => resolve(http(200)); }));
    const first = h.queue.rest("first");
    const controller = new AbortController();
    const waiting = h.queue.rest("second", { signal: controller.signal });
    controller.abort();
    release();
    await first;
    await expect(waiting).rejects.toMatchObject({ kind: "cancelled" });
    expect(h.calls).toHaveLength(1);
  });
});

describe("the request limit", () => {
  const resetAt = START + 40 * 60_000;

  it("goes slow below a quarter left and stops the watch below a twentieth, but still answers the user", async () => {
    const h = harness();
    h.answers.push(http(200, rate(1_100, resetAt)));
    await h.queue.rest("a");
    expect(h.queue.throttle()).toEqual({ mode: "slow", untilMs: resetAt - (resetAt % 1000) });
    expect(cadenceFor("slow")).toMatchObject({ automaticReads: true, fullBatchMs: 15 * 60_000, ciRunningMs: 5 * 60_000, notificationFeed: true });

    h.answers.push(http(200, rate(200, resetAt)));
    await h.queue.rest("b");
    expect(h.queue.throttle().mode).toBe("stopped");
    expect(cadenceFor("stopped").automaticReads).toBe(false);

    const sent = h.calls.length;
    await expect(h.queue.rest("c", { priority: "automatic" })).rejects.toMatchObject({ kind: "deferred", untilMs: resetAt - (resetAt % 1000) });
    expect(h.calls).toHaveLength(sent);
    h.answers.push(http(200, rate(199, resetAt)));
    await expect(h.queue.rest("d", { priority: "user" })).resolves.toMatchObject({ status: 200 });
  });

  it("is normal again once the window has reset", async () => {
    const h = harness();
    h.answers.push(http(200, rate(10, resetAt)));
    await h.queue.rest("a");
    expect(h.queue.throttle().mode).toBe("stopped");
    h.clock.now = resetAt + 1;
    expect(h.queue.throttle()).toEqual({ mode: "normal" });
    h.answers.push(http(200));
    await expect(h.queue.rest("b")).resolves.toMatchObject({ status: 200 });
  });

  it("reads the GraphQL points from the query's own rateLimit", async () => {
    const h = harness();
    const body = JSON.stringify({ data: { rateLimit: { limit: 5000, cost: 1, remaining: 100, resetAt: new Date(resetAt).toISOString() }, repository: {} } });
    h.answers.push(http(200, {}, body));
    const result = await h.queue.graphql("query { rateLimit { cost remaining resetAt } }");
    expect(result.data).toMatchObject({ repository: {} });
    expect(h.queue.throttle()).toEqual({ mode: "stopped", untilMs: resetAt });
    expect(h.calls[0]).toEqual(["api", "graphql", "-i", "--hostname", "github.com", "-f", "query=query { rateLimit { cost remaining resetAt } }"]);
  });

  it("sends typed GraphQL variables with -F and strings with -f", async () => {
    const h = harness();
    await h.queue.graphql("query($n: Int!, $o: String!) { x }", { n: 7, o: "cli" });
    expect(h.calls[0]?.slice(-4)).toEqual(["-F", "n=7", "-f", "o=cli"]);
  });

  it("waits for retry-after after a 429, for everyone, and sends nothing meanwhile", async () => {
    const h = harness();
    h.answers.push(http(429, { "retry-after": "30" }));
    await expect(h.queue.rest("a")).rejects.toMatchObject({ kind: "rateLimited", untilMs: START + 30_000 });
    const sent = h.calls.length;
    h.clock.now = START + 10_000;
    await expect(h.queue.rest("b", { priority: "user" })).rejects.toMatchObject({ kind: "rateLimited", untilMs: START + 30_000 });
    expect(h.calls).toHaveLength(sent);
    h.clock.now = START + 30_001;
    await expect(h.queue.rest("c")).resolves.toMatchObject({ status: 200 });
    expect(h.queue.throttle()).toEqual({ mode: "normal" });
  });

  it("waits for the reset time when a 403 says nothing is left", async () => {
    const h = harness();
    h.answers.push(http(403, rate(0, START + 12 * 60_000), '{"message":"API rate limit exceeded"}'));
    await expect(h.queue.rest("a")).rejects.toMatchObject({ kind: "rateLimited", untilMs: START + 12 * 60_000 });
  });

  it("waits a minute, then two, then four when GitHub gives no time, and starts over after a good answer", async () => {
    const h = harness();
    const limited = () => http(403, {}, '{"message":"You have exceeded a secondary rate limit."}');
    const waits: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      h.answers.push(limited());
      const error = (await h.queue.rest("a").catch((caught: unknown) => caught)) as GithubReadError;
      waits.push(((error.untilMs ?? 0) - h.clock.now) / 60_000);
      h.clock.now = error.untilMs ?? h.clock.now;
    }
    expect(waits).toEqual([1, 2, 4]);
    h.clock.now += 1;
    h.answers.push(http(200), limited());
    await h.queue.rest("ok");
    const again = (await h.queue.rest("a").catch((caught: unknown) => caught)) as GithubReadError;
    expect((again.untilMs ?? 0) - h.clock.now).toBe(60_000);
  });

  it("treats a GraphQL rate limit error in a 200 answer as a limit", async () => {
    const h = harness();
    h.answers.push(http(200, {}, JSON.stringify({ errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded for user" }] })));
    await expect(h.queue.graphql("query { x }")).rejects.toMatchObject({ kind: "rateLimited" });
  });

  it("keeps the watch inside a fifth of the hour's limit, and counts a 304 as nothing", async () => {
    const h = harness();
    for (let index = 0; index < 5; index += 1) h.answers.push(http(304, rate(4_900, resetAt)));
    for (let index = 0; index < 5; index += 1) await h.queue.rest("feed");
    // 1,000 reads is a fifth of 5,000: the 304s above cost nothing.
    for (let index = 0; index < 1_000; index += 1) h.answers.push(http(200, rate(4_900, resetAt)));
    for (let index = 0; index < 1_000; index += 1) await h.queue.rest("batch");
    const sent = h.calls.length;
    await expect(h.queue.rest("one more")).rejects.toMatchObject({ kind: "deferred", untilMs: START + 3_600_000 });
    expect(h.calls).toHaveLength(sent);
    await expect(h.queue.rest("pressed", { priority: "user" })).resolves.toMatchObject({ status: 200 });
    h.clock.now = START + 3_600_001;
    await expect(h.queue.rest("next hour")).resolves.toMatchObject({ status: 200 });
  });

  it("tells the card when the throttle starts, with the state to keep across a restart", async () => {
    const h = harness();
    h.answers.push(http(200, rate(4_000, resetAt)), http(200, rate(900, resetAt)));
    await h.queue.rest("a");
    expect(h.throttles).toEqual([]);
    await h.queue.rest("b");
    expect(h.throttles).toHaveLength(1);
    expect(h.throttles[0]).toMatchObject({ mode: "slow", state: { rest: { remaining: 900, limit: 5000 } } });
  });

  it("remembers a wait across a restart", async () => {
    const h = harness({ state: { backoffStep: 1, blockedUntilMs: START + 5 * 60_000 } });
    await expect(h.queue.rest("a", { priority: "user" })).rejects.toMatchObject({ kind: "rateLimited", untilMs: START + 5 * 60_000 });
    expect(h.calls).toEqual([]);
  });
});

describe("writes", () => {
  it("keeps a second between one write and the next, one at a time", async () => {
    const h = harness();
    const starts: number[] = [];
    const write = () => h.queue.write(async () => { starts.push(h.clock.now); h.clock.now += 200; });
    await Promise.all([write(), write(), write()]);
    expect(starts).toEqual([START, START + 1_200, START + 2_400]);
  });
});
