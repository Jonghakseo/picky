import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";
import { SUBAGENT_ROLE_DESCRIPTION_MAX, SUBAGENT_ROLE_PROMPT_MAX } from "../../domain/subagent-roles.js";

const SubagentTierSchema = z.enum(["fast", "balanced", "powerful"]);

const SubagentRoleSchema = z.object({
  name: z.string().min(1),
  /** What the role is for. English for a built-in role; the client shows its own wording for those. */
  description: z.string(),
  tier: SubagentTierSchema,
  prompt: z.string(),
  builtin: z.boolean(),
  /** A built-in role whose tier or prompt differs from the shipped one. */
  modified: z.boolean(),
  /** Skills installed with subagents that delegate to this role. */
  usedBySkills: z.array(z.string()),
});

export const SubagentsStateSchema = z.object({
  /** Off: Pickles get no subagent tool. */
  enabled: z.boolean(),
  roles: z.array(SubagentRoleSchema),
  /** Built-in roles the user deleted, which `restoreSubagentRole` brings back. */
  deletedBuiltins: z.array(z.object({ name: z.string().min(1), description: z.string(), usedBySkills: z.array(z.string()) })),
});

/**
 * Subagent roles and the subagent switch (Hub > Plugins). Primary-only. Every command answers with `subagentsResult`
 * carrying the whole state after it.
 */
export const subagentsCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("getSubagents") }),
  CommandBaseSchema.extend({ type: z.literal("setSubagentsEnabled"), enabled: z.boolean() }),
  CommandBaseSchema.extend({
    type: z.literal("saveSubagentRole"),
    name: z.string().min(1).max(80),
    /** The name before this save, when a role the user wrote is renamed. */
    originalName: z.string().min(1).max(80).optional(),
    /** Required for a role the user wrote; ignored for a built-in role. */
    description: z.string().max(SUBAGENT_ROLE_DESCRIPTION_MAX * 2).optional(),
    tier: SubagentTierSchema,
    prompt: z.string().max(SUBAGENT_ROLE_PROMPT_MAX * 2),
  }),
  CommandBaseSchema.extend({ type: z.literal("deleteSubagentRole"), name: z.string().min(1).max(80) }),
  /** Puts a built-in role back as shipped: undeletes it and drops the user's edits. */
  CommandBaseSchema.extend({ type: z.literal("restoreSubagentRole"), name: z.string().min(1).max(80) }),
] as const;

export const subagentsEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("subagentsResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    /** Why a save was refused (`invalid_name`, `name_taken`, ...), so the client can say it in its own language. */
    errorCode: z.string().optional(),
    errorMessage: z.string().optional(),
    state: SubagentsStateSchema.optional(),
  }),
] as const;
