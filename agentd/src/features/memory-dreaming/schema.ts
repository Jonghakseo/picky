import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp } from "../../protocol-base.js";
import { MemoryDraftSchema, MemoryEntrySchema } from "../memory/schema.js";
import { MEMORY_LOCK_KINDS } from "../memory/types.js";
import { DREAM_CHANGE_KINDS, DREAM_PRINCIPLES, MAX_CLEANUP_RULE_CHARS } from "./principles.js";

/**
 * Memory cleanup ("dreaming"): while Picky is quiet, and at least once a day when
 * there is something to read, the primary daemon reads
 * recent conversations next to the memories, applies the changes it can verify
 * (secrets, exact duplicates), and keeps the rest as a proposal the user reviews
 * in the Hub. See docs/memory-dreaming.md.
 */
export const DreamChangeSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(DREAM_CHANGE_KINDS),
  principle: z.enum(DREAM_PRINCIPLES),
  title: z.string(),
  reason: z.string(),
  evidence: z.string(),
  /** The memories this change replaces or deletes, as they were when it was proposed. */
  removes: z.array(MemoryEntrySchema),
  /** The memories this change writes. */
  adds: z.array(MemoryDraftSchema),
  /** A memory it replaces changed or disappeared since; it can no longer be applied. */
  stale: z.boolean(),
  /** The user locked one of its memories against this change since it was proposed; it cannot be applied until unlocked. */
  locked: z.enum(MEMORY_LOCK_KINDS).optional(),
});

/**
 * A cleanup rule: the user's feedback on what cleanup proposes, in their words. Every pass gives all rules to the
 * model as instructions. `origin` is the title of the suggestion it was written on; null for one written by itself.
 */
export const DreamRuleSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1).max(MAX_CLEANUP_RULE_CHARS),
  createdAt: isoTimestamp,
  origin: z.string().nullable(),
});

export const DreamProposalSchema = z.object({
  id: z.string().min(1),
  createdAt: isoTimestamp,
  sessionsReviewed: z.number().int().nonnegative(),
  memoriesReviewed: z.number().int().nonnegative(),
  changes: z.array(DreamChangeSchema),
});

export const DreamRunOutcomeSchema = z.enum(["noChanges", "proposed", "autoApplied", "failed", "cancelled"]);

export const DreamLastRunSchema = z.object({
  finishedAt: isoTimestamp,
  outcome: DreamRunOutcomeSchema,
  sessionsReviewed: z.number().int().nonnegative(),
  memoriesReviewed: z.number().int().nonnegative(),
  /** Changes applied without review in this run (secrets, exact duplicates). */
  autoAppliedCount: z.number().int().nonnegative(),
  proposedCount: z.number().int().nonnegative(),
  /** Changes the model proposed that a memory's lock forbade; they were dropped. */
  lockedOutCount: z.number().int().nonnegative().default(0),
  errorMessage: z.string().nullable(),
});

/** Why a run started: Picky was quiet, a day had passed since the last run, a queue was full, or the user asked. */
export const DREAM_RUN_TRIGGERS = ["quiet", "deadline", "queueFull", "manual"] as const;

/** Conversation summaries that left a full queue before any cleanup read them. */
export const DreamDroppedSchema = z.object({
  compactions: z.number().int().nonnegative(),
  archives: z.number().int().nonnegative(),
});

/** One finished run in the history. */
export const DreamRunRecordSchema = DreamLastRunSchema.extend({
  trigger: z.enum(DREAM_RUN_TRIGGERS),
  /** Dropped between the end of the run before this one and the end of this one. */
  dropped: DreamDroppedSchema,
});

/**
 * What automatic cleanup is waiting for. `quiet`: no working Pickle and 30 quiet minutes; `interval`: the shortest
 * time between runs, until `notBefore`; `review`: the waiting proposal; `retry`: the daily attempt after repeated
 * failures; `conversations`: nothing is queued; `nextCheck`: nothing, it starts at the next check.
 */
export const DreamScheduleSchema = z.object({
  waitingFor: z.enum(["quiet", "interval", "review", "retry", "conversations", "nextCheck"]),
  notBefore: isoTimestamp.nullable(),
  /** The next run starts by this time, whatever it is waiting for. Null with nothing queued. */
  runBy: isoTimestamp.nullable(),
});

