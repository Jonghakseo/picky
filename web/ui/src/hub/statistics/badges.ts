/** Which medals are earned, when, and what comes next (`PickyHubBadgePolicy`, `PickyHubBadgePresentation`). */
import { t } from "../../i18n";
import { TRACK_IDS, TRACKS, type Track, type TrackInfo } from "./badge-tracks";
import { dayKey, dayOfKey, dayStart, nearDay, shortDate, type WeekRules } from "./calendar";
import { isLateNight, isWeekend, runs, streaks } from "./rhythm";
import { createdAt, lastActivityAt, type PickleRecord, type StatisticsSnapshot } from "./snapshot";
import { tokenText } from "./usage";

export const TIERS = [1, 2, 3] as const;
/** Bronze, silver, gold. */
export type Tier = (typeof TIERS)[number];

/** What people do with Picky itself, counted by local day (`PickyHubActivityKind`). The daemon's records do not know it. */
export type ActivityKind = "mainMessage" | "voiceRequest" | "quickInput" | "screenGuide" | "spokenReply" | "taskCompleted" | "alarmRang" | "reviewComment" | "remoteRequest" | "screenContextRequest";
export type ActivityDays = Readonly<Partial<Record<ActivityKind, Readonly<Record<string, number>>>>>;

/** `streak.2`: one medal of one badge, as the Mac stores it. */
export type Medal = `${Track}.${Tier}`;
/** When each medal was first reached, in milliseconds. */
export type EarnedMedals = Readonly<Partial<Record<Medal, number>>>;

export interface Badge {
  track: Track;
  earned: Partial<Record<Tier, number>>;
  /** Up to the gold target. */
  progress: number;
  tier?: Tier;
  nextTier?: Tier;
  /** Of the way to the next medal; 1 with gold. */
  fraction: number;
}
export interface BadgeBoard {
  badges: Badge[];
  /** The newest medal, for a week. */
  recent?: Badge;
  /** The badge nearest to its next medal. */
  next?: Badge;
}

const RECENT = 7 * 24 * 3_600_000;
export const target = (track: Track, tier: Tier): number => TRACKS[track].targets[tier - 1]!;

// MARK: Measures

/** Where a badge stands, and when a target was first reached. */
interface Measure {
  value: number;
  /** The value may fall again: a streak that broke starts over. */
  isLive?: boolean;
  reached: (target: number) => number | undefined;
}
/** A target is reached at its n-th event. `events` are in order. */
const byEvents = (events: readonly number[]): Measure => ({ value: events.length, reached: (goal) => events[goal - 1] });
/** A target is reached on the day the running total passes it. */
function byDays(days: Readonly<Record<string, number>>): Measure {
  const keys = Object.keys(days).sort();
  return {
    value: keys.reduce((sum, key) => sum + days[key]!, 0),
    reached(goal) {
      let sum = 0;
      const key = keys.find((day) => (sum += days[day]!) >= goal);
      return key === undefined ? undefined : dayOfKey(key);
    },
  };
}
function byStreak(days: ReadonlySet<number>, today: number): Measure {
  const past = new Set([...days].filter((day) => day <= today));
  return { value: streaks(past, today).current, isLive: true, reached: (goal) => [...runs(past)].find(({ length }) => length >= goal)?.day };
}

