import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp } from "../../protocol-base.js";

export const UsageLimitsProviderIdSchema = z.enum(["anthropic", "openai-codex"]);

const UsageLimitWindowSchema = z.object({
  usedPercent: z.number().min(0).max(100),
  resetsAt: isoTimestamp.nullable(),
});

const UsageLimitResetsSchema = z.object({
  available: z.number().int().nonnegative(),
  nextExpiresAt: isoTimestamp.nullable(),
});

/** One model's weekly allowance inside the weekly window, and the resets that refill only it. */
const UsageLimitModelWindowSchema = UsageLimitWindowSchema.extend({ model: z.string().min(1) });
const UsageLimitModelResetsSchema = UsageLimitResetsSchema.extend({ model: z.string().min(1) });

/**
 * One subscribed provider. Signed-out and free-plan providers are omitted.
 * `checkedAt` is the last successful check; when the latest check failed,
 * `errorMessage` is set and the windows keep the last known values (or are null).
 */
export const UsageLimitsProviderSchema = z.object({
  provider: UsageLimitsProviderIdSchema,
  plan: z.string().nullable(),
  checkedAt: isoTimestamp.nullable(),
  errorMessage: z.string().nullable(),
  session: UsageLimitWindowSchema.nullable(),
  weekly: UsageLimitWindowSchema.nullable(),
  resets: UsageLimitResetsSchema.nullable(),
  models: z.array(UsageLimitModelWindowSchema).optional(),
  modelResets: z.array(UsageLimitModelResetsSchema).optional(),
});
export type UsageLimitsProvider = z.infer<typeof UsageLimitsProviderSchema>;

/**
 * One stored sign-in of a provider. Every stored sign-in is listed, the one in use included, also on
 * a free plan or after a failed check (`needsLogin`: the sign-in itself stopped working).
 */
export const UsageLimitsAccountSchema = z.object({
  provider: UsageLimitsProviderIdSchema,
  accountId: z.string().min(1),
  label: z.string().nullable(),
  name: z.string().nullable(),
  active: z.boolean(),
  plan: z.string().nullable(),
  checkedAt: isoTimestamp.nullable(),
  errorMessage: z.string().nullable(),
  needsLogin: z.boolean(),
  session: UsageLimitWindowSchema.nullable(),
  weekly: UsageLimitWindowSchema.nullable(),
  models: z.array(UsageLimitModelWindowSchema).optional(),
});
export type UsageLimitsAccount = z.infer<typeof UsageLimitsAccountSchema>;

export const UsageLimitsSnapshotSchema = z.object({
  checkedAt: isoTimestamp,
  /** The account in use of each subscribed provider. */
  providers: z.array(UsageLimitsProviderSchema),
  accounts: z.array(UsageLimitsAccountSchema).optional(),
});
export type UsageLimitsSnapshot = z.infer<typeof UsageLimitsSnapshotSchema>;

/**
 * Subscription plan limits for the providers Picky signs in to. Primary-only.
 * `force` bypasses the daemon's short reuse window (manual refresh).
 */
export const usageLimitsCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("getUsageLimits"), force: z.boolean().optional() }),
] as const;

export const usageLimitsEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("usageLimitsResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    errorMessage: z.string().nullable().optional(),
    snapshot: UsageLimitsSnapshotSchema.optional(),
  }),
] as const;
