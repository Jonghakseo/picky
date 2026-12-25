/**
 * Runs the scheduled jobs of the Cron extension's store where Picky is the scheduler itself: in the Host, on Windows. On macOS the
 * extension's own daemon does this under a LaunchAgent (`KeepAlive`, no calendar entries), and its rules are the ones kept here:
 *
 * - The store holds the time of each job's next run. Every 30 seconds each enabled job whose time has come is started.
 * - So a time that passed while the computer slept or nothing ran is caught up once, at the next look, however many times passed. One-time
 *   jobs (`at`, `delay`) are caught up as well, however late. Only the times in between are dropped. After a run the next time is counted
 *   from its end, so a job that was still running at its next time skips that one and never overlaps itself.
 * - A job claimed by a scheduler that ended in the middle keeps its time, so it runs again at the next start.
 * - A due job waits up to 15 minutes for a network, and a session's job until its Pickle can take it.
 *
 * Better than the daemon in one place: after a failed delivery a repeating job goes on at its next time, where the daemon tries again at
 * every look.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LogField } from "../../local-log.js";
import { nextCronRun, firstRun, matchesCronRule } from "./cron-schedule.js";
import { applyGuardRun, applyGuardSkip, decideGuard, guardMode, guardTimeout, promptWithGuardOutput, type GuardDecision, type GuardRun } from "./cron-guard.js";
import { appendCronLog, CronStoreFile, isOneShot, jobScope, type CronJob } from "./cron-store.js";

export const CRON_TICK_MS = 30_000;
export const CRON_JOB_TIMEOUT_MS = 10 * 60_000;
const LOCK_RETRY_MS = 60_000;
const GUARD_RETRY_MS = 60_000;
const GUARD_REUSE_MS = 120_000;
const OFFLINE_WAIT_MS = 15 * 60_000;

/** The job's Pickle or conversation cannot take the prompt yet and got nothing: the job stays due. */
export class CronDeliveryDeferredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CronDeliveryDeferredError";
  }
}

export interface CronHeadlessRun {
  args: string[];
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface CronSchedulerEffects {
  /** Runs Picky's Pi with these arguments. Resolves also for a program that could not start (exit 1, with the reason in `stderr`). */
  runHeadless(run: CronHeadlessRun): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }>;
  runGuard(run: { command: string; cwd: string; timeoutMs: number; signal: AbortSignal }): Promise<GuardRun>;
  /** Hands the prompt to the conversation the job belongs to. `queued`: it was accepted there. `settled`: the run is over. */
  deliver(job: CronJob, prompt: string, signal: AbortSignal): Promise<"queued" | "settled">;
  hasNetwork(): boolean;
  /** Makes this process the only scheduler of the folder. Undefined while another one is. */
  claimFolder(): Promise<(() => void) | undefined>;
}

export interface CronSchedulerOptions {
  agentDir: string;
  cronDir: string;
  effects: CronSchedulerEffects;
  /** While true no job starts; the due ones wait (a Host that retires for its successor). */
  paused?: () => boolean;
  /** After a change this scheduler made to the store. */
  onStoreChanged?: () => void;
  now?: () => Date;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

interface ActiveRun {
  token: string;
  sessionId?: string;
}

export class CronScheduler {
  private readonly store: CronStoreFile;
  private readonly now: () => Date;
  private readonly active = new Map<string, ActiveRun>();
  private readonly work = new Set<Promise<void>>();
  private readonly offlineSince = new Map<string, number>();
  private readonly keptGuards = new Map<string, { guard: string; mode: string; raw: GuardRun }>();
  private readonly aborted = new AbortController();
  private release: (() => void) | undefined;
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  private stopped = false;
  private lastProblem: string | undefined;

  constructor(private readonly options: CronSchedulerOptions) {
    this.store = new CronStoreFile(options.cronDir);
    this.now = options.now ?? (() => new Date());
  }

  /** Takes the folder and looks at it from then on; while another scheduler has it, asks again every minute. */
  async start(): Promise<void> {
    if (this.stopped || this.release) return;
    const release = await this.options.effects.claimFolder().catch(() => undefined);
    if (this.stopped) return release?.();
    if (!release) {
      this.arm(LOCK_RETRY_MS, () => this.start());
      return;
    }
    this.release = release;
    this.log("cron scheduler started");
    await this.dropAbandonedRuns();
    await this.look();
  }

