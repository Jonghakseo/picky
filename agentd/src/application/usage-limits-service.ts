import { claudeAccountIdentity, type AccountIdentity } from "../domain/provider-accounts.js";
import {
  chatgptAccountId,
  mapClaudeUsage,
  mapCodexUsage,
  type AccountUsageLimitsEntry,
  type MappedProviderUsageLimits,
  type ProviderUsageLimitsEntry,
  type UsageLimitsProviderId,
  type UsageLimitsSnapshotData,
} from "../domain/usage-limits.js";
import { logAgentd } from "../local-log.js";

export interface SubscriptionAccount {
  id: string;
  label?: string;
  name?: string;
  active: boolean;
}

/**
 * Reads the OAuth access token Picky holds for a provider, refreshing it when needed.
 * Resolves `undefined` when the provider is signed out or uses an API key, which
 * has no subscription limits. Implemented by `runtime/pi-subscription-credentials.ts`.
 */
export interface SubscriptionCredentialsPort {
  /** Without `accountId`, the account in use. */
  oauthAccessToken(providerId: UsageLimitsProviderId, accountId?: string): Promise<string | undefined>;
  /** The provider's stored sign-ins. Absent when the daemon keeps a single sign-in per provider. */
  accounts?(providerId: UsageLimitsProviderId): Promise<SubscriptionAccount[]>;
  /** Called when a check learned who an account is. */
  recordIdentity?(providerId: UsageLimitsProviderId, accountId: string, identity: AccountIdentity): Promise<void>;
}

export type UsageLimitsFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{
  status: number;
  json(): Promise<unknown>;
}>;

export interface UsageLimitsServiceOptions {
  credentials: SubscriptionCredentialsPort;
  fetch?: UsageLimitsFetch;
  now?: () => Date;
  /** A non-forced request inside this window reuses the last snapshot. */
  reuseWindowMs?: number;
  requestTimeoutMs?: number;
}

const PROVIDERS: readonly UsageLimitsProviderId[] = ["anthropic", "openai-codex"];
// Pi's own Anthropic OAuth requests identify as this Claude Code build; the
// usage endpoint withholds reset grants from clients it does not recognize.
export const CLAUDE_USER_AGENT = "claude-cli/2.1.322 (external, cli)";

class UsageRequestError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

interface CheckedLimits {
  mapped: MappedProviderUsageLimits;
  identity?: AccountIdentity;
}

/** What one check of one sign-in found. `undefined` token: signed out, or an API key. */
type Checked =
  | { kind: "signedOut" }
  | { kind: "ok"; mapped: MappedProviderUsageLimits }
  | { kind: "failed"; message: string; needsLogin: boolean };

/**
 * Subscription limits for the Hub, menu bar, and HUD. The app polls every five
 * minutes; this service dedupes overlapping requests and keeps the last good
 * values per sign-in so a transient failure shows stale data, not nothing.
 */
export class UsageLimitsService {
  private readonly credentials: SubscriptionCredentialsPort;
  private readonly fetch: UsageLimitsFetch;
  private readonly now: () => Date;
  private readonly reuseWindowMs: number;
  private readonly requestTimeoutMs: number;
  private readonly lastGood = new Map<string, ProviderUsageLimitsEntry>();
  private latest?: UsageLimitsSnapshotData;
  private inFlight?: Promise<UsageLimitsSnapshotData>;
  /** Bumped by `invalidate`: a check that started before it must not become the reusable snapshot. */
  private generation = 0;

  constructor(options: UsageLimitsServiceOptions) {
    this.credentials = options.credentials;
    this.fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.now = options.now ?? (() => new Date());
    this.reuseWindowMs = options.reuseWindowMs ?? 60_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
  }

