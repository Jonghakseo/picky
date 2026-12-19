import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

/**
 * The Cron daemon's job runner (`cron-job-runner.ts`) asks the primary to run one scheduled job in a Task worker and waits for the
 * worker's report. It comes over the Host's session endpoint, which routes a command without a `sessionId` to the primary; the
 * answer goes to the asking connection alone, and that connection closing stops the run. The app never sends it.
 */
export const scheduledRunsCommandSchemas = [
  CommandBaseSchema.extend({
    type: z.literal("runScheduledJob"),
    /** The Cron job's ID, under the package's own rule for IDs. */
    jobId: z.string().regex(/^[a-zA-Z0-9._-]{1,200}$/),
    /** The run's prompt as the daemon prepared it: the job's prompt, with guard output appended. */
    prompt: z.string().min(1).max(400_000),
    cwd: z.string().min(1).max(4_096),
    /** The daemon's own bound for the run. The primary stops the Task a little after it, should the daemon not. */
    timeoutMs: z.number().int().min(1_000).max(24 * 60 * 60_000).optional(),
    /**
     * The job's own model, as the daemon passes it to `pi --model` (`provider/id[:thinking]`). The Task runs on it or not at all:
     * a model Picky cannot use fails the run with the reason.
     */
    model: z.string().min(1).max(512).optional(),
  }),
] as const;

export const scheduledRunsEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("scheduledJobResult"),
    commandId: z.string().min(1),
    /** The worker filed a report. Its `status` says whether the work succeeded. */
    ok: z.boolean(),
    /** Nothing was started, and nothing will be: this daemon cannot run Tasks right now. The runner may run the job another way. */
    unavailable: z.literal(true).optional(),
    taskId: z.string().optional(),
    status: z.enum(["success", "failed", "blocked"]).optional(),
    summary: z.string().optional(),
    artifacts: z.array(z.string()).optional(),
    verification: z.array(z.string()).optional(),
    blockers: z.array(z.string()).optional(),
    /** Why there is no report, when `ok` is false. */
    reason: z.enum(["busy", "timeout", "cancelled", "error"]).optional(),
    error: z.string().optional(),
  }),
] as const;
