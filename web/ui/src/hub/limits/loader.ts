/**
 * The plan limits between the Host and the Hub (`PickyUsageLimitsStore`, and the account actions of `PickyPiOAuthLoginController`).
 * The hosting page makes one for the window's life and follows it while the section is in view.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import { t } from "../../i18n";
import type { AccountNotice } from "./accounts";
import { LIMIT_PROVIDERS, type LimitMode, type LimitProviderId, type LimitsSnapshot, type ProviderLimits } from "./rules";

export const POLL_MS = 5 * 60_000;
export const RETRY_MS = 30_000;
const TIMEOUT_MS = 30_000;
/** The Mac's key in its defaults. */
const MODE_KEY = "picky.usageLimits.displayMode";

/** `message` is the daemon's own; without one the page has a sentence. */
export type LimitsAnswer = { ok: true; snapshot: LimitsSnapshot } | { ok: false; isDisconnected?: boolean; message?: string };
export interface LimitsRequests {
  read(force: boolean): Promise<LimitsAnswer>;
  /** Both resolve with why it failed, undefined when it was done. */
  switchAccount(provider: LimitProviderId, accountId: string): Promise<string | undefined>;
  signInAgain(provider: LimitProviderId, accountId: string): Promise<string | undefined>;
}

export interface LimitsState {
  snapshot?: LimitsSnapshot;
  isRefreshing: boolean;
  /** Why the latest request failed as a whole. The snapshot is then the last one that came. */
  error?: string;
  mode: LimitMode;
  /** The action on an account that has not been answered. */
  busy: Readonly<Partial<Record<LimitProviderId, "switch" | "signIn">>>;
  notices: Readonly<Partial<Record<LimitProviderId, AccountNotice>>>;
}

export interface LimitsLoader {
  state: ReadonlySignal<LimitsState>;
  /** Checks now if the last check is too old, and then every five minutes until the returned function is called. */
  follow(): () => void;
  /** Asks past the daemon's 60 seconds of reuse. */
  refresh(): Promise<void>;
  setMode(mode: LimitMode): void;
  switchAccount(provider: LimitProviderId, accountId: string): Promise<void>;
  signInAgain(provider: LimitProviderId, accountId: string): Promise<void>;
}

/** The cards in display order. After a request that failed as a whole every one of them is stale. */
export function shownProviders({ snapshot, error }: Pick<LimitsState, "snapshot" | "error">): ProviderLimits[] {
  return LIMIT_PROVIDERS.flatMap((id) => snapshot?.providers.find(({ provider }) => provider === id) ?? [])
    .map((provider) => (error === undefined ? provider : { ...provider, errorMessage: provider.errorMessage ?? error }));
}

export function createLimitsLoader(requests: LimitsRequests, { storage, now = Date.now }: { storage?: Pick<Storage, "getItem" | "setItem"> | undefined; now?: () => number } = {}): LimitsLoader {
  const state = signal<LimitsState>({ isRefreshing: false, mode: storage?.getItem(MODE_KEY) === "used" ? "used" : "remaining", busy: {}, notices: {} });
  const change = (part: Partial<LimitsState>): void => { state.value = { ...state.peek(), ...part }; };
  let newest = 0;
  /** When the next check is due. */
  let dueAt = -Infinity;

  async function answer(force: boolean): Promise<LimitsAnswer> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<LimitsAnswer>((resolve) => { timer = setTimeout(() => resolve({ ok: false, message: t("hub.stats.error.timedOut") }), TIMEOUT_MS); });
    const result = await Promise.race([requests.read(force), late]);
    clearTimeout(timer);
    return result;
  }
  /** Only the newest check is shown. */
  async function load(force: boolean): Promise<void> {
    const id = (newest += 1);
    // Not due again while it runs.
    dueAt = now() + TIMEOUT_MS;
    change({ isRefreshing: true });
    const result = await answer(force);
    if (id !== newest) return;
    dueAt = now() + (result.ok ? POLL_MS : RETRY_MS);
    const { error: _, ...rest } = state.peek();
    state.value = result.ok ? { ...rest, isRefreshing: false, snapshot: result.snapshot }
      : { ...rest, isRefreshing: false, error: result.isDisconnected ? t("hub.stats.error.disconnected") : result.message || t("hub.stats.error.generic") };
  }

  async function act(kind: "switch" | "signIn", provider: LimitProviderId, work: () => Promise<string | undefined>): Promise<void> {
    if (state.peek().busy[provider]) return;
    const without = <Value>(record: Readonly<Partial<Record<LimitProviderId, Value>>>): Partial<Record<LimitProviderId, Value>> => ({ ...record, [provider]: undefined });
    change({ busy: { ...state.peek().busy, [provider]: kind }, notices: without(state.peek().notices) });
    const failure = await work();
    const reading = failure === undefined ? load(true) : undefined;
    const notice: AccountNotice | undefined = failure !== undefined ? { kind: "failed", message: failure } : kind === "switch" ? { kind: "switched" } : undefined;
    change({ busy: without(state.peek().busy), notices: { ...state.peek().notices, [provider]: notice } });
    await reading;
  }

  return {
    state,
    follow() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let isFollowed = true;
      const next = async (): Promise<void> => {
        // A refresh by hand moves the time on.
        if (now() >= dueAt) await load(false);
        if (isFollowed) timer = setTimeout(() => void next(), Math.max(1_000, dueAt - now()));
      };
      void next();
      return () => {
        isFollowed = false;
        clearTimeout(timer);
      };
    },
    refresh: () => load(true),
    setMode(mode) {
      if (mode === state.peek().mode) return;
      change({ mode });
      storage?.setItem(MODE_KEY, mode);
    },
    async switchAccount(provider, accountId) {
      const account = state.peek().snapshot?.accounts?.find((known) => known.provider === provider && known.accountId === accountId);
      if (account && !account.active) await act("switch", provider, () => requests.switchAccount(provider, accountId));
    },
    signInAgain: (provider, accountId) => act("signIn", provider, () => requests.signInAgain(provider, accountId)),
  };
}
