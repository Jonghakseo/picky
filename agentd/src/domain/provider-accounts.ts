/**
 * Several stored sign-ins per subscription provider, one of them in use.
 *
 * Picky keeps its own credential file (`<app support>/Auth/auth.json`) in the format the Pi SDK
 * reads. The account in use sits under the provider's own key (`anthropic`), which is the only key
 * the SDK, Task workers, subagents, and cron runs look at. Every other account waits under
 * `<provider>#<account id>`; the SDK ignores keys it has no provider for. Switching accounts swaps
 * two keys in one locked write, so there is never a moment with no credential or with two accounts
 * claiming to be in use, and a token refreshed by any process lands on the account it belongs to.
 *
 * Which account is in use is therefore read from the credential file itself: it is the listed
 * account that has no waiting key. `accounts.json` beside it only holds names and order.
 *
 * Pure rules only. The file work is in `runtime/provider-account-store.ts`.
 */

export const ACCOUNT_PROVIDER_IDS = ["anthropic", "openai-codex", "google-ai-ultra"] as const;
export type AccountProviderId = (typeof ACCOUNT_PROVIDER_IDS)[number];

export function isAccountProviderId(value: string): value is AccountProviderId {
  return (ACCOUNT_PROVIDER_IDS as readonly string[]).includes(value);
}

/** One stored sign-in, as kept in `accounts.json`. */
export interface ProviderAccountRecord {
  id: string;
  /** Stable id of the account at the provider. Two sign-ins with the same identity are one account. */
  identity?: string;
  /** What the provider calls the account: its email address. */
  label?: string;
  /** A name the user gave it. Shown instead of the label. */
  name?: string;
  /** Set while the credential is the one copied from the Pi CLI, which may still refresh the same token. */
  importedFromPi?: true;
  addedAt: string;
}

export interface ProviderAccountsFile {
  version: 1;
  providers: Partial<Record<AccountProviderId, ProviderAccountRecord[]>>;
}

/** One stored sign-in as the app sees it. */
export interface ProviderAccount {
  id: string;
  label?: string;
  name?: string;
  importedFromPi?: true;
  active: boolean;
}

export interface AccountIdentity {
  identity: string;
  label?: string;
}

export const ACCOUNT_NAME_MAX_LENGTH = 60;
const SLOT_SEPARATOR = "#";

export function accountSlotKey(provider: AccountProviderId, accountId: string): string {
  return `${provider}${SLOT_SEPARATOR}${accountId}`;
}

/** The account id of a waiting key of `provider`, or `undefined` for any other key. */
export function accountIdOfSlotKey(provider: AccountProviderId, key: string): string | undefined {
  const prefix = `${provider}${SLOT_SEPARATOR}`;
  return key.startsWith(prefix) && key.length > prefix.length ? key.slice(prefix.length) : undefined;
}

export function isOAuthCredential(value: unknown): value is { type: "oauth"; access: string; refresh: string; expires: number } {
  const credential = record(value);
  return credential?.type === "oauth"
    && typeof credential.access === "string"
    && typeof credential.refresh === "string"
    && typeof credential.expires === "number";
}

export interface ReconcileInput {
  provider: AccountProviderId;
  /** The credential file, parsed. */
  credentials: Readonly<Record<string, unknown>>;
  records: readonly ProviderAccountRecord[];
  newId: () => string;
  now: string;
}

export interface ReconciledAccounts {
  records: ProviderAccountRecord[];
  activeId: string | undefined;
  changed: boolean;
}

/**
 * Makes the account list agree with the credential file, which is the truth.
 *
 * - A sign-in under the provider's key that no listed account stands for (first start after the
 *   credentials were taken over from Pi, or a write that stopped between the two files) becomes a
 *   new account in use.
 * - A waiting key without a listed account is listed again, so no stored sign-in is ever orphaned.
 * - A listed account whose credential is gone is dropped.
 */
