import { z } from "zod";
import type { PickyHubStatisticsSnapshot } from "../features/hub/schema.js";
import type { ActivityDays, ActivityKind } from "./activity-ledger-policy.js";

/**
 * When each medal was earned: the dates of `Picky/Hub/Statistics/PickyHubBadges.swift`. How far a badge is from its next medal is
 * the page's to draw; what has to be decided in one place is what gets written down, because a medal stays once it was shown.
 */

/** Bronze, silver, gold. */
const TARGETS = {
  hello: [10, 100, 1000], voice: [10, 100, 500], quickInput: [10, 100, 500], dailyPicky: [3, 7, 30], screenGuide: [5, 30, 100], listen: [10, 100, 500],
  tasks: [5, 50, 200], manager: [5, 50, 200], alarms: [3, 20, 100], reviewer: [5, 30, 100], remote: [5, 50, 200], showScreen: [10, 100, 500],
  pickleJar: [1, 100, 500], streak: [7, 30, 100], activeDays: [30, 100, 365], explorer: [5, 20, 50], homeGround: [20, 50, 200], renovator: [20, 100, 300],
  nightOwl: [10, 50, 200], earlyBird: [10, 50, 200], lunchBreak: [10, 50, 200], weekend: [10, 50, 200], aroundTheClock: [8, 16, 24], weekdayCollector: [3, 5, 7],
  busyDay: [5, 10, 20], noFollowUp: [10, 25, 100], conversation: [5, 10, 30], team: [3, 5, 10], toolMaster: [50, 100, 300], treasureHunter: [10, 50, 200],
  tokens: [1_000_000, 10_000_000, 100_000_000],
} as const satisfies Record<string, readonly [number, number, number]>;
type Track = keyof typeof TARGETS;
const TRACKS = Object.keys(TARGETS) as Track[];

type Tier = 1 | 2 | 3;
/** `streak.2`: one medal of one badge, as the Mac names it. */
export type Medal = `${Track}.${Tier}`;
const MEDALS = TRACKS.flatMap((track): Medal[] => [`${track}.1`, `${track}.2`, `${track}.3`]);
export const MedalSchema = z.enum(MEDALS as [Medal, ...Medal[]]);
/** When each medal was first reached, in epoch milliseconds. */
export type EarnedMedals = Readonly<Partial<Record<Medal, number>>>;

/** The part of the daemon's statistics the medals read. */
export type MedalStatistics = Pick<PickyHubStatisticsSnapshot, "records" | "usageSamples">;
type PickleRecord = MedalStatistics["records"][number];

/** When a target was first reached. */
type Reached = (target: number) => number | undefined;

/** Weekend days counted from Sunday, by the region of this computer. */
export function weekendDays(language: string = Intl.DateTimeFormat().resolvedOptions().locale): readonly number[] {
  const locale = new Intl.Locale(language).maximize() as Intl.Locale & { getWeekInfo?: () => { weekend: number[] }; weekInfo?: { weekend: number[] } };
  return (locale.getWeekInfo?.() ?? locale.weekInfo)?.weekend.map((day) => day % 7) ?? [6, 0];
}

