/**
 * When a memory counts as unread for a long time (docs/memory-dreaming.md, "오래 안 쓴 메모리"). Memory cleanup tells
 * its model about these and no others; the model decides from the content whether to recommend deleting one, and
 * the user reviews every recommendation.
 * Keep this file free of Node imports (the remote web app compiles the memory schema).
 */
import type { MemoryCleanupSuggestion, MemoryTier, MemoryUsage } from "./types.js";

const DAY_MS = 86_400_000;

/**
 * Days without a read before an entry is marked. A `note` is tentative context and ages fastest. A `profile` title
 * often is the rule itself, so an agent can follow it from the index without ever reading the body: it waits longest.
 */
export const UNUSED_IDLE_DAYS: Readonly<Record<MemoryTier, number>> = { note: 30, log: 60, profile: 90 };

/** The index must have shown the entry to at least this many sessions in that time, or the silence means nothing. */
export const UNUSED_MIN_INDEXED_SESSIONS = 5;

/**
 * The idle clock starts at the latest of: saved, last read, last kept, and first tracked. Time before tracking began
 * is never counted, because reads in it were not recorded. An approximate save time is the latest the entry can have
 * been saved, so it can only shorten the idle time, never invent it.
 */
export function unusedSuggestion(tier: MemoryTier, usage: MemoryUsage, now: number): MemoryCleanupSuggestion | undefined {
  const trackedSince = parse(usage.trackedSince);
  if (trackedSince === undefined) return undefined;
  const idleSince = Math.max(trackedSince, parse(usage.savedAt) ?? 0, parse(usage.lastRecalledAt) ?? 0, parse(usage.keptAt) ?? 0);
  const idleDays = Math.floor((now - idleSince) / DAY_MS);
  if (idleDays < UNUSED_IDLE_DAYS[tier] || usage.indexedSinceUseCount < UNUSED_MIN_INDEXED_SESSIONS) return undefined;
  return { reason: "unused", idleDays, indexedSessions: usage.indexedSinceUseCount };
}

function parse(iso: string | null): number | undefined {
  if (!iso) return undefined;
  const time = Date.parse(iso);
  return Number.isFinite(time) ? time : undefined;
}
