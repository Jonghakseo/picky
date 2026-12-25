/** The plan limits' rules (`PickyUsageLimitsStoreTests`, and the limit card's part of `PickyProviderAccountsTests`). */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale, t } from "../../i18n";
import { cardAccounts } from "./accounts";
import { createLimitsLoader, POLL_MS, RETRY_MS, shownProviders, type LimitsAnswer, type LimitsRequests } from "./loader";
import { checkedText, creditsText, durationText, paceMarker, paceOf, remainingPercent, resetsDeadline, resetsText, resetText, shortValueText, shownPercent, toneOf, valueText, type AccountLimits, type LimitsSnapshot, type LimitWindow } from "./rules";

const strings = hubStrings();
beforeAll(() => { (globalThis as any).__STRINGS__ = strings; });
beforeEach(() => setLocale("en"));

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const inMs = (ms: number): string => new Date(NOW + ms).toISOString();
const used = (usedPercent: number, resetsIn?: number): LimitWindow => ({ usedPercent, resetsAt: resetsIn === undefined ? null : inMs(resetsIn) });
const fixture = JSON.parse(readFileSync(new URL("../../../../../contracts/protocol/usage-limits-result.event.json", import.meta.url), "utf8")).snapshot as LimitsSnapshot;

describe("a limit", () => {
  // parity: P25-164
  it("is judged by what is left", () => {
    expect([69, 70, 90].map((percent) => toneOf(used(percent)))).toEqual(["normal", "warning", "danger"]);
    expect(toneOf(null)).toBe("unknown");
  });

  // parity: P25-163
  it("adds up to 100 in both views", () => {
    const window = used(19.6);
    expect([shownPercent(window, "remaining"), shownPercent(window, "used")]).toEqual([80, 20]);
    expect([valueText(window, "remaining"), valueText(window, "used"), shortValueText(window, "used")]).toEqual(["80% left", "20% used", "20%"]);
    expect([valueText(null, "used"), resetText(null, NOW)]).toEqual(["\u2014", "No data"]);
  });

  // parity: P25-165
  it("has an even pace only inside its window", () => {
    const pace = paceOf(used(70, 2 * HOUR), "session", NOW)!;
    expect(pace.expectedRemaining).toBeCloseTo(0.4);
    expect(paceMarker(pace, "used")).toBeCloseTo(0.6);
    expect(pace.isAhead).toBe(true);
    // Within five points, and behind the pace.
    expect(paceOf(used(63, 2 * HOUR), "session", NOW)?.isAhead).toBe(false);
    expect(paceOf(used(20, 84 * HOUR), "weekly", NOW)?.isAhead).toBe(false);
    expect([paceOf(used(10), "weekly", NOW), paceOf(used(10, -MINUTE), "weekly", NOW), paceOf(used(10, 6 * HOUR), "session", NOW)]).toEqual([undefined, undefined, undefined]);
  });

  // parity: P25-166
  it("counts down to its reset in both languages", () => {
    expect([0, 27 * MINUTE - 1, 2 * HOUR, 160 * MINUTE, 48 * HOUR, 28 * HOUR].map((ms) => durationText(inMs(ms), NOW))).toEqual(["1m", "27m", "2h", "2h 40m", "2d", "1d 4h"]);
    expect([resetText(used(5, 27 * MINUTE), NOW), resetText(used(5), NOW)]).toEqual(["Resets in 27m", "Reset time unknown"]);
    setLocale("ko");
    expect([resetText(used(5, 134 * MINUTE), NOW), valueText(used(5), "remaining")]).toEqual(["2시간 14분 후 초기화", "95% 남음"]);
  });

  // parity: P25-160
  it("says how old it is", () => {
    const at = (ms: number, errorMessage: string | null = null): string => checkedText({ checkedAt: inMs(-ms), errorMessage }, NOW);
    expect([at(59_000), at(3.9 * MINUTE), at(0, "x"), at(12 * MINUTE, "x"), checkedText({ checkedAt: null, errorMessage: "x" }, NOW)]).toEqual(["Checked just now", "Checked 3m ago", "Last value from just now", "Value from 12m ago", "Not checked yet"]);
  });
});

