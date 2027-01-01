import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import {
  ACCOUNT_PROVIDER_IDS,
  accountSlotKey,
  codexAccountIdentity,
  isAccountProviderId,
  isOAuthCredential,
  normalizeAccountName,
  reconcileProviderAccounts,
  toProviderAccounts,
  type AccountIdentity,
  type AccountProviderId,
  type ProviderAccount,
  type ProviderAccountRecord,
  type ProviderAccountsFile,
} from "../domain/provider-accounts.js";
import { loadPiSdkDistModule } from "./picky-mcp.js";

/** Read by the patched Pi SDK and CLI (`patches/pi-coding-agent@*.patch`): every `auth.json` they open is this file. */
export const PI_AUTH_PATH_ENV = "PI_CODING_AGENT_AUTH_PATH";

export function pickyAuthDirectory(appSupportDir: string): string {
  return join(appSupportDir, "Auth");
}

/** Picky's own provider credentials, apart from the Pi CLI's `~/.pi/agent/auth.json`. */
export function pickyAuthPath(appSupportDir: string): string {
  return join(pickyAuthDirectory(appSupportDir), "auth.json");
}

export function pickyAccountsPath(appSupportDir: string): string {
  return join(pickyAuthDirectory(appSupportDir), "accounts.json");
}

export function createProviderAccountStore(appSupportDir: string): ProviderAccountStore {
  return new ProviderAccountStore({ authPath: pickyAuthPath(appSupportDir), accountsPath: pickyAccountsPath(appSupportDir) });
}

/**
 * Points this process, and every Pi process it starts (Task workers, subagents), at Picky's own
 * credential file. On the primary it first takes over the Pi CLI's credentials (`importFrom`).
 * Call before any runtime is created.
 */
export async function usePickyCredentialFile(options: {
  appSupportDir: string;
  /** Only the primary takes credentials over; a child starts after it. */
  importLegacy: boolean;
  env?: NodeJS.ProcessEnv;
  legacyAuthPath?: string;
}): Promise<{ imported: number; firstRun: boolean } | undefined> {
  const env = options.env ?? process.env;
  // Assigned, not defaulted: a daemon started from a Pickle's shell must not use that Picky's file.
  env[PI_AUTH_PATH_ENV] = pickyAuthPath(options.appSupportDir);
  if (!options.importLegacy) return undefined;
  return createProviderAccountStore(options.appSupportDir).importFrom(options.legacyAuthPath ?? join(getAgentDir(), "auth.json"));
}

/**
 * The account of `provider` in use right now, without the lock: both files are replaced whole, and this only names the
 * account a request just failed on. Nothing is written, unlike `list`.
 */
export function readAccountInUse(authPath: string, provider: AccountProviderId): { id: string; label?: string } | undefined {
  const credentials = readJsonObject(authPath);
  if (!credentials) return undefined;
  const records = readAccountsFile(join(dirname(authPath), "accounts.json")).providers[provider] ?? [];
  const { records: listed, activeId } = reconcileProviderAccounts({ provider, credentials, records, newId: () => "", now: "" });
  const account = activeId ? listed.find((entry) => entry.id === activeId) : undefined;
  const label = account?.name ?? account?.label;
  return account ? { id: account.id, ...(label ? { label } : {}) } : undefined;
}

/** The SDK's locked JSON file: one lock for every process that reads or refreshes a credential. */
export interface AuthFileBackend {
  withLockAsync<T>(
    fn: (current: string | undefined) => Promise<{ result: T; next?: string }>,
    options?: AuthOperationOptions,
  ): Promise<T>;
}

export async function loadAuthFileBackend(authPath: string): Promise<AuthFileBackend> {
  const module = await loadPiSdkDistModule("./core/auth-storage.js");
  const Backend = module.FileAuthStorageBackend;
  if (typeof Backend !== "function") throw new Error("Pi SDK auth storage moved: FileAuthStorageBackend");
  // A Pi internal that only this declaration describes.
  return new (Backend as new (path: string) => AuthFileBackend)(authPath);
}

export interface ProviderAccountStoreOptions {
  authPath: string;
  accountsPath: string;
  backend?: () => Promise<AuthFileBackend>;
  now?: () => Date;
  newId?: () => string;
}

export type AccountAddOutcome = "added" | "refreshed";

