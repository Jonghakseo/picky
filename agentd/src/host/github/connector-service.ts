import type { LogField } from "../../local-log.js";
import { deriveConnectorState, mayInstall, pickyCopyNeedsUpdate } from "./connector-state.js";
import type { GhAuthReading } from "./gh-auth-policy.js";
import type { GhInstallProgress, GhInstallResult } from "./gh-installer.js";
import { GhInstallError } from "./gh-installer.js";
import type { GhLookup, GhPassedOver, GhTool } from "./gh-locator.js";
import type { GhLoginRun, LoginPurpose } from "./gh-login.js";
import { LOGIN_TIMEOUT_MS } from "./gh-login.js";
import type { GithubConnectorSnapshot, GithubErrorCode } from "./protocol.js";
import type { RateLimitState, Throttle } from "./rate-limit-policy.js";
import type { GithubWatchStore } from "./watch-store.js";

/**
 * The Host's side of the Hub's GitHub card (docs/github-connector-plan.md 4): finds `gh`, downloads it when there is none, reads the
 * login status, runs the device login, and keeps the master switch. It owns the card's state and sends it to every client that
 * registered `github`. It never stores a token: `gh` does.
 *
 * Every outside effect comes in through `GithubConnectorDeps`, so the behavior is tested with fakes and never touches a real login.
 */

export class GithubConnectorError extends Error {
  constructor(readonly code: GithubErrorCode, message: string) {
    super(message);
    this.name = "GithubConnectorError";
  }
}

export interface GithubConnectorClient {
  sendGithubConnector(snapshot: GithubConnectorSnapshot, commandId?: string): void;
}

export interface GithubConnectorDeps {
  store: GithubWatchStore;
  /** Looks for `gh` (see `gh-locator.ts`), with its version, and says which too-old `gh` of the user's it passed over. */
  locate(): Promise<GhLookup>;
  readAuth(tool: GhTool): Promise<GhAuthReading>;
  installer: { readonly pinnedVersion: string; install(request: { signal: AbortSignal; onProgress: (progress: GhInstallProgress) => void }): Promise<GhInstallResult> };
  startLogin(tool: GhTool, purpose: LoginPurpose, onPrompt: (prompt: { code?: string; url?: string }) => void): GhLoginRun;
  /** The request limit's view (`GithubReadQueue.throttle`). */
  throttle(): Throttle;
  now?: () => number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

type Failure = NonNullable<GithubConnectorSnapshot["failure"]>;

/** The device login in progress. `run` is set once `gh` has been started; the prompt can arrive as it starts. */
interface LoginSession {
  purpose: LoginPurpose;
  expiresAtMs: number;
  run?: GhLoginRun;
  code?: string;
  url?: string;
}

/** Install progress reaches clients at most this often (a phase change always does). */
const PROGRESS_EMIT_MS = 250;
/** A Picky-owned copy that failed to update, or a copy that failed to download in place of a too-old `gh`, is not retried more often than this. */
const AUTO_UPDATE_RETRY_MS = 60 * 60_000;
/** The card's "the account changed" line stays this long, then goes (a client that was away still sees it once it is back). */
export const ACCOUNT_NOTICE_MS = 60 * 60_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

export class GithubConnectorService {
  private readonly clients = new Set<GithubConnectorClient>();
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private revision = 0;
  private checked = false;
  private tool: GhTool | undefined;
  private passedOver: GhPassedOver | undefined;
  private lastFallbackInstallMs = Number.NEGATIVE_INFINITY;
  private auth: GhAuthReading | undefined;
  private refreshing: Promise<void> | undefined;
  private refreshingAgain: Promise<void> | undefined;
  private installing: { progress: GhInstallProgress; abort: AbortController } | undefined;
  private installFailure: Failure | undefined;
  private lastProgressEmitMs = 0;
  private lastAutoUpdateMs = Number.NEGATIVE_INFINITY;
  private login: LoginSession | undefined;
  private loginFailure: Failure | undefined;
  private throttleTimer: NodeJS.Timeout | undefined;
  private accountNotice: { from: string; to: string; untilMs: number } | undefined;
  private noticeTimer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(private readonly deps: GithubConnectorDeps) {
    this.now = deps.now ?? Date.now;
  }

