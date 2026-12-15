/**
 * Subscription plan limits (5-hour session, weekly window, rate-limit resets)
 * for the providers Picky signs in to through Pi OAuth.
 *
 * Pure mapping only. The provider endpoints are undocumented, so every field is
 * read defensively: a shape change degrades to "no data" for that field instead
 * of failing the whole snapshot.
 */

export type UsageLimitsProviderId = "anthropic" | "openai-codex";

export interface UsageLimitWindow {
  /** 0-100, already clamped. */
  usedPercent: number;
  resetsAt: string | null;
}

export interface UsageLimitResets {
  available: number;
  /** Earliest expiry among the available resets, when the provider reports one. */
  nextExpiresAt: string | null;
}

/** A weekly allowance one model draws from inside the weekly window, such as Claude's "Fable". */
export interface UsageLimitModelWindow extends UsageLimitWindow {
  /** The provider's display name for the model. */
  model: string;
}

/** Resets that refill one model's allowance and leave the rest of the weekly window as it is. */
export interface UsageLimitModelResets extends UsageLimitResets {
  model: string;
}

export interface CodexCredits {
  balance: number | null;
  availability: "available" | "blocked" | "unknown";
}

export interface MappedProviderUsageLimits {
  credits?: CodexCredits;
  provider: UsageLimitsProviderId;
  plan: string | null;
  /** False for a free plan: Picky only shows limits for paid subscriptions. */
  subscribed: boolean;
  session: UsageLimitWindow | null;
  weekly: UsageLimitWindow | null;
  /** Resets that refill the whole weekly window. A model's own resets are in `modelResets`. */
  resets: UsageLimitResets | null;
  models: UsageLimitModelWindow[];
  modelResets: UsageLimitModelResets[];
}

const SESSION_WINDOW_SECONDS = 5 * 60 * 60;
const WEEKLY_WINDOW_SECONDS = 7 * 24 * 60 * 60;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

/** ISO string or epoch seconds/milliseconds to a normalized ISO timestamp. */
function isoDate(value: unknown): string | null {
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }
  const number = finiteNumber(value);
  if (number === undefined) return null;
  const milliseconds = Math.abs(number) < 1e10 ? number * 1000 : number;
  return new Date(milliseconds).toISOString();
}

