import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

/**
 * Cron job administration from the Hub calendar. The calendar reads Cron's job list itself; the
 * primary daemon only applies changes, through the lock the Cron extension uses (`cron-job-store.ts`).
 */
export const cronJobsCommandSchemas = [
  /** Deletes one job, whatever its scope. Its prompt file, run logs, and linked conversation stay. */
  CommandBaseSchema.extend({ type: z.literal("removeCronJob"), cronJobId: z.string().min(1) }),
] as const;

export const cronJobsEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("cronJobCommandResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    errorCode: z.enum(["notFound", "running", "unreadable", "unavailable"]).optional(),
    errorMessage: z.string().optional(),
  }),
] as const;