interface Transaction {
  credentials: Record<string, unknown>;
  records(provider: AccountProviderId): ProviderAccountRecord[];
  setRecords(provider: AccountProviderId, records: ProviderAccountRecord[]): void;
  activeId(provider: AccountProviderId): string | undefined;
  /** The key that holds `accountId`'s credential right now. */
  keyOf(provider: AccountProviderId, accountId: string): string | undefined;
}

/**
 * The stored sign-ins of each subscription provider and the one in use (`domain/provider-accounts.ts`
 * has the layout and its reasons). Every change is one write of the credential file under the SDK's
 * own lock, so a session refreshing a token in another process never sees half of a switch.
 */
export class ProviderAccountStore {
  private readonly accountsPath: string;
  private readonly loadBackend: () => Promise<AuthFileBackend>;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private backend?: Promise<AuthFileBackend>;

  constructor(options: ProviderAccountStoreOptions) {
    this.accountsPath = options.accountsPath;
    this.loadBackend = options.backend ?? (() => loadAuthFileBackend(options.authPath));
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => randomBytes(6).toString("hex"));
  }

  /**
   * Copies the Pi CLI's credentials once, the first time Picky runs with its own file, so an
   * existing sign-in keeps working. Later runs only pick up providers Picky has no sign-in screen
   * for (an API key, another OAuth provider), never an account of a provider Picky manages.
   */
  async importFrom(legacyAuthPath: string): Promise<{ imported: number; firstRun: boolean }> {
    const legacy = readJsonObject(legacyAuthPath);
    const firstRun = !existsSync(this.accountsPath);
    if (!firstRun && !legacy) return { imported: 0, firstRun };
    let imported = 0;
    const takenAccounts: AccountProviderId[] = [];
    await this.transact((tx) => {
      for (const [key, value] of Object.entries(legacy ?? {})) {
        if (key.includes("#") || key in tx.credentials || !looksLikeCredential(value)) continue;
        if (!firstRun && isAccountProviderId(key)) continue;
        tx.credentials[key] = value;
        imported += 1;
        if (isAccountProviderId(key)) takenAccounts.push(key);
      }
    }, {
      alwaysWriteAccounts: firstRun,
      // The account's record exists only after the list was brought in line with the copied credential.
      afterReconcile: (tx) => {
        for (const provider of takenAccounts) {
          const activeId = tx.activeId(provider);
          tx.setRecords(provider, tx.records(provider).map((entry) => entry.id === activeId ? { ...entry, importedFromPi: true as const } : entry));
        }
      },
    });
    return { imported, firstRun };
  }

  async list(provider: AccountProviderId): Promise<ProviderAccount[]> {
    return this.transact((tx) => toProviderAccounts(tx.records(provider), tx.activeId(provider)));
  }

  /**
   * Stores a finished sign-in. A sign-in for an account already listed (same identity, or the
   * account the user asked to sign in again when the provider could not be asked who it is)
   * replaces that account's credential. Anything else is a new account, in use only when the
   * provider had none.
   */
  async add(
    provider: AccountProviderId,
    credential: Credential,
    options: { identity?: AccountIdentity; replaceAccountId?: string } = {},
  ): Promise<{ accountId: string; outcome: AccountAddOutcome }> {
    return this.transact((tx) => {
      const records = tx.records(provider);
      const identity = options.identity ?? identityOfCredential(provider, credential);
      // The account the user chose to sign in again is replaced when the provider cannot say who signed in, and
      // also when that account was stored before anyone could (a Google sign-in whose userinfo lookup failed): it
      // then learns its identity here, since nothing else asks Google later.
      const existing = (identity ? records.find((entry) => entry.identity === identity.identity) : undefined)
        ?? (options.replaceAccountId
          ? records.find((entry) => entry.id === options.replaceAccountId && (!identity || !entry.identity))
          : undefined);
      if (existing) {
        const key = tx.keyOf(provider, existing.id) ?? accountSlotKey(provider, existing.id);
        tx.credentials[key] = credential;
        // Its own sign-in now: the Pi CLI no longer shares this account's refresh token.
        tx.setRecords(provider, records.map((entry) => {
          if (entry.id !== existing.id) return entry;
          const { importedFromPi: _taken, ...own } = entry;
          return identity ? withIdentity(own, identity) : own;
        }));
        return { accountId: existing.id, outcome: "refreshed" as const };
      }
      const account: ProviderAccountRecord = withIdentity({ id: this.newId(), addedAt: this.now().toISOString() }, identity);
      const key = tx.activeId(provider) === undefined ? provider : accountSlotKey(provider, account.id);
      tx.credentials[key] = credential;
      tx.setRecords(provider, [...records, account]);
      return { accountId: account.id, outcome: "added" as const };
    });
  }

  /** Puts `accountId` in use. The account that was in use keeps its (latest) credential under its waiting key. */
  async activate(provider: AccountProviderId, accountId: string): Promise<void> {
    await this.transact((tx) => {
      const current = tx.activeId(provider);
      if (current === accountId) return;
      const slot = accountSlotKey(provider, accountId);
      if (!isOAuthCredential(tx.credentials[slot])) throw new Error(`Unknown ${provider} account: ${accountId}`);
      if (current !== undefined) tx.credentials[accountSlotKey(provider, current)] = tx.credentials[provider];
      tx.credentials[provider] = tx.credentials[slot];
      Reflect.deleteProperty(tx.credentials, slot);
    });
  }

  /** Deletes an account's credential. When it was the one in use, the next listed account takes over. */
  async remove(provider: AccountProviderId, accountId: string): Promise<void> {
    await this.transact((tx) => {
      const records = tx.records(provider);
      if (!records.some((entry) => entry.id === accountId)) throw new Error(`Unknown ${provider} account: ${accountId}`);
      const wasActive = tx.activeId(provider) === accountId;
      const remaining = records.filter((entry) => entry.id !== accountId);
      if (wasActive) {
        Reflect.deleteProperty(tx.credentials, provider);
        const next = remaining.find((entry) => isOAuthCredential(tx.credentials[accountSlotKey(provider, entry.id)]));
        if (next) {
          const slot = accountSlotKey(provider, next.id);
          tx.credentials[provider] = tx.credentials[slot];
          Reflect.deleteProperty(tx.credentials, slot);
        }
      } else {
        Reflect.deleteProperty(tx.credentials, accountSlotKey(provider, accountId));
      }
      tx.setRecords(provider, remaining);
    });
  }

  async rename(provider: AccountProviderId, accountId: string, name: string): Promise<void> {
    await this.transact((tx) => {
      const records = tx.records(provider);
      if (!records.some((entry) => entry.id === accountId)) throw new Error(`Unknown ${provider} account: ${accountId}`);
      const normalized = normalizeAccountName(name);
      tx.setRecords(provider, records.map((entry) => {
        if (entry.id !== accountId) return entry;
        const { name: _previous, ...rest } = entry;
        return normalized ? { ...rest, name: normalized } : rest;
      }));
    });
  }

  /** Remembers who an account is, once the provider said so (a profile read during a limits check). */
  async recordIdentity(provider: AccountProviderId, accountId: string, identity: AccountIdentity): Promise<void> {
    await this.transact((tx) => {
      const records = tx.records(provider);
      const entry = records.find((candidate) => candidate.id === accountId);
      if (!entry || (entry.identity === identity.identity && entry.label === identity.label)) return;
      tx.setRecords(provider, records.map((candidate) => candidate.id === accountId ? withIdentity(candidate, identity) : candidate));
    });
  }

  /**
   * A credential store that shows one account as its provider's only credential, wherever that
   * account currently sits. A `ModelRuntime` built on it reads and refreshes that account's token
   * through the SDK's normal path, whether or not the account is the one in use.
   */
  credentialStore(provider: AccountProviderId, accountId: string): CredentialStore {
    const read = async (providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> => {
      if (providerId !== provider) return undefined;
      return this.transact((tx) => {
        const key = tx.keyOf(provider, accountId);
        const credential = key ? tx.credentials[key] : undefined;
        return isOAuthCredential(credential) ? structuredClone(credential) as Credential : undefined;
      }, { signal: options?.signal });
    };
    return {
      read,
      list: async (options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> =>
        (await read(provider, options)) ? [{ providerId: provider, type: "oauth" }] : [],
      modify: async (providerId, fn, options) => {
        if (providerId !== provider) return undefined;
        return this.transact(async (tx) => {
          const key = tx.keyOf(provider, accountId);
          if (!key) return undefined;
          const current = tx.credentials[key] as Credential | undefined;
          const next = await fn(current ? structuredClone(current) : undefined);
          if (next === undefined) return current;
          tx.credentials[key] = next;
          return next;
        }, { signal: options?.signal });
      },
      // An account leaves through `remove`, never through a runtime that only reads its token.
      delete: async () => {},
    };
  }

  private async transact<T>(
    fn: (tx: Transaction) => T | Promise<T>,
    options: { alwaysWriteAccounts?: boolean; signal?: AbortSignal; afterReconcile?: (tx: Transaction) => void } = {},
  ): Promise<T> {
    this.backend ??= this.loadBackend().catch((error: unknown) => {
      this.backend = undefined;
      throw error;
    });
    const backend = await this.backend;
    return backend.withLockAsync(async (current) => {
      const before = current?.trim() ? current : "{}";
      const credentials = parseObject(before);
      const file = readAccountsFile(this.accountsPath);
      const storedAccounts = JSON.stringify(file);
      const activeIds = new Map<AccountProviderId, string | undefined>();
      const reconcile = (provider: AccountProviderId): void => {
        const reconciled = reconcileProviderAccounts({
          provider,
          credentials,
          records: file.providers[provider] ?? [],
          newId: this.newId,
          now: this.now().toISOString(),
        });
        file.providers[provider] = reconciled.records.map((entry) => {
          if (entry.identity) return entry;
          const key = entry.id === reconciled.activeId ? provider : accountSlotKey(provider, entry.id);
          return withIdentity(entry, identityOfCredential(provider, credentials[key]));
        });
        activeIds.set(provider, reconciled.activeId);
      };
      for (const provider of ACCOUNT_PROVIDER_IDS) reconcile(provider);

      const tx: Transaction = {
        credentials,
        records: (provider) => file.providers[provider] ?? [],
        setRecords: (provider, records) => { file.providers[provider] = records; },
        activeId: (provider) => activeIds.get(provider),
        keyOf: (provider, accountId) => {
          if (activeIds.get(provider) === accountId) return provider;
          const slot = accountSlotKey(provider, accountId);
          return isOAuthCredential(credentials[slot]) ? slot : undefined;
        },
      };
      const result = await fn(tx);
      // The change may have moved the account in use; bring the list in line before saving it.
      for (const provider of ACCOUNT_PROVIDER_IDS) reconcile(provider);
      options.afterReconcile?.(tx);

      if (options.alwaysWriteAccounts || JSON.stringify(file) !== storedAccounts) writeAccountsFile(this.accountsPath, file);
      const next = JSON.stringify(credentials, null, 2);
      return next === JSON.stringify(parseObject(before), null, 2) ? { result } : { result, next };
    }, { signal: options.signal });
  }
}

function identityOfCredential(provider: AccountProviderId, credential: unknown): AccountIdentity | undefined {
  // ChatGPT's access token names its user and workspace; Claude's has to be asked over the network.
  return provider === "openai-codex" && isOAuthCredential(credential) ? codexAccountIdentity(credential.access) : undefined;
}

function withIdentity(entry: ProviderAccountRecord, identity: AccountIdentity | undefined): ProviderAccountRecord {
  if (!identity) return entry;
  const { label: _previous, ...rest } = entry;
  return { ...rest, identity: identity.identity, ...(identity.label ? { label: identity.label } : {}) };
}

function looksLikeCredential(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const type = (value as { type?: unknown }).type;
  return type === "api_key" || isOAuthCredential(value);
}

function parseObject(content: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(content.replace(/^\uFEFF/, ""));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid auth.json: expected an object");
  return parsed as Record<string, unknown>;
}

function readJsonObject(path: string): Record<string, unknown> | undefined {
  try {
    return parseObject(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function readAccountsFile(path: string): ProviderAccountsFile {
  const providers: ProviderAccountsFile["providers"] = {};
  const stored = readJsonObject(path)?.providers;
  if (stored !== null && typeof stored === "object" && !Array.isArray(stored)) {
    for (const provider of ACCOUNT_PROVIDER_IDS) {
      const entries = (stored as Record<string, unknown>)[provider];
      if (!Array.isArray(entries)) continue;
      providers[provider] = entries.flatMap((entry): ProviderAccountRecord[] => {
        if (entry === null || typeof entry !== "object") return [];
        const { id, identity, label, name, importedFromPi, addedAt } = entry as Record<string, unknown>;
        if (typeof id !== "string" || id.length === 0) return [];
        return [{
          id,
          ...(typeof identity === "string" ? { identity } : {}),
          ...(typeof label === "string" ? { label } : {}),
          ...(typeof name === "string" ? { name } : {}),
          ...(importedFromPi === true ? { importedFromPi: true as const } : {}),
          addedAt: typeof addedAt === "string" ? addedAt : new Date(0).toISOString(),
        }];
      });
    }
  }
  return { version: 1, providers };
}

function writeAccountsFile(path: string, file: ProviderAccountsFile): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Write then rename, so a reader never sees half a file.
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(temporary, path);
}
