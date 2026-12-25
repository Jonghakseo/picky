import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp } from "../../protocol-base.js";

/**
 * The scheduled jobs on the Host's session endpoint (docs/multi-platform-plan.md section 10.3), for clients that cannot read Cron's files
 * as the Mac app does: the calendar, the dashboard's "Coming up", and the marks of the dock all draw from one `cronJobsSnapshot`. The
 * messages belong to the Host and to no daemon, and a client opts in by naming `cronJobs` in `registerAppCapabilities`. Deleting a job
 * stays the daemon's `removeCronJob`.
 *
 * Fixtures: `contracts/cron-jobs-protocol/*.json`.
 */
export const CRON_JOBS_CAPABILITY = "cronJobs";

const IdSchema = z.string().min(1);

export const CronJobStatusSchema = z.enum(["running", "failed", "completed", "active", "disabled"]);
export type CronJobStatus = z.infer<typeof CronJobStatusSchema>;

/** `malformed` and `unreadable` come with the jobs last read well, so a file caught in the middle of a write changes no mark. */
export const CronJobsStateSchema = z.enum(["missing", "empty", "jobs", "malformed", "unsupportedVersion", "unreadable"]);
export type CronJobsState = z.infer<typeof CronJobsStateSchema>;

/** Why an enabled job cannot run. Its next run is then not one to announce. */
export const CronJobBlockerSchema = z.object({
  reason: z.enum(["missingFolder", "failingGuard"]),
  cwd: z.string().optional(),
  guard: z.string().optional(),
  lastError: z.string().optional(),
  /** Guard failures in a row. */
  streak: z.number().int().nonnegative(),
  since: isoTimestamp.optional(),
  lastCheck: isoTimestamp.optional(),
});
export type CronJobBlocker = z.infer<typeof CronJobBlockerSchema>;

export const CronJobSchema = z.object({
  id: IdSchema.or(z.literal("")),
  name: z.string(),
  /** What to call it: the user's name, or for an identifier the heading of its prompt. */
  displayName: z.string(),
  status: CronJobStatusSchema,
  enabled: z.boolean(),
  /** The five-field rule of a repeating job. */
  schedule: z.string().optional(),
  /** The time of a one-time job as it was written. */
  runAt: z.string().optional(),
  once: z.boolean().optional(),
  timezone: z.string().optional(),
  nextRunAt: isoTimestamp.optional(),
  lastRunAt: isoTimestamp.optional(),
  completedAt: isoTimestamp.optional(),
  /** When the run that `lastRunAt` ended has begun, from its log's name. */
  lastRunStartedAt: isoTimestamp.optional(),
  createdAt: isoTimestamp.optional(),
  lastExitCode: z.number().int().optional(),
  /** It checks a command first, so a planned time can pass without a run. */
  hasGuard: z.boolean(),
  promptFile: z.string().optional(),
  /** The Pi session a job of scope `session` goes to, and the Pickle that keeps it (its Picky session id), when there is one. */
  session: z.object({ id: z.string().optional(), file: z.string().optional(), pickleSessionId: z.string().optional() }).optional(),
  blocker: CronJobBlockerSchema.optional(),
});
export type CronJobInfo = z.infer<typeof CronJobSchema>;

/** `exitCode` null: the run has no result to show (it went to a conversation, or its log does not say). */
export const CronExecutionSchema = z.object({ at: isoTimestamp, exitCode: z.number().int().nullable() });
export type CronExecution = z.infer<typeof CronExecutionSchema>;

export const CronJobsCommandSchema = z.discriminatedUnion("type", [
  /** Reads the files again; answered with a snapshot that carries the command's id, then an ack. */
  CommandBaseSchema.extend({ type: z.literal("refreshCronJobs") }),
  /** The real runs from `start` up to `end`. Answered with `cronJobsResult`, then an ack, as is the next one. */
  CommandBaseSchema.extend({ type: z.literal("readCronRuns"), start: isoTimestamp, end: isoTimestamp }),
  /** A job's instructions; with `runAt` the ones that run had. */
  CommandBaseSchema.extend({ type: z.literal("readCronJobInstructions"), cronJobId: IdSchema, runAt: isoTimestamp.optional() }),
  /** Makes the working folder of a job blocked by `missingFolder`, empty. */
  CommandBaseSchema.extend({ type: z.literal("createCronJobFolder"), cronJobId: IdSchema }),
]);
export type CronJobsCommand = z.infer<typeof CronJobsCommandSchema>;

/** Sent when a client registers, after every change of the files, and to answer `refreshCronJobs` (with `commandId`). */
export const CronJobsSnapshotEventSchema = EventBaseSchema.extend({
  type: z.literal("cronJobsSnapshot"),
  commandId: z.string().optional(),
  state: CronJobsStateSchema,
  /** With `unsupportedVersion`. */
  version: z.number().int().optional(),
  /** Where `jobs.json` and `daemon.log` are. */
  cronDir: z.string(),
  /** `host`: Picky runs the jobs itself. `package`: the Cron package does, so the pages follow its installation. */
  scheduler: z.enum(["host", "package"]),
  /** In the order to show them. */
  jobs: z.array(CronJobSchema),
});
export type CronJobsSnapshot = Omit<z.infer<typeof CronJobsSnapshotEventSchema>, "id" | "protocolVersion" | "timestamp" | "type" | "commandId">;

export const CronJobsResultSchema = z.discriminatedUnion("kind", [
  /** One entry per job that has runs in the time asked for, or whose history was cut short. */
  z.object({ kind: z.literal("runs"), jobs: z.array(z.object({ id: z.string(), executions: z.array(CronExecutionSchema), historyTruncated: z.boolean() })) }),
  z.object({
    kind: z.literal("instructions"),
    state: z.enum(["loaded", "missing", "unreadable", "unsafePath", "tooLarge"]),
    text: z.string().optional(),
    /** False when a run was asked for and only today's instructions exist. */
    isHistorical: z.boolean(),
  }),
]);
export type CronJobsResult = z.infer<typeof CronJobsResultSchema>;
export const CronJobsResultEventSchema = EventBaseSchema.extend({ type: z.literal("cronJobsResult"), commandId: z.string(), result: CronJobsResultSchema });

export const CronJobsErrorCodeSchema = z.enum(["cronJobsNotRegistered", "cronJobNotFound", "cronJobFolderNotMissing", "cronJobFolderIsFile", "cronJobFolderFailed", "cronJobsFailed"]);
export type CronJobsErrorCode = z.infer<typeof CronJobsErrorCodeSchema>;

export const CRON_JOBS_COMMAND_TYPES: ReadonlySet<string> = new Set(CronJobsCommandSchema.options.map((option) => option.shape.type.value as string));
