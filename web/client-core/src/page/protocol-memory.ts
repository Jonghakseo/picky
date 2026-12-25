/** The Memory page's part of the page protocol. */
import type { EventEnvelope } from "@src/protocol";

type Event<T extends EventEnvelope["type"]> = Extract<EventEnvelope, { type: T }>;
export type MemorySnapshot = NonNullable<Event<"memoryList">["snapshot"]>;
export type MemoryEntry = MemorySnapshot["entries"][number];
export type MemoryLocks = NonNullable<MemoryEntry["locks"]>;
export type MemoryCleanup = Event<"memoryDreamingState">["state"];
export type MemoryDraft = Pick<MemoryEntry, "scope" | "topic" | "title" | "content" | "tier"> & { projectId?: string | null };

export interface MemoryState {
  /** The user's folder, which paths show as `~`. */
  home: string;
  /** Automatic cleanup, as the daemon last told it. Null before that and while there is no connection. */
  cleanup: MemoryCleanup | null;
}

type Done = null;
/** Each cleanup command is refused with `failed` and the daemon's words. The state after it is in the topic either way. */
type Cleanup<Args = Record<string, never>> = { args: Args; result: Done };

export interface MemoryCommands {
  /** The daemon announces no change of a memory, so a page lists when it opens and after its own changes. */
  "memory.list": { args: Record<string, never>; result: MemorySnapshot };
  /** With `memoryId`, in the place of that memory. Refused with `notFound`, `duplicateTitle`, `invalid`, or `busy`. */
  "memory.save": { args: { draft: MemoryDraft; memoryId?: string }; result: Done };
  "memory.delete": { args: { memoryId: string }; result: Done };
  "memory.setLocks": { args: { memoryId: string; locks: MemoryLocks }; result: Done };
  "memory.cleanup.read": Cleanup;
  "memory.cleanup.setEnabled": Cleanup<{ enabled: boolean }>;
  "memory.cleanup.run": Cleanup;
  "memory.cleanup.cancel": Cleanup;
  "memory.cleanup.apply": Cleanup<{ proposalId: string; changeIds: string[] }>;
  "memory.cleanup.discard": Cleanup<{ proposalId: string }>;
  "memory.cleanup.undo": Cleanup<{ backupId: string }>;
  /** `origin`: the title of the suggestion it was written on. */
  "memory.cleanup.addRule": Cleanup<{ text: string; origin?: string }>;
  "memory.cleanup.updateRule": Cleanup<{ ruleId: string; text: string }>;
  "memory.cleanup.removeRule": Cleanup<{ ruleId: string }>;
}
