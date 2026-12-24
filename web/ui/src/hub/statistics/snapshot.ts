/** The daemon's statistics as the page reads them, and the filter over them (`PickyHubStatisticsModels.swift`). */
import type { EventEnvelope } from "@src/protocol";
import { t } from "../../i18n";
import { addDays, addMonths, dayStart, monthStart } from "./calendar";

export type StatisticsSnapshot = NonNullable<Extract<EventEnvelope, { type: "hubStatisticsResult" }>["snapshot"]>;
export type PickleRecord = StatisticsSnapshot["records"][number];
export type UsageSample = StatisticsSnapshot["usageSamples"][number];
export type HourlySample = NonNullable<StatisticsSnapshot["recentUsageSamples"]>[number];
export type WorkCategory = PickleRecord["category"];
export type UsageOwner = NonNullable<UsageSample["owner"]>;

/** Display order; `unclassified` is always last. */
export const CATEGORIES: readonly WorkCategory[] = ["fix", "research", "create", "review", "unclassified"];
/** Order of the split bar, its legend and the menu. */
export const OWNERS: readonly UsageOwner[] = ["main", "pickle", "task", "cron", "memoryCleanup"];

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * A snapshot from any daemon. One older than this page leaves fields out, a newer one names owners and kinds of work the page does
 * not know; neither may break it: such work reads "Unclassified", and such usage counts in the total only.
 */
export function readSnapshot(raw: StatisticsSnapshot): StatisticsSnapshot {
  const owned = <Sample extends { owner?: UsageOwner | undefined }>(sample: Sample): Sample => {
    if (sample.owner === undefined || OWNERS.includes(sample.owner)) return sample;
    const { owner: _, ...rest } = sample;
    return rest as Sample;
  };
  return {
    ...raw,
    records: raw.records.map((record) => ({
      ...record, category: CATEGORIES.includes(record.category) ? record.category : "unclassified",
      changedFileCount: count(record.changedFileCount), artifactCount: count(record.artifactCount), toolCallCount: count(record.toolCallCount),
      subagentCount: count(record.subagentCount), activeDurationMs: count(record.activeDurationMs), totalTokens: count(record.totalTokens),
    })),
    usageSamples: raw.usageSamples.map(owned),
    recentUsageSamples: (raw.recentUsageSamples ?? []).map(owned),
    // Consent: silence is no.
    classificationEnabled: raw.classificationEnabled === true,
  };
}

export const PERIODS = ["lastSevenDays", "thisMonth", "lastThreeMonths", "all"] as const;
export type Period = (typeof PERIODS)[number];
export interface StatisticsFilter {
  period: Period;
  /** Absent for every project. */
  project?: string;
}
export const DEFAULT_FILTER: StatisticsFilter = { period: "lastSevenDays" };

export const periodTitle = (period: Period): string => ({
  lastSevenDays: t("hub.stats.period.lastSevenDays"), thisMonth: t("hub.stats.period.thisMonth"), lastThreeMonths: t("hub.stats.period.lastThreeMonths"), all: t("hub.stats.period.all"),
})[period];
export const categoryTitle = (category: WorkCategory): string => ({
  fix: t("hub.stats.category.fix"), research: t("hub.stats.category.research"), create: t("hub.stats.category.create"), review: t("hub.stats.category.review"), unclassified: t("hub.stats.category.unclassified"),
})[category];

/** The first moment of a period; undefined for all time. */
export function periodStart(period: Period, now: number): number | undefined {
  switch (period) {
    // Today and the six days before it: a calendar week would show days that have not come.
    case "lastSevenDays": return addDays(dayStart(now), -6);
    case "thisMonth": return monthStart(now);
    case "lastThreeMonths": return addMonths(dayStart(now), -3);
    case "all": return undefined;
  }
}

const within = (records: readonly PickleRecord[], { period, project }: StatisticsFilter, now: number, moment: (record: PickleRecord) => number): PickleRecord[] => {
  const start = periodStart(period, now) ?? -Infinity;
  return records.filter((record) => moment(record) <= now && moment(record) >= start && (project === undefined || record.project === project));
};
export const createdAt = (record: PickleRecord): number => Date.parse(record.createdAt);
export const lastActivityAt = (record: PickleRecord): number => Date.parse(record.lastActivityAt);

/** By last activity, newest first. */
export const filteredRecords = ({ records }: StatisticsSnapshot, filter: StatisticsFilter, now: number): PickleRecord[] => within(records, filter, now, lastActivityAt).sort((one, other) => lastActivityAt(other) - lastActivityAt(one));
/** By start: the hour a Pickle was started says nothing about a period it was only continued in. */
export const startedRecords = ({ records }: StatisticsSnapshot, filter: StatisticsFilter, now: number): PickleRecord[] => within(records, filter, now, createdAt);

/** Most Pickles first; projects that only the main agent spent tokens in come last. */
export function projects({ records, usageSamples }: StatisticsSnapshot): string[] {
  const counts = new Map<string, number>();
  for (const { project } of records) counts.set(project, (counts.get(project) ?? 0) + 1);
  for (const { project } of usageSamples) if (project && !counts.has(project)) counts.set(project, 0);
  const { compare } = new Intl.Collator(undefined, { sensitivity: "accent" });
  return [...counts].sort(([one, many], [other, more]) => more - many || compare(one, other)).map(([project]) => project);
}

export interface CategoryShare {
  category: WorkCategory;
  count: number;
  share: number;
}
/** Kinds of work with at least one record. */
export const workDistribution = (records: readonly PickleRecord[]): CategoryShare[] => CATEGORIES
  .map((category) => ({ category, count: records.filter((record) => record.category === category).length }))
  .filter(({ count }) => count > 0).map((entry) => ({ ...entry, share: entry.count / records.length }));
