import { mkdirSync } from "node:fs";
import path from "node:path";
import { TaskManager } from "../runtime/task/manager.js";
import { isActive, TaskStore } from "../runtime/task/store.js";
import type { EvaluationResult, TaskContextSnapshot, TaskRecord, WorkerFactory } from "../runtime/task/types.js";

/** `TaskOrigin.source` of a briefing's Task; `contextId` is the meeting. */
const BRIEFING_ORIGIN = "meetingBriefing";
/** A briefing's Task is kept this long after its last run, so a follow-up on the briefing still finds what it read. */
export const BRIEFING_TASK_RETENTION_MS = 3 * 24 * 60 * 60_000;
export const BRIEFING_TASK_MAX_CONCURRENCY = 2;
/** One run's bound. The Host waits a little longer (`DEFAULT_MEETING_BRIEFING_RESEARCH_TIMEOUT_MS`), so the plain briefing still fits after it. */
export const BRIEFING_TASK_TIMEOUT_MS = 8 * 60_000;

export interface MeetingBriefingResearch {
  meetingId: string;
  title: string;
  /** The meeting's facts and the user's documents, replaced on every run (`buildMeetingBriefingPrompt`). */
  material: string;
  /** What the worker is told the first time, and on a later run of the same meeting. */
  instruction: string;
  revisionInstruction: string;
}

export interface MeetingBriefingTasksDependencies {
  /** Private folder under the app support directory, apart from the main agent's Tasks. */
  directory: string;
  createWorker: WorkerFactory;
  evaluate(record: Readonly<TaskRecord>, snapshot: TaskContextSnapshot, signal: AbortSignal): Promise<EvaluationResult>;
  timeoutMs?: number;
  maxConcurrency?: number;
  now?(): number;
  /** Called with the transcripts of Tasks about to be removed, so their usage reaches the Hub's history first. */
  preservePurgedUsage?(sessionFiles: readonly string[]): Promise<void>;
  log(message: string, fields?: Record<string, string | number | boolean | undefined>): void;
}

interface Waiter {
  revision: number;
  resolve(body: string): void;
  reject(error: Error): void;
}

/**
 * Gathers for a meeting's briefing with a Task worker: one Task per meeting, on the fast tier, read only. It is the same engine as
 * the main agent's Tasks (`runtime/task/`) with its own store, so these runs never appear in the main conversation, never speak
 * their result, and do not take the main agent's worker slots. The worker carries the user's skills, MCP servers, and memory, which
 * is what lets it open a Notion page or a Slack thread the user left in the meeting's memo.
 *
 * A later run for the same meeting is a new revision of its Task: the worker's session still holds what it read, so "also read this
 * thread" costs one more read instead of a second start. The result of a run is the worker's report summary, the briefing's markdown.
 */
export class MeetingBriefingTasks {
  private readonly manager: TaskManager;
  private readonly waiters = new Map<string, Waiter>();
  private readonly workspace: string;
  private closed = false;

  constructor(private readonly deps: MeetingBriefingTasksDependencies) {
    // An empty folder of its own: a worker started in a project folder would load that project's rules.
    this.workspace = path.join(deps.directory, "workspace");
    mkdirSync(this.workspace, { recursive: true, mode: 0o700 });
    this.manager = new TaskManager({
      store: new TaskStore(deps.directory),
      maxConcurrency: deps.maxConcurrency ?? BRIEFING_TASK_MAX_CONCURRENCY,
      ...(deps.now ? { now: deps.now } : {}),
      evaluate: deps.evaluate,
      createWorker: deps.createWorker,
      onTerminal: (record) => this.settle(record),
    });
    this.purgeOld();
  }

