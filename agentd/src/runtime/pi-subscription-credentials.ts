import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { CredentialStore } from "@earendil-works/pi-ai";
import type { AccountIdentity, AccountProviderId, ProviderAccount } from "../domain/provider-accounts.js";
import { settleCachedRuntimes, type CredentialWriteSettler } from "../application/credential-write-settle.js";

type ProviderId = "anthropic" | "openai-codex";

export interface SubscriptionCredentialRuntime extends CredentialWriteSettler {
  checkAuth(providerId: string): Promise<{ type: "api_key" | "oauth" } | undefined>;
  getAuth(providerId: string): Promise<{ auth: { apiKey?: string } } | undefined>;
}

/** The stored sign-ins whose tokens this reads. Implemented by `provider-account-store.ts`. */
export interface SubscriptionAccountStore {
  list(provider: AccountProviderId): Promise<ProviderAccount[]>;
  credentialStore(provider: AccountProviderId, accountId: string): CredentialStore;
  recordIdentity(provider: AccountProviderId, accountId: string, identity: AccountIdentity): Promise<void>;
}

export interface PiSubscriptionCredentialsOptions {
  createRuntime?: () => Promise<SubscriptionCredentialRuntime>;
  accounts?: {
    store: SubscriptionAccountStore;
    /** A runtime that sees `credentials` as its only credential store. */
    createRuntime?: (credentials: CredentialStore) => Promise<SubscriptionCredentialRuntime>;
  };
}

/**
 * OAuth access tokens for subscription-limit checks. Pi's credential store
 * refreshes an expiring token under its own lock, so this never races a live
 * Pi session that refreshes the same login.
 *
 * With stored accounts, each account gets a runtime of its own over a view of the
 * credential file that shows only that account (`ProviderAccountStore.credentialStore`),
 * so a waiting account's token is refreshed the same way as the one in use.
 */
export class PiSubscriptionCredentials implements CredentialWriteSettler {
  private readonly createRuntime: () => Promise<SubscriptionCredentialRuntime>;
  private readonly accountStore?: SubscriptionAccountStore;
  private readonly createAccountRuntime: (credentials: CredentialStore) => Promise<SubscriptionCredentialRuntime>;
  private runtimePromise?: Promise<SubscriptionCredentialRuntime>;
  private readonly accountRuntimes = new Map<string, Promise<SubscriptionCredentialRuntime>>();

  constructor(options: PiSubscriptionCredentialsOptions | (() => Promise<SubscriptionCredentialRuntime>) = {}) {
    const resolved = typeof options === "function" ? { createRuntime: options } : options;
    this.createRuntime = resolved.createRuntime ?? (() => ModelRuntime.create({ allowModelNetwork: false }));
    this.accountStore = resolved.accounts?.store;
    this.createAccountRuntime = resolved.accounts?.createRuntime
      ?? ((credentials) => ModelRuntime.create({ credentials, allowModelNetwork: false, refreshOnCreate: false }));
    if (this.accountStore) {
      const store = this.accountStore;
      this.accounts = (providerId) => store.list(providerId);
      this.recordIdentity = (providerId, accountId, identity) => store.recordIdentity(providerId, accountId, identity);
    }
  }

  /** Present only with stored accounts, which is how the limits service tells the two modes apart. */
  accounts?: (providerId: ProviderId) => Promise<ProviderAccount[]>;
  recordIdentity?: (providerId: ProviderId, accountId: string, identity: AccountIdentity) => Promise<void>;

  async oauthAccessToken(providerId: ProviderId, accountId?: string): Promise<string | undefined> {
    const runtime = await (accountId !== undefined && this.accountStore
      ? this.accountRuntime(this.accountStore, providerId, accountId)
      : this.runtime());
    const check = await runtime.checkAuth(providerId);
    if (check?.type !== "oauth") return undefined;
    const token = (await runtime.getAuth(providerId))?.auth.apiKey?.trim();
    return token ? token : undefined;
  }

  /** `getAuth` refreshes an expiring token and writes the new one; the daemon waits for that before it exits. */
  settleCredentialWrites(): Promise<void> {
    return settleCachedRuntimes([this.runtimePromise, ...this.accountRuntimes.values()]);
  }

  private accountRuntime(store: SubscriptionAccountStore, providerId: ProviderId, accountId: string): Promise<SubscriptionCredentialRuntime> {
    const key = `${providerId}#${accountId}`;
    let runtime = this.accountRuntimes.get(key);
    if (!runtime) {
      runtime = this.createAccountRuntime(store.credentialStore(providerId, accountId)).catch((error: unknown) => {
        this.accountRuntimes.delete(key);
        throw error;
      });
      this.accountRuntimes.set(key, runtime);
    }
    return runtime;
  }

  private runtime(): Promise<SubscriptionCredentialRuntime> {
    this.runtimePromise ??= this.createRuntime().catch((error: unknown) => {
      this.runtimePromise = undefined;
      throw error;
    });
    return this.runtimePromise;
  }
}