describe("what comes with a plan", () => {
  // parity: P25-168
  it("resets expire in two days, a week, or later", () => {
    const tone = (hours: number, available = 1): string | undefined => resetsDeadline({ available, nextExpiresAt: inMs(hours * HOUR) }, NOW)?.tone;
    expect([tone(47), tone(6 * 24), tone(8 * 24), tone(47, 0)]).toEqual(["soon", "week", "later", undefined]);
    expect([resetsText({ available: 2, nextExpiresAt: null }), resetsText({ available: 0, nextExpiresAt: null }), resetsText(null)]).toEqual(["2 available", "None", "No data"]);
  });

  // parity: P25-169
  it("credits tell none from unknown, and are never rounded up", () => {
    const text = (credits: { balance: number | null; availability: "available" | "blocked" | "unknown" } | undefined, errorMessage: string | null = null) => creditsText({ provider: "openai-codex", credits, errorMessage })!;
    const [unknown, usable] = [t("usageLimits.credits.unknown"), t("usageLimits.credits.available")];
    expect(text(undefined)).toEqual({ balance: "Balance unavailable", status: unknown });
    expect(text({ balance: 0, availability: "unknown" })).toEqual({ balance: "0 left", status: "No credits left." });
    expect(text({ balance: 0.0001, availability: "unknown" })).toEqual({ balance: "<0.001 left", status: unknown });
    expect(text({ balance: 1.2349, availability: "available" })).toEqual({ balance: "1.234 left", status: usable });
    expect(text({ balance: null, availability: "available" }).status).toBe(unknown);
    expect(text({ balance: 5, availability: "blocked" }).status).toBe(t("usageLimits.credits.blocked"));
    expect(text({ balance: 5, availability: "available" }, "HTTP 503")).toEqual({ balance: "Balance unavailable", status: unknown });
    expect(creditsText({ provider: "anthropic", credits: undefined, errorMessage: null })).toBeUndefined();
  });

  it("is read as the Host sends it", () => {
    const [claude, chatgpt] = shownProviders({ snapshot: fixture });
    expect([claude!.provider, remainingPercent(claude!.models![0]!), claude!.modelResets![0]!.available]).toEqual(["anthropic", 18, 2]);
    expect(creditsText(chatgpt!)?.balance).toBe("Balance unavailable");
    expect(cardAccounts({ accounts: fixture.accounts! })).toMatchObject({ activeName: "me@example.com", others: [{ name: "Work", account: { needsLogin: true } }] });
  });
});

describe("a card's accounts", () => {
  const account = (accountId: string, session: number | undefined, part: Partial<AccountLimits> = {}): AccountLimits => ({
    provider: "anthropic", accountId, label: `${accountId}@example.com`, name: null, active: false, plan: "Max 5x", errorMessage: null, needsLogin: false, session: session === undefined ? null : used(100 - session), weekly: null, ...part,
  });
  const a = (session: number): AccountLimits => account("a", session, { active: true });

  // parity: P25-174
  it("are called by the given name, the provider's, or their place", () => {
    const { activeName, others } = cardAccounts({ accounts: [a(50), account("b", 50, { name: "Work" }), account("c", 50, { label: null })] });
    expect([activeName, ...others.map(({ name }) => name)]).toEqual(["a@example.com", "Work", "Account 3"]);
    expect(cardAccounts({ accounts: [] }).activeName).toBeUndefined();
  });

  // parity: P25-176, P25-177
  it("offer the one with the most session left, only when the one in use is nearly out", () => {
    const suggested = (accounts: AccountLimits[]): string[] => cardAccounts({ accounts }).others.filter(({ isSuggested }) => isSuggested).map(({ account: { accountId } }) => accountId);
    expect(suggested([a(62), account("b", 100)])).toEqual([]);
    const spent = [a(0), account("b", 80), account("c", 100, { needsLogin: true }), account("d", 95), account("e", 20)];
    expect(suggested(spent)).toEqual(["d"]);
    expect(cardAccounts({ accounts: spent }).notice?.tone).toBe("warning");
    // Nobody has enough left to be worth a switch.
    const low = [a(5), account("b", 30)];
    expect([suggested(low), cardAccounts({ accounts: low }).notice, cardAccounts({ accounts: [a(0)] }).notice]).toEqual([[], undefined, undefined]);
  });

  // parity: P25-178, P25-179
  it("confirm a switch once the new limits are there, and a failure at once", () => {
    const accounts = [a(0), account("b", 100)];
    const reading = cardAccounts({ accounts, notice: { kind: "switched" }, isRefreshing: true });
    expect([reading.notice, reading.isSwitching]).toEqual([undefined, true]);
    const shown = cardAccounts({ accounts, notice: { kind: "switched" } });
    expect([shown.notice, shown.isSwitching]).toEqual([{ tone: "success", message: "Switched to this account." }, false]);
    expect(cardAccounts({ accounts, notice: { kind: "failed", message: "No such account" } }).notice).toEqual({ tone: "error", message: "No such account" });
  });
});

