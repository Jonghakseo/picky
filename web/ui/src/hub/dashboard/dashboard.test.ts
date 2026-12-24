/** The dashboard's rules (`PickyHubDashboardSummaryTests`, `PickyHubDashboardPresentationTests`, `PickyDashboardUpdateStateTests`). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale } from "../../i18n";
import type { CronJob } from "../calendar/model/types";
import { carouselPage } from "./carousel";
import { medalHighlight } from "./medal";
import type { Badge } from "../statistics/badges";
import { attention, attentionView, greeting, greetingDetail, keptSources, runTime, startedToday, upcomingRuns, type DashboardSession } from "./summary";
import { NO_UPDATE, reduceUpdate, updateCard, type UpdateEvent, type UpdateNotice } from "./update";

const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "UTC";
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});
afterAll(() => { process.env.TZ = zone; });

const ms = (text: string): number => Date.parse(text);
const spaces = (text: string): string => text.replaceAll("\u202f", " ");
const job = (id: string, part: Partial<CronJob> = {}): CronJob => ({ id, name: id, status: "active", isEnabled: true, schedule: "0 9 * * *", executions: [], ...part });
const session = (id: string, status: string, hasQuestion: boolean, updatedAt: number): DashboardSession => ({ id, title: id, status, hasQuestion, updatedAt });
const blocker = { reason: "missingFolder", streak: 0 } as const;

describe("needs attention", () => {
  const sessions = [session("asking", "waiting_for_input", true, 100), session("idle", "waiting_for_input", false, 300), session("running", "running", true, 400)];

  // parity: P12-242, P12-243, P11-237
  it("lists only what the user has to act on, the most urgent first", () => {
    const items = attention({
      sessions, jobs: { kind: "jobs", jobs: [job("healthy"), job("old-worktree", { blocker }), job("paused", { blocker, isEnabled: false })] }, memory: { count: 3, summary: "Merge 2 \u00b7 Redact 1" }, expiredServices: [{ id: "google", title: "Google" }],
    });
    expect(items).toEqual([
      { kind: "questions", count: 1, newest: { kind: "pickle", id: "asking", title: "asking" } }, { kind: "blockedJobs", count: 1, name: "old worktree", reason: "missingFolder" },
      { kind: "memory", count: 3, summary: "Merge 2 \u00b7 Redact 1" }, { kind: "service", id: "google", title: "Google" },
    ]);
    expect(items.map((item) => attentionView(item, "Picky")).map(({ title, detail, action }) => [title, detail, action])).toMatchObject([[/./, "asking", "Answer"], [/./, "old worktree \u00b7 Its working folder is missing", "Open Calendar"], [/./, "Merge 2 \u00b7 Redact 1", "Review"], ["Google sign-in expired", "Sign in again to use its tools.", "Open Integrations"]].map(([title, ...rest]) => [title instanceof RegExp ? expect.stringMatching(title) : title, ...rest]));
    expect(attention({ sessions: [], memory: { count: 0, summary: "" }, expiredServices: [] })).toEqual([]);
  });

  // parity: P12-243, P11-238
  it("counts the main agent's question and points at the newest", () => {
    const [both] = attention({ sessions, mainAskedAt: 50, expiredServices: [] });
    expect(both).toMatchObject({ count: 2, newest: { id: "asking" } });
    expect(attention({ sessions, mainAskedAt: 150, expiredServices: [] })[0]).toMatchObject({ newest: { kind: "main" } });
  });

  // parity: P12-245, P11-239
  it("keeps the last lines when there is no answer, and clears them for an empty one", () => {
    const known = { memory: { count: 1, summary: "x" }, expiredServices: [{ id: "google", title: "Google" }] };
    expect(keptSources(known, { memory: undefined, expiredServices: undefined })).toEqual(known);
    expect(keptSources(known, { memory: { count: 0, summary: "" }, expiredServices: [] })).toEqual({ memory: { count: 0, summary: "" }, expiredServices: [] });
  });
});

describe("coming up", () => {
  // parity: P12-246, P11-240
  it("lists each job that can run once, soonest first", () => {
    const now = ms("2026-10-20T08:10:00Z");
    const jobs = [job("every-10", { schedule: "*/10 * * * *" }), job("hourly", { schedule: "0 * * * *" }), job("daily", { schedule: "30 9 * * *" }), job("late", { schedule: "0 23 * * *" }), job("blocked", { schedule: "*/5 * * * *", blocker }), job("off", { schedule: "*/5 * * * *", isEnabled: false })];
    expect(upcomingRuns({ kind: "jobs", jobs }, now)).toEqual([
      { jobId: "every-10", name: "every 10", at: ms("2026-10-20T08:20:00Z"), repeats: true }, { jobId: "hourly", name: "hourly", at: ms("2026-10-20T09:00:00Z"), repeats: true }, { jobId: "daily", name: "daily", at: ms("2026-10-20T09:30:00Z"), repeats: true },
    ]);
    const { schedule: _, ...once } = job("one-time", { nextRunAt: ms("2026-10-22T09:00:00Z") });
    expect(upcomingRuns({ kind: "jobs", jobs: [job("every-minute", { schedule: "* * * * *" }), once, job("weekly", { schedule: "0 9 * * 1" }), job("far", { schedule: "0 9 1 12 *" })] }, now, 10).map(({ name, at, repeats }) => [name, at, repeats]))
      .toEqual([["every minute", ms("2026-10-20T08:11:00Z"), true], ["one time", ms("2026-10-22T09:00:00Z"), false], ["weekly", ms("2026-10-26T09:00:00Z"), true]]);
    expect(upcomingRuns({ kind: "unreadable" }, now)).toEqual([]);
  });

  // parity: P12-247
  it("says today, tomorrow or the weekday", () => {
    const now = ms("2026-10-20T08:10:00Z");
    expect(["2026-10-20T14:00:00Z", "2026-10-21T09:00:00Z", "2026-10-23T09:00:00Z"].map((at) => spaces(runTime(ms(at), now)))).toEqual(["Today 2:00 PM", "Tomorrow 9:00 AM", "Fri 9:00 AM"]);
  });
});