  // MARK: Clients

  /** A client registered `github`: it gets the state now, and every change after. The first client also starts the first look at `gh`. */
  attach(client: GithubConnectorClient): void {
    this.clients.add(client);
    client.sendGithubConnector(this.snapshot());
    if (!this.checked) void this.refresh();
  }

  detach(client: GithubConnectorClient): void {
    this.clients.delete(client);
  }

  /** `listener` runs after every change of the state (not for each client). Returns the function that removes it. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.throttleTimer);
    clearTimeout(this.noticeTimer);
    this.installing?.abort.abort();
    this.login?.run?.cancel();
    this.clients.clear();
  }

  // MARK: State

  snapshot(): GithubConnectorSnapshot {
    const record = this.deps.store.read();
    const state = deriveConnectorState({
      checked: this.checked,
      tool: this.tool,
      auth: this.auth,
      installing: this.installing !== undefined,
      installFailed: this.installFailure !== undefined,
      signingIn: this.login !== undefined,
    });
    const throttle = this.deps.throttle();
    const failure = this.installFailure ?? this.loginFailure ?? this.authFailure();
    const account = this.auth?.kind === "connected" || this.auth?.kind === "missingScopes" ? this.auth : undefined;
    return {
      revision: this.revision,
      state,
      ...(account ? { login: account.login, scopes: account.scopes } : {}),
      ...(this.tool ? { tool: { source: this.tool.source, ...(this.tool.version === undefined ? {} : { version: this.tool.version }) } } : {}),
      ...(this.installing ? { install: this.installing.progress } : {}),
      ...(this.login
        ? { loginSession: { purpose: this.login.purpose, ...(this.login.code === undefined ? {} : { code: this.login.code }), ...(this.login.url === undefined ? {} : { url: this.login.url }), expiresAt: new Date(this.login.expiresAtMs).toISOString() } }
        : {}),
      ...(failure ? { failure } : {}),
      ...throttleFields(throttle),
      ...this.accountChangedField(),
      watching: record.enabled,
    };
  }

  private accountChangedField(): Pick<GithubConnectorSnapshot, "accountChanged"> {
    const notice = this.accountNotice;
    return notice && notice.untilMs > this.now() ? { accountChanged: { from: notice.from, to: notice.to } } : {};
  }

  private authFailure(): Failure | undefined {
    return this.auth?.kind === "failed" && this.tool ? { kind: "status", code: this.auth.code, message: this.auth.message } : undefined;
  }

  private emit(): void {
    if (this.stopped) return;
    this.revision += 1;
    const snapshot = this.snapshot();
    for (const client of this.clients) client.sendGithubConnector(snapshot);
    for (const listener of [...this.listeners]) listener();
    this.scheduleThrottleEnd(snapshot);
    this.scheduleNoticeEnd();
  }

  /** The "account changed" line ends by the clock, with nothing to tell the queue: send the state again then. */
  private scheduleNoticeEnd(): void {
    clearTimeout(this.noticeTimer);
    if (!this.accountNotice) return;
    const wait = this.accountNotice.untilMs - this.now();
    if (wait <= 0) return;
    this.noticeTimer = setTimeout(() => {
      this.accountNotice = undefined;
      this.emit();
    }, Math.min(wait + 50, MAX_TIMER_MS));
    this.noticeTimer.unref();
  }

  /** The request limit's wait ends by the clock, with no response to tell the queue: send the state again then. */
  private scheduleThrottleEnd(snapshot: GithubConnectorSnapshot): void {
    clearTimeout(this.throttleTimer);
    if (snapshot.throttledUntil === undefined) return;
    const wait = Date.parse(snapshot.throttledUntil) - this.now();
    if (wait <= 0) return;
    this.throttleTimer = setTimeout(() => this.emit(), Math.min(wait + 50, MAX_TIMER_MS));
    this.throttleTimer.unref();
  }