describe("the loader", () => {
  beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
  afterEach(() => { vi.useRealTimers(); });
  const fine: LimitsAnswer = { ok: true, snapshot: fixture };
  function loaderOn(answer: () => LimitsAnswer | Promise<LimitsAnswer>, storage?: Pick<Storage, "getItem" | "setItem">) {
    const reads: boolean[] = [];
    const requests = { read: async (force: boolean) => { reads.push(force); return answer(); }, switchAccount: vi.fn<LimitsRequests["switchAccount"]>(async () => undefined), signInAgain: vi.fn<LimitsRequests["signInAgain"]>(async () => undefined) };
    return { reads, requests, loader: createLimitsLoader(requests, { storage }) };
  }
  const settle = () => vi.advanceTimersByTimeAsync(0);

  // parity: P25-157
  it("checks at once, then every five minutes, and sooner after a failure", async () => {
    let next: LimitsAnswer = fine;
    const { loader, reads } = loaderOn(() => next);
    const stop = loader.follow();
    await settle();
    expect(reads).toEqual([false]);
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(reads.length).toBe(1);
    next = { ok: false };
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.length).toBe(2);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(reads.length).toBe(3);
    stop();
    await vi.advanceTimersByTimeAsync(2 * POLL_MS);
    expect(reads.length).toBe(3);
  });

  it("does not check again for coming back into view, until a check is due", async () => {
    const { loader, reads } = loaderOn(() => fine);
    loader.follow()();
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS / 2);
    const stop = loader.follow();
    await settle();
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(POLL_MS / 2);
    expect(reads.length).toBe(2);
    stop();
  });

  it("gives up after 30 seconds, with the last values kept and marked", async () => {
    let next: LimitsAnswer | Promise<LimitsAnswer> = fine;
    const { loader } = loaderOn(() => next);
    await loader.refresh();
    next = new Promise(() => {});
    void loader.refresh();
    await vi.advanceTimersByTimeAsync(30_000);
    const { isRefreshing, error, snapshot } = loader.state.value;
    expect([isRefreshing, error, snapshot]).toEqual([false, t("hub.stats.error.timedOut"), fixture]);
    // The daemon's own reason for one provider stays; the other gets the request's.
    expect(shownProviders(loader.state.value).map(({ errorMessage }) => errorMessage)).toEqual([error, "HTTP 503"]);
    next = fine;
    await loader.refresh();
    expect(shownProviders(loader.state.value)[0]!.errorMessage).toBeNull();
  });

  // parity: P25-158
  it("shows only the newest of two checks", async () => {
    const waiting: ((answer: LimitsAnswer) => void)[] = [];
    const { loader } = loaderOn(() => new Promise((resolve) => { waiting.push(resolve); }));
    const [first, second] = [loader.refresh(), loader.refresh()];
    waiting[1]!(fine);
    await second;
    waiting[0]!({ ok: true, snapshot: { providers: [] } });
    await first;
    expect(loader.state.value.snapshot).toBe(fixture);
  });

  it("keeps the chosen view for the next window", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
    const { loader } = loaderOn(() => fine, storage);
    expect(loader.state.value.mode).toBe("remaining");
    loader.setMode("used");
    expect(loaderOn(() => fine, storage).loader.state.value.mode).toBe("used");
  });

  it("switches to a waiting account only, one at a time, and reads its limits", async () => {
    const { loader, reads, requests } = loaderOn(() => fine);
    await loader.refresh();
    await loader.switchAccount("anthropic", "8c1d02e4a5b6");
    await loader.switchAccount("anthropic", "missing");
    expect(requests.switchAccount).not.toHaveBeenCalled();
    await Promise.all([loader.switchAccount("anthropic", "3f9a1c0b7d2e"), loader.switchAccount("anthropic", "3f9a1c0b7d2e")]);
    expect(requests.switchAccount.mock.calls).toEqual([["anthropic", "3f9a1c0b7d2e"]]);
    expect([reads, loader.state.value.notices.anthropic]).toEqual([[true, true], { kind: "switched" }]);
    requests.switchAccount.mockResolvedValueOnce("no");
    await loader.switchAccount("anthropic", "3f9a1c0b7d2e");
    expect([reads.length, loader.state.value.notices.anthropic, loader.state.value.busy.anthropic]).toEqual([2, { kind: "failed", message: "no" }, undefined]);
  });
});
