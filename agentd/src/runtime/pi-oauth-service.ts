import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore, type AuthEvent, type AuthInteraction, type AuthPrompt, type Credential, type Provider } from "@earendil-works/pi-ai";
import { isAccountProviderId, type AccountIdentity, type AccountProviderId, type ProviderAccount } from "../domain/provider-accounts.js";
import { settleCachedRuntimes, type CredentialWriteSettler } from "../application/credential-write-settle.js";

export interface PiOAuthAuthStatus {
  configured: boolean;
  source?: string;
  label?: string;
  /** The provider's stored sign-ins, when this daemon keeps several per provider. */
  accounts?: ProviderAccount[];
  /** After a sign-in: the account it landed on, and whether that account is new. */
  signIn?: { accountId: string; outcome: "added" | "refreshed" };
}

/** The stored sign-ins this service adds to and switches between. Implemented by `provider-account-store.ts`. */
export interface PiOAuthAccountStore {
  list(provider: AccountProviderId): Promise<ProviderAccount[]>;
  add(
    provider: AccountProviderId,
    credential: Credential,
    options?: { identity?: AccountIdentity; replaceAccountId?: string },
  ): Promise<{ accountId: string; outcome: "added" | "refreshed" }>;
  activate(provider: AccountProviderId, accountId: string): Promise<void>;
  remove(provider: AccountProviderId, accountId: string): Promise<void>;
  rename(provider: AccountProviderId, accountId: string, name: string): Promise<void>;
}

export interface PiOAuthAccountsOptions {
  store: PiOAuthAccountStore;
  /**
   * A runtime whose credentials live in memory. A sign-in must not land on the provider's key,
   * which holds the account in use; the store decides where the new credential goes.
   */
  createLoginRuntime?: () => Promise<PiOAuthRuntime>;
  /** Asks the provider who a fresh sign-in is, so the same account is never listed twice. */
  identify?: (providerId: AccountProviderId, credential: Credential) => Promise<AccountIdentity | undefined>;
  /** The stored accounts or the one in use changed. */
  onChanged?: () => void;
}

export interface PiOAuthRuntime extends CredentialWriteSettler {
  getProvider(providerId: string): Provider | undefined;
  getProviderAuthStatus(providerId: string): PiOAuthAuthStatus;
  login(providerId: string, type: "oauth", interaction: AuthInteraction): Promise<Credential>;
  logout(providerId: string): Promise<void>;
  /** Retires the runtime: it starts no new token refresh, and resolves once the writes in progress finish. */
  dispose(): Promise<void>;
}

export interface PiOAuthLoginRequest {
  requestId: string;
  providerId: string;
  /** Sign this stored account in again, when the provider cannot say who signed in. */
  accountId?: string;
  owner: object;
  onNotify(event: AuthEvent): void;
  onPrompt(promptId: string, prompt: AuthPrompt): void;
}

export interface PiOAuthPromptAnswer {
  owner: object;
  requestId: string;
  promptId: string;
  value?: string;
  cancelled?: boolean;
}

export interface PiOAuthServiceOptions {
  createRuntime?: () => Promise<PiOAuthRuntime>;
  /** Without it the service keeps one sign-in per provider, straight in the runtime's credential file. */
  accounts?: PiOAuthAccountsOptions;
}

export interface PiOAuthHandling {
  status(providerId: string): Promise<PiOAuthAuthStatus>;
  login(request: PiOAuthLoginRequest): Promise<PiOAuthAuthStatus>;
  /** Without `accountId`, the account in use. */
  logout(providerId: string, accountId?: string): Promise<PiOAuthAuthStatus>;
  switchAccount(providerId: string, accountId: string): Promise<PiOAuthAuthStatus>;
  renameAccount(providerId: string, accountId: string, name: string): Promise<PiOAuthAuthStatus>;
  answerPrompt(answer: PiOAuthPromptAnswer): void;
  cancel(owner: object, requestId: string): boolean;
  cancelOwnedBy(owner: object): number;
}

interface PendingPrompt {
  resolve(value: string): void;
  reject(error: Error): void;
  cleanup(): void;
}