  /** The read queue's throttle changed: keep it across a restart and tell the clients. */
  noteThrottleChanged(rateLimit: RateLimitState): void {
    if (this.stopped) return;
    this.deps.store.update({ rateLimit });
    this.emit();
  }

  // MARK: Looking at gh

  /**
   * Finds `gh` and reads its login. A call made while a look is running waits for one more look that starts after it, because the
   * running one may have read `gh` before a login or an install that the caller just finished. Calls made meanwhile share that look.
   */
  refresh(): Promise<void> {
    if (!this.refreshing) {
      this.refreshing = this.look().finally(() => {
        this.refreshing = undefined;
      });
      return this.refreshing;
    }
    this.refreshingAgain ??= this.refreshing.then(() => {
      this.refreshingAgain = undefined;
      return this.refresh();
    });
    return this.refreshingAgain;
  }

  private async look(): Promise<void> {
    try {
      const lookup = await this.deps.locate();
      this.tool = lookup.tool;
      this.passedOver = lookup.passedOver;
      if (this.passedOver) this.deps.log?.("github gh too old, passed over", { path: this.passedOver.path, version: this.passedOver.version });
      this.auth = this.tool ? await this.deps.readAuth(this.tool) : undefined;
      if (this.auth?.kind === "connected" || this.auth?.kind === "missingScopes") {
        const record = this.deps.store.read();
        // A different account starts the notification feed over: its `Last-Modified` belongs to the account that read it.
        if (record.login !== this.auth.login) {
          this.deps.store.update({ login: this.auth.login, lastModified: null });
          // The very first account is not a change; every later one is told to the card once (docs/github-connector-plan.md 4.5).
          if (record.login !== undefined && record.login.toLowerCase() !== this.auth.login.toLowerCase()) this.accountNotice = { from: record.login, to: this.auth.login, untilMs: this.now() + ACCOUNT_NOTICE_MS };
        }
      }
    } catch (error) {
      this.deps.log?.("github look failed", { error: error instanceof Error ? error.message : String(error) });
      this.auth = this.tool ? { kind: "failed", code: "statusFailed", message: "The login status could not be read." } : undefined;
    }
    this.checked = true;
    if (this.shouldReplacePassedOverGh()) {
      this.lastFallbackInstallMs = this.now();
      this.startInstall(false);
      return;
    }
    this.emit();
  }

  /**
   * The user's `gh` is too old and Picky has no copy: download one without waiting for a press, because the card has nothing else to
   * offer. The user's `gh` stays where it is. A failure shows on the card with its retry button, and is not retried on its own sooner
   * than `AUTO_UPDATE_RETRY_MS`.
   */
  private shouldReplacePassedOverGh(): boolean {
    if (this.tool || !this.passedOver || this.installing || this.login) return false;
    return this.now() - this.lastFallbackInstallMs >= AUTO_UPDATE_RETRY_MS;
  }

  /** `githubStatus`: answers the asker with the state. With `refresh`, looks again first, and brings an older Picky copy up to the pinned version. */
  async status(client: GithubConnectorClient, commandId: string, refresh: boolean): Promise<void> {
    if (refresh || !this.checked) await this.refresh();
    client.sendGithubConnector(this.snapshot(), commandId);
    if (refresh) this.maybeUpdatePickyCopy();
  }

  private maybeUpdatePickyCopy(): void {
    if (this.installing || this.login || !pickyCopyNeedsUpdate(this.tool, this.deps.installer.pinnedVersion)) return;
    if (this.now() - this.lastAutoUpdateMs < AUTO_UPDATE_RETRY_MS) return;
    this.lastAutoUpdateMs = this.now();
    this.startInstall(true);
  }

  // MARK: Install