  async snapshot(options: { force: boolean }): Promise<UsageLimitsSnapshotData> {
    if (this.inFlight) return this.inFlight;
    if (!options.force && this.latest && this.now().getTime() - Date.parse(this.latest.checkedAt) < this.reuseWindowMs) {
      return this.latest;
    }
    const generation = this.generation;
    const operation = this.check().then((snapshot) => {
      if (generation === this.generation) this.latest = snapshot;
      return snapshot;
    }).finally(() => {
      if (this.inFlight === operation) this.inFlight = undefined;
    });
    this.inFlight = operation;
    return operation;
  }

  /** The stored accounts or the one in use changed: the next request checks again instead of reusing. */
  invalidate(): void {
    this.generation += 1;
    this.latest = undefined;
    this.inFlight = undefined;
  }

  private async check(): Promise<UsageLimitsSnapshotData> {
    const now = this.now();
    const checked = await Promise.all(PROVIDERS.map((provider) => this.checkProvider(provider, now)));
    const accounts = checked.flatMap((entry) => entry.accounts ?? []);
    return {
      checkedAt: now.toISOString(),
      providers: checked.flatMap((entry) => entry.provider ? [entry.provider] : []),
      ...(checked.some((entry) => entry.accounts !== undefined) ? { accounts } : {}),
    };
  }

  private async checkProvider(provider: UsageLimitsProviderId, now: Date): Promise<{ provider?: ProviderUsageLimitsEntry; accounts?: AccountUsageLimitsEntry[] }> {
    let stored: SubscriptionAccount[] | undefined;
    try {
      stored = await this.credentials.accounts?.(provider);
    } catch (error) {
      logAgentd("usage limits account list failed", { provider, error: messageOf(error) });
    }
    if (stored === undefined) {
      return { provider: this.providerEntry(provider, provider, await this.checkSignIn(provider, undefined, now), now) };
    }
    const accounts = await Promise.all(stored.map(async (account) => {
      const key = `${provider}#${account.id}`;
      const result = await this.checkSignIn(provider, account.id, now);
      const entry = this.providerEntry(provider, key, result, now);
      const known = entry ?? this.lastGood.get(key);
      const accountEntry: AccountUsageLimitsEntry = {
        provider,
        accountId: account.id,
        label: account.label ?? null,
        name: account.name ?? null,
        active: account.active,
        plan: result.kind === "ok" ? result.mapped.plan : known?.plan ?? null,
        checkedAt: known?.checkedAt ?? null,
        errorMessage: result.kind === "failed" ? result.message : null,
        needsLogin: result.kind === "failed" && result.needsLogin,
        session: known?.session ?? null,
        weekly: known?.weekly ?? null,
        ...(known?.models?.length ? { models: known.models } : {}),
      };
      return { account, entry, accountEntry };
    }));
    for (const key of [...this.lastGood.keys()]) {
      if (key.startsWith(`${provider}#`) && !stored.some((account) => key === `${provider}#${account.id}`)) this.lastGood.delete(key);
    }
    return {
      provider: accounts.find((checked) => checked.account.active)?.entry,
      accounts: accounts.map((checked) => checked.accountEntry),
    };
  }

  /** The provider-shaped entry of one sign-in: omitted when signed out or on a free plan, stale values after a failure. */
  private providerEntry(provider: UsageLimitsProviderId, key: string, result: Checked, now: Date): ProviderUsageLimitsEntry | undefined {
    if (result.kind === "signedOut" || (result.kind === "ok" && !result.mapped.subscribed)) {
      this.lastGood.delete(key);
      return undefined;
    }
    if (result.kind === "failed") {
      const previous = this.lastGood.get(key);
      if (previous) return { ...previous, errorMessage: result.message };
      return { provider, plan: null, checkedAt: null, errorMessage: result.message, session: null, weekly: null, resets: null };
    }
    const entry: ProviderUsageLimitsEntry = {
      provider,
      plan: result.mapped.plan,
      checkedAt: now.toISOString(),
      errorMessage: null,
      session: result.mapped.session,
      weekly: result.mapped.weekly,
      resets: result.mapped.resets,
      ...(result.mapped.credits ? { credits: result.mapped.credits } : {}),
      ...(result.mapped.models.length > 0 ? { models: result.mapped.models } : {}),
      ...(result.mapped.modelResets.length > 0 ? { modelResets: result.mapped.modelResets } : {}),
    };
    this.lastGood.set(key, entry);
    return entry;
  }

