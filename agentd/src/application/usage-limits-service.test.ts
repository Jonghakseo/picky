import { describe, expect, it } from "vitest";
import { UsageLimitsSnapshotSchema } from "../features/usage-limits/schema.js";
import { UsageLimitsService, type UsageLimitsFetch } from "./usage-limits-service.js";
import type { UsageLimitsProviderId } from "../domain/usage-limits.js";

const claudeUsage = { five_hour: { utilization: 40, resets_at: "2026-10-05T17:00:00Z" }, seven_day: { utilization: 10, resets_at: null } };
const claudeProfile = { organization: { organization_type: "claude_max", rate_limit_tier: "default_claude_max_5x" } };
const codexUsage = { plan_type: "plus", rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 604800, reset_at: 1791580202 } } };

interface Harness {
  service: UsageLimitsService;
  requests: string[];
  tokens: Partial<Record<UsageLimitsProviderId, string>>;
  respond: Map<string, () => { status: number; body?: unknown }>;
  clock: { now: Date };
}

function harness(): Harness {
  const requests: string[] = [];
  const tokens: Harness["tokens"] = { anthropic: "claude-token", "openai-codex": "codex-token" };
  const respond = new Map<string, () => { status: number; body?: unknown }>([
    ["/api/oauth/usage", () => ({ status: 200, body: claudeUsage })],
    ["/api/oauth/profile", () => ({ status: 200, body: claudeProfile })],
    ["/wham/usage", () => ({ status: 200, body: codexUsage })],
    ["/wham/rate-limit-reset-credits", () => ({ status: 404 })],
  ]);
  const fetch: UsageLimitsFetch = async (url) => {
    requests.push(url);
    const path = new URL(url).pathname.replace("/backend-api", "");
    const reply = respond.get(path)?.() ?? { status: 404 };
    return { status: reply.status, json: async () => reply.body };
  };
  const clock = { now: new Date("2026-10-05T15:00:00.000Z") };
  const service = new UsageLimitsService({
    credentials: { oauthAccessToken: async (provider) => tokens[provider] },
    fetch,
    now: () => clock.now,
  });
  return { service, requests, tokens, respond, clock };
}

