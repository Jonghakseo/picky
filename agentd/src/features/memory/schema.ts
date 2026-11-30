import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

const MemoryScopeSchema = z.enum(["user", "project"]);
const MemoryTierSchema = z.enum(["profile", "log", "note"]);

/** How one memory has been used; see `MemoryUsage` in types.ts. */
export const MemoryUsageSchema = z.object({
  savedAt: z.string().nullable(),
  savedAtApprox: z.boolean(),
  lastRecalledAt: z.string().nullable(),
  recallCount: z.number().int().nonnegative(),
  trackedSince: z.string().nullable(),
  lastIndexedAt: z.string().nullable(),
  indexedSessionCount: z.number().int().nonnegative(),
  indexedSinceUseCount: z.number().int().nonnegative(),
  usedAfterIndexCount: z.number().int().nonnegative(),
  keptAt: z.string().nullable(),
});

export const MemoryCleanupSuggestionSchema = z.object({
  reason: z.enum(["unused"]),
  idleDays: z.number().int().nonnegative(),
  indexedSessions: z.number().int().nonnegative(),
});

/** Changes memory cleanup may not make to one memory; see `MemoryLocks` in types.ts. */
export const MemoryLocksSchema = z.object({ move: z.boolean(), edit: z.boolean(), delete: z.boolean() });

export const MemoryEntrySchema = z.object({
  memoryId: z.string().min(1),
  scope: MemoryScopeSchema,
  projectId: z.string().nullable(),
  topic: z.string().min(1),
  title: z.string(),
  content: z.string(),
  tier: MemoryTierSchema,
  usage: MemoryUsageSchema.optional(),
  /** Present when the entry went unread long enough that memory cleanup is told about it. */
  cleanup: MemoryCleanupSuggestionSchema.optional(),
  /** Present when the user locked the memory against some cleanup changes. */
  locks: MemoryLocksSchema.optional(),
});

export const MemorySnapshotSchema = z.object({
  baseDir: z.string(),
  entries: z.array(MemoryEntrySchema),
  projects: z.array(z.object({ projectId: z.string().min(1), displayName: z.string().min(1) })),
  readErrors: z.array(z.string()),
});

export const MemoryDraftSchema = z.object({
  scope: MemoryScopeSchema,
  projectId: z.string().nullable().optional(),
  topic: z.string(),
  title: z.string(),
  content: z.string(),
  tier: MemoryTierSchema,
});

/**
 * Persistent memories (`user` and `project` scopes) for the Hub Memory page. `saveMemory` with `memoryId` replaces
 * that entry; without it, it adds one. `setMemoryLocks` replaces the entry's cleanup locks.
 */
export const memoryCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("listMemories") }),
  CommandBaseSchema.extend({ type: z.literal("saveMemory"), memoryDraft: MemoryDraftSchema, memoryId: z.string().min(1).optional() }),
  CommandBaseSchema.extend({ type: z.literal("deleteMemory"), memoryId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("setMemoryLocks"), memoryId: z.string().min(1), locks: MemoryLocksSchema }),
] as const;

export const memoryEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("memoryList"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    errorMessage: z.string().nullable().optional(),
    snapshot: MemorySnapshotSchema.optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("memoryOperationCompleted"),
    commandId: z.string().min(1),
    operation: z.enum(["save", "delete", "lock"]),
    ok: z.boolean(),
    /** `notFound`, `duplicateTitle`, `invalid`, or `busy`; null for other failures. */
    errorCode: z.string().nullable().optional(),
    errorMessage: z.string().nullable().optional(),
    memory: MemoryEntrySchema.optional(),
  }),
] as const;
