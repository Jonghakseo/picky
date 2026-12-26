import type { MemoryDraft, MemorySnapshot } from "../memory/memory-store.js";
import type { CompactionRecord } from "./compaction-sources.js";
import { normalized } from "./principles.js";
import type { CandidateChange } from "./proposal.js";
import type { DreamChange } from "./schema.js";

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
 * (the first scan) takes the newest ones already on disk; the older ones it leaves out do not count as dropped.
 */
export function enqueueCompactions(
  pending: readonly CompactionRecord[],
  found: readonly CompactionRecord[],
  cursor: string | null,
): { pending: CompactionRecord[]; cursor: string | null; dropped: CompactionRecord[] } {
  const fresh = found.filter((record) => cursor === null || record.at > cursor);
  const known = new Set(pending.map((record) => record.id));
  const merged = [...pending, ...fresh.filter((record) => !known.has(record.id))]
    .sort((lhs, rhs) => lhs.at.localeCompare(rhs.at));
  const kept = merged.slice(-MAX_PENDING_COMPACTIONS);
  const newest = fresh.reduce<string | null>((latest, record) => (latest === null || record.at > latest ? record.at : latest), cursor);
  return { pending: kept, cursor: newest, dropped: cursor === null ? [] : merged.slice(0, merged.length - kept.length) };
}

/**
 * Adds archive summaries to their queue and keeps the newest `MAX_PENDING_ARCHIVES` by conversation time. No time
 * cursor: an archive waits six hours before it qualifies, so a cursor moved by other summaries meanwhile would drop it.
 * The per-session entry cursor (archive-sources.ts) keeps one conversation from entering twice.
 */
export function enqueueArchives(pending: readonly CompactionRecord[], fresh: readonly CompactionRecord[]): { pending: CompactionRecord[]; dropped: CompactionRecord[] } {
  const known = new Set(pending.map((record) => record.id));
  const merged = [...pending, ...fresh.filter((record) => !known.has(record.id))].sort((lhs, rhs) => lhs.at.localeCompare(rhs.at));
  const kept = merged.slice(-MAX_PENDING_ARCHIVES);
  return { pending: kept, dropped: merged.slice(0, merged.length - kept.length) };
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

/**
 * The waiting proposal's changes with a new run's added after them. As in `laterWins`, the new run is the current
 * truth: a waiting change gives way when the new run changes one of its memories (for review or already applied) or
 * writes the same memory. A memory edited since keeps its place but not its id, so both are compared. A suggestion the
 * new run makes again exactly keeps its id, so a review already open on it still decides about it.
 */
export function mergeWaiting(waiting: readonly DreamChange[], fresh: readonly DreamChange[], applied: readonly DreamChange[]): DreamChange[] {
  const newer = [...fresh, ...applied];
  const touched = new Set(newer.flatMap((change) => change.removes.flatMap((entry) => [entry.memoryId, placeOf(entry)])));
  const written = newer.flatMap((change) => change.adds);
  const kept = waiting.filter((change) => !change.removes.some((entry) => touched.has(entry.memoryId) || touched.has(placeOf(entry)))
    && !change.adds.some((draft) => written.some((other) => writesSame(draft, other))));
  const waitingIds = new Map(waiting.map((change) => [suggestionOf(change), change.id]));
  return [...kept, ...fresh.map((change) => {
    const suggestion = suggestionOf(change);
    const id = waitingIds.get(suggestion) ?? change.id;
    waitingIds.delete(suggestion);
    return { ...change, id };
  })];
}

type Placed = Pick<MemoryDraft, "scope" | "projectId" | "topic" | "title" | "content">;

const scopeOf = (memory: Placed) => `${memory.scope}/${memory.projectId ?? ""}`;
const placeOf = (memory: Placed) => JSON.stringify([scopeOf(memory), memory.topic.trim().toLowerCase(), memory.title.trim()]);

function writesSame(lhs: Placed, rhs: Placed): boolean {
  return scopeOf(lhs) === scopeOf(rhs) && (normalized(lhs.title) === normalized(rhs.title) || normalized(lhs.content) === normalized(rhs.content));
}

function suggestionOf(change: DreamChange): string {
  return JSON.stringify([change.kind, change.removes.map((entry) => entry.memoryId).sort(), change.adds.map((draft) => [placeOf(draft), draft.content.trim(), draft.tier])]);
}
