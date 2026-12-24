/** The Statistics page's rules (`PickyHubStatisticsAggregatorTests`, `PickyHubStatisticsHighlightsTests`, `PickyHubStatisticsStoreTests`). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale } from "../../i18n";
import { TRACK_IDS, TRACKS, type Track } from "./badge-tracks";
import { badgeBoard, badgeLabel, badgeName, badgeRule, banner, earnedText, inSection, medalCount, recordMedals, target, TIERS, topTierText, type ActivityDays, type BadgeBoard, type EarnedMedals, type Tier } from "./badges";
import { activityText, dayKey, dayOfKey, relativeText, weekRules, type WeekRules } from "./calendar";
import forms from "./counted-forms.json";
import { counted } from "./counted";
import { awardValue, countText, hallOfFame } from "./fame";
import { ConnectionLost, createStatisticsLoader, type StatisticsAnswer, type StatisticsCommand } from "./loader";
import { calendarWeeks, dailyCounts, hourPattern, monthLabels, sharePercent, streaks, weeksThatFit } from "./rhythm";
import { filteredRecords, periodStart, projects, readSnapshot, startedRecords, workDistribution, type HourlySample, type PickleRecord, type StatisticsSnapshot, type UsageOwner, type UsageSample } from "./snapshot";
import { axisIndices, axisText, costText, hitRate, ownerSplit, percentText, pointText, scopeOptions, shareText, splitWidths, tokenText, usageSummary, windowKeys } from "./usage";

const zone = process.env.TZ;
const strings = hubStrings();
beforeAll(() => {
  process.env.TZ = "UTC";
  (globalThis as any).__STRINGS__ = strings;
  setLocale("en");
});
afterAll(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

const MONDAY: WeekRules = { firstDay: 1, weekend: [6, 0] };
const at = (text: string): number => Date.parse(text);
const record = (id: string, created: string, part: Partial<PickleRecord> = {}): PickleRecord => ({
  id, title: id, project: "picky", createdAt: created, lastActivityAt: created, followUpCount: 0, delegationCount: 0, reviewCount: 0, category: "fix",
  changedFileCount: 0, artifactCount: 0, toolCallCount: 0, subagentCount: 0, activeDurationMs: 0, totalTokens: 0, ...part,
});
const snapshot = (part: Partial<StatisticsSnapshot> = {}): StatisticsSnapshot => ({ generatedAt: "2026-07-16T12:00:00Z", records: [], usageSamples: [], pendingClassificationCount: 0, classificationEnabled: false, ...part });
const usage = (day: string, inputTokens: number, part: Partial<UsageSample> = {}): UsageSample => ({ day, provider: "p", model: "m", project: "picky", inputTokens, outputTokens: 0, cacheTokens: 0, ...part });
const minutes = (count: number, start: string, part: (index: number) => Partial<PickleRecord> = () => ({})): PickleRecord[] => Array.from({ length: count }, (_, index) => record(`${start}-${index}`, new Date(at(start) + index * 60_000).toISOString(), part(index)));

describe("the filter", () => {
  const now = at("2026-07-16T12:00:00Z");

  // parity: P12-013
  it("starts periods on local days, across a clock change too", () => {
    expect(["lastSevenDays", "thisMonth", "lastThreeMonths", "all"].map((period) => { const start = periodStart(period as never, now); return start === undefined ? undefined : new Date(start).toISOString(); })).toEqual(["2026-07-10T00:00:00.000Z", "2026-07-01T00:00:00.000Z", "2026-04-16T00:00:00.000Z", undefined]);
    // May 31 has no counterpart in February.
    expect(new Date(periodStart("lastThreeMonths", at("2026-05-31T12:00:00Z"))!).toISOString()).toBe("2026-02-28T00:00:00.000Z");
    process.env.TZ = "America/Los_Angeles";
    // The clocks went forward on March 8: the first day still starts at its own midnight.
    expect(new Date(periodStart("lastSevenDays", at("2026-03-10T20:00:00Z"))!).toISOString()).toBe("2026-03-04T08:00:00.000Z");
    expect(dayKey(at("2026-07-13T03:00:00Z"))).toBe("2026-07-12");
    expect(dayOfKey("2026-07-13")).toBe(at("2026-07-13T07:00:00Z"));
    process.env.TZ = "UTC";
    expect(dayOfKey("2026-02-30")).toBeUndefined();
  });

  // parity: P12-014
  it("matches records by last activity, newest first, and hours by start", () => {
    const records = [record("before", "2026-07-09T23:59:59Z"), record("boundary", "2026-07-10T00:00:00Z"), record("other", "2026-07-16T11:00:00Z", { project: "site" }), record("future", "2026-07-17T00:00:00Z"), record("revived", "2026-04-01T02:00:00Z", { lastActivityAt: "2026-07-15T10:00:00Z" })];
    const data = snapshot({ records });
    expect(filteredRecords(data, { period: "lastSevenDays", project: "picky" }, now).map(({ id }) => id)).toEqual(["revived", "boundary"]);
    expect(filteredRecords(data, { period: "all" }, now).map(({ id }) => id)).toEqual(["other", "revived", "boundary", "before"]);
    expect(startedRecords(data, { period: "lastSevenDays" }, now).map(({ id }) => id)).toEqual(["boundary", "other"]);
  });

  // parity: P12-015
  it("lists projects by Pickles, then by name, then those with usage only", () => {
    const records = [record("1", "2026-07-01T00:00:00Z", { project: "beta" }), record("2", "2026-07-01T00:00:00Z", { project: "Alpha" }), record("3", "2026-07-01T00:00:00Z", { project: "zeta" }), record("4", "2026-07-01T00:00:00Z", { project: "zeta" })];
    expect(projects(snapshot({ records, usageSamples: [usage("2026-07-01", 1, { project: "Main" }), usage("2026-07-01", 1, { project: "beta" })] }))).toEqual(["zeta", "Alpha", "beta", "Main"]);
  });

  // parity: P12-016
  it("reads a snapshot of an older or a newer daemon", () => {
    const { status: _, changedFileCount: __, totalTokens: ___, ...old } = record("old", "2026-07-15T00:00:00Z");
    const data = readSnapshot({
      generatedAt: "", records: [old, { ...old, category: "somethingNew" }], pendingClassificationCount: 0,
      usageSamples: [usage("2026-07-15", 10, { owner: "task" }), usage("2026-07-15", 7, { owner: "somethingNew" as UsageOwner })],
    } as unknown as StatisticsSnapshot);
    expect(data.records.map(({ category, changedFileCount, totalTokens }) => [category, changedFileCount, totalTokens])).toEqual([["fix", 0, 0], ["unclassified", 0, 0]]);
    expect([data.classificationEnabled, data.recentUsageSamples]).toEqual([false, []]);
    expect(usageSummary(data, "week", "all", now).tokens).toBe(17);
    expect(ownerSplit(data, "week", now).map(({ owner, tokens }) => [owner, tokens])).toEqual([["task", 10]]);
  });

  // parity: P12-044
  it("shares work out by kind, without empty ones and the unclassified last", () => {
    const kinds = ["unclassified", "review", "unclassified", "fix"] as const;
    expect(workDistribution(kinds.map((category, index) => record(String(index), "2026-07-01T00:00:00Z", { category })))).toEqual([{ category: "fix", count: 1, share: 0.25 }, { category: "review", count: 1, share: 0.25 }, { category: "unclassified", count: 2, share: 0.5 }]);
  });
});

describe("AI usage", () => {
  const now = at("2026-07-16T12:30:00Z");

  // parity: P12-017, P12-023
  it("charts 24 UTC hours, or whole days that end today, without holes", () => {
    const hourly = (hourStart: string, inputTokens: number, part: Partial<HourlySample> = {}): HourlySample => ({ hourStart, provider: "p", model: "m", inputTokens, outputTokens: 0, cacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...part });
    const data = snapshot({
      usageSamples: [usage("2026-07-16", 1), usage("2026-07-10", 10), usage("2026-07-10", 5), usage("2026-07-09", 100), usage("2026-06-17", 1_000), usage("2026-06-16", 10_000)],
      recentUsageSamples: [hourly("2026-07-15T13:00:00Z", 4), hourly("2026-07-16T12:00:00Z", 6, { cacheTokens: 40, cacheReadTokens: 30, cacheWriteTokens: 10 }), hourly("2026-07-15T12:00:00Z", 1_000), hourly("2026-07-16T13:00:00Z", 1_000)],
    });
    const day = usageSummary(data, "day", "all", now);
    expect([day.points.length, day.points[0]!.tokens, day.points.at(-1)!.tokens, day.tokens]).toEqual([24, 4, 46, 50]);
    expect(Number(day.points[0]!.key)).toBe(at("2026-07-15T13:00:00Z"));
    expect(day.points.slice(1, -1).every(({ tokens }) => tokens === 0)).toBe(true);
    // In the cache chart an hour without a rate is a gap, not a zero.
    expect(day.hits.map(({ rate }) => rate)).toEqual([...Array(23).fill(undefined), 30 / 46]);
    expect(usageSummary(data, "week", "all", now).points.map(({ tokens }) => tokens)).toEqual([15, 0, 0, 0, 0, 0, 1]);
    expect([usageSummary(data, "month", "all", now).tokens, windowKeys("month", now).length]).toEqual([1_116, 30]);
  });

  // parity: P12-018, P11-313
  it("splits by owner in one order, and offers only owners with usage", () => {
    const data = snapshot({ usageSamples: [usage("2026-07-15", 2, { owner: "memoryCleanup" }), usage("2026-07-15", 8, { owner: "cron" }), usage("2026-07-15", 70, { owner: "pickle" }), usage("2026-07-15", 30, { owner: "main" }), usage("2026-07-15", 0, { owner: "task" }), usage("2026-07-15", 5)] });
    const shares = ownerSplit(data, "week", now);
    expect(shares.map(({ owner, tokens }) => [owner, tokens])).toEqual([["main", 30], ["pickle", 70], ["cron", 8], ["memoryCleanup", 2]]);
    expect(shares[0]!.share).toBe(30 / 110);
    expect([usageSummary(data, "week", "all", now).tokens, usageSummary(data, "week", "cron", now).tokens]).toEqual([115, 8]);
    expect(scopeOptions(["main", "cron"], "task", "Jarvis").map(({ title }) => title)).toEqual(["All", "Jarvis", "Scheduled jobs", "Background tasks"]);
  });

  // parity: P11-315
  it("keeps every owner visible in the bar and never says 0% or 100% beside another", () => {
    const widths = splitWidths([0.999, 0.0005, 0.0005], 104);
    expect(widths).toEqual([92, 4, 4]);
    expect([shareText(0.001, 2), shareText(0.999, 2), shareText(1, 1), shareText(0.5, 2)]).toEqual(["<1%", ">99%", "100%", "50%"]);
  });

  // parity: P12-019, P12-020
  it("adds up models, and takes the hit rate only from usage that tells reads from writes", () => {
    const split = (day: string, model: string, input: number, read: number, write: number): UsageSample => usage(day, input, { model, outputTokens: 7, cacheTokens: read + write, cacheReadTokens: read, cacheWriteTokens: write });
    const summary = usageSummary(snapshot({ usageSamples: [split("2026-07-14", "claude", 10, 80, 10), split("2026-07-15", "claude", 20, 60, 20), usage("2026-07-15", 500, { model: "claude", outputTokens: 7, cacheTokens: 400 }), split("2026-07-15", "local", 300, 0, 0)] }), "week", "all", now);
    expect([summary.input, summary.output, summary.tokens, summary.excludesUnsplitCache]).toEqual([830, 28, 1_428, true]);
    expect([summary.cache, hitRate(summary.cache)]).toEqual([{ input: 30, read: 140, write: 30 }, 0.7]);
    expect(summary.hits.filter(({ rate }) => rate !== undefined).map(({ rate }) => rate)).toEqual([0.8, 0.6]);
    expect(summary.models.map(({ model, tokens, cache }) => [model, tokens, percentText(hitRate(cache))])).toEqual([["claude", 1_121, "70%"], ["local", 307, "\u2014"]]);
  });

  // parity: P12-021, P12-022
  it("writes costs and tokens the way the Mac does", () => {
    const priced = usageSummary(snapshot({ usageSamples: [usage("2026-07-16", 1, { costUsd: 9.37 }), usage("2026-07-14", 1, { costUsd: 1 }), usage("2026-07-14", 1, { model: "local" })] }), "week", "all", now);
    expect(priced.costUsd).toBeCloseTo(10.37);
    expect(priced.points.map(({ costUsd }) => costUsd)).toEqual([undefined, undefined, undefined, undefined, 1, undefined, 9.37]);
    expect(usageSummary(snapshot({ usageSamples: [usage("2026-07-16", 1)] }), "week", "all", now).costUsd).toBeUndefined();
    expect([0, 0.001, 12.346, 99.994, 1_601.4].map(costText)).toEqual(["$0.00", "<$0.01", "$12.35", "$99.99", "$1,601"]);
    expect([999, 1_000, 1_250, 129_400, 1_200_000].map(tokenText)).toEqual(["999", "1.0K", "1.2K", "129.4K", "1.2M"]);
  });

  // parity: P12-026, P12-027
  it("labels the first and the last point and as many between as have room", () => {
    expect(axisIndices(30, 666, 64)).toEqual([0, 3, 6, 9, 12, 15, 18, 21, 24, 29]);
    expect([axisIndices(0, 100, 64), axisIndices(1, 100, 64), axisIndices(30, 10, 64)]).toEqual([[], [0], [0, 29]]);
    const texts = (): string[] => [axisText("2026-07-04", false), axisText(String(at("2026-07-16T15:00:00Z")), true).replace(/\s/g, " "), axisText("nonsense", false)];
    expect(texts()).toEqual(["7/4", "3 PM", "nonsense"]);
    expect(pointText({ key: "2026-07-04", tokens: 1_500, costUsd: 0.2 }, false)).toBe("7/4 \u00b7 1.5K tokens \u00b7 about $0.20");
  });
});

describe("the rhythm", () => {
  // parity: P12-033
  it("keeps yesterday's streak until today is over, and the longest one", () => {
    const counts = dailyCounts(["07-01", "07-02", "07-03", "07-04", "07-13", "07-14", "07-15"].map((day) => record(day, `2026-${day}T10:00:00Z`)), at("2026-07-16T09:00:00Z"));
    const days = new Set(counts.keys());
    expect(streaks(days, at("2026-07-16T00:00:00Z"))).toEqual({ current: 3, longest: 4 });
    expect(streaks(days, at("2026-07-17T00:00:00Z")).current).toBe(0);
  });

  // parity: P12-035, P12-036, P12-039
  it("lays weeks out from the region's first day up to today, colored against the busiest day shown", () => {
    const now = at("2026-07-16T09:00:00Z");
    const counts = dailyCounts([record("old", "2026-06-01T10:00:00Z"), ...minutes(4, "2026-07-13T10:00:00Z"), record("today", "2026-07-16T08:00:00Z"), record("later", "2026-07-16T23:00:00Z")], now);
    const weeks = calendarWeeks(counts, 2, now, MONDAY);
    expect(weeks[1]!.map((day) => day && [day.count, day.level])).toEqual([[4, 4], [0, 0], [0, 0], [1, 1], undefined, undefined, undefined]);
    expect(calendarWeeks(counts, 2, now, { firstDay: 0, weekend: [] })[1]!.map((day) => day?.count)).toEqual([0, 4, 0, 0, 1, undefined, undefined]);
    expect([weeksThatFit(494), weeksThatFit(900), weeksThatFit(40)]).toEqual([26, 26, 4]);
    expect(counted("hub.stats.rhythm.calendar.summary", 6, 1)).toBe("6 Pickles on 1 active day so far");
    expect([weekRules("en-US").firstDay, weekRules("de-DE").firstDay, weekRules("ko-KR").weekend.toSorted()]).toEqual([0, 1, [0, 6]]);
  });

  // parity: P12-037
  it("names a month over its first day and drops a name that would touch the next", () => {
    const labels = (now: string, weeks: number) => monthLabels(calendarWeeks(new Map(), weeks, at(now), MONDAY));
    expect(labels("2026-07-16T09:00:00Z", 8)).toEqual([{ week: 1, text: "Jun" }, { week: 5, text: "Jul" }]);
    // The first week begins on the 13th; its month ends three columns on, so it keeps its name.
    expect(labels("2026-07-16T09:00:00Z", 6)).toEqual([{ week: 0, text: "Jun" }, { week: 3, text: "Jul" }]);
    expect(labels("2026-07-16T09:00:00Z", 5)).toEqual([{ week: 2, text: "Jul" }]);
  });

  // parity: P12-042, P12-043
  it("finds the busiest three hours, the nights and the weekends", () => {
    const records = ["13T14:10", "13T15:10", "14T16:10", "14T09:00", "15T01:30", "18T20:00"].map((time) => record(time, `2026-07-${time}:00Z`));
    const { total, peakStart, peakCount, lateNight, weekend } = hourPattern(records, MONDAY);
    expect([total, peakStart, sharePercent(peakCount, total), lateNight, weekend]).toEqual([6, 14, 50, 1, 1]);
    expect(hourPattern([], MONDAY).peakStart).toBeUndefined();
    // The first of equal windows.
    expect(hourPattern([record("a", "2026-07-13T05:00:00Z"), record("b", "2026-07-13T15:00:00Z")], MONDAY).peakStart).toBe(3);
  });

  // parity: P12-030, P12-031
  it("says when something happened", () => {
    const now = at("2026-11-04T15:00:00Z");
    const texts = (): string[] => ["2026-11-04T14:05:00Z", "2026-11-03T09:05:00Z", "2026-11-02T14:05:00Z"].map((time) => activityText(at(time), now).replace(/\s/g, " "));
    expect(texts()).toEqual(["Today 2:05 PM", "Yesterday 9:05 AM", "Nov 2"]);
    expect([relativeText(now - 130_000, now), relativeText(now, now), relativeText(now - 86_400_000, now), relativeText(now - 86_400_000, now, true)]).toEqual(["2 minutes ago", "0 seconds ago", "1 day ago", "yesterday"]);
    setLocale("ko");
    expect(texts()).toEqual(["\uc624\ub298 14:05", "\uc5b4\uc81c 09:05", "11\uc6d4 2\uc77c"]);
    expect(counted("hub.stats.rhythm.calendar.summary", 6, 1)).toContain("6");
    setLocale("en");
  });

  it("carries the counted parts of the Mac's strings as the catalog has them", () => {
    const catalog = JSON.parse(readFileSync(path.join(import.meta.dirname, "../../../../../Picky/Resources/Localizable.xcstrings"), "utf8")).strings;
    const { $comment: _, ...copied } = forms;
    for (const [key, parts] of Object.entries(copied)) {
      const { en, ko } = catalog[key].localizations;
      expect(ko.substitutions).toBeUndefined();
      expect(parts).toEqual(Object.fromEntries(Object.entries<any>(en.substitutions).map(([name, { argNum, variations: { plural } }]) => [name, { argument: argNum, one: plural.one.stringUnit.value, other: plural.other.stringUnit.value }])));
    }
  });
});

describe("badges", () => {
  const now = at("2026-07-20T12:00:00Z");
  const boardOf = (records: PickleRecord[], { activity = {}, earned = {}, usageSamples = [], when = now }: { activity?: ActivityDays; earned?: EarnedMedals; usageSamples?: UsageSample[]; when?: number } = {}): BadgeBoard => badgeBoard(snapshot({ records, usageSamples }), activity, earned, when, MONDAY);
  const badge = (board: BadgeBoard, track: Track) => board.badges.find((each) => each.track === track)!;
  const medal = (board: BadgeBoard, track: Track, tier: Tier): string | undefined => { const when = badge(board, track).earned[tier]; return when === undefined ? undefined : new Date(when).toISOString().replace(".000", ""); };

  // parity: P12-049, P12-052
  it("dates a medal at the moment its target was first reached, and shows a broken streak from 0", () => {
    const days = Array.from({ length: 8 }, (_, index) => record(`day-${index}`, `2026-07-0${index + 1}T10:00:00Z`));
    const nights = minutes(10, "2026-06-10T02:00:00Z", () => ({ followUpCount: 1 }));
    const board = boardOf([...days, ...nights], { usageSamples: [usage("2026-07-05", 900_000), usage("2026-07-01", 600_000), usage("2026-07-03", 500_000)] });
    expect([medal(board, "pickleJar", 1), medal(board, "nightOwl", 1), medal(board, "streak", 1), medal(board, "tokens", 1), medal(board, "busyDay", 2), medal(board, "weekdayCollector", 3)]).toEqual(["2026-06-10T02:00:00Z", "2026-06-10T02:09:00Z", "2026-07-07T00:00:00Z", "2026-07-03T00:00:00Z", "2026-06-10T02:09:00Z", "2026-07-07T10:00:00Z"]);
    expect([badge(board, "streak").progress, badge(board, "streak").tier, badge(board, "noFollowUp").progress, badge(board, "tokens").progress]).toEqual([0, 1, 8, 2_000_000]);
    expect([medalCount(board.badges), board.badges.length * 3]).toEqual([9, 93]);
  });

  // parity: P12-049
  it("reads one Pickle's records from its last activity and does not add Pickles up", () => {
    const [start, end] = ["2026-07-01T10:00:00Z", "2026-07-02T11:00:00Z"];
    const partial = { followUpCount: 9, subagentCount: 4, toolCallCount: 99, changedFileCount: 19 };
    const future = record("future", start, { followUpCount: 99, subagentCount: 99, toolCallCount: 999, changedFileCount: 999, lastActivityAt: "2026-07-20T12:01:00Z" });
    const before = boardOf([record("a", start, partial), record("b", start, partial), future]);
    const tracks = ["conversation", "team", "toolMaster", "renovator"] as const;
    expect(tracks.map((track) => badge(before, track).progress)).toEqual([9, 4, 99, 19]);
    const after = boardOf([record("a", start, partial), future, record("winner", start, { followUpCount: 10, subagentCount: 5, toolCallCount: 100, changedFileCount: 20, lastActivityAt: end })]);
    expect([medal(after, "conversation", 2), medal(after, "team", 2), medal(after, "toolMaster", 2), medal(after, "renovator", 1)]).toEqual([end, end, end, end]);
  });

  // parity: P12-053
  it("reads hours and weekends in local time and leaves out what has not started", () => {
    process.env.TZ = "Asia/Seoul";
    const starts = ["17T19:59", "17T20:00", "17T23:59", "18T00:00", "18T02:59", "18T03:00", "18T04:59", "18T05:00", "19T03:00"].map((time) => record(time, `2026-07-${time}:00Z`));
    const board = boardOf(starts, { when: at("2026-07-18T05:00:00Z") });
    process.env.TZ = "UTC";
    expect((["earlyBird", "lunchBreak", "weekend", "nightOwl"] as const).map((track) => badge(board, track).progress)).toEqual([2, 2, 8, 1]);
  });

  // parity: P12-054
  it("asks for a finished Pickle where a result counts, and takes silence about it as finished", () => {
    const result = { artifactCount: 100, changedFileCount: 20 };
    const running = boardOf([record("running", "2026-07-01T10:00:00Z", { ...result, status: "running" }), record("failed", "2026-07-01T10:00:00Z", { ...result, status: "failed" })]);
    expect((["treasureHunter", "renovator", "noFollowUp"] as const).map((track) => badge(running, track).progress)).toEqual([0, 0, 0]);
    const old = boardOf([record("old", "2026-07-01T10:00:00Z", result)]);
    expect((["treasureHunter", "renovator", "noFollowUp"] as const).map((track) => badge(old, track).progress)).toEqual([1, 20, 1]);
  });

  // parity: P12-050, P12-052
  it("keeps a medal that the history no longer proves, with the ones below it", () => {
    const recorded = at("2026-05-01T09:00:00Z");
    const board = boardOf([record("one", "2026-07-19T10:00:00Z")], { earned: { "explorer.2": recorded } });
    const explorer = badge(board, "explorer");
    expect([explorer.earned, explorer.progress, explorer.nextTier]).toEqual([{ 1: recorded, 2: recorded }, 20, 3]);
    const written = recordMedals({ "explorer.2": recorded }, board);
    expect(written).toEqual({ "explorer.1": recorded, "explorer.2": recorded, "pickleJar.1": at("2026-07-19T10:00:00Z") });
    expect(recordMedals(written, board)).toBe(written);
    // An earlier date wins.
    expect(recordMedals({ ...written, "pickleJar.1": now }, board)["pickleJar.1"]).toBe(at("2026-07-19T10:00:00Z"));
  });

  it("reads the first twelve from what people did with Picky", () => {
    const activity: ActivityDays = { mainMessage: { "2026-07-19": 1, "2026-07-17": 4, "2026-07-18": 5, "2026-07-20": 2 }, remoteRequest: { "2026-07-15": 5 } };
    const board = boardOf(minutes(5, "2026-07-01T10:00:00Z", () => ({ delegationCount: 1 })), { activity });
    expect([badge(board, "hello").progress, medal(board, "hello", 1), badge(board, "dailyPicky").progress, medal(board, "dailyPicky", 1), medal(board, "manager", 1), badge(board, "remote").tier, badge(board, "voice").tier]).toEqual([12, "2026-07-19T00:00:00Z", 4, "2026-07-19T00:00:00Z", "2026-07-01T10:04:00Z", 1, undefined]);
  });

  // parity: P12-055
  it("announces a medal for a week and points to the nearest next one", () => {
    const records = [0, 1, 2, 3].map((index) => record(String(index), `2026-07-1${index}T10:00:00Z`, { project: `project-${index}` }));
    const fresh = boardOf(records, { when: at("2026-07-14T12:00:00Z") });
    expect([fresh.recent?.track, fresh.recent?.tier, fresh.next?.track]).toEqual(["weekdayCollector", 1, "explorer"]);
    expect(banner(fresh, "Picky")).toMatchObject({ title: "New medal: Day Collector Bronze", detail: "Next goal: Explorer Bronze (4 / 5)", tier: 1 });
    const later = boardOf(records, { when: at("2026-08-30T12:00:00Z") });
    expect(later.recent).toBeUndefined();
    expect(banner(later, "Picky")).toMatchObject({ title: "Next goal: Explorer Bronze", detail: "Work in 5 projects \u00b7 4 / 5", tier: 1 });
    const gold = Object.fromEntries(TRACK_IDS.map((track) => [`${track}.3`, 0]));
    expect(banner(boardOf([], { earned: gold }), "Picky")).toEqual({ title: "Every badge is gold.", tier: 3 });
  });

  // parity: P12-048, P12-060
  it("has 31 badges with rising targets, a name and a rule each, that say the agent's own name", () => {
    expect([inSection(boardOf([]).badges, "picky").length, inSection(boardOf([]).badges, "pickle").length]).toEqual([12, 19]);
    for (const locale of ["ko", "en"] as const) {
      setLocale(locale);
      for (const track of TRACK_IDS) {
        const [bronze, silver, gold] = TRACKS[track].targets;
        expect(bronze < silver && silver < gold).toBe(true);
        for (const text of [badgeName(track, "Jarvis"), ...TIERS.map((tier) => badgeRule(track, tier, "Jarvis"))]) expect(text).not.toMatch(/^hub\.|%|Picky/);
        if (track !== "tokens") expect(badgeRule(track, 2, "Jarvis")).toContain(String(target(track, 2)));
      }
    }
    expect([badgeName("hello", "Jarvis"), badgeRule("hello", 1, "Jarvis"), badgeRule("tokens", 1, "Jarvis")]).toEqual(["Hi, Jarvis", "Talk to Jarvis 10 times", "1.0M tokens in total"]);
  });

  // parity: P12-061
  it("says name, medal and the way to the next in one label", () => {
    const board = boardOf(minutes(3, "2026-07-01T10:00:00Z"));
    expect([badgeLabel(badge(board, "pickleJar"), "Picky"), badgeLabel(badge(board, "explorer"), "Picky")]).toEqual(["A Jar of Pickles, Bronze medal, To Silver: 3 / 100", "Explorer, No medal yet, To Bronze: 1 / 5"]);
    expect([earnedText(now, now), earnedText(at("2026-07-03T00:00:00Z"), now), topTierText(at("2026-07-03T00:00:00Z"), now)]).toEqual(["Earned today", "Earned Jul 3", "Gold \u00b7 Jul 3"]);
  });
});

describe("the hall of fame", () => {
  const now = at("2026-07-16T12:00:00Z");

  // parity: P12-062, P12-063
  it("counts this month by start, and gives a tie to the latest activity", () => {
    const june = record("june", "2026-06-20T10:00:00Z", { changedFileCount: 10, toolCallCount: 40, activeDurationMs: 3_600_000 });
    const july = record("july-a", "2026-07-02T10:00:00Z", { changedFileCount: 3, artifactCount: 2, activeDurationMs: 3_600_000 });
    const other = record("july-b", "2026-07-10T10:00:00Z", { followUpCount: 4, subagentCount: 5 });
    const future = record("future", "2026-08-01T10:00:00Z", { activeDurationMs: 99_000_000 });
    const fame = hallOfFame([june, july, other, future], now);
    expect(fame.allTime).toEqual({ changedFiles: 13, artifacts: 2, toolCalls: 40, subagents: 5 });
    expect(fame.thisMonth).toEqual({ changedFiles: 3, artifacts: 2, toolCalls: 0, subagents: 5 });
    expect(fame.awards.map(({ kind, record: { id } }) => [kind, id])).toEqual([["longestWork", "july-a"], ["mostChangedFiles", "june"], ["mostSubagents", "july-b"], ["mostFollowUps", "july-b"]]);
    expect(hallOfFame([record("b", june.createdAt, { totalTokens: 5 }), record("a", june.createdAt, { totalTokens: 5 })], now).awards[0]!.record.id).toBe("a");
    expect([countText(99_999), countText(100_000)]).toEqual(["99,999", "100.0K"]);
  });

  // parity: P12-065
  it("writes work time in minutes, then in hours", () => {
    expect([59_999, 60_000, 3_599_000, 5_460_000].map((value) => awardValue({ kind: "longestWork", value }))).toEqual(["Under 1 min", "1 min", "59 min", "1 hr 31 min"]);
    expect([awardValue({ kind: "mostChangedFiles", value: 1 }), awardValue({ kind: "mostSubagents", value: 3 })]).toEqual(["1 file", "3 subagents"]);
  });
});

describe("the loader", () => {
  const ok = (part: Partial<StatisticsSnapshot> = {}): StatisticsAnswer => ({ ok: true, snapshot: snapshot(part) });
  /** Answers when the test says so. */
  function host() {
    const asked: { type: string; answer: (answer: StatisticsAnswer) => Promise<void>; lose: () => Promise<void> }[] = [];
    let now = 0;
    const settle = async (): Promise<void> => { for (let turn = 0; turn < 6; turn += 1) await Promise.resolve(); };
    const loader = createStatisticsLoader((command: StatisticsCommand) => new Promise((resolve, reject) => {
      asked.push({ type: command.type, answer: (answer) => { resolve(answer); return settle(); }, lose: () => { reject(new ConnectionLost()); return settle(); } });
    }), () => now);
    return { asked, loader, pass: (ms: number) => { now += ms; }, kind: () => loader.state.value.load.kind };
  }

  // parity: P12-007, P12-008, P12-009
  it("loads once for every surface, and again only when the data is 30 seconds old or failed", async () => {
    const { asked, loader, pass, kind } = host();
    loader.refreshIfNeeded();
    loader.refreshIfNeeded();
    expect([asked.length, kind(), loader.state.value.running]).toEqual([1, "loading", "refresh"]);
    await asked[0]!.answer(ok());
    pass(29_000);
    loader.refreshIfNeeded();
    expect(asked.length).toBe(1);
    pass(1_000);
    loader.refreshIfNeeded();
    // The data stays while it is read again.
    expect([asked.length, kind(), loader.state.value.running]).toEqual([2, "loaded", "refresh"]);
    await asked[1]!.answer({ ok: false });
    expect(loader.state.value.load).toEqual({ kind: "failed", message: "Could not load statistics." });
    loader.refreshIfNeeded();
    expect(asked.length).toBe(3);
  });

  // parity: P12-010
  it("says why nothing came: no answer, no connection, or the daemon's own words", async () => {
    vi.useFakeTimers();
    const { asked, loader } = host();
    void loader.refresh();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(loader.state.value).toMatchObject({ load: { kind: "failed", message: "Statistics took too long to load." } });
    vi.useRealTimers();
    void loader.refresh();
    await asked[1]!.lose();
    expect(loader.state.value.load).toMatchObject({ message: "The connection was lost while loading statistics. Try again." });
    void loader.refresh();
    await asked[2]!.answer({ ok: false, message: "history is locked" });
    expect(loader.state.value.load).toMatchObject({ message: "history is locked" });
    expect(loader.state.value.running).toBeUndefined();
  });

  // parity: P12-011, P12-012
  it("lets a reset take over from a refresh and ignores the older answer", async () => {
    const { asked, loader } = host();
    void loader.refresh();
    void loader.resetClassifications();
    void loader.resetClassifications();
    void loader.refresh();
    expect(asked.map(({ type }) => type)).toEqual(["getHubStatistics", "resetHubStatistics"]);
    await asked[1]!.answer(ok({ pendingClassificationCount: 3 }));
    await asked[0]!.answer(ok({ pendingClassificationCount: 9 }));
    expect(loader.state.value).toMatchObject({ load: { snapshot: { pendingClassificationCount: 3 } } });
  });

  // parity: P12-068
  it("claims neither on nor off when a consent was not confirmed", async () => {
    const { asked, loader, kind } = host();
    void loader.refresh();
    await asked[0]!.answer(ok());
    void loader.setClassification(true);
    void loader.refresh();
    expect([asked.length, loader.state.value.running, loader.state.value.load]).toMatchObject([2, "consent", { snapshot: { classificationEnabled: false } }]);
    await asked[1]!.lose();
    expect([kind(), loader.state.value.consentError]).toEqual(["failed", "The connection was lost while loading statistics. Try again."]);
    void loader.setClassification(true);
    await asked[2]!.answer(ok({ classificationEnabled: true }));
    expect(loader.state.value).toMatchObject({ load: { snapshot: { classificationEnabled: true } } });
    expect(loader.state.value.consentError).toBeUndefined();
  });
});
