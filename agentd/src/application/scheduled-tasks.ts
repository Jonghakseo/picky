import { TaskManager } from "../runtime/task/manager.js";
import { isActive, TaskStore } from "../runtime/task/store.js";
import { DEFAULT_TASK_TIER } from "../runtime/task/routing/config.js";
import type { EvaluationResult, ModelSelection, TaskContextSnapshot, TaskRecord, TaskReport, WorkerFactory } from "../runtime/task/types.js";

/** `TaskOrigin.source` of a scheduled job's Task; `contextId` is the job's ID. */
export const SCHEDULED_TASK_ORIGIN = "schedule";
/** A run's Task is kept this long, so its transcript can still be read after a failure. A job that runs every few minutes leaves one folder per run. */
export const SCHEDULED_TASK_RETENTION_MS = 3 * 24 * 60 * 60_000;
/** The plan's bound for Tasks no user started (docs/harness-upgrade-plan.md 5.3). The rest wait their turn. */
export const SCHEDULED_TASK_MAX_CONCURRENCY = 2;
/** One run's bound when the request names none: the Cron daemon's own default for a headless run. */
export const SCHEDULED_TASK_TIMEOUT_MS = 10 * 60_000;

export interface ScheduledTaskRequest {
  /** The schedule's own ID. Two runs of one job never overlap. */
  jobId: string;
  /** The run's prompt, as the scheduler prepared it (guard output included). */
  prompt: string;
  /** The job's working folder. */
  cwd: string;
  timeoutMs?: number;
  /** The job's own model, as the user gave it to the scheduler (`provider/id[:thinking]`). Absent: Picky's model for the run. */
  model?: string;
}

/** What the worker reported. A `failed` or `blocked` report is an outcome, not an error. */
export type ScheduledTaskOutcome = Pick<TaskReport, "status" | "summary" | "artifacts" | "verification" | "blockers"> & { taskId: string };

/** A run of the same job is still going; the new one was not started. */
export class ScheduledTaskBusyError extends Error {
  override readonly name = "ScheduledTaskBusyError";
}

/** The run was stopped because it took longer than its bound. */
export class ScheduledTaskTimeoutError extends Error {
  override readonly name = "ScheduledTaskTimeoutError";
}

/** The caller went away (the scheduler stopped the run) and the worker was stopped. */
export class ScheduledTaskCancelledError extends Error {
  override readonly name = "ScheduledTaskCancelledError";
}

export interface ScheduledTaskRunnerDependencies {
  /** Private folder under the app support directory, apart from the main agent's Tasks. */
  directory: string;
  createWorker: WorkerFactory;
  evaluate(record: Readonly<TaskRecord>, snapshot: TaskContextSnapshot, signal: AbortSignal): Promise<EvaluationResult>;
  /**
   * The model and thinking level for a job's own model (`ScheduledTaskRequest.model`), or throws why Picky cannot run on it: not
   * in the catalog, or signed out. Without it a job that names a model is refused.
   */
  resolveModel?(model: string): ModelSelection;
  /** False while no model can be chosen yet (the main agent has not started). Defaults to always ready. */
  ready?(): boolean;
  maxConcurrency?: number;
  now?(): number;
  /** Called with the transcripts of Tasks about to be removed, so their usage reaches the Hub's history first. */
  preservePurgedUsage?(sessionFiles: readonly string[]): Promise<void>;
  log(message: string, fields?: Record<string, string | number | boolean | undefined>): void;
}

interface Waiter {
  jobId: string;
  resolve(outcome: ScheduledTaskOutcome): void;
  reject(error: Error): void;
}

/**
 * Runs a scheduled job's prompt in a Task worker instead of a separate headless Pi. It is the same engine as the main agent's
 * Tasks (`runtime/task/`), so a run uses the bundled Pi, the account Picky has in use, and Picky's model settings; the store is
 * its own, so these runs stay out of the main conversation and never speak their result. The scheduler that asked decides what
 * the result means: it gets the worker's report back and records it the way it recorded a headless run.
 */