interface PendingLogin {
  providerId: string;
  owner: object;
  controller: AbortController;
  prompts: Map<string, PendingPrompt>;
  promptSequence: number;
}

/**
 * Owns Pi provider OAuth orchestration for app-facing Settings requests.
 *
 * Every login is bound to both its command id and the WebSocket object that
 * started it. Prompt answers, cancellation, and disconnect cleanup must match
 * that owner so a second local client cannot observe or steer another client's
 * credentials flow.
 */
export class PiOAuthService implements PiOAuthHandling, CredentialWriteSettler {
  private readonly createRuntime: () => Promise<PiOAuthRuntime>;
  private readonly accounts?: PiOAuthAccountsOptions;
  private runtimePromise: Promise<PiOAuthRuntime> | undefined;
  /** Runtimes replaced after an account change, kept until they are disposed. */
  private readonly retiringRuntimes = new Set<Promise<PiOAuthRuntime>>();
  private readonly logins = new Map<string, PendingLogin>();
  private readonly providerRequests = new Map<string, string>();
  private readonly signingOutProviders = new Set<string>();

  constructor(options: PiOAuthServiceOptions = {}) {
    this.createRuntime = options.createRuntime ?? (() => ModelRuntime.create({ allowModelNetwork: false }));
    this.accounts = options.accounts;
  }

  async status(providerId: string): Promise<PiOAuthAuthStatus> {
    const runtime = await this.runtime();
    this.requireOAuthProvider(runtime, providerId);
    const status = runtime.getProviderAuthStatus(providerId);
    if (!this.accounts || !isAccountProviderId(providerId)) return status;
    const accounts = await this.accounts.store.list(providerId);
    // The credential file is the truth; the runtime's snapshot may be from before the last change.
    if (accounts.some((account) => account.active)) return { configured: true, source: "stored", accounts };
    return { ...(status.source === "stored" ? { configured: false } : status), accounts };
  }

  async switchAccount(providerId: string, accountId: string): Promise<PiOAuthAuthStatus> {
    const { accounts, provider } = this.requireAccounts(providerId);
    this.requireIdle(providerId);
    await accounts.store.activate(provider, accountId);
    this.accountsChanged();
    return this.status(providerId);
  }

  async renameAccount(providerId: string, accountId: string, name: string): Promise<PiOAuthAuthStatus> {
    const { accounts, provider } = this.requireAccounts(providerId);
    await accounts.store.rename(provider, accountId, name);
    this.accountsChanged();
    return this.status(providerId);
  }

  async login(request: PiOAuthLoginRequest): Promise<PiOAuthAuthStatus> {
    if (this.logins.has(request.requestId)) {
      throw new Error(`Pi OAuth request already exists: ${request.requestId}`);
    }
    const existingRequestId = this.providerRequests.get(request.providerId);
    if (existingRequestId) {
      throw new Error(`Pi OAuth login already in progress for '${request.providerId}' (${existingRequestId})`);
    }
    if (this.signingOutProviders.has(request.providerId)) {
      throw new Error(`Pi OAuth logout already in progress for '${request.providerId}'`);
    }

    // Reserve synchronously before the first await. WebSocket commands can be
    // dispatched concurrently while ModelRuntime is still initializing; a
    // post-await reservation lets two requests pass both single-flight checks.
    const pending: PendingLogin = {
      providerId: request.providerId,
      owner: request.owner,
      controller: new AbortController(),
      prompts: new Map(),
      promptSequence: 0,
    };
    this.logins.set(request.requestId, pending);
    this.providerRequests.set(request.providerId, request.requestId);

    // A sign-in to a stored account gets a runtime of its own, retired once the sign-in ends.
    let loginRuntime: PiOAuthRuntime | undefined;
    try {
      const accounts = this.accounts && isAccountProviderId(request.providerId) ? this.accounts : undefined;
      if (accounts) loginRuntime = await (accounts.createLoginRuntime ?? createInMemoryLoginRuntime)();
      const runtime = loginRuntime ?? await this.runtime();
      if (pending.controller.signal.aborted) throw new Error("Pi OAuth login cancelled");
      this.requireOAuthProvider(runtime, request.providerId);
      const credential = await runtime.login(request.providerId, "oauth", {
        signal: pending.controller.signal,
        notify: request.onNotify,
        prompt: (prompt) => this.prompt(request, pending, prompt),
      });
      if (!accounts || !isAccountProviderId(request.providerId)) return runtime.getProviderAuthStatus(request.providerId);
      // Not being able to ask who signed in must not lose the sign-in: it is stored as its own account.
      const identity = await accounts.identify?.(request.providerId, credential).catch(() => undefined);
      // `cancel` already let the next sign-in or sign-out through; a late credential must not land on top of it.
      if (pending.controller.signal.aborted) throw new Error("Pi OAuth login cancelled");
      const signIn = await accounts.store.add(request.providerId, credential, { identity, replaceAccountId: request.accountId });
      this.accountsChanged();
      return { ...await this.status(request.providerId), signIn };
    } finally {
      this.finishLogin(request.requestId, pending, new Error("Pi OAuth login finished"));
      void loginRuntime?.dispose().catch(() => {});
    }
  }