  /** One look at the store: starts what is due. */
  async tick(): Promise<void> {
    if (!this.release || this.stopped || this.ticking || this.options.paused?.()) return;
    this.ticking = true;
    try {
      const now = this.now();
      for (const job of await this.jobsWithTimes(now)) if (this.isDue(job, now)) this.launch(job);
      this.lastProblem = undefined;
    } catch (error) {
      this.report("cron jobs could not be read", error);
    } finally {
      this.ticking = false;
    }
  }

  /** Settles once every run that has started is over. */
  async idle(): Promise<void> {
    while (this.work.size > 0) await Promise.allSettled([...this.work]);
  }

  /**
   * Ends the running jobs and gives the folder up. A job that is cut short is not a finished run: it keeps its time and runs again at the
   * next start. The claims go first, because the Host may have little time left.
   */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const claimed = new Map([...this.active].map(([id, run]) => [id, run.token]));
    const released = claimed.size === 0 ? Promise.resolve() : this.change((store) => {
      for (const job of store.jobs) if (job.runToken !== undefined && claimed.get(job.id) === job.runToken) dropClaim(job, this.now());
    }).catch(() => undefined);
    this.aborted.abort();
    await released;
    await this.idle();
    this.release?.();
    this.release = undefined;
  }

  private async look(): Promise<void> {
    await this.tick();
    if (!this.stopped) this.arm(CRON_TICK_MS, () => this.look());
  }

  private arm(ms: number, next: () => Promise<void>): void {
    this.timer = setTimeout(() => void next(), ms);
    this.timer.unref?.();
  }

  /** No run outlives its scheduler here, so a job still marked running was cut short by one that crashed. */
  private async dropAbandonedRuns(): Promise<void> {
    try {
      await this.change((store) => { for (const job of store.jobs) if (job.running || job.runToken) dropClaim(job, this.now()); });
    } catch (error) {
      this.report("cron jobs could not be read", error);
    }
  }

  private async jobsWithTimes(now: Date): Promise<CronJob[]> {
    const { jobs } = await this.store.load();
    if (!jobs.some((job) => job.enabled && !job.nextRunAt)) return jobs;
    return await this.change((store) => {
      for (const job of store.jobs) {
        if (!job.enabled || job.nextRunAt) continue;
        try {
          job.nextRunAt = isTimeNow(job, now) ? now.toISOString() : firstRun(job, now);
        } catch (error) {
          this.log("cron job has no next run", { job: job.id, error: messageOf(error) });
          Object.assign(job, { enabled: false, disabledReason: "error" });
        }
        job.updatedAt = now.toISOString();
      }
      return store.jobs;
    });
  }

  private isDue(job: CronJob, now: Date): boolean {
    if (!job.enabled || !job.nextRunAt || this.active.has(job.id)) return false;
    if (jobScope(job) === "session" && [...this.active.values()].some((run) => run.sessionId !== undefined && run.sessionId === job.sessionId)) return false;
    return Date.parse(job.nextRunAt) <= now.getTime();
  }

  private launch(job: CronJob): void {
    if (this.waitsForNetwork(job)) return;
    const run: ActiveRun = { token: randomUUID(), ...(jobScope(job) === "session" && job.sessionId ? { sessionId: job.sessionId } : {}) };
    this.active.set(job.id, run);
    const work = this.execute(job.id, run.token)
      .catch((error: unknown) => this.log("cron job was not recorded", { job: job.id, error: messageOf(error) }))
      .finally(() => { this.active.delete(job.id); this.work.delete(work); });
    this.work.add(work);
  }

  private waitsForNetwork(job: CronJob): boolean {
    if (this.options.effects.hasNetwork()) {
      this.offlineSince.delete(job.id);
      return false;
    }
    const now = this.now().getTime();
    const since = this.offlineSince.get(job.id);
    if (since === undefined) {
      this.offlineSince.set(job.id, now);
      this.log("cron job waits for the network", { job: job.id });
      return true;
    }
    if (now - since < OFFLINE_WAIT_MS) return true;
    this.offlineSince.delete(job.id);
    return false;
  }

