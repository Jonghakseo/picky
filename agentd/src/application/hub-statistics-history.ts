import { z } from "zod";
import { localDayOf, usageSampleTokens, type PickleStatisticsRecord, type PickleUsageSample } from "../domain/pickle-statistics.js";

/**
 * Statistics outlive their Pickles. Archived Pickles are purged after 30 days
 * and users can delete Pickles, but streaks, badges, totals, and all-time
 * records must not roll back when that happens. The history keeps the last
 * known record and owned usage of every Pickle the service has seen.
 */
export interface HubStatisticsHistory {
  version: 1;
  records: Record<string, PickleStatisticsRecord>;
  usage: Record<string, PickleUsageSample[]>;
  /**
   * Main-agent usage by Pi transcript path. The main agent starts a new
   * transcript on every rollover, so only the history remembers earlier ones.
   * Absent from history written before main usage was kept.
   */
  mainUsage?: Record<string, PickleUsageSample[]>;
  /**
   * Usage of Task workers and cron runs by transcript path. Both transcripts are deleted by retention
   * (Tasks after 30 days, cron runs by the cron package), so only the history keeps their totals.
   * Absent from history written before these owners were counted.
   */
  otherUsage?: Partial<Record<HistoryUsageOwner, Record<string, PickleUsageSample[]>>>;
}

/** Owners whose usage is remembered by transcript path. */
export type HistoryUsageOwner = "task" | "cron";
export type LiveOtherUsage = Partial<Record<HistoryUsageOwner, ReadonlyMap<string, readonly PickleUsageSample[]>>>;

/** Cron runs are frequent, so their per-run entries go once every day of them is far outside any usage view. */
const OTHER_USAGE_RETENTION_DAYS = 100;

export const EMPTY_HUB_STATISTICS_HISTORY: HubStatisticsHistory = { version: 1, records: {}, usage: {} };

const nonnegativeInt = z.number().int().nonnegative();
const HistoryRecordSchema = z.object({
  id: z.string(),
  title: z.string(),
  project: z.string(),
  cwd: z.string().optional(),
  createdAt: z.string(),
  lastActivityAt: z.string(),
  status: z.string().optional(),
  followUpCount: nonnegativeInt,
  delegationCount: nonnegativeInt,
  reviewCount: nonnegativeInt,
  category: z.enum(["fix", "research", "create", "review", "unclassified"]),
  changedFileCount: nonnegativeInt.default(0),
  artifactCount: nonnegativeInt.default(0),
  toolCallCount: nonnegativeInt.default(0),
  subagentCount: nonnegativeInt.default(0),
  activeDurationMs: nonnegativeInt.default(0),
  totalTokens: nonnegativeInt.default(0),
});
const HistoryUsageSchema = z.object({
  day: z.string(),
  provider: z.string(),
  model: z.string(),
  project: z.string().optional(),
  inputTokens: nonnegativeInt,
  outputTokens: nonnegativeInt,
  cacheTokens: nonnegativeInt,
  // Written since the cache hit rate shipped; older history omits both.
  cacheReadTokens: nonnegativeInt.optional(),
  cacheWriteTokens: nonnegativeInt.optional(),
  // API list-price estimate in US dollars. History written before costs were kept omits it.
  costUsd: z.number().nonnegative().finite().optional(),
});
const HistorySchema = z.object({
  version: z.literal(1),
  records: z.record(z.string(), HistoryRecordSchema),
  usage: z.record(z.string(), z.array(HistoryUsageSchema)),
  mainUsage: z.record(z.string(), z.array(HistoryUsageSchema)).optional(),
  otherUsage: z.object({
    task: z.record(z.string(), z.array(HistoryUsageSchema)).optional(),
    cron: z.record(z.string(), z.array(HistoryUsageSchema)).optional(),
  }).optional(),
});

export function parseHubStatisticsHistory(raw: unknown): HubStatisticsHistory {
  return HistorySchema.parse(raw) as HubStatisticsHistory;
}

export interface HistoryMergeResult {
  history: HubStatisticsHistory;
  /** Pickles that no longer exist on disk, with their last known state. */
  retiredRecords: PickleStatisticsRecord[];
  retiredUsage: PickleUsageSample[];
}