  async logout(providerId: string, accountId?: string): Promise<PiOAuthAuthStatus> {
    this.requireIdle(providerId);

    // As with login, reserve before waiting for ModelRuntime initialization so
    // concurrent websocket commands cannot remove credentials twice or race a login.
    this.signingOutProviders.add(providerId);
    try {
      const runtime = await this.runtime();
      this.requireOAuthProvider(runtime, providerId);
      if (this.accounts && isAccountProviderId(providerId)) {
        const target = accountId ?? (await this.accounts.store.list(providerId)).find((account) => account.active)?.id;
        if (target !== undefined) {
          await this.accounts.store.remove(providerId, target);
          this.accountsChanged();
          return await this.status(providerId);
        }
      }
      await runtime.logout(providerId);
      // ModelRuntime reports the effective credential source after deletion.
      // This can remain configured when an environment or API-key fallback exists.
      return runtime.getProviderAuthStatus(providerId);
    } finally {
      this.signingOutProviders.delete(providerId);
    }
  }

  /**
   * The status runtime refreshes an expiring token when it starts and writes the new one; the daemon waits
   * for that before it exits. A runtime replaced after an account change may still be writing, so it counts too.
   */
  settleCredentialWrites(): Promise<void> {
    return settleCachedRuntimes([this.runtimePromise, ...this.retiringRuntimes]);
  }

  answerPrompt(answer: PiOAuthPromptAnswer): void {
    const login = this.ownedLogin(answer.owner, answer.requestId);
    const prompt = login.prompts.get(answer.promptId);
    if (!prompt) throw new Error(`Unknown Pi OAuth prompt: ${answer.promptId}`);
    login.prompts.delete(answer.promptId);
    prompt.cleanup();
    if (answer.cancelled === true) {
      prompt.reject(new Error("Pi OAuth prompt cancelled"));
      return;
    }
    if (answer.value === undefined) throw new Error("Pi OAuth prompt answer requires a value");
    prompt.resolve(answer.value);
  }

  cancel(owner: object, requestId: string): boolean {
    const login = this.logins.get(requestId);
    if (!login) return false;
    if (login.owner !== owner) throw new Error(`Pi OAuth request '${requestId}' is owned by another client`);
    // Free the provider at once: the user may already have started the next sign-in.
    if (this.providerRequests.get(login.providerId) === requestId) this.providerRequests.delete(login.providerId);
    this.cancelLogin(login, new Error("Pi OAuth login cancelled"));
    return true;
  }

  cancelOwnedBy(owner: object): number {
    let cancelled = 0;
    for (const login of this.logins.values()) {
      if (login.owner !== owner) continue;
      this.cancelLogin(login, new Error("Pi OAuth login cancelled because the client disconnected"));
      cancelled += 1;
    }
    return cancelled;
  }

  private requireAccounts(providerId: string): { accounts: PiOAuthAccountsOptions; provider: AccountProviderId } {
    if (!this.accounts || !isAccountProviderId(providerId)) throw new Error(`'${providerId}' keeps a single sign-in`);
    return { accounts: this.accounts, provider: providerId };
  }

