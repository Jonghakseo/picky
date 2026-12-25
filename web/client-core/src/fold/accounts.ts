/**
 * The AI accounts: a port of `Picky/App/PickyPiOAuthLoginController.swift` with its runner. The primary daemon keeps the sign-ins and runs
 * the provider's login; this opens the page the provider names and answers the one question a login asks. What came of an action is state,
 * so every window shows it.
 */
import { randomUUID } from "node:crypto";
import { HostCommandError, HostNoAnswerError } from "../host/errors";
import type { HostClient, HostCommand, HostFrame, HostStream } from "../host/host-client";
import { errorMessage } from "../log";
import type { AccountFailure, AccountProvider, AccountsTopicState, AccountStatus, ProviderAccounts, SignInMethod, StoredAccount } from "../page/protocol-accounts";

export const ACCOUNT_PROVIDERS = ["openai-codex", "anthropic", "google-ai-ultra"] as const satisfies readonly AccountProvider[];
/** Only ChatGPT lets the user choose. */
const OFFERS_CODE: ReadonlySet<AccountProvider> = new Set(["openai-codex"]);
/** The Pi SDK's names for the two ways. */
const METHOD_OPTION: Record<SignInMethod, string> = { browser: "browser", deviceCode: "device_code" };
const STATUS_TIMEOUT_MS = 5_000;
const RELOAD_TIMEOUT_MS = 10_000;

export class AccountProblem extends Error {
  constructor(readonly code: AccountFailure["kind"] | "busy" | "cancelled", readonly detail = "") {
    super(detail || code);
  }
}

export interface AccountsOptions {
  host: Pick<HostClient, "request" | "send" | "openStream">;
  /** Absent without a shell. */
  openUrl?(url: string): Promise<void>;
  onChanged(): void;
  /** Every daemon has the new credentials: the models may be others. */
  onCredentialsChanged(): void;
  statusTimeoutMs?: number;
  reloadTimeoutMs?: number;
}

interface Login {
  /** The Host command it is, until that was answered. */
  requestId: string;
  method: SignInMethod;
  accountId?: string;
  fail(problem: AccountProblem): void;
}

interface Held {
  state: ProviderAccounts;
  /** Grows with every check, sign-in and sign-out, so the end of an older one changes nothing. */
  work: number;
  login?: Login;
}

type StatusFrame = HostFrame & { configured: boolean; source?: string; label?: string; accounts?: StoredAccount[]; signIn?: { accountId: string; outcome: "added" | "refreshed" } };

export class Accounts {
  private readonly held = Object.fromEntries(ACCOUNT_PROVIDERS.map((provider): [AccountProvider, Held] => [provider, { state: { status: { kind: "unknown" }, accounts: [] }, work: 0 }])) as Record<AccountProvider, Held>;
  private readonly reloads = new Map<string, { expected?: number; received: number; done(): void }>();

  constructor(private readonly options: AccountsOptions) {}

  state(): AccountsTopicState {
    return { providers: Object.fromEntries(ACCOUNT_PROVIDERS.map((provider) => [provider, this.held[provider].state])) as AccountsTopicState["providers"] };
  }

  async refreshAll(): Promise<void> {
    await Promise.all(ACCOUNT_PROVIDERS.map((provider) => this.refresh(provider)));
  }

  async refresh(provider: AccountProvider): Promise<void> {
    if (this.isBusy(provider)) return;
    const isCurrent = this.begin(provider, { kind: "checking" });
    try {
      const status = await this.ask(provider, { type: "getPiOAuthStatus" });
      if (isCurrent()) this.apply(provider, status);
    } catch (error) {
      if (isCurrent()) this.set(provider, { status: { kind: "failed", failure: failureOf(error) } });
    }
  }

