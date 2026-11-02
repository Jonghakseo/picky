import type { MemorySnapshot } from "../memory/memory-store.js";
import type { CompactionRecord } from "./compaction-sources.js";
import type { CandidateChange } from "./proposal.js";

/** At most this many compactions wait for cleanup, and one run reads at most this many. The newest are kept. */
export const MAX_PENDING_COMPACTIONS = 10;
/** Archived Pickles wait in their own queue of this size, so frequent archives never push real compactions out. */
export const MAX_PENDING_ARCHIVES = 10;

/**
 * One model call. `projectId: null` covers user memories only (the main conversation); a project covers that
 * project's memories and the user memories above it.
 */
export interface CleanupGroup {
  projectId: string | null;
  compactions: CompactionRecord[];
}

/**
 * Adds compactions found after `cursor` to the queue and keeps the newest `MAX_PENDING_COMPACTIONS`. A null cursor
 * (the first scan) takes the newest ones already on disk.
 */
export function enqueueCompactions(
  pending: readonly CompactionRecord[],
  found: readonly CompactionRecord[],
  cursor: string | null,
): { pending: CompactionRecord[]; cursor: string | null } {
  const fresh = found.filter((record) => cursor === null || record.at > cursor);
  const known = new Set(pending.map((record) => record.id));
  const merged = [...pending, ...fresh.filter((record) => !known.has(record.id))]
    .sort((lhs, rhs) => lhs.at.localeCompare(rhs.at))
    .slice(-MAX_PENDING_COMPACTIONS);
  const newest = fresh.reduce<string | null>((latest, record) => (latest === null || record.at > latest ? record.at : latest), cursor);
  return { pending: merged, cursor: newest };
}

/**
 * Adds archive summaries to their queue and keeps the newest `MAX_PENDING_ARCHIVES` by conversation time. No time
 * cursor: an archive waits six hours before it qualifies, so a cursor moved by other summaries meanwhile would drop it.
 * The per-session entry cursor (archive-sources.ts) keeps one conversation from entering twice.
 */
export function enqueueArchives(pending: readonly CompactionRecord[], fresh: readonly CompactionRecord[]): { pending: CompactionRecord[]; dropped: number } {
  const known = new Set(pending.map((record) => record.id));
  const merged = [...pending, ...fresh.filter((record) => !known.has(record.id))].sort((lhs, rhs) => lhs.at.localeCompare(rhs.at));
  const kept = merged.slice(-MAX_PENDING_ARCHIVES);
  return { pending: kept, dropped: merged.length - kept.length };
}

/**
 * Groups queued compactions by the scope they touch, ordered so the group with the latest compaction runs last:
 * where two groups disagree about a user memory, the later one wins (`laterWins`).
 */
export async function planGroups(compactions: readonly CompactionRecord[], projectIdOf: (cwd: string) => Promise<string>): Promise<CleanupGroup[]> {
  const byScope = new Map<string, CleanupGroup>();
  for (const record of compactions) {
    const projectId = record.projectId !== undefined ? record.projectId : record.cwd ? await projectIdOf(record.cwd) : null;
    const key = projectId ?? "";
    const group = byScope.get(key) ?? { projectId, compactions: [] };
    group.compactions.push(record);
    byScope.set(key, group);
  }
  const latest = (group: CleanupGroup) => group.compactions.reduce((max, record) => (record.at > max ? record.at : max), "");
  return [...byScope.values()].sort((lhs, rhs) => latest(lhs).localeCompare(latest(rhs)));
}

/** A manual run with nothing queued: user memories, then each project with its own memories, without summaries. */
export function everyScope(snapshot: MemorySnapshot): CleanupGroup[] {
  return [{ projectId: null, compactions: [] }, ...snapshot.projects.map((project) => ({ projectId: project.projectId, compactions: [] }))];
}

/** The memories one group may change: the user memories, and that project's when it has one. */
export function groupSnapshot(snapshot: MemorySnapshot, projectId: string | null): MemorySnapshot {
  return {
    ...snapshot,
    entries: snapshot.entries.filter((entry) => entry.scope === "user" || (projectId !== null && entry.projectId === projectId)),
    // A project with no memories yet still accepts new ones from its summaries.
    projects: projectId === null
      ? []
      : [...snapshot.projects.filter((project) => project.projectId === projectId), ...(snapshot.projects.some((project) => project.projectId === projectId) ? [] : [{ projectId, displayName: projectId }])],
  };
}

/**
 * Flattens the groups' changes in run order. When a later group changes a memory an earlier one also changed, the
 * earlier change is dropped: applying both would leave the later one unapplicable, and the later one is the current truth.
 */
export function laterWins(changesByGroup: readonly CandidateChange[][]): CandidateChange[] {
  const kept: CandidateChange[] = [];
  const taken = new Set<string>();
  for (const changes of [...changesByGroup].reverse()) {
    for (const change of [...changes].reverse()) {
      if (change.removes.some((entry) => taken.has(entry.memoryId))) continue;
      for (const entry of change.removes) taken.add(entry.memoryId);
      kept.push(change);
    }
  }
  return kept.reverse();
}
