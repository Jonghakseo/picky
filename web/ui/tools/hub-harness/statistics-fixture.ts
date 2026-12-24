/** The Statistics page on fixture data: the snapshot of the Mac's render gallery, on the day its pictures were taken. */
import { signal } from "@preact/signals";
import type { StatisticsActions, StatisticsData } from "../../src/hub/statistics/StatisticsPage";
import { readSnapshot, type PickleRecord, type StatisticsSnapshot } from "../../src/hub/statistics/snapshot";
import { recorded } from "./fixture";

export const GALLERY_NOW = new Date(2026, 11, 23, 9, 37).getTime();
const iso = (seconds: number): string => new Date(seconds * 1_000).toISOString();
const record = (part: Partial<PickleRecord> & Pick<PickleRecord, "id" | "title">): PickleRecord => ({
  project: "picky", createdAt: iso(1_783_900_000), lastActivityAt: iso(1_784_000_000), followUpCount: 0, delegationCount: 1, reviewCount: 0, category: "fix", status: "completed",
  changedFileCount: 0, artifactCount: 0, toolCallCount: 0, subagentCount: 0, activeDurationMs: 0, totalTokens: 0, ...part,
});
export const gallerySnapshot: StatisticsSnapshot = {
  generatedAt: iso(1_784_000_120),
  records: [
    record({ id: "gallery-fix", title: "Refine Hub gallery", followUpCount: 3, delegationCount: 2, reviewCount: 1, changedFileCount: 6, artifactCount: 1, toolCallCount: 42, subagentCount: 2, activeDurationMs: 2_820_000, totalTokens: 38_500 }),
    record({ id: "gallery-research", title: "Compare local renderers", createdAt: iso(1_783_800_000), lastActivityAt: iso(1_783_990_000), followUpCount: 1, reviewCount: 2, category: "research", artifactCount: 2, toolCallCount: 18, subagentCount: 3, activeDurationMs: 5_460_000, totalTokens: 10_500 }),
    record({ id: "gallery-create", title: "Build a workflow", project: "studio", createdAt: iso(1_783_700_000), lastActivityAt: iso(1_783_980_000), category: "create", changedFileCount: 11, toolCallCount: 27, activeDurationMs: 1_500_000 }),
  ],
  usageSamples: [
    { day: "2026-07-13", provider: "Anthropic", model: "Claude Sonnet", project: "picky", inputTokens: 12_000, outputTokens: 3_000, cacheTokens: 1_500 },
    { day: "2026-07-14", provider: "OpenAI", model: "GPT-5", project: "studio", inputTokens: 8_000, outputTokens: 2_000, cacheTokens: 500 },
    { day: "2026-07-15", provider: "Anthropic", model: "Claude Sonnet", project: "picky", inputTokens: 16_000, outputTokens: 4_000, cacheTokens: 2_000 },
  ],
  pendingClassificationCount: 1,
  classificationEnabled: false,
};

/** Usage as a working Picky has it: priced, split by owner, with and without a cache. */
export const usageSnapshot: StatisticsSnapshot = {
  ...gallerySnapshot,
  usageSamples: Array.from({ length: 12 }, (_, index) => ({ day: `2026-12-${String(12 + index).padStart(2, "0")}`, provider: "Anthropic", model: "Claude Sonnet", project: "picky", owner: "pickle" as const, inputTokens: 40_000 + index * 9_000, outputTokens: 12_000, cacheTokens: 60_000, cacheReadTokens: 50_000 - index * 2_000, cacheWriteTokens: 10_000 + index * 2_000, costUsd: 0.4 + index / 10 })).concat([
    { day: "2026-12-22", provider: "Local", model: "small", project: "picky", owner: "main" as never, inputTokens: 900, outputTokens: 100, cacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.001 },
  ]),
  recentUsageSamples: [{ hourStart: new Date(GALLERY_NOW - 2 * 3_600_000).toISOString(), provider: "Anthropic", model: "Claude Sonnet", owner: "task", inputTokens: 700, outputTokens: 80, cacheTokens: 20, cacheReadTokens: 20, cacheWriteTokens: 0 }],
};

/** Long tables, as PickyHubStatisticsScrollTests has them. */
export function longSnapshot(count: number): StatisticsSnapshot {
  const title = (name: string, index: number): string => `Scroll ${name} ${index}${index === 0 ? " with a long title that must wrap onto several lines without losing the final word ZEBRA" : ""}`;
  return {
    ...gallerySnapshot, pendingClassificationCount: 0,
    records: Array.from({ length: count }, (_, index) => record({ id: `scroll-${index}`, title: title("record", index), project: index === count - 1 ? "last-project" : "scroll-project", createdAt: iso(GALLERY_NOW / 1_000 - index - 1), lastActivityAt: iso(GALLERY_NOW / 1_000 - index - 1), followUpCount: index, delegationCount: 2, reviewCount: 1 })),
    usageSamples: Array.from({ length: count }, (_, index) => ({ day: "2026-12-23", provider: "scroll-provider", model: title("model", index), inputTokens: count - index, outputTokens: 0, cacheTokens: 0 })),
  };
}

export const statistics = signal<StatisticsData>({
  load: { kind: "loaded", snapshot: readSnapshot(gallerySnapshot) }, lastRefreshedAt: GALLERY_NOW - 60_000, filter: { period: "all" },
  // What the gallery's Mac had counted that day.
  activity: { quickInput: { "2026-12-22": 5 }, spokenReply: { "2026-12-21": 9, "2026-12-22": 10 } }, earned: {}, openable: new Set(),
});
export const changeStatistics = (part: Partial<StatisticsData>): void => { statistics.value = { ...statistics.value, ...part }; };
export const showSnapshot = (snapshot: StatisticsSnapshot): void => changeStatistics({ load: { kind: "loaded", snapshot: readSnapshot(snapshot) } });

export const statisticsActions = recorded<StatisticsActions>({
  refresh: () => undefined, refreshLimits: () => undefined, setFilter: (filter) => changeStatistics({ filter }), openPickle: () => undefined,
}, "statistics.");