function titleCase(raw: string): string {
  return raw
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

// MARK: - Claude

function claudeWindow(value: unknown): UsageLimitWindow | null {
  const window = record(value);
  const used = finiteNumber(window?.utilization);
  if (!window || used === undefined) return null;
  return { usedPercent: clampPercent(used), resetsAt: isoDate(window.resets_at) };
}

/** `limits[]` entries of kind `weekly_scoped` that name a model: that model's share of the week. */
function claudeModelWindows(value: unknown): UsageLimitModelWindow[] {
  const windows: UsageLimitModelWindow[] = [];
  for (const entry of Array.isArray(value) ? value : []) {
    const limit = record(entry);
    const name = record(record(limit?.scope)?.model)?.display_name;
    const used = finiteNumber(limit?.percent);
    if (!limit || limit.kind !== "weekly_scoped" || typeof name !== "string" || name.trim() === "" || used === undefined) continue;
    if (windows.some((window) => window.model === name.trim())) continue;
    windows.push({ model: name.trim(), usedPercent: clampPercent(used), resetsAt: isoDate(limit.resets_at) });
  }
  return windows;
}

/**
 * The model a grant refills, or `undefined` for a grant that refills the whole week. A grant lists
 * what it clears: `seven_day` is the week. One without it clears only a model's allowance, and the
 * reply ties it to that model by nothing but its label, so read the label, then fall back to the
 * only model there is. With no model to name, it counts with the weekly resets.
 */
function claudeGrantModel(grant: Record<string, unknown>, models: readonly string[]): string | undefined {
  if (!Array.isArray(grant.clears) || grant.clears.includes("seven_day")) return undefined;
  const label = typeof grant.label === "string" ? grant.label.toLowerCase() : "";
  return models.find((model) => label.includes(model.toLowerCase())) ?? (models.length === 1 ? models[0] : undefined);
}

function claudeResets(value: unknown, models: readonly string[], now: Date): { resets: UsageLimitResets | null; modelResets: UsageLimitModelResets[] } {
  const program = record(value);
  if (!program) return { resets: null, modelResets: [] };
  const weekly: UsageLimitResets = { available: 0, nextExpiresAt: null };
  if (program.eligible !== true) return { resets: weekly, modelResets: [] };
  const modelResets: UsageLimitModelResets[] = [];
  for (const entry of Array.isArray(program.grants) ? program.grants : []) {
    const grant = record(entry);
    const left = finiteNumber(grant?.resets_left);
    if (!grant || left === undefined || left < 1) continue;
    const endsAt = isoDate(grant.ends_at);
    if (endsAt && Date.parse(endsAt) <= now.getTime()) continue;
    const model = claudeGrantModel(grant, models);
    let target: UsageLimitResets = weekly;
    if (model !== undefined) {
      let known = modelResets.find((resets) => resets.model === model);
      if (!known) modelResets.push(known = { model, available: 0, nextExpiresAt: null });
      target = known;
    }
    target.available += Math.floor(left);
    if (endsAt && (!target.nextExpiresAt || endsAt < target.nextExpiresAt)) target.nextExpiresAt = endsAt;
  }
  return { resets: weekly, modelResets };
}

/**
 * `organization_type: "claude_max"` plus `rate_limit_tier: "default_claude_max_20x"`
 * reads as "Max 20x". A free organization is not a subscription.
 */
export function claudePlan(profile: unknown): { plan: string | null; subscribed: boolean | undefined } {
  const organization = record(record(profile)?.organization);
  const type = typeof organization?.organization_type === "string" ? organization.organization_type.trim() : "";
  if (!type) return { plan: null, subscribed: undefined };
  const base = titleCase(type.replace(/^claude_/, ""));
  const tier = typeof organization?.rate_limit_tier === "string" ? organization.rate_limit_tier.match(/\d+x/)?.[0] : undefined;
  const subscribed = !/free/i.test(type);
  return { plan: tier ? `${base} ${tier}` : base, subscribed };
}

export function mapClaudeUsage(usage: unknown, profile: unknown, now: Date): MappedProviderUsageLimits {
  const body = record(usage) ?? {};
  const session = claudeWindow(body.five_hour);
  const weekly = claudeWindow(body.seven_day);
  const models = claudeModelWindows(body.limits);
  const { plan, subscribed } = claudePlan(profile);
  return {
    provider: "anthropic",
    plan,
    // Without a readable profile, live window data is the subscription evidence.
    subscribed: subscribed ?? (session !== null || weekly !== null),
    session,
    weekly,
    ...claudeResets(body.cedar_ember, models.map((window) => window.model), now),
    models,
  };
}

// MARK: - ChatGPT (Codex)

const CODEX_PLAN_NAMES: Record<string, string> = {
  prolite: "Pro 100",
  pro: "Pro 200",
  promax: "Pro 500",
  self_serve_business_prolite: "Business Premium",
};

export function codexPlan(planType: unknown): { plan: string | null; subscribed: boolean | undefined } {
  const raw = typeof planType === "string" ? planType.trim().toLowerCase() : "";
  if (!raw) return { plan: null, subscribed: undefined };
  return { plan: CODEX_PLAN_NAMES[raw] ?? titleCase(raw), subscribed: raw !== "free" };
}

function codexWindow(value: unknown, now: Date): (UsageLimitWindow & { seconds?: number }) | null {
  const window = record(value);
  const used = finiteNumber(window?.used_percent);
  if (!window || used === undefined) return null;
  const resetAt = finiteNumber(window.reset_at);
  const resetAfter = finiteNumber(window.reset_after_seconds);
  const resetsAt = resetAt !== undefined
    ? isoDate(resetAt)
    : resetAfter !== undefined ? new Date(now.getTime() + resetAfter * 1000).toISOString() : null;
  return { usedPercent: clampPercent(used), resetsAt, seconds: finiteNumber(window.limit_window_seconds) };
}

/**
 * Codex reports `primary_window`/`secondary_window`, and their meaning depends on
 * the plan: Plus has a single weekly primary window. Classify by window length
 * first, then fall back to primary = session, secondary = weekly.
 */
function classifyCodexWindows(rateLimit: unknown, now: Date): { session: UsageLimitWindow | null; weekly: UsageLimitWindow | null } {
  const limits = record(rateLimit);
  const candidates = [
    { window: codexWindow(limits?.primary_window, now), fallback: "session" as const },
    { window: codexWindow(limits?.secondary_window, now), fallback: "weekly" as const },
  ].filter((candidate) => candidate.window !== null);
  const exactKind = (seconds: number | undefined) =>
    seconds === SESSION_WINDOW_SECONDS ? "session" : seconds === WEEKLY_WINDOW_SECONDS ? "weekly" : undefined;
  const pick = (kind: "session" | "weekly"): UsageLimitWindow | null => {
    const match = candidates.find((candidate) => exactKind(candidate.window?.seconds) === kind)
      ?? candidates.find((candidate) => exactKind(candidate.window?.seconds) === undefined && candidate.fallback === kind);
    if (!match?.window) return null;
    return { usedPercent: match.window.usedPercent, resetsAt: match.window.resetsAt };
  };
  return { session: pick("session"), weekly: pick("weekly") };
}

function codexResets(usageBody: Record<string, unknown>, resetCredits: unknown): UsageLimitResets | null {
  const dedicated = record(resetCredits);
  const source = finiteNumber(dedicated?.available_count) !== undefined ? dedicated : record(usageBody.rate_limit_reset_credits);
  const count = finiteNumber(source?.available_count);
  if (!source || count === undefined || count < 0) return null;
  let nextExpiresAt: string | null = null;
  for (const entry of Array.isArray(source.credits) ? source.credits : []) {
    const credit = record(entry);
    if (!credit || (typeof credit.status === "string" && credit.status !== "available")) continue;
    const expiresAt = isoDate(credit.expires_at);
    if (expiresAt && (!nextExpiresAt || expiresAt < nextExpiresAt)) nextExpiresAt = expiresAt;
  }
  return { available: Math.floor(count), nextExpiresAt };
}

function creditBalance(raw: unknown): number | null {
  const value = typeof raw === "string" && /^\d+(?:\.\d+)?$/.test(raw.trim()) ? Number(raw) : raw;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** WHAM subscription credits only. A balance alone does not authorize spending. */
function codexCredits(body: Record<string, unknown>): CodexCredits | undefined {
  const credits = record(body.credits);
  if (!credits || credits.unlimited === true) return undefined;
  const balance = creditBalance(credits.balance);
  const spend = record(body.spend_control);
  if (spend?.reached === true) return { balance, availability: "blocked" };
  // Personal plans support fallback. Workspace policies and unknown plans need separate evidence.
  const personal = typeof body.plan_type === "string" && ["plus", "prolite", "pro", "promax"].includes(body.plan_type.trim().toLowerCase());
  const available = personal && balance !== null && balance > 0 && credits.has_credits === true
    && (body.spend_control == null || spend?.reached === false) && record(body.rate_limit)?.allowed !== false;
  return { balance, availability: available ? "available" : "unknown" };
}

export function mapCodexUsage(usage: unknown, resetCredits: unknown, now: Date): MappedProviderUsageLimits {
  const body = record(usage) ?? {};
  const { session, weekly } = classifyCodexWindows(body.rate_limit, now);
  const { plan, subscribed } = codexPlan(body.plan_type);
  return {
    provider: "openai-codex",
    plan,
    subscribed: subscribed ?? (session !== null || weekly !== null),
    session,
    weekly,
    resets: codexResets(body, resetCredits),
    credits: codexCredits(body),
    models: [],
    modelResets: [],
  };
}

/** The ChatGPT workspace id the usage endpoint requires, read from the access token's claims. */
export function chatgptAccountId(accessToken: string): string | undefined {
  const payload = accessToken.split(".")[1];
  if (!payload) return undefined;
  try {
    const claims = record(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    const accountId = record(claims?.["https://api.openai.com/auth"])?.chatgpt_account_id;
    return typeof accountId === "string" && accountId.length > 0 ? accountId : undefined;
  } catch {
    return undefined;
  }
}

// MARK: - Snapshot

export interface ProviderUsageLimitsEntry {
  credits?: CodexCredits;
  provider: UsageLimitsProviderId;
  plan: string | null;
  /** Last successful check. */
  checkedAt: string | null;
  /** Set when the latest check failed; windows then hold the last known values. */
  errorMessage: string | null;
  session: UsageLimitWindow | null;
  weekly: UsageLimitWindow | null;
  resets: UsageLimitResets | null;
  /** Absent when the provider reports no per-model allowance. */
  models?: UsageLimitModelWindow[];
  modelResets?: UsageLimitModelResets[];
}

/**
 * One stored sign-in of a provider, whether or not it is the one in use. Unlike a provider entry it
 * is listed even on a free plan or after a failed check, so the app can still offer to switch to it.
 */
export interface AccountUsageLimitsEntry {
  provider: UsageLimitsProviderId;
  accountId: string;
  label: string | null;
  name: string | null;
  active: boolean;
  plan: string | null;
  checkedAt: string | null;
  errorMessage: string | null;
  /** The stored sign-in no longer works; the user has to sign in again. */
  needsLogin: boolean;
  session: UsageLimitWindow | null;
  weekly: UsageLimitWindow | null;
  models?: UsageLimitModelWindow[];
}

export interface UsageLimitsSnapshotData {
  checkedAt: string;
  /** The account in use of each subscribed provider. */
  providers: ProviderUsageLimitsEntry[];
  /** Every stored sign-in, when the daemon keeps several per provider. */
  accounts?: AccountUsageLimitsEntry[];
}