function measures(snapshot: StatisticsSnapshot, activity: ActivityDays, now: number, week: WeekRules): Record<Track, () => Measure> {
  const records = snapshot.records.filter((record) => createdAt(record) <= now).sort((one, other) => createdAt(one) - createdAt(other));
  const starts = records.map(createdAt);
  const today = dayStart(now);
  const days = new Set(starts.map(dayStart));
  const ledger = (kind: ActivityKind) => () => byDays(activity[kind] ?? {});
  const startsAt = (matches: (at: number) => boolean) => () => byEvents(starts.filter(matches));
  const inHours = (from: number, to: number) => startsAt((at) => new Date(at).getHours() >= from && new Date(at).getHours() < to);
  const distinct = (key: (record: PickleRecord) => unknown) => (): Measure => {
    const seen = new Set<unknown>();
    return byEvents(records.filter((record) => !seen.has(key(record)) && seen.add(key(record))).map(createdAt));
  };
  /** The most in one group: Pickles of one project, or of one day. */
  const together = (key: (record: PickleRecord) => unknown) => (): Measure => {
    const counts = new Map<unknown, number>();
    // The moment each size was first reached by any group.
    const firsts: number[] = [];
    for (const record of records) {
      const count = (counts.get(key(record)) ?? 0) + 1;
      counts.set(key(record), count);
      firsts[count - 1] ??= createdAt(record);
    }
    return byEvents(firsts);
  };
  const isCompleted = ({ status }: PickleRecord): boolean => status === undefined || status === "completed";
  // A result is known at the last activity; dating it to the start would say too early.
  const settled = records.filter((record) => lastActivityAt(record) <= now).sort((one, other) => lastActivityAt(one) - lastActivityAt(other));
  const inOnePickle = (value: (record: PickleRecord) => number, needsCompletion = false) => (): Measure => {
    const eligible = settled.filter((record) => !needsCompletion || isCompleted(record));
    return { value: eligible.reduce((most, record) => Math.max(most, value(record)), 0), reached(goal) { const first = eligible.find((record) => value(record) >= goal); return first && lastActivityAt(first); } };
  };
  const finished = (matches: (record: PickleRecord) => boolean) => () => byEvents(settled.filter((record) => isCompleted(record) && matches(record)).map(lastActivityAt));
  return {
    hello: ledger("mainMessage"), voice: ledger("voiceRequest"), quickInput: ledger("quickInput"), screenGuide: ledger("screenGuide"), listen: ledger("spokenReply"),
    tasks: ledger("taskCompleted"), alarms: ledger("alarmRang"), reviewer: ledger("reviewComment"), remote: ledger("remoteRequest"), showScreen: ledger("screenContextRequest"),
    dailyPicky: () => byStreak(new Set(Object.entries(activity.mainMessage ?? {}).flatMap(([key, count]) => { const day = dayOfKey(key); return count > 0 && day !== undefined ? [day] : []; })), today),
    // The record does not say when the main agent sent work in, so the start stands for it.
    manager: () => byEvents(records.filter((record) => record.delegationCount > 0).map(createdAt)),
    pickleJar: () => byEvents(starts),
    streak: () => byStreak(days, today),
    activeDays: () => byEvents([...days].sort((one, other) => one - other)),
    explorer: distinct((record) => record.project),
    homeGround: together((record) => record.project),
    renovator: inOnePickle((record) => record.changedFileCount, true),
    nightOwl: startsAt((at) => isLateNight(new Date(at).getHours())),
    earlyBird: inHours(5, 9),
    lunchBreak: inHours(12, 14),
    weekend: startsAt((at) => isWeekend(at, week)),
    aroundTheClock: distinct((record) => new Date(createdAt(record)).getHours()),
    weekdayCollector: distinct((record) => new Date(createdAt(record)).getDay()),
    busyDay: together((record) => dayStart(createdAt(record))),
    noFollowUp: finished((record) => record.followUpCount === 0),
    conversation: inOnePickle((record) => record.followUpCount),
    team: inOnePickle((record) => record.subagentCount),
    toolMaster: inOnePickle((record) => record.toolCallCount),
    treasureHunter: finished((record) => record.artifactCount > 0),
    tokens() {
      const byDay: Record<string, number> = {};
      for (const { day, inputTokens, outputTokens, cacheTokens } of snapshot.usageSamples) if (day <= dayKey(now)) byDay[day] = (byDay[day] ?? 0) + inputTokens + outputTokens + cacheTokens;
      return byDays(byDay);
    },
  };
}

// MARK: Board

function badge(track: Track, measure: Measure, recorded: EarnedMedals): Badge {
  const earned: Badge["earned"] = {};
  // From gold down: a medal brings the ones below it, no later than itself.
  let above = Infinity;
  for (const tier of [3, 2, 1] as const) {
    above = Math.min(above, measure.reached(target(track, tier)) ?? Infinity, recorded[`${track}.${tier}`] ?? Infinity);
    if (above < Infinity) earned[tier] = above;
  }
  const tier = ([3, 2, 1] as const).find((each) => earned[each] !== undefined);
  const nextTier = TIERS.find((each) => each > (tier ?? 0));
  // A count does not stand below a medal it has earned.
  const floor = measure.isLive || !tier ? 0 : target(track, tier);
  const progress = Math.min(target(track, 3), Math.max(measure.value, floor));
  return { track, earned, progress, ...(tier ? { tier } : {}), ...(nextTier ? { nextTier } : {}), fraction: nextTier ? Math.min(1, progress / target(track, nextTier)) : 1 };
}

/** When the highest medal was earned. */
export const tierEarnedAt = ({ tier, earned }: Badge): number | undefined => tier && earned[tier];
/** Announced for a week. */
export function isNew(each: Badge, now: number): boolean {
  const at = tierEarnedAt(each);
  return at !== undefined && now - at <= RECENT;
}

