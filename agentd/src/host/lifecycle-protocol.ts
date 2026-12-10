import { z } from "zod";
import { isoTimestamp } from "../protocol-base.js";

/**
 * The Host's lifecycle commands on `/host` (docs/host-background-mode.md, "Lifecycle commands"). A new app sends them to whatever Host is
 * running, which may be an older build, so **their shape is fixed across versions**: a field may be added, never removed, renamed, or
 * given another meaning, and a command accepts any `protocolVersion`. Fixtures: `contracts/host-lifecycle/*.json`, kept apart from
 * `contracts/host/` because they are the one part of the Host protocol a different build is allowed to speak.
 *
 * - `hostStatus`: who the Host is and what work runs under it. Answered at once, even while recorded daemons are being adopted.
 * - `stopHost`: answered, then the Host stops every daemon and exits with 0, which launchd does not restart.
 * - `retireHost`: the version change (docs/host-version-handover.md). `now` stops like `stopHost` but exits with 75, which launchd
 *   restarts (with the new build). `idle` first finishes the running work: the Host refuses new work with `hostRetiring` and exits 75
 *   once `work` has read empty twice in a row. A Host of an older build may still answer `idle` with `notSupported`.
 */
const AnyVersionCommandSchema = z.object({ id: z.string(), protocolVersion: z.string() });

/**
 * `runId`, optional on `stopHost` and `retireHost`: the Host run (`hostStatus.runId`, `hostRunId` in the connection file) the sender
 * means. A Host of another run refuses with `hostRunMismatch`, so a stop meant for a Host that has since restarted does not stop its
 * successor.
 */
const TargetRunSchema = z.string().min(1).optional();

export const HostLifecycleCommandSchema = z.discriminatedUnion("type", [
  AnyVersionCommandSchema.extend({ type: z.literal("hostStatus") }),
  AnyVersionCommandSchema.extend({ type: z.literal("stopHost"), runId: TargetRunSchema }),
  AnyVersionCommandSchema.extend({ type: z.literal("retireHost"), when: z.enum(["idle", "now"]), runId: TargetRunSchema }),
]);
export type HostLifecycleCommand = z.infer<typeof HostLifecycleCommandSchema>;

/** The exit code of a Host that stopped for `retireHost`: not 0, so launchd's KeepAlive starts the Host again. */
export const HOST_RETIRE_EXIT_CODE = 75;

export const HostWorkSchema = z.object({
  /**
   * Pickles at work: a child whose stored session runs a turn or has one queued (`running`, `queued`; one waiting for the user's answer
   * is not counted), and a child the Host is still starting (a creation or a wake it has not answered yet).
   */
  runningPickles: z.number().int().nonnegative(),
  /** The main agent is in a turn. False when the primary did not answer in time. */
  mainTurnRunning: z.boolean(),
  /**
   * The main agent's Tasks that have not ended, the primary's scheduled-job and meeting Tasks that run, the scheduled-job runs the
   * Host relayed and that have not reported, and the requests the Host handed to the primary and still waits on (a meeting summary, a
   * briefing, a virtual meeting reply). The primary's Tasks count as 0 when it did not answer in time.
   */
  runningTasks: z.number().int().nonnegative(),
});
export type HostWork = z.infer<typeof HostWorkSchema>;

export const HostStatusSchema = z.object({
  /** The build this Host runs (`build-info.json`; `dev` for a source run). Compatible means equal. */
  buildId: z.string().min(1),
  lifetime: z.enum(["app", "background"]),
  pid: z.number().int().positive(),
  /** New for every Host process, unlike the token and the build. */
  runId: z.string().min(1),
  /** The Host is finishing its work before it exits for a version change. */
  retiring: z.boolean(),
  work: HostWorkSchema,
  /**
   * Added for the version handover: the Host is still deciding which recorded daemons it adopts, so `work` cannot count their Pickles
   * yet. A reader waits and asks again before it judges the Host idle. Absent from a Host older than the field: read as false.
   */
  adopting: z.boolean().optional(),
});
export type HostStatus = z.infer<typeof HostStatusSchema>;

/** Like the command side: a reply of any protocol version is read, so a newer client still reads an older Host's answer. */
const AnyVersionEventSchema = z.object({ id: z.string(), protocolVersion: z.string(), timestamp: isoTimestamp });

export const HostLifecycleEventSchema = z.discriminatedUnion("type", [
  AnyVersionEventSchema.extend({ type: z.literal("hostStatusReport"), commandId: z.string() }).merge(HostStatusSchema),
  /** Sent before the Host stops its daemons; the connection closes when it exits. */
  AnyVersionEventSchema.extend({ type: z.literal("hostStopping"), commandId: z.string() }),
  AnyVersionEventSchema.extend({ type: z.literal("hostRetiring"), commandId: z.string(), when: z.enum(["idle", "now"]) }),
  /**
   * A lifecycle command the Host knows but cannot carry out. `code` is open: `notSupported` from a Host built before the version handover, for
   * `retireHost` with `idle`; a reader treats a code it does not know as a failure of that command.
   */
  AnyVersionEventSchema.extend({ type: z.literal("error"), commandId: z.string(), code: z.string().min(1), message: z.string() }),
]);
export type HostLifecycleEvent = z.infer<typeof HostLifecycleEventSchema>;
export type HostLifecycleEventBody = HostLifecycleEvent extends infer E
  ? E extends HostLifecycleEvent ? Omit<E, "id" | "protocolVersion" | "timestamp"> : never
  : never;