  private async execute(id: string, token: string): Promise<void> {
    const job = await this.claim(id, token);
    if (!job) return;
    const startedAt = this.now();
    const folder = join(this.options.cronDir, "runs", id);
    const base = join(folder, startedAt.toISOString().replace(/[:.]/g, "-"));
    const logPath = `${base}.log`;
    const promptPath = join(folder, `${token}.prompt.md`);
    let guard: GuardDecision | undefined;
    try {
      let prompt = await readFile(job.promptFile, "utf8");
      if (job.guard) {
        guard = await this.checkGuard(job, job.guard);
        if (this.stopped) return;
        if (!guard.run) return await this.skip(id, token, guard);
        if (guard.output) prompt = promptWithGuardOutput(prompt, guard.output, guard.raw.stdoutCapped);
      }
      await mkdir(folder, { recursive: true });
      await writeFile(promptPath, prompt, { mode: 0o600 });
      this.log("cron job starts", { job: id });
      const result = jobScope(job) === "session"
        ? await this.deliver(job, prompt.replace(/\n$/, ""), logPath)
        : await this.runHeadless(job, promptPath, `${base}.session.jsonl`, logPath);
      if (this.stopped) return;
      await this.finish(id, token, (current) => {
        applyGuardRun(current, guard, result.succeeded);
        Object.assign(current, result.fields, { lastRunLog: logPath, lastRunPromptFile: promptPath });
      });
      this.log("cron job done", { job: id, ...(result.fields.lastExitCode === undefined ? {} : { exitCode: result.fields.lastExitCode }) });
    } catch (error) {
      if (this.stopped) return;
      if (error instanceof CronDeliveryDeferredError) {
        if (guard && job.guard) this.keptGuards.set(id, { guard: job.guard, mode: guardMode(job), raw: guard.raw });
        await rm(promptPath, { force: true });
        await this.update(id, token, (current) => dropClaim(current, this.now()));
        this.log("cron job waits for its conversation", { job: id, reason: error.message });
        return;
      }
      await this.fail(id, token, job, guard, logPath, messageOf(error));
    }
  }

  private async claim(id: string, token: string): Promise<CronJob | undefined> {
    return await this.change((store) => {
      const now = this.now();
      const job = store.jobs.find((candidate) => candidate.id === id);
      // Edited, removed, or disabled since the look.
      if (this.stopped || !job?.enabled || !job.nextRunAt || !(Date.parse(job.nextRunAt) <= now.getTime())) return undefined;
      Object.assign(job, { running: true, runToken: token, updatedAt: now.toISOString() });
      return { ...job };
    });
  }

  private async checkGuard(job: CronJob, command: string): Promise<GuardDecision> {
    const kept = this.keptGuards.get(job.id);
    this.keptGuards.delete(job.id);
    if (kept && kept.guard === command && kept.mode === guardMode(job) && kept.raw.finishedAt.getTime() + GUARD_REUSE_MS > this.now().getTime()) return decideGuard(job, kept.raw);
    return decideGuard(job, await this.options.effects.runGuard({ command, cwd: job.cwd || this.options.agentDir, timeoutMs: guardTimeout(job), signal: this.aborted.signal }));
  }

  /** Not a run: no log, and what the last run left stays. A one-time job is not used up. */
  private async skip(id: string, token: string, guard: Extract<GuardDecision, { run: false }>): Promise<void> {
    await this.update(id, token, (job) => {
      const now = this.now();
      applyGuardSkip(job, guard.state);
      dropClaim(job, now);
      job.nextRunAt = job.kind === "cron" && job.schedule ? nextCronRun(job.schedule, now).toISOString() : new Date(now.getTime() + GUARD_RETRY_MS).toISOString();
    });
    this.log("cron job skipped by its guard", { job: id, reason: guard.reason, ...(guard.state.lastGuardError ? { error: guard.state.lastGuardError } : {}) });
  }

  private async runHeadless(job: CronJob, promptPath: string, transcript: string, logPath: string): Promise<{ succeeded: boolean; fields: Partial<CronJob> }> {
    const run = await this.options.effects.runHeadless({
      args: ["-p", "--session", transcript, ...(job.model ? ["--model", job.model] : []), `@${promptPath}`],
      cwd: job.cwd || this.options.agentDir,
      timeoutMs: CRON_JOB_TIMEOUT_MS,
      signal: this.aborted.signal,
    });
    const exitCode = run.timedOut ? 124 : run.exitCode;
    if (!this.stopped) {
      await writeFile(logPath, [
        `# cron run: ${job.id}`, `startedAt: ${this.now().toISOString()}`, `model: ${job.model || "(pi default)"}`, `exitCode: ${exitCode}`, `timedOut: ${run.timedOut}`,
        "", "## stdout", run.stdout.trimEnd(), "", "## stderr", run.stderr.trimEnd(), "",
      ].join("\n"));
    }
    return { succeeded: exitCode === 0, fields: { lastExitCode: exitCode } };
  }