describe("the greeting", () => {
  // parity: P11-231
  it("follows the hour, the language and the first word of the name", () => {
    const at = (hour: number): number => ms(`2026-07-16T${String(hour).padStart(2, "0")}:00:00Z`);
    expect([5, 11, 12, 17, 18, 4].map((hour) => greeting(at(hour), "Minji Kim"))).toEqual(["Good morning, Minji", "Good morning, Minji", "Good afternoon, Minji", "Good afternoon, Minji", "Good evening, Minji", "Good evening, Minji"]);
    expect(greeting(at(8), "   ")).toBe("Good morning");
    setLocale("ko");
    expect(greeting(at(8), "\uae40 \ud53c\ud0a4")).toBe("\uc88b\uc740 \uc544\uce68\uc785\ub2c8\ub2e4, \uae40\ub2d8");
    setLocale("en");
  });

  // parity: P12-248, P11-232
  it("goes on with today, then what needs the user or else the next run, or with a tip", () => {
    const now = ms("2026-10-22T15:00:00Z");
    expect(startedToday(["2026-10-21T23:59:00Z", "2026-10-22T00:00:00Z", "2026-10-22T09:00:00Z", "2026-10-22T16:00:00Z"].map(ms), now)).toBe(2);
    const next = { jobId: "j", name: "\uc544\uce68 \ube0c\ub9ac\ud551", at: now + 3_600_000, repeats: true };
    setLocale("ko");
    expect(greetingDetail(now, { started: 1, needed: 2, next })).toBe("\uc624\ub298 \ud53c\ud074 1\uac1c\ub97c \uc2dc\uc791\ud588\uc5b4\uc694. \ud655\uc778\ud560 \uc77c\uc774 2\uac1c \uc788\uc5b4\uc694.");
    expect(greetingDetail(now, { started: 0, needed: 0, next })).toBe("\ub2e4\uc74c \uc608\uc815: \uc624\ub298 \uc624\ud6c4 4:00 \uc544\uce68 \ube0c\ub9ac\ud551");
    setLocale("en");
    expect(greetingDetail(now, { started: 1, needed: 0 })).toBe("You started 1 Pickle today.");
    const tips = [0, 1, 2, 3].map((day) => greetingDetail(now + day * 86_400_000, { started: 0, needed: 0 }));
    expect([new Set(tips).size, tips[0]]).toEqual([3, tips[3]]);
  });
});

