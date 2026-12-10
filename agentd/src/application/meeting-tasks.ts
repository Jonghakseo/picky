import { mkdirSync } from "node:fs";
import path from "node:path";
import { TaskManager } from "../runtime/task/manager.js";
import { isActive, TaskStore } from "../runtime/task/store.js";
import type { EvaluationResult, TaskContextSnapshot, TaskRecord, TaskReport, WorkerFactory } from "../runtime/task/types.js";

/** `TaskOrigin.source` of a meeting's Task; `contextId` is the run's key, when it has one. */
const MEETING_TASK_ORIGIN = "meetingTask";
/** A Task is kept this long after its last run, so a follow-up on a briefing still finds what its worker read. */
export const MEETING_TASK_RETENTION_MS = 3 * 24 * 60 * 60_000;
export const MEETING_TASK_MAX_CONCURRENCY = 3;
/** One run's bound when the request names none. */
export const MEETING_TASK_TIMEOUT_MS = 8 * 60_000;

export interface MeetingTaskRequest {
  /**
   * Runs that share a key are revisions of one Task: the worker's session still holds what it read, so a later run costs what is
   * new instead of a second start. A briefing's key is its meeting. Without a key every run is a Task of its own.
   */
  key?: string;
  title: string;
  /** The reference material the worker is given, replaced on every run. */
  material: string;
  /** What the worker is told the first time, and on a later run of the same key. */
  instruction: string;
  revisionInstruction?: string;
  timeoutMs?: number;
}

/** What the worker reported. `success` does not say the summary is usable; the caller reads it. */
export type MeetingTaskOutcome = Pick<TaskReport, "status" | "summary" | "artifacts" | "blockers">;

/** The run was stopped because it took longer than its bound. */
export class MeetingTaskTimeoutError extends Error {
  override readonly name = "MeetingTaskTimeoutError";
}

export interface MeetingTaskRunnerDependencies {
  /** Private folder under the app support directory, apart from the main agent's Tasks. */
  directory: string;
  createWorker: WorkerFactory;
  evaluate(record: Readonly<TaskRecord>, snapshot: TaskContextSnapshot, signal: AbortSignal): Promise<EvaluationResult>;
  maxConcurrency?: number;
  now?(): number;
  /** Called with the transcripts of Tasks about to be removed, so their usage reaches the Hub's history first. */
  preservePurgedUsage?(sessionFiles: readonly string[]): Promise<void>;
  log(message: string, fields?: Record<string, string | number | boolean | undefined>): void;
}

interface Waiter {
  revision: number;
  resolve(outcome: MeetingTaskOutcome): void;
  reject(error: Error): void;
}

/**
 * Runs Task workers for meetings: one gathers for a briefing, one reads a link a meeting's materials name. It is the same engine
 * as the main agent's Tasks (`runtime/task/`) with its own store, so these runs never appear in the main conversation, never speak
 * their result, and do not take the main agent's worker slots. Every run is read only and on the fast tier. The worker carries the
 * user's skills, MCP servers, and memory, which is what lets it open a Notion page, a Slack thread, a GitHub issue, or whatever
 * else the user has a tool for; nothing here knows one source from another.
 */
export class MeetingTaskRunner {
  private readonly manager: TaskManager;
  private readonly waiters = new Map<string, Waiter>();
  private readonly workspace: string;
  private closed = false;

  constructor(private readonly deps: MeetingTaskRunnerDependencies) {
    // An empty folder of its own: a worker started in a project folder would load that project's rules.
    this.workspace = path.join(deps.directory, "workspace");
    mkdirSync(this.workspace, { recursive: true, mode: 0o700 });
    this.manager = new TaskManager({
      store: new TaskStore(deps.directory),
      maxConcurrency: deps.maxConcurrency ?? MEETING_TASK_MAX_CONCURRENCY,
      ...(deps.now ? { now: deps.now } : {}),
      evaluate: deps.evaluate,
      createWorker: deps.createWorker,
      onTerminal: (record) => this.settle(record),
    });
    this.purgeOld();
  }