  async signIn(provider: AccountProvider, { method = "browser", accountId }: { method?: SignInMethod; accountId?: string } = {}): Promise<void> {
    if (this.isBusy(provider)) throw new AccountProblem("busy");
    if (method === "deviceCode" && !OFFERS_CODE.has(provider)) throw new AccountProblem("codeUnavailable");
    const hadAccounts = this.held[provider].state.accounts.length > 0;
    const isCurrent = this.begin(provider, { kind: "signingIn", method }, { clearsNotice: true });
    try {
      const status = await this.login(provider, method, accountId);
      if (!isCurrent()) throw new AccountProblem("cancelled");
      this.apply(provider, status);
      // Adding an account that is listed already is worth a line; signing one in again is not.
      if (hadAccounts && accountId === undefined && status.signIn?.outcome === "refreshed") this.set(provider, { notice: { kind: "alreadyConnected", accountId: status.signIn.accountId } });
      this.options.onCredentialsChanged();
    } catch (error) {
      if (isCurrent()) this.settle(provider, error, hadAccounts);
      throw problemOf(error);
    }
  }

  cancelSignIn(provider: AccountProvider): void {
    const held = this.held[provider];
    if (held.state.status.kind !== "signingIn") return;
    held.login?.fail(new AccountProblem("cancelled"));
    held.login = undefined;
    held.work += 1;
    this.set(provider, { status: { kind: held.state.accounts.length > 0 ? "configured" : "notConfigured" } });
    void this.refresh(provider);
  }

  /** The provider gives every attempt its own address, so opening the page again is a new attempt of the same kind. */
  reopenSignIn(provider: AccountProvider): void {
    const { login } = this.held[provider];
    if (!login) return;
    const { method, accountId } = login;
    this.cancelSignIn(provider);
    // What comes of it is in the topic.
    this.signIn(provider, { method, ...(accountId === undefined ? {} : { accountId }) }).catch(() => {});
  }

  async signOut(provider: AccountProvider, accountId?: string): Promise<void> {
    if (this.isBusy(provider)) throw new AccountProblem("busy");
    const keepsAccounts = accountId !== undefined || this.held[provider].state.accounts.length > 0;
    const isCurrent = this.begin(provider, { kind: "signingOut" }, { clearsNotice: true });
    try {
      const status = await this.ask(provider, { type: "signOutPiOAuth", ...(accountId === undefined ? {} : { accountId }) });
      await this.reloadEveryDaemon();
      if (isCurrent()) this.apply(provider, status);
      this.options.onCredentialsChanged();
    } catch (error) {
      if (isCurrent()) this.settle(provider, error, keepsAccounts);
      throw problemOf(error);
    }
  }

  /** Conversations read the credentials again with their next request, so no daemon reloads. The account in use, or one that is gone, changes nothing. */
  async switchTo(provider: AccountProvider, accountId: string): Promise<void> {
    const { state } = this.held[provider];
    if (this.isBusy(provider) || state.switchingTo !== undefined) throw new AccountProblem("busy");
    // The plan limits name accounts before this list was read once.
    if (state.accounts.length > 0 && state.accounts.find(({ id }) => id === accountId)?.active !== false) return;
    this.set(provider, { notice: undefined, switchingTo: accountId });
    try {
      this.apply(provider, await this.ask(provider, { type: "switchPiOAuthAccount", accountId }));
      this.set(provider, { notice: { kind: "switched", accountId }, switchingTo: undefined });
      this.options.onCredentialsChanged();
    } catch (error) {
      this.set(provider, { notice: { kind: "failed", failure: failureOf(error) }, switchingTo: undefined });
      throw problemOf(error);
    }
  }

  async rename(provider: AccountProvider, accountId: string, name: string): Promise<void> {
    if (this.isBusy(provider)) throw new AccountProblem("busy");
    if (!this.held[provider].state.accounts.some(({ id }) => id === accountId)) return;
    this.set(provider, { notice: undefined });
    try {
      this.apply(provider, await this.ask(provider, { type: "renamePiOAuthAccount", accountId, name }));
      this.options.onCredentialsChanged();
    } catch (error) {
      this.set(provider, { notice: { kind: "failed", failure: failureOf(error) } });
      throw problemOf(error);
    }
  }

