import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

const MemoryScopeSchema = z.enum(["user", "project"]);
const MemoryTierSchema = z.enum(["profile", "log", "note"]);

export const MemoryEntrySchema = z.object({
  memoryId: z.string().min(1),
  scope: MemoryScopeSchema,
  projectId: z.string().nullable(),
  topic: z.string().min(1),
  title: z.string(),
  content: z.string(),
  tier: MemoryTierSchema,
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
 * Persistent memories of the curated Memory Layer extension (`user` and
 * `project` scopes) for the Hub Plugins page. `saveMemory` with `memoryId`
 * replaces that entry; without it, it adds one.
 */
export const memoryCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("listMemories") }),
  CommandBaseSchema.extend({ type: z.literal("saveMemory"), memoryDraft: MemoryDraftSchema, memoryId: z.string().min(1).optional() }),
  CommandBaseSchema.extend({ type: z.literal("deleteMemory"), memoryId: z.string().min(1) }),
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
    operation: z.enum(["save", "delete"]),
    ok: z.boolean(),
    /** `notFound`, `duplicateTitle`, `invalid`, or `busy`; null for other failures. */
    errorCode: z.string().nullable().optional(),
    errorMessage: z.string().nullable().optional(),
    memory: MemoryEntrySchema.optional(),
  }),
] as const;