export class ScheduledTaskRunner {
  private readonly manager: TaskManager;
  private readonly waiters = new Map<string, Waiter>();
  /** Job ID to the Task of its run in flight. */
  private readonly running = new Map<string, string>();
  /** Task ID to the job's own model, for a run whose job names one. The run uses it instead of a tier's model. */
  private readonly pinned = new Map<string, ModelSelection>();
  private closed = false;

  constructor(private readonly deps: ScheduledTaskRunnerDependencies) {
    this.manager = new TaskManager({
      store: new TaskStore(deps.directory),
      maxConcurrency: deps.maxConcurrency ?? SCHEDULED_TASK_MAX_CONCURRENCY,
      ...(deps.now ? { now: deps.now } : {}),
      evaluate: (record, snapshot, signal) => {
        const selection = this.pinned.get(record.id);
        return selection ? Promise.resolve({ tier: record.tier ?? DEFAULT_TASK_TIER, selection }) : deps.evaluate(record, snapshot, signal);
      },
      createWorker: deps.createWorker,
      onTerminal: (record) => this.settle(record),
    });
    this.purgeOld();
  }

  /** Whether a run can start now. A caller that hears `false` may run the job another way; nothing was started. */
  available(): boolean {
    return !this.closed && (this.deps.ready?.() ?? true);
  }

  /**
   * Resolves with what the worker reported, whatever its status. Rejects when the same job is already running
   * (`ScheduledTaskBusyError`, nothing started), the job names a model Picky cannot use (nothing started), the run took too long (`ScheduledTaskTimeoutError`), `signal` aborted
   * (`ScheduledTaskCancelledError`), or Picky is stopping; the worker is stopped in the last three.
   */
  async run(request: ScheduledTaskRequest, signal?: AbortSignal): Promise<ScheduledTaskOutcome> {
    if (this.closed) throw new Error("Picky is stopping.");
    if (signal?.aborted) throw new ScheduledTaskCancelledError("The run was cancelled.");
    if (this.running.has(request.jobId)) throw new ScheduledTaskBusyError(`Scheduled job ${request.jobId} is already running.`);
    const selection = request.model === undefined ? undefined : this.jobModel(request.jobId, request.model);
    const snapshot: TaskContextSnapshot = {
      brief: `This run was started by the schedule "${request.jobId}", not by a message. Nobody is waiting at the screen: do what the instruction says and report.`,
      entries: [],
    };
    // `create` only queues the Task, so nothing can report before the waiter below is in place.
    const record = this.manager.create({
      title: request.jobId,
      instruction: request.prompt,
      cwd: request.cwd,
      origin: { source: SCHEDULED_TASK_ORIGIN, contextId: request.jobId },
      // The user set this schedule up to do exactly this work, as the headless run did: no Pickle to escalate to.
      decisionId: `schedule:${request.jobId}`,
    }, snapshot);
    this.running.set(request.jobId, record.id);
    if (selection) this.pinned.set(record.id, selection);
    this.deps.log("scheduled task started", { job: request.jobId, taskId: record.id, ...(selection ? { model: `${selection.provider}/${selection.model}` } : {}) });
    return await this.wait(record.id, request.jobId, request.timeoutMs ?? SCHEDULED_TASK_TIMEOUT_MS, signal);
  }

  /**
   * The run in flight that `taskId` is, or undefined: another Task, a run that ended, or one the scheduler stopped. The primary asks
   * before it acts for a worker as that job (its inbox and Vault tools, `runtime/task/inbox-calls.ts`, `runtime/task/vault-calls.ts`).
   */
  runOf(taskId: string): { jobId: string; title: string; cwd: string } | undefined {
    for (const [jobId, running] of this.running) {
      if (running !== taskId) continue;
      const record = this.manager.get(taskId);
      return { jobId, title: record.title, cwd: record.cwd };
    }
    return undefined;
  }