  /** Takes a frame about a sign-in under way; returns false for any other. */
  receive(frame: HostFrame): boolean {
    switch (frame.type) {
      case "piOAuthStatus": return true;
      case "piOAuthUrlRequested":
        this.pageNamed(frame);
        return true;
      case "piOAuthPromptRequested":
        this.prompted(frame);
        return true;
      case "commandFanout": {
        const reload = this.reloads.get(String(frame.commandId));
        if (!reload) return false;
        reload.expected = Number(frame.daemonCount);
        if (reload.received >= reload.expected) reload.done();
        return true;
      }
      case "piAuthenticationReloaded": {
        const reload = this.reloads.get(String(frame.requestId));
        if (reload) {
          reload.received += 1;
          if (reload.expected !== undefined && reload.received >= reload.expected) reload.done();
        }
        return true;
      }
      default: return false;
    }
  }

  // MARK: One sign-in

  private async login(provider: AccountProvider, method: SignInMethod, accountId: string | undefined): Promise<StatusFrame> {
    const held = this.held[provider];
    const requestId = randomUUID();
    let fail!: Login["fail"];
    const failed = new Promise<never>((_, reject) => { fail = reject; });
    const login: Login = { requestId, method, ...(accountId === undefined ? {} : { accountId }), fail };
    held.login = login;
    try {
      const answered = this.options.host.request(
        { type: "signInPiOAuth", providerId: provider, ...(accountId === undefined ? {} : { accountId }) },
        // A person is at work in the browser: there is no time limit.
        { id: requestId, timeoutMs: "none", matches: isStatusOf(requestId) },
      );
      // Whoever loses the race is not left unheard.
      answered.catch(() => {});
      let status: StatusFrame;
      try {
        status = await Promise.race([answered, failed]) as StatusFrame;
      } catch (error) {
        // The daemon may still wait for the browser, and hold the port the next attempt needs.
        this.options.host.send({ type: "cancelPiOAuth", requestId }).catch(() => {});
        throw error;
      }
      await Promise.race([this.reloadEveryDaemon(), failed]);
      return status;
    } finally {
      failed.catch(() => {});
      if (held.login === login) held.login = undefined;
    }
  }

  private loginOf(frame: HostFrame): { provider: AccountProvider; login: Login } | undefined {
    const provider = ACCOUNT_PROVIDERS.find((id) => id === frame.providerId);
    const login = provider && this.held[provider].login;
    return login?.requestId === frame.requestId ? { provider: provider!, login: login! } : undefined;
  }

  /** The way the user chose decides, never what the frame carries: a browser sign-in does not turn into one with a code, or the other way. */
  private pageNamed(frame: HostFrame): void {
    const found = this.loginOf(frame);
    if (!found) return;
    const { provider, login } = found;
    const url = String(frame.url);
    if (!URL.canParse(url) || !["http:", "https:"].includes(new URL(url).protocol)) return login.fail(new AccountProblem("invalidUrl", url));
    if (login.method === "deviceCode") {
      if (typeof frame.userCode !== "string" || frame.userCode === "") return login.fail(new AccountProblem("codeMissing"));
      return this.set(provider, { status: { kind: "signingIn", method: "deviceCode", code: { userCode: frame.userCode, url } } });
    }
    const notOpened = (): void => login.fail(new AccountProblem("browserNotOpened", url));
    if (this.options.openUrl) this.options.openUrl(url).catch(notOpened);
    else notOpened();
  }

  private prompted(frame: HostFrame): void {
    const found = this.loginOf(frame);
    if (!found) return;
    const { login } = found;
    const answer = (part: { value: string } | { cancelled: true }): void => {
      this.options.host.send({ type: "answerPiOAuthPrompt", requestId: login.requestId, promptId: frame.promptId, ...part }).catch((error: unknown) => login.fail(problemOf(error)));
    };
    // The browser's callback answers it. Left open it can still win; a cancel ends both.
    if (frame.promptType === "manual_code") return;
    if (frame.promptType !== "select") return answer({ cancelled: true });
    const wanted = METHOD_OPTION[login.method];
    if (!(frame.options as Array<{ id: string }> | undefined)?.some(({ id }) => id === wanted)) return login.fail(new AccountProblem(login.method === "browser" ? "browserUnavailable" : "codeUnavailable"));
    answer({ value: wanted });
  }