  install(): void {
    if (this.installing) return;
    if (this.login) throw new GithubConnectorError("githubBusy", "A login is running.");
    if (!this.checked) throw new GithubConnectorError("githubBusy", "gh is still being looked for.");
    if (!mayInstall(this.tool)) throw new GithubConnectorError("githubInvalid", "gh is already installed.");
    this.startInstall(false);
  }

  /** `quiet`: an update of Picky's own copy; if it fails, the working copy stays in use and the card says nothing. */
  private startInstall(quiet: boolean): void {
    const abort = new AbortController();
    this.installFailure = undefined;
    this.lastProgressEmitMs = 0;
    this.installing = { progress: { phase: "downloading", receivedBytes: 0 }, abort };
    this.emit();
    void this.deps.installer
      .install({
        signal: abort.signal,
        onProgress: (progress) => {
          if (this.installing?.abort !== abort) return;
          const phaseChanged = this.installing.progress.phase !== progress.phase;
          this.installing.progress = progress;
          if (phaseChanged || this.now() - this.lastProgressEmitMs >= PROGRESS_EMIT_MS) {
            this.lastProgressEmitMs = this.now();
            this.emit();
          }
        },
      })
      .then(
        async () => {
          this.installing = undefined;
          await this.refresh();
        },
        (error: unknown) => {
          this.installing = undefined;
          const cancelled = error instanceof GhInstallError && error.code === "cancelled";
          if (!cancelled && !quiet) {
            this.installFailure = { kind: "install", code: error instanceof GhInstallError && error.code !== "cancelled" ? error.code : "installFailed", message: error instanceof Error ? error.message : String(error) };
          }
          if (!cancelled) this.deps.log?.("github install failed", { quiet, error: error instanceof Error ? error.message : String(error) });
          this.emit();
        },
      );
  }

  cancelInstall(): void {
    this.installing?.abort.abort();
  }

  // MARK: Login

  startLogin(purpose: LoginPurpose): void {
    if (this.login) {
      if (this.login.purpose === purpose) return;
      throw new GithubConnectorError("githubBusy", "Another login is running.");
    }
    if (this.installing) throw new GithubConnectorError("githubBusy", "gh is being installed.");
    const { tool } = this;
    if (!tool) throw new GithubConnectorError("githubToolMissing", "gh is not installed.");
    if (purpose === "scopes" && this.auth?.kind !== "connected" && this.auth?.kind !== "missingScopes") {
      throw new GithubConnectorError("githubNotSignedIn", "Sign in before adding permissions.");
    }
    this.loginFailure = undefined;
    const session: LoginSession = { purpose, expiresAtMs: this.now() + LOGIN_TIMEOUT_MS };
    this.login = session;
    const run = this.deps.startLogin(tool, purpose, (prompt) => {
      if (this.login !== session) return;
      if (prompt.code !== undefined) session.code = prompt.code;
      if (prompt.url !== undefined) session.url = prompt.url;
      this.emit();
    });
    session.run = run;
    this.emit();
    void run.done.then(async (outcome) => {
      if (this.login !== session) return;
      this.login = undefined;
      if (outcome.kind === "failed") this.loginFailure = { kind: "login", code: "loginFailed", message: outcome.message };
      else if (outcome.kind === "timedOut") this.loginFailure = { kind: "login", code: "loginTimedOut", message: "The login was not approved in time." };
      if (outcome.kind === "succeeded") await this.refresh();
      else this.emit();
    });
  }

  cancelLogin(): void {
    this.login?.run?.cancel();
  }

  // MARK: Master switch

  setWatching(enabled: boolean): void {
    this.deps.store.update({ enabled });
    this.emit();
  }
}

/** The wait the card shows, and whether it is the slower or the stopped kind. */
function throttleFields(throttle: Throttle): Pick<GithubConnectorSnapshot, "throttledUntil" | "throttleMode"> {
  if (throttle.mode === "normal" || throttle.untilMs === undefined) return {};
  return { throttledUntil: new Date(throttle.untilMs).toISOString(), throttleMode: throttle.mode };
}