export const DreamUndoSchema = z.object({
  backupId: z.string().min(1),
  appliedAt: isoTimestamp,
  changeCount: z.number().int().nonnegative(),
  /** `auto`: applied by the cleanup itself; `review`: applied from the review. */
  source: z.enum(["auto", "review"]),
  /** What the batch changed, for the Hub to show. A masked secret's original text is never included. */
  changes: z.array(DreamChangeSchema).optional(),
});

export const MemoryDreamingStateSchema = z.object({
  /** Memory Layer is installed. Cleanup never runs without it. */
  available: z.boolean(),
  /** Whether cleanup runs on its own. With no saved choice, on when Memory Layer is installed. */
  enabled: z.boolean(),
  running: z.object({ startedAt: isoTimestamp, sessionCount: z.number().int().nonnegative() }).nullable(),
  lastRun: DreamLastRunSchema.nullable(),
  proposal: DreamProposalSchema.nullable(),
  /** The latest applied batch that can still be undone. */
  undo: DreamUndoSchema.nullable(),
  /** Result of the last undo, until the next run or apply. */
  /** Conversations waiting for the next cleanup: compactions and archived Pickles. The name predates archives. */
  pendingCompactions: z.number().int().nonnegative().default(0),
  /** Automatic cleanup failed repeatedly and tries again only once a day, until a run succeeds. */
  paused: z.boolean().default(false),
  lastUndo: z.object({ at: isoTimestamp, restored: z.number().int().nonnegative(), skipped: z.number().int().nonnegative() }).nullable(),
  /** The user's cleanup rules, oldest first. */
  rules: z.array(DreamRuleSchema).default([]),
  /** Finished runs, newest first. */
  runs: z.array(DreamRunRecordSchema).default([]),
  /** Dropped since the last run ended. */
  droppedSinceLastRun: DreamDroppedSchema.default({ compactions: 0, archives: 0 }),
  /** Null while cleanup is off or running. */
  schedule: DreamScheduleSchema.nullable().default(null),
});

export type DreamChange = z.infer<typeof DreamChangeSchema>;
export type DreamProposal = z.infer<typeof DreamProposalSchema>;
export type DreamRunTrigger = (typeof DREAM_RUN_TRIGGERS)[number];
export type DreamDropped = z.infer<typeof DreamDroppedSchema>;
export type DreamRunRecord = z.infer<typeof DreamRunRecordSchema>;
export type DreamSchedule = z.infer<typeof DreamScheduleSchema>;
export type DreamRule = z.infer<typeof DreamRuleSchema>;
export type MemoryDreamingState = z.infer<typeof MemoryDreamingStateSchema>;

export const memoryDreamingCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("getMemoryDreaming") }),
  CommandBaseSchema.extend({ type: z.literal("setMemoryDreamingEnabled"), enabled: z.boolean() }),
  /** Runs a cleanup now, without waiting for the quiet-time and new-conversation conditions. */
  CommandBaseSchema.extend({ type: z.literal("runMemoryDreaming") }),
  CommandBaseSchema.extend({ type: z.literal("cancelMemoryDreaming") }),
  CommandBaseSchema.extend({ type: z.literal("applyMemoryDreamingProposal"), proposalId: z.string().min(1), changeIds: z.array(z.string().min(1)) }),
  CommandBaseSchema.extend({ type: z.literal("discardMemoryDreamingProposal"), proposalId: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("undoMemoryDreaming"), backupId: z.string().min(1) }),
  /** `title`: the suggestion the rule was written on, when it came from the review. */
  CommandBaseSchema.extend({ type: z.literal("addMemoryDreamingRule"), text: z.string(), title: z.string().optional() }),
  CommandBaseSchema.extend({ type: z.literal("updateMemoryDreamingRule"), ruleId: z.string().min(1), text: z.string() }),
  CommandBaseSchema.extend({ type: z.literal("removeMemoryDreamingRule"), ruleId: z.string().min(1) }),
] as const;

export const memoryDreamingEventSchemas = [
  /**
   * The whole cleanup state. Answers every cleanup command (with its `commandId`) and is broadcast without one on
   * every change. `ok: false` carries the command's error next to the unchanged state.
   */
  EventBaseSchema.extend({
    type: z.literal("memoryDreamingState"),
    commandId: z.string().nullable().optional(),
    ok: z.boolean(),
    errorMessage: z.string().nullable().optional(),
    state: MemoryDreamingStateSchema,
  }),
] as const;
