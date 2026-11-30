/**
 * Memory shapes shared by the store and by modules the remote web app also
 * compiles (the memory-dreaming protocol schema reaches `principles.ts`).
 * Keep this file free of Node imports.
 */

export type MemoryScope = "user" | "project";
export type MemoryTier = "profile" | "log" | "note";

export const MEMORY_TIERS: readonly MemoryTier[] = ["profile", "log", "note"];

export interface MemoryEntry {
  /** Same 12-character ID that `memory_recall` reports, so both surfaces name one entry alike. */
  memoryId: string;
  scope: MemoryScope;
  projectId: string | null;
  topic: string;
  title: string;
  content: string;
  tier: MemoryTier;
  /** When it was saved and how it has been used since. Present in lists read with usage. */
  usage?: MemoryUsage;
  /** Set when the entry went unread long enough that memory cleanup is told about it. Nothing is deleted without the user. */
  cleanup?: MemoryCleanupSuggestion;
  /** What the user forbade memory cleanup to do with it. Present in lists read with usage, when any is on. */
  locks?: MemoryLocks;
}

/**
 * Cleanup locks: changes memory cleanup may not propose or apply for one memory. They bind cleanup only; the user
 * and the agents' memory tools still change the memory. `move`: scope, project, or topic. `edit`: title, content,
 * importance, or a merge. `delete`: deleting it, or merging it away.
 */
export interface MemoryLocks {
  move: boolean;
  edit: boolean;
  delete: boolean;
}

export const MEMORY_LOCK_KINDS = ["move", "edit", "delete"] as const;
export type MemoryLockKind = (typeof MEMORY_LOCK_KINDS)[number];

/**
 * How one memory has been used. Times are ISO strings. Counting starts when Picky first listed the entry in a
 * session's memory index (`trackedSince`); nothing before that is known.
 */
export interface MemoryUsage {
  savedAt: string | null;
  /** The entry predates save-time records: `savedAt` is the latest it can have been saved, so it is at least that old. */
  savedAtApprox: boolean;
  /** Last time an agent read the full entry with `memory_recall({ id })`. */
  lastRecalledAt: string | null;
  recallCount: number;
  trackedSince: string | null;
  lastIndexedAt: string | null;
  /** Sessions whose memory index listed the entry. */
  indexedSessionCount: number;
  /** Of those, the ones since it was last read, kept, or saved. */
  indexedSinceUseCount: number;
  /** Times it was read in a session whose index listed it. */
  usedAfterIndexCount: number;
  /** Last time the user declined a recommendation to delete it. */
  keptAt: string | null;
}

export interface MemoryCleanupSuggestion {
  reason: "unused";
  /** Whole days since it was last read, kept, saved, or first tracked, whichever is latest. */
  idleDays: number;
  /** Sessions that listed it in that time without reading it. */
  indexedSessions: number;
}

export interface MemoryProject {
  projectId: string;
  displayName: string;
}

export interface MemorySnapshot {
  baseDir: string;
  entries: MemoryEntry[];
  projects: MemoryProject[];
  /** Paths relative to `baseDir` that exist but could not be read. Readable entries are still listed. */
  readErrors: string[];
}

export interface MemoryDraft {
  scope: MemoryScope;
  projectId?: string | null;
  topic: string;
  title: string;
  content: string;
  tier: MemoryTier;
}
