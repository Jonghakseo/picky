/** The Host's `cronJobsSnapshot` as the pages read it, and the next runs of each Pickle for the dock (`PickyCronSessionScheduleIndex`). */
import { CronJobsSnapshotEventSchema, type CronJobInfo } from "@src/host/cron-jobs/cron-jobs-protocol";
import type { HostFrame } from "../host/host-client";
import type { CronJobsSnapshot, CronJobSummary, CronRun } from "../page/protocol";

export class CronJobs {
  snapshot: CronJobsSnapshot | null = null;
  private runs = new Map<string, CronRun[]>();

  /** Takes a snapshot; false for a frame that is none. */
  receive(frame: HostFrame): boolean {
    const parsed = CronJobsSnapshotEventSchema.safeParse(frame);
    if (!parsed.success) return false;
    const { state, cronDir, jobs } = parsed.data;
    this.snapshot = { state, jobs: jobs.map(summary), folder: cronDir };
    const runs = runsByPickle(jobs);
    // The same list stays the same object, so that a dock row it belongs to is not drawn again.
    for (const [sessionId, next] of runs) {
      const held = this.runs.get(sessionId);
      if (held && JSON.stringify(held) === JSON.stringify(next)) runs.set(sessionId, held);
    }
    this.runs = runs;
    return true;
  }

  runsOf(sessionId: string): CronRun[] | undefined {
    return this.runs.get(sessionId);
  }
}

function runsByPickle(jobs: readonly CronJobInfo[]): Map<string, CronRun[]> {
  const runs = new Map<string, CronRun[]>();
  for (const { id, name, enabled, status, session, nextRunAt, schedule, runAt, once } of jobs) {
    const sessionId = session?.pickleSessionId;
    const next = nextRunAt ?? (schedule === undefined ? runAt : undefined);
    if (!enabled || status === "completed" || sessionId === undefined || next === undefined || Number.isNaN(Date.parse(next))) continue;
    runs.set(sessionId, [...(runs.get(sessionId) ?? []), { id, name, nextRunAt: next, ...(schedule === undefined ? {} : { schedule }), ...(once || schedule === undefined ? { once: true } : {}) }]);
  }
  return runs;
}

function summary(job: CronJobInfo): CronJobSummary {
  const { id, name, displayName, status, enabled, schedule, runAt, once, promptFile, lastExitCode, hasGuard, session, blocker } = job;
  return {
    id, name, status, isEnabled: enabled, hasGuard,
    ...defined({
      schedule, runAtText: runAt, once, promptFile, lastExitCode, promptTitle: displayName === name ? undefined : displayName,
      nextRunAt: ms(job.nextRunAt), lastRunAt: ms(job.lastRunAt), completedAt: ms(job.completedAt), lastRunStartedAt: ms(job.lastRunStartedAt), createdAt: ms(job.createdAt),
      session: session && defined({ sessionId: session.id, sessionFile: session.file, pickleId: session.pickleSessionId }),
      blocker: blocker && { reason: blocker.reason, streak: blocker.streak, ...defined({ cwd: blocker.cwd, guardCommand: blocker.guard, lastError: blocker.lastError, since: ms(blocker.since), lastCheck: ms(blocker.lastCheck) }) },
    }),
  };
}

const ms = (at: string | undefined): number | undefined => (at === undefined ? undefined : Date.parse(at));

type Defined<T> = { [Key in keyof T]?: Exclude<T[Key], undefined> };
function defined<T extends object>(fields: T): Defined<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Defined<T>;
}