/** The local day of a moment, in the calendar of this computer. */
export function dayKey(at: number): string {
  const date = new Date(at);
  return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** The start of a day, or undefined for a text that is no day of the calendar. */
function dayStart(key: string): number | undefined {
  const [year = NaN, month = NaN, day = NaN] = key.split("-").map(Number);
  const at = new Date(year, month - 1, day).getTime();
  return Number.isFinite(at) && dayKey(at) === key ? at : undefined;
}
/**
 * The same time on the next day, as Swift's calendar counts it. Where the clocks change at midnight a day starts at 1:00, and the day
 * after it does not follow it by this measure, so a run starts again there. The Mac app counts it so.
 */
function dayAfter(start: number): number {
  const date = new Date(start);
  return date.setDate(date.getDate() + 1);
}

/** The n-th event reaches a target of n. `events` are in order. */
const byEvents = (events: readonly number[]): Reached => (target) => events[target - 1];

/** The day the running total passes a target. */
function byTotal(days: Readonly<Record<string, number>>): Reached {
  const keys = Object.keys(days).sort();
  return (target) => {
    let total = 0;
    const key = keys.find((day) => (total += days[day]!) >= target);
    return key === undefined ? undefined : dayStart(key);
  };
}

/** The day of the first run of days in a row that is long enough. */
function byStreak(days: Iterable<string>, today: string): Reached {
  const lengths: number[] = [];
  const starts = [...new Set(days)].filter((day) => day <= today).sort().flatMap((day) => dayStart(day) ?? []);
  starts.forEach((start, index) => lengths.push(index > 0 && dayAfter(starts[index - 1]!) === start ? lengths[index - 1]! + 1 : 1));
  return (target) => starts[lengths.findIndex((length) => length >= target)];
}

function measures(statistics: MedalStatistics, activity: ActivityDays, now: number, weekend: readonly number[]): Record<Track, () => Reached> {
  const createdAt = (record: PickleRecord): number => Date.parse(record.createdAt);
  const lastActivityAt = (record: PickleRecord): number => Date.parse(record.lastActivityAt);
  const records = statistics.records.filter((record) => createdAt(record) <= now).sort((one, other) => createdAt(one) - createdAt(other));
  const starts = records.map(createdAt);
  const today = dayKey(now);
  /** Swift compares text by its canonical form, and a folder name on a Mac may arrive decomposed. */
  const project = (record: PickleRecord): string => record.project.normalize("NFC");

  const ledger = (kind: ActivityKind) => () => byTotal(activity[kind] ?? {});
  const startsAt = (matches: (at: Date) => boolean) => () => byEvents(starts.filter((at) => matches(new Date(at))));
  const startsIn = (from: number, to: number) => startsAt((at) => at.getHours() >= from && at.getHours() < to);
  const distinct = (key: (record: PickleRecord) => unknown) => () => {
    const seen = new Set<unknown>();
    return byEvents(records.filter((record) => !seen.has(key(record)) && seen.add(key(record))).map(createdAt));
  };
  /** The most Pickles in one group: of one project, or of one day. */
  const together = (key: (record: PickleRecord) => unknown) => () => {
    const counts = new Map<unknown, number>();
    // When a group of each size was first there.
    const firsts: number[] = [];
    for (const record of records) {
      const count = (counts.get(key(record)) ?? 0) + 1;
      counts.set(key(record), count);
      firsts[count - 1] ??= createdAt(record);
    }
    return byEvents(firsts);
  };
  const isCompleted = ({ status }: PickleRecord): boolean => status === undefined || status === "completed";
  // A result is only known at the last activity: the start would date it too early.
  const settled = records.filter((record) => lastActivityAt(record) <= now).sort((one, other) => lastActivityAt(one) - lastActivityAt(other));
  const inOnePickle = (value: (record: PickleRecord) => number, needsCompletion = false) => (): Reached => (target) => {
    const first = settled.find((record) => (!needsCompletion || isCompleted(record)) && value(record) >= target);
    return first && lastActivityAt(first);
  };
  const finished = (matches: (record: PickleRecord) => boolean) => () => byEvents(settled.filter((record) => isCompleted(record) && matches(record)).map(lastActivityAt));

  return {
    hello: ledger("mainMessage"), voice: ledger("voiceRequest"), quickInput: ledger("quickInput"), screenGuide: ledger("screenGuide"), listen: ledger("spokenReply"),
    tasks: ledger("taskCompleted"), alarms: ledger("alarmRang"), reviewer: ledger("reviewComment"), remote: ledger("remoteRequest"), showScreen: ledger("screenContextRequest"),
    dailyPicky: () => byStreak(Object.entries(activity.mainMessage ?? {}).filter(([, count]) => count > 0).map(([day]) => day), today),
    // The record does not say when the main agent sent work in, so the start stands for it.
    manager: () => byEvents(records.filter((record) => record.delegationCount > 0).map(createdAt)),
    pickleJar: () => byEvents(starts),
    streak: () => byStreak(starts.map(dayKey), today),
    activeDays: () => byEvents([...new Set(starts.map(dayKey))].flatMap((day) => dayStart(day) ?? [])),
    explorer: distinct(project),
    homeGround: together(project),
    renovator: inOnePickle((record) => record.changedFileCount, true),
    nightOwl: startsIn(0, 5),
    earlyBird: startsIn(5, 9),
    lunchBreak: startsIn(12, 14),
    weekend: startsAt((at) => weekend.includes(at.getDay())),
    aroundTheClock: distinct((record) => new Date(createdAt(record)).getHours()),
    weekdayCollector: distinct((record) => new Date(createdAt(record)).getDay()),
    busyDay: together((record) => dayKey(createdAt(record))),
    noFollowUp: finished((record) => record.followUpCount === 0),
    conversation: inOnePickle((record) => record.followUpCount),
    team: inOnePickle((record) => record.subagentCount),
    toolMaster: inOnePickle((record) => record.toolCallCount),
    treasureHunter: finished((record) => record.artifactCount > 0),
    tokens: () => {
      const byDay: Record<string, number> = {};
      for (const { day, inputTokens, outputTokens, cacheTokens } of statistics.usageSamples) if (day <= today) byDay[day] = (byDay[day] ?? 0) + inputTokens + outputTokens + cacheTokens;
      return byTotal(byDay);
    },
  };
}

/** The medals recorded before and the ones these numbers prove, each at its earliest date. A medal brings the ones below it, no later than itself. */
export function earnedMedals(statistics: MedalStatistics, activity: ActivityDays, recorded: EarnedMedals, now: number, weekend: readonly number[] = weekendDays()): EarnedMedals {
  const measure = measures(statistics, activity, now, weekend);
  const earned: Partial<Record<Medal, number>> = {};
  for (const track of TRACKS) {
    const reached = measure[track]();
    let above = Infinity;
    for (const tier of [3, 2, 1] as const) {
      above = Math.min(above, reached(TARGETS[track][tier - 1]!) ?? Infinity, recorded[`${track}.${tier}`] ?? Infinity);
      if (above < Infinity) earned[`${track}.${tier}`] = above;
    }
  }
  return earned;
}