export function reconcileProviderAccounts(input: ReconcileInput): ReconciledAccounts {
  const { provider, credentials } = input;
  const waiting = new Set<string>();
  for (const [key, value] of Object.entries(credentials)) {
    const id = accountIdOfSlotKey(provider, key);
    if (id !== undefined && isOAuthCredential(value)) waiting.add(id);
  }
  const seen = new Set<string>();
  const unique = input.records.filter((entry) => {
    if (seen.has(entry.id)) return false;
    seen.add(entry.id);
    return true;
  });
  let changed = unique.length !== input.records.length;

  const hasActiveCredential = isOAuthCredential(credentials[provider]);
  const withoutSlot = unique.filter((entry) => !waiting.has(entry.id));
  let activeId: string | undefined;
  let records = unique;
  if (hasActiveCredential && withoutSlot.length > 0) {
    activeId = withoutSlot[0]!.id;
    if (withoutSlot.length > 1) {
      const dropped = new Set(withoutSlot.slice(1).map((entry) => entry.id));
      records = records.filter((entry) => !dropped.has(entry.id));
      changed = true;
    }
  } else if (hasActiveCredential) {
    const adopted: ProviderAccountRecord = { id: input.newId(), addedAt: input.now };
    activeId = adopted.id;
    records = [adopted, ...records];
    changed = true;
  } else if (withoutSlot.length > 0) {
    const dropped = new Set(withoutSlot.map((entry) => entry.id));
    records = records.filter((entry) => !dropped.has(entry.id));
    changed = true;
  }

  const listed = new Set(records.map((entry) => entry.id));
  for (const id of waiting) {
    if (listed.has(id)) continue;
    records = [...records, { id, addedAt: input.now }];
    changed = true;
  }
  return { records, activeId, changed };
}

export function toProviderAccounts(records: readonly ProviderAccountRecord[], activeId: string | undefined): ProviderAccount[] {
  return records.map((entry) => ({
    id: entry.id,
    ...(entry.label ? { label: entry.label } : {}),
    ...(entry.name ? { name: entry.name } : {}),
    ...(entry.importedFromPi ? { importedFromPi: true as const } : {}),
    active: entry.id === activeId,
  }));
}

/** A user-given account name, trimmed and bounded. Empty means "no name". */
export function normalizeAccountName(name: string): string | undefined {
  const trimmed = name.replace(/\s+/g, " ").trim().slice(0, ACCOUNT_NAME_MAX_LENGTH).trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

// MARK: - Identity

/**
 * A Claude sign-in belongs to one account inside one organization: the same person can hold a
 * personal plan and a team seat, and each has its own limits.
 */
export function claudeAccountIdentity(profile: unknown): AccountIdentity | undefined {
  const body = record(profile);
  const account = record(body?.account);
  const organization = record(body?.organization);
  const email = text(account?.email);
  const accountKey = text(account?.uuid) ?? email;
  if (!accountKey) return undefined;
  const organizationKey = text(organization?.uuid) ?? "";
  return { identity: `${accountKey}:${organizationKey}`, ...(email ? { label: email } : {}) };
}

/** A ChatGPT sign-in belongs to one user inside one workspace; both are claims of the access token. */
export function codexAccountIdentity(accessToken: string): AccountIdentity | undefined {
  const payload = accessToken.split(".")[1];
  if (!payload) return undefined;
  let claims: Record<string, unknown> | undefined;
  try {
    claims = record(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
  } catch {
    return undefined;
  }
  const auth = record(claims?.["https://api.openai.com/auth"]);
  const email = text(record(claims?.["https://api.openai.com/profile"])?.email);
  const userKey = text(auth?.chatgpt_user_id) ?? text(auth?.user_id) ?? email;
  if (!userKey) return undefined;
  const workspaceKey = text(auth?.chatgpt_account_id) ?? "";
  return { identity: `${userKey}:${workspaceKey}`, ...(email ? { label: email } : {}) };
}

/**
 * A Google AI Ultra plan sign-in belongs to one Google account. The sign-in asks for the `openid email` scopes,
 * so Google's OpenID userinfo answers with the account's stable `sub` and its address.
 */
export function googleAccountIdentity(userinfo: unknown): AccountIdentity | undefined {
  const body = record(userinfo);
  const subject = text(body?.sub);
  if (!subject) return undefined;
  const email = text(body?.email);
  return { identity: subject, ...(email ? { label: email } : {}) };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}