  /** The briefing's markdown. Rejects when the worker failed, gave nothing, ran past the bound, or `signal` aborted; the run is stopped then. */
  async research(request: MeetingBriefingResearch, signal?: AbortSignal): Promise<string> {
    if (this.closed) throw new Error("Picky is stopping.");
    if (signal?.aborted) throw new Error("The briefing was cancelled.");
    const snapshot: TaskContextSnapshot = { brief: request.material, entries: [] };
    const existing = this.manager.list().find((record) => record.origin?.source === BRIEFING_ORIGIN && record.origin.contextId === request.meetingId && record.status !== "stopping");
    if (!existing) {
      // `create` only queues the Task, so nothing can report before the waiter below is in place.
      const record = this.manager.create({
        title: request.title,
        instruction: request.instruction,
        cwd: this.workspace,
        readonly: true,
        tier: "fast",
        origin: { source: BRIEFING_ORIGIN, contextId: request.meetingId },
      }, snapshot);
      this.deps.log("meeting briefing task started", { meetingId: request.meetingId, taskId: record.id, revision: record.revision });
      return await this.wait(record.id, record.revision, signal);
    }
    // A run still going for this meeting is replaced: its waiter is told so, and the new one is in place before the revision starts.
    this.waiters.get(existing.id)?.reject(new Error("A newer briefing run replaced this one."));
    const revision = existing.revision + 1;
    const result = this.wait(existing.id, revision, signal);
    // Handled below; this only keeps a rejection during `edit` from counting as unhandled.
    result.catch(() => {});
    try {
      await this.manager.edit(existing.id, request.revisionInstruction, { snapshot, tier: "fast" });
      this.deps.log("meeting briefing task started", { meetingId: request.meetingId, taskId: existing.id, revision });
    } catch (error) {
      this.waiters.get(existing.id)?.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return await result;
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

  private wait(taskId: string, revision: number, signal?: AbortSignal): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const stop = (reason: string): void => {
        if (this.waiters.get(taskId) !== waiter) return;
        waiter.reject(new Error(reason));
        void this.manager.stop(taskId).catch(() => {});
      };
      const timer = setTimeout(() => stop("The briefing's Task did not finish in time."), this.deps.timeoutMs ?? BRIEFING_TASK_TIMEOUT_MS);
      timer.unref?.();
      const onAbort = (): void => stop("The briefing was cancelled.");
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (this.waiters.get(taskId) === waiter) this.waiters.delete(taskId);
      };
      const waiter: Waiter = {
        revision,
        resolve: (body) => { done(); resolve(body); },
        reject: (error) => { done(); reject(error); },
      };
      this.waiters.set(taskId, waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private settle(record: TaskRecord): void {
    const waiter = this.waiters.get(record.id);
    if (!waiter || waiter.revision !== record.revision) return;
    const body = record.report?.summary.trim() ?? "";
    this.deps.log("meeting briefing task reported", { taskId: record.id, revision: record.revision, status: record.status, chars: body.length });
    if (record.status === "completed" && body !== "") waiter.resolve(body);
    else waiter.reject(new Error(record.report?.blockers[0] ?? record.error ?? `The briefing's Task ended as ${record.status}.`));
  }

  /** Startup only: Tasks whose last run is older than the retention go, after their usage is recorded. Nothing is running yet. */
  private purgeOld(): void {
    const cutoff = (this.deps.now ?? Date.now)() - BRIEFING_TASK_RETENTION_MS;
    const old = (record: Readonly<TaskRecord>): boolean => !isActive(record.status) && Date.parse(record.updatedAt) < cutoff;
    const doomed = this.manager.list().filter(old);
    if (doomed.length === 0) return;
    const purge = (): void => {
      if (this.closed) return;
      const removed = this.manager.purge(old);
      this.deps.log("meeting briefing tasks purged", { count: removed.length });
    };
    if (!this.deps.preservePurgedUsage) return purge();
    void this.deps.preservePurgedUsage(doomed.map((record) => record.sessionFile)).then(purge, (error: unknown) => {
      this.deps.log("meeting briefing tasks kept, usage not recorded", { error: error instanceof Error ? error.message : String(error) });
    });
  }
}