  /** The job whose run in flight is `taskId` (`runOf`). */
  jobOfRun(taskId: string): string | undefined {
    return this.runOf(taskId)?.jobId;
  }

  /** A run is in flight. */
  hasActiveRuns(): boolean {
    return this.running.size > 0;
  }

  /** How many runs are in flight: the Host's work count (`hostStatus.work.runningTasks`). */
  activeRunCount(): number {
    return this.running.size;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of [...this.waiters.values()]) waiter.reject(new Error("Picky is stopping."));
    await this.manager.close();
  }

  private wait(taskId: string, jobId: string, timeoutMs: number, signal?: AbortSignal): Promise<ScheduledTaskOutcome> {
    return new Promise<ScheduledTaskOutcome>((resolve, reject) => {
      const stop = (error: Error): void => {
        if (this.waiters.get(taskId) !== waiter) return;
        this.deps.log("scheduled task stopped", { job: jobId, taskId, reason: error.name });
        waiter.reject(error);
        void this.manager.stop(taskId).catch(() => {});
      };
      const timer = setTimeout(() => stop(new ScheduledTaskTimeoutError("The Task did not finish in time.")), timeoutMs);
      timer.unref?.();
      const onAbort = (): void => stop(new ScheduledTaskCancelledError("The run was cancelled."));
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (this.waiters.get(taskId) === waiter) this.waiters.delete(taskId);
        if (this.running.get(jobId) === taskId) this.running.delete(jobId);
        this.pinned.delete(taskId);
      };
      const waiter: Waiter = {
        jobId,
        resolve: (outcome) => { done(); resolve(outcome); },
        reject: (error) => { done(); reject(error); },
      };
      this.waiters.set(taskId, waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** The job's model, or why the run cannot use it, with the way to change it in the scheduler. */
  private jobModel(jobId: string, model: string): ModelSelection {
    const fix = `Change the job's model with \`cron update ${jobId} --model <provider/id>\`, or remove it with \`cron update ${jobId} --model ""\`.`;
    if (!this.deps.resolveModel) throw new Error(`This Picky cannot run a job on a model of its own (${model}). ${fix}`);
    try {
      return this.deps.resolveModel(model);
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)} ${fix}`);
    }
  }

  private settle(record: TaskRecord): void {
    const waiter = this.waiters.get(record.id);
    if (!waiter) return;
    const report = record.report;
    this.deps.log("scheduled task reported", { job: waiter.jobId, taskId: record.id, status: record.status, chars: report?.summary.length });
    if (!report) return waiter.reject(new Error(record.error ?? `The Task ended as ${record.status}.`));
    waiter.resolve({ taskId: record.id, status: report.status, summary: report.summary, artifacts: report.artifacts, verification: report.verification, blockers: report.blockers });
  }

  /** Startup only: Tasks whose run is older than the retention go, after their usage is recorded. Nothing is running yet. */
  private purgeOld(): void {
    const cutoff = (this.deps.now ?? Date.now)() - SCHEDULED_TASK_RETENTION_MS;
    const old = (record: Readonly<TaskRecord>): boolean => !isActive(record.status) && Date.parse(record.updatedAt) < cutoff;
    const doomed = this.manager.list().filter(old);
    if (doomed.length === 0) return;
    const purge = (): void => {
      if (this.closed) return;
      const removed = this.manager.purge(old);
      this.deps.log("scheduled tasks purged", { count: removed.length });
    };
    if (!this.deps.preservePurgedUsage) return purge();
    void this.deps.preservePurgedUsage(doomed.map((record) => record.sessionFile)).then(purge, (error: unknown) => {
      this.deps.log("scheduled tasks kept, usage not recorded", { error: error instanceof Error ? error.message : String(error) });
    });
  }
}