/**
 * `recorded` are the medals written down before. One stays earned when the history no longer proves it: a follow-up may land on a
 * Pickle that once finished without any.
 */
export function badgeBoard(snapshot: StatisticsSnapshot, activity: ActivityDays, recorded: EarnedMedals, now: number, week: WeekRules): BadgeBoard {
  const measure = measures(snapshot, activity, now, week);
  const badges = TRACK_IDS.map((track) => badge(track, measure[track](), recorded));
  const best = (candidates: Badge[], value: (each: Badge) => number): Badge | undefined => candidates.reduce<Badge | undefined>((first, each) => (!first || value(each) > value(first) ? each : first), undefined);
  const recent = best(badges.filter((each) => isNew(each, now) && tierEarnedAt(each)! <= now), (each) => tierEarnedAt(each)!);
  const next = best(badges.filter(({ nextTier }) => nextTier), ({ fraction }) => fraction);
  return { badges, ...(recent ? { recent } : {}), ...(next ? { next } : {}) };
}
export const medalCount = (badges: readonly Badge[]): number => badges.reduce((sum, { earned }) => sum + Object.keys(earned).length, 0);
export const inSection = (badges: readonly Badge[], section: TrackInfo["section"]): Badge[] => badges.filter(({ track }) => TRACKS[track].section === section);

/** What to write down after a board was made: new medals, and earlier dates of known ones. The same object when nothing changed. */
export function recordMedals(recorded: EarnedMedals, { badges }: BadgeBoard): EarnedMedals {
  const next: Partial<Record<Medal, number>> = { ...recorded };
  for (const { track, earned } of badges) for (const tier of TIERS) if (earned[tier] !== undefined) next[`${track}.${tier}`] = Math.min(next[`${track}.${tier}`] ?? Infinity, earned[tier]);
  const isSame = Object.entries(next).every(([medal, at]) => recorded[medal as Medal] === at);
  return isSame ? recorded : next;
}

// MARK: Words

export const tierName = (tier: Tier): string => [t("hub.stats.badge.tier.bronze"), t("hub.stats.badge.tier.silver"), t("hub.stats.badge.tier.gold")][tier - 1]!;
export const badgeName = (track: Track, agent: string): string => t(TRACKS[track].nameKey, agent);
export const medalName = (track: Track, tier: Tier, agent: string): string => t("hub.stats.badge.nameWithTier", badgeName(track, agent), tierName(tier));
const amount = (track: Track, value: number): string => (track === "tokens" ? tokenText(value) : String(value));
export const badgeRule = (track: Track, tier: Tier, agent: string): string => t(TRACKS[track].ruleKey, amount(track, target(track, tier)), agent);
export const progressText = ({ track, progress }: Badge, tier: Tier): string => `${amount(track, progress)} / ${amount(track, target(track, tier))}`;
export const toNextText = (each: Badge, tier: Tier): string => t("hub.stats.badge.toNext", tierName(tier), progressText(each, tier));
export const earnedText = (at: number, now: number): string => (nearDay(at, now) === "today" ? t("hub.stats.badges.earnedToday") : t("hub.stats.badges.earned", shortDate(at)));
export const topTierText = (at: number, now: number): string => t("hub.stats.badge.topTier", tierName(3), nearDay(at, now) === "today" ? t("hub.stats.badge.today") : shortDate(at));
/** What a tile says to a screen reader. */
export const badgeLabel = (each: Badge, agent: string): string => [
  badgeName(each.track, agent), each.tier ? t("hub.stats.badge.a11y.medal", tierName(each.tier)) : t("hub.stats.badge.noMedal"), ...(each.nextTier ? [toNextText(each, each.nextTier)] : []),
].join(", ");

/** The banner: a new medal with the next goal under it, else the goal with its rule, else that all are gold. */
export function banner({ recent, next }: BadgeBoard, agent: string): { title: string; detail?: string; badge?: Badge; tier: Tier } {
  if (recent) {
    const goal = next && t("hub.stats.badges.next.detail", medalName(next.track, next.nextTier!, agent), progressText(next, next.nextTier!));
    return { title: t("hub.stats.badges.recentMedal", medalName(recent.track, recent.tier!, agent)), badge: recent, tier: recent.tier!, ...(goal ? { detail: goal } : {}) };
  }
  if (!next) return { title: t("hub.stats.badges.allEarned"), tier: 3 };
  const tier = next.nextTier!;
  return { title: t("hub.stats.badges.next.title", medalName(next.track, tier, agent)), detail: `${badgeRule(next.track, tier, agent)} \u00b7 ${progressText(next, tier)}`, badge: next, tier };
}