  private async deliver(job: CronJob, prompt: string, logPath: string): Promise<{ succeeded: boolean; fields: Partial<CronJob> }> {
    const outcome = await this.options.effects.deliver(job, prompt, this.aborted.signal);
    await writeFile(logPath, [
      `# cron session delivery: ${job.id}`, `deliveredAt: ${this.now().toISOString()}`, `outcome: ${outcome}`, "",
      "The original session owns task execution. queued means live delivery was accepted. settled means the cron RPC delivery completed, not that the task succeeded. aborted means the delivered run was cancelled before it finished.",
      "",
    ].join("\n"));
    return { succeeded: true, fields: { lastExitCode: undefined, lastDeliveryOutcome: outcome, lastDeliveryError: undefined } as Partial<CronJob> };
  }

  private async fail(id: string, token: string, job: CronJob, guard: GuardDecision | undefined, logPath: string, problem: string): Promise<void> {
    await mkdir(join(this.options.cronDir, "runs", id), { recursive: true });
    await writeFile(logPath, [`# cron run failure: ${id}`, `failedAt: ${this.now().toISOString()}`, "", "## error", problem, ""].join("\n"));
    await this.finish(id, token, (current) => {
      applyGuardRun(current, guard, false);
      Object.assign(current, { lastExitCode: 1, lastRunLog: logPath }, isOneShot(current) ? {} : { disabledReason: "error" },
        jobScope(job) === "session" ? { lastDeliveryOutcome: "failed", lastDeliveryError: problem } : {});
    });
    this.log("cron job failed", { job: id, error: problem });
  }

  /** Ends a run: a repeating job gets its next time, a one-time job moves to the history. */
  private async finish(id: string, token: string, apply: (job: CronJob) => void): Promise<void> {
    await this.change((store) => {
      const index = store.jobs.findIndex((job) => job.id === id && job.runToken === token);
      const job = store.jobs[index];
      if (!job) return;
      const now = this.now();
      if (job.disabledReason === "error") delete job.disabledReason;
      apply(job);
      dropClaim(job, now);
      job.lastRunAt = now.toISOString();
      if (isOneShot(job)) {
        Object.assign(job, { enabled: false, disabledReason: "completed_once", completedAt: now.toISOString() });
        delete job.nextRunAt;
        store.jobs.splice(index, 1);
        store.history.push(job);
      } else if (job.enabled && job.schedule) {
        job.nextRunAt = nextCronRun(job.schedule, now).toISOString();
      }
    });
  }

  private async update(id: string, token: string, apply: (job: CronJob) => void): Promise<void> {
    await this.change((store) => {
      const job = store.jobs.find((candidate) => candidate.id === id && candidate.runToken === token);
      if (job) apply(job);
    });
  }

  private async change<T>(update: Parameters<typeof this.store.transaction<T>>[0]): Promise<T> {
    const result = await this.store.transaction(update);
    this.options.onStoreChanged?.();
    return result;
  }

  /** Said once until it changes: the look comes every 30 seconds. */
  private report(event: string, error: unknown): void {
    const problem = messageOf(error);
    if (problem === this.lastProblem) return;
    this.lastProblem = problem;
    this.log(event, { error: problem });
  }

  private log(event: string, fields?: Record<string, LogField>): void {
    this.options.log?.(event, fields);
    void appendCronLog(this.options.cronDir, this.now(), event, fields);
  }
}

function dropClaim(job: CronJob, now: Date): void {
  job.running = false;
  delete job.runToken;
  delete job.runPromptFile;
  job.updatedAt = now.toISOString();
}

/** A rule that names this very minute runs now, unless it ran in this minute already. */
function isTimeNow(job: CronJob, now: Date): boolean {
  if (job.kind !== "cron" || !job.schedule || !matchesCronRule(job.schedule, now)) return false;
  const minute = Math.floor(now.getTime() / 60_000);
  return job.lastRunAt === undefined || Math.floor(Date.parse(job.lastRunAt) / 60_000) !== minute;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