describe("UsageLimitsService", () => {
  it("sends only the active Codex balance through the snapshot schema and clears missing data on refresh", async () => {
    let active = "a";
    let missing = false;
    const service = new UsageLimitsService({
      credentials: {
        accounts: async (provider) => provider === "openai-codex" ? ["a", "b"].map((id) => ({ id, active: id === active })) : [],
        oauthAccessToken: async (_, id) => id,
      },
      fetch: async (url, { headers }) => {
        if (!url.endsWith("/wham/usage")) return { status: 200, json: async () => ({ available_count: 3 }) };
        const first = headers.Authorization === "Bearer a";
        const credits = missing ? undefined : { balance: first ? "125.50" : 0, has_credits: first, unlimited: false };
        return { status: 200, json: async () => ({ ...codexUsage, credits }) };
      },
    });
    const current = async () => UsageLimitsSnapshotSchema.parse(await service.snapshot({ force: true })).providers[0];
    expect(await current()).toMatchObject({ credits: { balance: 125.5, availability: "available" }, resets: { available: 3 } });
    active = "b";
    expect((await current()).credits?.balance).toBe(0);
    missing = true;
    expect((await current()).credits).toBeUndefined();
  });

  it("returns only signed-in, subscribed providers", async () => {
    const { service, tokens, respond } = harness();
    tokens["openai-codex"] = undefined;
    const signedOut = await service.snapshot({ force: true });
    expect(signedOut.providers.map((entry) => entry.provider)).toEqual(["anthropic"]);
    expect(signedOut.providers[0]).toMatchObject({ plan: "Max 5x", errorMessage: null, session: { usedPercent: 40 } });

    tokens["openai-codex"] = "codex-token";
    respond.set("/wham/usage", () => ({ status: 200, body: { ...codexUsage, plan_type: "free" } }));
    const free = await service.snapshot({ force: true });
    expect(free.providers.map((entry) => entry.provider)).toEqual(["anthropic"]);
  });

  it("keeps the last good values with an error after a failed check", async () => {
    const { service, respond, clock } = harness();
    await service.snapshot({ force: true });
    respond.set("/api/oauth/usage", () => ({ status: 503 }));
    clock.now = new Date("2026-10-05T15:05:00.000Z");

    const stale = await service.snapshot({ force: true });
    const claude = stale.providers.find((entry) => entry.provider === "anthropic");
    expect(claude).toMatchObject({ errorMessage: "HTTP 503", checkedAt: "2026-10-05T15:00:00.000Z", session: { usedPercent: 40 } });
    expect(stale.providers.find((entry) => entry.provider === "openai-codex")).toMatchObject({ errorMessage: null, weekly: { usedPercent: 20 } });
  });

  it("reports a first-time failure without inventing limits", async () => {
    const { service, respond } = harness();
    respond.set("/wham/usage", () => ({ status: 401 }));
    const snapshot = await service.snapshot({ force: true });
    expect(snapshot.providers.find((entry) => entry.provider === "openai-codex")).toEqual({
      provider: "openai-codex", plan: null, checkedAt: null, errorMessage: "HTTP 401", session: null, weekly: null, resets: null,
    });
  });

  it("reuses a recent snapshot unless forced, and shares one in-flight check", async () => {
    const { service, requests, clock } = harness();
    await service.snapshot({ force: false });
    const firstCount = requests.length;

    clock.now = new Date("2026-10-05T15:00:30.000Z");
    await service.snapshot({ force: false });
    expect(requests.length).toBe(firstCount);

    await service.snapshot({ force: true });
    expect(requests.length).toBe(firstCount * 2);

    clock.now = new Date("2026-10-05T15:05:00.000Z");
    await Promise.all([service.snapshot({ force: true }), service.snapshot({ force: true })]);
    expect(requests.length).toBe(firstCount * 3);
  });

  describe("with several stored accounts", () => {
    const profileOf = (email: string, tier: string, type = "claude_max") => ({
      account: { uuid: `uuid-${email}`, email },
      organization: { uuid: `org-${email}`, organization_type: type, rate_limit_tier: tier },
    });

    function accountsHarness() {
      const stored = [
        { id: "a", label: "a@example.com", active: true },
        { id: "b", name: "Work", active: false },
      ];
      /** Per token: what the provider answers, or the error reading the token throws. */
      const usage = new Map<string, { status: number; body?: unknown }>([
        ["token-a", { status: 200, body: { five_hour: { utilization: 100, resets_at: null }, seven_day: { utilization: 69, resets_at: null } } }],
        ["token-b", { status: 200, body: { five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: 12, resets_at: null } } }],
      ]);
      const tokenErrors = new Map<string, Error>();
      const freeTokens = new Set<string>();
      const identities: unknown[] = [];
      const service = new UsageLimitsService({
        credentials: {
          accounts: async (provider) => provider === "anthropic" ? stored : [],
          oauthAccessToken: async (_provider, accountId) => {
            const error = tokenErrors.get(accountId ?? "");
            if (error) throw error;
            return `token-${accountId}`;
          },
          recordIdentity: async (provider, accountId, identity) => { identities.push([provider, accountId, identity]); },
        },
        fetch: async (url, init) => {
          const token = init.headers.Authorization!.replace("Bearer ", "");
          if (new URL(url).pathname === "/api/oauth/profile") {
            if (freeTokens.has(token)) return { status: 200, json: async () => profileOf("b@example.com", "default", "claude_free") };
            return { status: 200, json: async () => profileOf(token === "token-a" ? "a@example.com" : "b@example.com", token === "token-a" ? "default_claude_max_20x" : "default_claude_max_5x") };
          }
          const reply = usage.get(token) ?? { status: 404 };
          return { status: reply.status, json: async () => reply.body };
        },
        now: () => new Date("2026-10-05T15:00:00.000Z"),
      });
      return { service, stored, usage, tokenErrors, freeTokens, identities };
    }

    it("reports every account's limits and keeps the provider entry on the account in use", async () => {
      const { service, identities } = accountsHarness();

      const snapshot = await service.snapshot({ force: true });

      expect(snapshot.providers).toEqual([expect.objectContaining({ provider: "anthropic", plan: "Max 20x", session: { usedPercent: 100, resetsAt: null } })]);
      expect(snapshot.accounts).toEqual([
        expect.objectContaining({ provider: "anthropic", accountId: "a", label: "a@example.com", name: null, active: true, plan: "Max 20x", needsLogin: false, session: { usedPercent: 100, resetsAt: null } }),
        expect.objectContaining({ provider: "anthropic", accountId: "b", label: null, name: "Work", active: false, plan: "Max 5x", needsLogin: false, session: { usedPercent: 0, resetsAt: null }, weekly: { usedPercent: 12, resetsAt: null } }),
      ]);
      // The profile read for the plan also says who each account is.
      expect(identities).toContainEqual(["anthropic", "b", { identity: "uuid-b@example.com:org-b@example.com", label: "b@example.com" }]);
    });

    it("follows the account in use after a switch without waiting for the reuse window", async () => {
      const { service, stored } = accountsHarness();
      await service.snapshot({ force: false });

      stored[0]!.active = false;
      stored[1]!.active = true;
      service.invalidate();
      const switched = await service.snapshot({ force: false });

      expect(switched.providers).toEqual([expect.objectContaining({ plan: "Max 5x", session: { usedPercent: 0, resetsAt: null } })]);
    });

    it("marks an account whose sign-in the provider no longer accepts, and only that one", async () => {
      const { service, tokenErrors, usage } = accountsHarness();
      await service.snapshot({ force: true });
      tokenErrors.set("b", new Error("OAuth refresh failed for anthropic", { cause: new Error("400 invalid_grant") }));

      const rejected = await service.snapshot({ force: true });
      expect(rejected.accounts?.find((account) => account.accountId === "b")).toMatchObject({ needsLogin: true, plan: "Max 5x", session: { usedPercent: 0, resetsAt: null } });
      expect(rejected.accounts?.find((account) => account.accountId === "a")).toMatchObject({ needsLogin: false, errorMessage: null });

      // Not reaching the provider is not a reason to ask for a new sign-in.
      tokenErrors.set("b", new Error("OAuth refresh failed for anthropic", { cause: new Error("fetch failed") }));
      const offline = await service.snapshot({ force: true });
      expect(offline.accounts?.find((account) => account.accountId === "b")).toMatchObject({ needsLogin: false, errorMessage: "OAuth refresh failed for anthropic" });

      tokenErrors.delete("b");
      usage.set("token-b", { status: 401 });
      const revoked = await service.snapshot({ force: true });
      expect(revoked.accounts?.find((account) => account.accountId === "b")).toMatchObject({ needsLogin: true, errorMessage: "HTTP 401" });
    });

    it("still lists a free account so the user can switch to it, without a provider entry for it", async () => {
      const { service, stored, usage, freeTokens } = accountsHarness();
      stored.splice(0, 1);
      stored[0]!.active = true;
      usage.set("token-b", { status: 200, body: {} });
      freeTokens.add("token-b");

      const snapshot = await service.snapshot({ force: true });

      expect(snapshot.providers).toEqual([]);
      expect(snapshot.accounts).toEqual([expect.objectContaining({ accountId: "b", active: true, plan: "Free", needsLogin: false, session: null, weekly: null })]);
    });
  });
});