describe("the medal on the dashboard", () => {
  const badge = (track: Badge["track"], part: Partial<Badge>): Badge => ({ track, earned: {}, progress: 0, fraction: 0, ...part });

  // parity: P11-242
  it("is one earned lately, else the nearest next one with its progress, else that all are gold", () => {
    const next = badge("tokens", { tier: 1, nextTier: 2, progress: 7_000_000, fraction: 0.7 });
    const recent = badge("listen", { tier: 1, nextTier: 2, progress: 10 });
    expect(medalHighlight({ badges: [], recent, next }, "Lumi")).toEqual({ kind: "earned", icon: "speaker.wave.2.fill", tier: "bronze", name: "Read It to Me", tierName: "Bronze", rule: expect.stringContaining("10") });
    expect(medalHighlight({ badges: [], next }, "Lumi")).toMatchObject({ kind: "next", tier: "silver", tierName: "Silver", rule: expect.stringContaining("10.0M"), progress: { text: "7.0M / 10.0M", fraction: 0.7 } });
    expect(medalHighlight({ badges: [] }, "Lumi")).toMatchObject({ kind: "all", tier: "gold" });
  });
});

describe("the guide carousel", () => {
  const places = (offset: number, count = 5) => Array.from({ length: count }, (_, index) => ({ left: index * 262 - offset, right: index * 262 - offset + 246 }));
  const page = (offset: number, count = 5) => {
    const { canGoBack, canGoForward, target } = carouselPage(places(offset, count), 780);
    return [canGoBack, canGoForward, target(-1), target(1)];
  };

  // parity: P11-243
  it("offers an arrow only where a card is cut off, and moves by one", () => {
    expect([page(0), page(262), page(262 * 2 + 6)]).toEqual([[false, true, undefined, 1], [true, true, 0, 2], [true, false, 2, undefined]]);
    expect(page(0, 2)).toEqual([false, false, undefined, undefined]);
    expect(carouselPage([], 0).canGoForward).toBe(false);
  });
});

describe("the update card", () => {
  const after = (start: UpdateNotice, ...events: UpdateEvent[]): UpdateNotice => events.reduce(reduceUpdate, start);
  const card = (notice: UpdateNotice): string | undefined => updateCard(notice)?.kind;

  // parity: P11-253
  it("is hidden by \"later\" for that version only, until the user checks", () => {
    const later = after(NO_UPDATE, { type: "found", version: "0.9.0" }, { type: "later" });
    expect(card(later)).toBeUndefined();
    expect(card(after(later, { type: "found", version: "0.9.0" }))).toBeUndefined();
    expect(card(after(later, { type: "found", version: "0.9.1" }))).toBe("available");
    const asked = after(later, { type: "checkStarted" });
    expect([card(asked), card(after(asked, { type: "found", version: "0.9.0" }))]).toEqual(["checking", "available"]);
  });

  // parity: P11-254
  it("says \"up to date\" only to someone who asked", () => {
    expect(card(after(NO_UPDATE, { type: "found", version: "0.9.0" }, { type: "nothingFound", wasAsked: false }))).toBeUndefined();
    const asked = after(NO_UPDATE, { type: "checkStarted" }, { type: "nothingFound", wasAsked: true });
    expect([card(asked), card(after(asked, { type: "noticeEnded" }))]).toEqual(["upToDate", undefined]);
  });

  it("keeps a download through checks and offers it until the restart", () => {
    const loading = after(NO_UPDATE, { type: "downloadStarted", version: "0.9.1" }, { type: "found", version: "0.9.0" }, { type: "nothingFound", wasAsked: true }, { type: "checkStarted" }, { type: "progressed", progress: 1.5 });
    expect([loading.phase, loading.version]).toEqual([{ kind: "downloading", progress: 1 }, "0.9.1"]);
    const installing = after(loading, { type: "downloaded" }, { type: "installStarted" });
    expect([card(installing), card(after(installing, { type: "failed" })), card(after(installing, { type: "notRestarted" }))]).toEqual(["installing", "installing", "ready"]);
    expect([card(after(loading, { type: "sessionEnded" })), card(after(NO_UPDATE, { type: "checkStarted" }, { type: "sessionEnded" }))]).toEqual(["available", undefined]);
  });
});