  /**
   * Resolves with what the worker reported, whatever its status. Rejects when the run took too long (`MeetingTaskTimeoutError`),
   * `signal` aborted, a newer run of the same key replaced it, or Picky is stopping; the worker is stopped then.
   */
  async run(request: MeetingTaskRequest, signal?: AbortSignal): Promise<MeetingTaskOutcome> {
    if (this.closed) throw new Error("Picky is stopping.");
    if (signal?.aborted) throw new Error("The run was cancelled.");
    const snapshot: TaskContextSnapshot = { brief: request.material, entries: [] };
    const timeoutMs = request.timeoutMs ?? MEETING_TASK_TIMEOUT_MS;
    const existing = request.key === undefined ? undefined : this.manager.list().find((record) =>
      record.origin?.source === MEETING_TASK_ORIGIN && record.origin.contextId === request.key && record.status !== "stopping");
    if (!existing) {
      // `create` only queues the Task, so nothing can report before the waiter below is in place.
      const record = this.manager.create({
        title: request.title,
        instruction: request.instruction,
        cwd: this.workspace,
        readonly: true,
        tier: "fast",
        origin: { source: MEETING_TASK_ORIGIN, ...(request.key !== undefined ? { contextId: request.key } : {}) },
      }, snapshot);
      this.deps.log("meeting task started", { key: request.key, taskId: record.id, revision: record.revision });
      return await this.wait(record.id, record.revision, timeoutMs, signal);
    }
    // A run still going for this key is replaced: its waiter is told so, and the new one is in place before the revision starts.
    this.waiters.get(existing.id)?.reject(new Error("A newer run replaced this one."));
    const revision = existing.revision + 1;
    const result = this.wait(existing.id, revision, timeoutMs, signal);
    // Handled below; this only keeps a rejection during `edit` from counting as unhandled.
    result.catch(() => {});
    try {
      await this.manager.edit(existing.id, request.revisionInstruction ?? request.instruction, { snapshot, tier: "fast" });
      this.deps.log("meeting task started", { key: request.key, taskId: existing.id, revision });
    } catch (error) {
      this.waiters.get(existing.id)?.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return await result;
  }

  /** A run is in flight. */
  hasActiveRuns(): boolean {
    return this.waiters.size > 0;
  }

  /** How many runs are in flight: the Host's work count (`hostStatus.work.runningTasks`). */
  activeRunCount(): number {
    return this.waiters.size;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const [taskId, waiter] of [...this.waiters]) {
      this.waiters.delete(taskId);
      waiter.reject(new Error("Picky is stopping."));
    }
    await this.manager.close();
  }

  private wait(taskId: string, revision: number, timeoutMs: number, signal?: AbortSignal): Promise<MeetingTaskOutcome> {
    return new Promise<MeetingTaskOutcome>((resolve, reject) => {
      const stop = (error: Error): void => {
        if (this.waiters.get(taskId) !== waiter) return;
        waiter.reject(error);
        void this.manager.stop(taskId).catch(() => {});
      };
      const timer = setTimeout(() => stop(new MeetingTaskTimeoutError("The Task did not finish in time.")), timeoutMs);
      timer.unref?.();
      const onAbort = (): void => stop(new Error("The run was cancelled."));
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (this.waiters.get(taskId) === waiter) this.waiters.delete(taskId);
      };
      const waiter: Waiter = {
        revision,
        resolve: (outcome) => { done(); resolve(outcome); },
        reject: (error) => { done(); reject(error); },
      };
      this.waiters.set(taskId, waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private settle(record: TaskRecord): void {
    const waiter = this.waiters.get(record.id);
    if (!waiter || waiter.revision !== record.revision) return;
    const report = record.report;
    this.deps.log("meeting task reported", { taskId: record.id, revision: record.revision, status: record.status, chars: report?.summary.length });
    if (!report) return waiter.reject(new Error(record.error ?? `The Task ended as ${record.status}.`));
    waiter.resolve({ status: report.status, summary: report.summary, artifacts: report.artifacts, blockers: report.blockers });
  }

  /** Startup only: Tasks whose last run is older than the retention go, after their usage is recorded. Nothing is running yet. */
  private purgeOld(): void {
    const cutoff = (this.deps.now ?? Date.now)() - MEETING_TASK_RETENTION_MS;
    const old = (record: Readonly<TaskRecord>): boolean => !isActive(record.status) && Date.parse(record.updatedAt) < cutoff;
    const doomed = this.manager.list().filter(old);
    if (doomed.length === 0) return;
    const purge = (): void => {
      if (this.closed) return;
      const removed = this.manager.purge(old);
      this.deps.log("meeting tasks purged", { count: removed.length });
    };
    if (!this.deps.preservePurgedUsage) return purge();
    void this.deps.preservePurgedUsage(doomed.map((record) => record.sessionFile)).then(purge, (error: unknown) => {
      this.deps.log("meeting tasks kept, usage not recorded", { error: error instanceof Error ? error.message : String(error) });
    });
  }
}