/**
 * Live data always wins for Pickles that still exist. A live Pickle whose
 * transcript can no longer be read keeps its previously recorded usage, so a
 * missing Pi file does not erase tokens either.
 */
export function mergeHubStatisticsHistory(
  history: HubStatisticsHistory,
  liveRecords: readonly PickleStatisticsRecord[],
  liveUsageBySession: ReadonlyMap<string, readonly PickleUsageSample[]>,
  liveMainUsage?: { transcriptPath: string; samples: readonly PickleUsageSample[] },
  liveOtherUsage?: LiveOtherUsage,
  nowMs: number = Date.now(),
): HistoryMergeResult {
  const records: Record<string, PickleStatisticsRecord> = { ...history.records };
  const usage: Record<string, PickleUsageSample[]> = { ...history.usage };
  const liveIds = new Set<string>();
  for (const record of liveRecords) {
    liveIds.add(record.id);
    const samples = liveUsageBySession.get(record.id);
    if (samples && samples.length > 0) usage[record.id] = [...samples];
    const owned = usage[record.id] ?? [];
    records[record.id] = { ...record, totalTokens: owned.reduce((sum, sample) => sum + usageSampleTokens(sample), 0) };
  }
  const retiredRecords = Object.values(records).filter((record) => !liveIds.has(record.id));
  const retiredUsage = Object.entries(usage)
    .filter(([id]) => !liveIds.has(id))
    .flatMap(([, samples]) => samples);
  // Same rule as a Pickle: an unreadable or empty transcript keeps what was recorded.
  const mainUsage = { ...history.mainUsage };
  if (liveMainUsage && liveMainUsage.samples.length > 0) mainUsage[liveMainUsage.transcriptPath] = [...liveMainUsage.samples];
  const otherUsage = mergeOtherUsage(history.otherUsage, liveOtherUsage, nowMs);
  const next: HubStatisticsHistory = {
    version: 1,
    records,
    usage,
    ...(Object.keys(mainUsage).length > 0 ? { mainUsage } : {}),
    ...(otherUsage ? { otherUsage } : {}),
  };
  return { history: next, retiredRecords, retiredUsage };
}

/**
 * Same rule as the main agent: a transcript that was read replaces what was recorded for its path,
 * and one that is gone or empty keeps it. Entries whose days all fall before the retention window go.
 */
export function mergeOtherUsage(
  recorded: HubStatisticsHistory["otherUsage"],
  live: LiveOtherUsage | undefined,
  nowMs: number,
): HubStatisticsHistory["otherUsage"] {
  const cutoffDay = localDayOf(nowMs - OTHER_USAGE_RETENTION_DAYS * 24 * 60 * 60 * 1000) ?? "";
  const result: NonNullable<HubStatisticsHistory["otherUsage"]> = {};
  for (const owner of ["task", "cron"] as const) {
    const merged: Record<string, PickleUsageSample[]> = { ...recorded?.[owner] };
    for (const [path, samples] of live?.[owner] ?? []) {
      if (samples.length > 0) merged[path] = [...samples];
    }
    for (const [path, samples] of Object.entries(merged)) {
      const stillLive = (live?.[owner]?.get(path)?.length ?? 0) > 0;
      if (!stillLive && samples.every((sample) => sample.day < cutoffDay)) delete merged[path];
    }
    if (Object.keys(merged).length > 0) result[owner] = merged;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/** Every recorded sample of a path-keyed owner, tagged with that owner. */
export function recordedOtherUsageSamples(history: HubStatisticsHistory, owner: HistoryUsageOwner): PickleUsageSample[] {
  return Object.values(history.otherUsage?.[owner] ?? {}).flat();
}

/** Reset clears work classifications everywhere, including retired Pickles. */
export function clearHistoryClassifications(history: HubStatisticsHistory): HubStatisticsHistory {
  const records = Object.fromEntries(Object.entries(history.records)
    .map(([id, record]) => [id, { ...record, category: "unclassified" as const }]));
  return { ...history, records };
}