  private async checkSignIn(provider: UsageLimitsProviderId, accountId: string | undefined, now: Date): Promise<Checked> {
    let token: string | undefined;
    try {
      token = await this.credentials.oauthAccessToken(provider, accountId);
    } catch (error) {
      return this.failed(provider, accountId, error, isRejectedSignIn(error));
    }
    if (!token) return { kind: "signedOut" };
    try {
      const { mapped, identity } = provider === "anthropic" ? await this.fetchClaude(token, now) : await this.fetchCodex(token, now);
      if (identity && accountId !== undefined) {
        await this.credentials.recordIdentity?.(provider, accountId, identity).catch((error: unknown) => {
          logAgentd("usage limits identity not recorded", { provider, error: messageOf(error) });
        });
      }
      return { kind: "ok", mapped };
    } catch (error) {
      // The token was just read (and refreshed when needed), so a 401 means the sign-in was revoked.
      return this.failed(provider, accountId, error, error instanceof UsageRequestError && error.status === 401);
    }
  }

  private failed(provider: UsageLimitsProviderId, accountId: string | undefined, error: unknown, needsLogin: boolean): Checked {
    const message = messageOf(error);
    logAgentd("usage limits check failed", { provider, account: accountId !== undefined, needsLogin, error: message });
    return { kind: "failed", message, needsLogin };
  }

  private async fetchClaude(token: string, now: Date): Promise<CheckedLimits> {
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "anthropic-beta": "oauth-2025-04-20",
      "User-Agent": CLAUDE_USER_AGENT,
    };
    // The profile only names the plan and the account; a failure there must not hide the limits.
    const [usage, profile] = await Promise.all([
      this.getJson("https://api.anthropic.com/api/oauth/usage?cedar_ember=1", headers),
      this.getJson("https://api.anthropic.com/api/oauth/profile", headers).catch(() => undefined),
    ]);
    return { mapped: mapClaudeUsage(usage, profile, now), identity: claudeAccountIdentity(profile) };
  }

  private async fetchCodex(token: string, now: Date): Promise<CheckedLimits> {
    const accountId = chatgptAccountId(token);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "User-Agent": "Picky",
      originator: "pi",
      ...(accountId ? { "ChatGPT-Account-Id": accountId } : {}),
    };
    // The dedicated endpoint adds reset expiries; the usage body still carries the count.
    const [usage, resetCredits] = await Promise.all([
      this.getJson("https://chatgpt.com/backend-api/wham/usage", headers),
      this.getJson("https://chatgpt.com/backend-api/wham/rate-limit-reset-credits", { ...headers, "OpenAI-Beta": "codex-1" }).catch(() => undefined),
    ]);
    return { mapped: mapCodexUsage(usage, resetCredits, now) };
  }

  private async getJson(url: string, headers: Record<string, string>): Promise<unknown> {
    const response = await this.fetch(url, { headers, signal: AbortSignal.timeout(this.requestTimeoutMs) });
    if (response.status < 200 || response.status >= 300) {
      throw new UsageRequestError(response.status);
    }
    return response.json();
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The provider refused to renew the stored sign-in (`invalid_grant`, a 400 or 401 from the token
 * endpoint), as opposed to a refresh that could not reach the provider. Read from the error text
 * and its cause because the SDK wraps every refresh failure in the same error.
 */
export function isRejectedSignIn(error: unknown): boolean {
  const texts: string[] = [];
  for (let current: unknown = error, depth = 0; current instanceof Error && depth < 4; current = current.cause, depth += 1) {
    texts.push(current.message);
  }
  const text = texts.join(" ");
  if (!/refresh/i.test(text)) return false;
  return /invalid_grant|invalid_request|unauthorized|revoked|\b40[01]\b/i.test(text);
}
