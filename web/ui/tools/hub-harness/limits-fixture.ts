/** The plan limits on fixture data, through the loader a real Hub uses: what the Host would answer is in `limitsWorld`. */
import { signal } from "@preact/signals";
import { createLimitsLoader, type LimitsAnswer } from "../../src/hub/limits/loader";
import type { AccountLimits, LimitProviderId, LimitsSnapshot, ProviderLimits } from "../../src/hub/limits/rules";
import type { PlanLimitsActions, PlanLimitsProps } from "../../src/hub/limits/PlanLimits";
import { recorded } from "./fixture";
import { GALLERY_NOW } from "./statistics-fixture";

const HOUR = 3_600_000;
const later = (hours: number): string => new Date(GALLERY_NOW + hours * HOUR).toISOString();

const claude: ProviderLimits = {
  provider: "anthropic", plan: "Max 20x", checkedAt: later(-0.05), errorMessage: null,
  // 2.5 of 5 hours are left: 50% would be.
  session: { usedPercent: 75, resetsAt: later(2.5) }, weekly: { usedPercent: 40, resetsAt: later(84) },
  models: [{ model: "Fable", usedPercent: 92, resetsAt: later(28) }],
  resets: { available: 1, nextExpiresAt: later(40) }, modelResets: [{ model: "Fable", available: 2, nextExpiresAt: later(24 * 60) }],
};
const chatgpt: ProviderLimits = {
  provider: "openai-codex", plan: "Plus", checkedAt: later(0), errorMessage: null, session: null, weekly: { usedPercent: 20, resetsAt: null },
  credits: { balance: 125.5, availability: "available" }, resets: { available: 0, nextExpiresAt: null },
};
const account = (accountId: string, part: Partial<AccountLimits> = {}): AccountLimits => ({
  provider: "anthropic", accountId, label: `${accountId}@example.com`, name: null, active: false, plan: "Max 5x", errorMessage: null, needsLogin: false, session: null, weekly: null, ...part,
});
const inUse = account("me", { active: true, plan: "Max 20x", session: claude.session, weekly: claude.weekly, models: claude.models });

/** The daemon's order is not the page's. */
export const oneAccount: LimitsSnapshot = { providers: [chatgpt, claude], accounts: [inUse] };
/** The account in use is spent; of the others one is fit to go on, one nearly out, one signed out, one unread. */
export const severalAccounts: LimitsSnapshot = {
  providers: [{ ...claude, session: { usedPercent: 100, resetsAt: later(1) } }, chatgpt],
  accounts: [
    { ...inUse, session: { usedPercent: 100, resetsAt: later(1) } },
    account("work", { name: "Work", session: { usedPercent: 10, resetsAt: later(4) }, weekly: { usedPercent: 75, resetsAt: later(50) }, models: [{ model: "Fable", usedPercent: 12, resetsAt: later(50) }] }),
    account("spare", { session: { usedPercent: 95, resetsAt: later(2) }, weekly: { usedPercent: 10, resetsAt: later(50) } }),
    account("old", { needsLogin: true, errorMessage: "refresh failed" }),
    account("unread", { label: null, errorMessage: "HTTP 503" }),
  ],
};

export const limitsWorld = {
  answer: { ok: true, snapshot: new URLSearchParams(location.search).get("limits") === "accounts" ? severalAccounts : oneAccount } as LimitsAnswer,
  /** Why the next action on an account fails. */
  failure: undefined as string | undefined,
  now: GALLERY_NOW,
  /** While set, a check has no answer. */
  held: undefined as Promise<void> | undefined,
  release: () => {},
  hold(): void { limitsWorld.held = new Promise((resolve) => { limitsWorld.release = () => { limitsWorld.held = undefined; resolve(); }; }); },
};

const requests = recorded({
  async read(_force: boolean) {
    await limitsWorld.held;
    return limitsWorld.answer;
  },
  async switchAccount(_provider: LimitProviderId, _accountId: string) { return limitsWorld.failure; },
  async signInAgain(_provider: LimitProviderId, _accountId: string) { return limitsWorld.failure; },
}, "limits.");
export const limitsLoader = createLimitsLoader(requests, { now: () => limitsWorld.now });
void limitsLoader.refresh();

export const limitsActions = recorded<PlanLimitsActions>({
  refresh: () => void limitsLoader.refresh(), setMode: limitsLoader.setMode, openUrl: () => undefined,
  switchAccount: (provider, id) => void limitsLoader.switchAccount(provider, id), signInAgain: (provider, id) => void limitsLoader.signInAgain(provider, id),
}, "planLimits.");

const pinned = signal<ReadonlySet<LimitProviderId>>(new Set());
/** As on a Mac, whose menu bar shows them. */
export const limitsPins: NonNullable<PlanLimitsProps["pins"]> = {
  get shown() { return pinned.value; },
  set(provider, isShown) {
    const next = new Set(pinned.value);
    if (isShown) next.add(provider);
    else next.delete(provider);
    pinned.value = next;
  },
};