  /** Done when each daemon the Host passed it to has answered. */
  private async reloadEveryDaemon(): Promise<void> {
    let stream: HostStream | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        stream = this.options.host.openStream({ type: "reloadPiAuthentication" }, { onEvent: () => {}, onFail: reject });
        this.reloads.set(stream.id, { received: 0, done: resolve });
        timer = setTimeout(() => reject(new AccountProblem("timedOut")), this.options.reloadTimeoutMs ?? RELOAD_TIMEOUT_MS);
      });
    } finally {
      clearTimeout(timer);
      if (stream) this.reloads.delete(stream.id);
      stream?.close();
    }
  }

  // MARK: State

  private isBusy(provider: AccountProvider): boolean {
    const { kind } = this.held[provider].state.status;
    return kind === "signingIn" || kind === "signingOut";
  }

  private begin(provider: AccountProvider, status: AccountStatus, { clearsNotice = false } = {}): () => boolean {
    const held = this.held[provider];
    const work = (held.work += 1);
    this.set(provider, { status, ...(clearsNotice ? { notice: undefined } : {}) });
    return () => held.work === work;
  }

  private async ask(provider: AccountProvider, command: HostCommand): Promise<StatusFrame> {
    const id = randomUUID();
    return await this.options.host.request({ ...command, providerId: provider }, { id, timeoutMs: this.options.statusTimeoutMs ?? STATUS_TIMEOUT_MS, matches: isStatusOf(id) }) as StatusFrame;
  }

  private apply(provider: AccountProvider, { configured, source, label, accounts = [] }: StatusFrame): void {
    // `stored` is Pi's word for a sign-in it saved; the page has a better one.
    const from = label ?? (source === "stored" ? undefined : source);
    this.set(provider, { accounts, status: configured ? { kind: "configured", ...(from === undefined ? {} : { source: from }) } : { kind: "notConfigured" } });
  }

  /** Accounts that are still there are not hidden behind a failure. */
  private settle(provider: AccountProvider, error: unknown, keepsAccounts: boolean): void {
    const failure = failureOf(error);
    if (keepsAccounts && this.held[provider].state.accounts.length > 0) this.set(provider, { status: { kind: "configured" }, notice: { kind: "failed", failure } });
    else this.set(provider, { status: { kind: "failed", failure } });
  }

  private set(provider: AccountProvider, change: { [Key in keyof ProviderAccounts]?: ProviderAccounts[Key] | undefined }): void {
    const held = this.held[provider];
    held.state = withoutUndefined<ProviderAccounts>({ ...held.state, ...change });
    this.options.onChanged();
  }
}

function withoutUndefined<T extends object>(value: { [Key in keyof T]: T[Key] | undefined }): T {
  return Object.fromEntries(Object.entries(value).filter(([, part]) => part !== undefined)) as T;
}

const isStatusOf = (id: string) => (frame: HostFrame): boolean => frame.type === "piOAuthStatus" && frame.requestId === id;

function problemOf(error: unknown): AccountProblem {
  if (error instanceof AccountProblem) return error;
  if (error instanceof HostNoAnswerError && error.reason === "timeout") return new AccountProblem("timedOut");
  if (error instanceof HostCommandError) return new AccountProblem("service", error.message);
  // Lost, or never there.
  return error instanceof Error && error.name.startsWith("Host") ? new AccountProblem("disconnected") : new AccountProblem("service", errorMessage(error));
}

function failureOf(error: unknown): AccountFailure {
  const { code, detail } = problemOf(error);
  return { kind: code as AccountFailure["kind"], ...(detail === "" ? {} : { detail }) };
}