  /** A sign-in or sign-out that is still running owns the provider's credentials. */
  private requireIdle(providerId: string): void {
    const existingRequestId = this.providerRequests.get(providerId);
    if (existingRequestId) {
      throw new Error(`Pi OAuth login already in progress for '${providerId}' (${existingRequestId})`);
    }
    if (this.signingOutProviders.has(providerId)) {
      throw new Error(`Pi OAuth logout already in progress for '${providerId}'`);
    }
  }

  /** The status runtime read the credential file before this change; the next status builds a new one. */
  private accountsChanged(): void {
    const replaced = this.runtimePromise;
    if (replaced) {
      // A replaced runtime still refreshing an old token in the background could rotate it after the account changed.
      // A failed disposal still hands the runtime on, so exit waits for a token write it may have left running.
      const retired = replaced.then(async (runtime) => {
        await runtime.dispose().catch(() => {});
        return runtime;
      });
      this.retiringRuntimes.add(retired);
      void settleCachedRuntimes([retired]).catch(() => {}).finally(() => this.retiringRuntimes.delete(retired));
    }
    this.runtimePromise = undefined;
    this.accounts?.onChanged?.();
  }

  private async runtime(): Promise<PiOAuthRuntime> {
    this.runtimePromise ??= this.createRuntime();
    return await this.runtimePromise;
  }

  private requireOAuthProvider(runtime: PiOAuthRuntime, providerId: string): void {
    const provider = runtime.getProvider(providerId);
    if (!provider?.auth.oauth) {
      throw new Error(`Unknown Pi OAuth provider '${providerId}'`);
    }
  }

  private prompt(request: PiOAuthLoginRequest, login: PendingLogin, prompt: AuthPrompt): Promise<string> {
    if (login.controller.signal.aborted) return Promise.reject(new Error("Pi OAuth login cancelled"));
    const promptId = `${request.requestId}-prompt-${++login.promptSequence}`;
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const settle = (result: { value: string } | { error: Error }) => {
        if (settled) return;
        settled = true;
        login.prompts.delete(promptId);
        cleanup();
        if ("value" in result) resolve(result.value);
        else reject(result.error);
      };
      const onLoginAbort = () => settle({ error: new Error("Pi OAuth login cancelled") });
      const onPromptAbort = () => settle({ error: new Error("Pi OAuth prompt cancelled") });
      const cleanup = () => {
        login.controller.signal.removeEventListener("abort", onLoginAbort);
        prompt.signal?.removeEventListener("abort", onPromptAbort);
      };
      login.controller.signal.addEventListener("abort", onLoginAbort, { once: true });
      prompt.signal?.addEventListener("abort", onPromptAbort, { once: true });
      login.prompts.set(promptId, {
        resolve: (value) => settle({ value }),
        reject: (error) => settle({ error }),
        cleanup,
      });
      request.onPrompt(promptId, prompt);
    });
  }

  private ownedLogin(owner: object, requestId: string): PendingLogin {
    const login = this.logins.get(requestId);
    if (!login) throw new Error(`Unknown Pi OAuth request: ${requestId}`);
    if (login.owner !== owner) throw new Error(`Pi OAuth request '${requestId}' is owned by another client`);
    return login;
  }

  private cancelLogin(login: PendingLogin, error: Error): void {
    for (const prompt of login.prompts.values()) {
      prompt.cleanup();
      prompt.reject(error);
    }
    login.prompts.clear();
    login.controller.abort(error);
  }

  private finishLogin(requestId: string, login: PendingLogin, error: Error): void {
    if (this.logins.get(requestId) !== login) return;
    this.logins.delete(requestId);
    if (this.providerRequests.get(login.providerId) === requestId) {
      this.providerRequests.delete(login.providerId);
    }
    for (const prompt of login.prompts.values()) {
      prompt.cleanup();
      prompt.reject(error);
    }
    login.prompts.clear();
  }
}

function createInMemoryLoginRuntime(): Promise<PiOAuthRuntime> {
  return ModelRuntime.create({ credentials: new InMemoryCredentialStore(), allowModelNetwork: false, refreshOnCreate: false });
}
