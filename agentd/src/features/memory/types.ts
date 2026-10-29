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
