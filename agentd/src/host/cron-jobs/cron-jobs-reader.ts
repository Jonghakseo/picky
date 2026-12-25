/**
 * What a client shows of the scheduled jobs, read from Cron's own files: the rules of the Mac app's `PickyCronJobReader`,
 * `PickyCronJobContentReader`, and `PickyCronJobRecovery`. `contracts/cron-jobs/` holds what the Swift code answers for the same files
 * (`scripts/cron-jobs-fixture/run.sh`). Prompt files and run logs are data of other programs: only files that really lie in the Cron
 * folder are opened, no link is followed, and sizes are bounded.
 */
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { isAbsoluteFilePath } from "../../platform/absolute-path.js";
import { folderKey, isInside } from "../../platform/paths.js";
import type { CronExecution, CronJobBlocker, CronJobsState, CronJobStatus } from "./cron-jobs-protocol.js";

const text = z.string().nullish();
const StoredJobSchema = z.object({
  id: z.string(), name: z.string(), enabled: z.boolean(), schedule: text, timezone: text, once: z.boolean().nullish(), runAt: text, lastRunAt: text, nextRunAt: text,
  running: z.boolean().nullish(), lastExitCode: z.number().int().nullish(), disabledReason: text, completedAt: text, promptFile: text, lastRunLog: text, lastRunPromptFile: text,
  scope: text, sessionId: text, sessionFile: text, cwd: text, guard: text, lastGuardAt: text, lastGuardError: text, guardErrorStreak: z.number().int().nullish(), guardErrorSince: text, createdAt: text,
});
const StoreSchema = z.object({ version: z.number().int(), jobs: z.array(StoredJobSchema), history: z.array(StoredJobSchema).nullish() });
type StoredJob = z.infer<typeof StoredJobSchema>;

/** One job as read: times in ms since the epoch. */
export interface CronJobRecord {
  id: string;
  name: string;
  displayName: string;
  status: CronJobStatus;
  enabled: boolean;
  schedule?: string;
  runAt?: string;
  nextRunAt?: number;
  lastRunAt?: number;
  completedAt?: number;
  lastExitCode?: number;
  timezone?: string;
  once?: boolean;
  promptFile?: string;
  lastRunLog?: string;
  lastRunPromptFile?: string;
  session?: { id?: string; file?: string };
  blocker?: CronJobBlocker;
  hasGuard: boolean;
  createdAt?: number;
}

export type CronJobsReading = { state: "jobs"; jobs: CronJobRecord[] } | { state: Exclude<CronJobsState, "jobs" | "unsupportedVersion"> } | { state: "unsupportedVersion"; version: number };
export type CronInstructions = { state: "loaded"; text: string } | { state: "missing" | "unreadable" | "unsafePath" | "tooLarge" };

const MAX_PROMPT_BYTES = 256 * 1024;
const HEADER_BYTES = 1024;
const MAX_LOG_READS = 10_000;
const MAX_FOLDER_ENTRIES = 100_000;
/** As in the Cron extension's own warning. */
const GUARD_FAILURES_THAT_BLOCK = 3;

export class CronJobsReader {
  constructor(readonly cronDir: string) {}

  /** The list with the names a person reads; opens the first 1 KB of the prompt of a job that is named like an identifier. */
  async read(): Promise<CronJobsReading> {
    let data: string;
    try {
      data = await readFile(path.join(this.cronDir, "jobs.json"), "utf8");
    } catch (error) {
      return { state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable" };
    }
    const store = parseStore(data);
    if (!store) return { state: "malformed" };
    if (store.version !== 1 && store.version !== 2) return { state: "unsupportedVersion", version: store.version };
    if (store.version === 2 && !store.history) return { state: "malformed" };
    const active = new Set(store.jobs.map((job) => job.id));
    const jobs = await Promise.all([...store.jobs, ...(store.version === 2 ? store.history ?? [] : [])].map((job) => this.record(job, active.has(job.id))));
    return jobs.length === 0 ? { state: "empty" } : { state: "jobs", jobs: jobs.sort(byUrgency) };
  }

  /** The real runs of each job in a stretch of time, from the names and first lines of the run logs. */
  async readRuns(jobs: readonly CronJobRecord[], start: number, end: number, maxLogReads = MAX_LOG_READS): Promise<Map<string, { executions: CronExecution[]; truncated: boolean }>> {
    const budget = { reads: maxLogReads, entries: MAX_FOLDER_ENTRIES };
    const runs = new Map<string, { executions: CronExecution[]; truncated: boolean }>();
    for (const job of jobs) runs.set(job.id, await this.runsOf(job, start, end, budget));
    return runs;
  }

  /** A job's instructions; with `runAt` those of that run, or today's with `isHistorical: false` when they were not kept. */
  async readInstructions(job: CronJobRecord, runAt?: number): Promise<{ instructions: CronInstructions; isHistorical: boolean }> {
    if (runAt !== undefined && linkedRun(job) === runAt && job.lastRunPromptFile !== undefined) {
      const instructions = await this.readFile(job.lastRunPromptFile, MAX_PROMPT_BYTES);
      if (instructions.state !== "missing") return { instructions, isHistorical: true };
    }
    return { instructions: job.promptFile === undefined ? { state: "missing" } : await this.readFile(job.promptFile, MAX_PROMPT_BYTES), isHistorical: false };
  }

  private async record(job: StoredJob, isActive: boolean): Promise<CronJobRecord> {
    const times = { nextRunAt: parseTime(job.nextRunAt), lastRunAt: parseTime(job.lastRunAt), completedAt: parseTime(job.completedAt), createdAt: parseTime(job.createdAt) };
    const blocker = isActive ? await blockerOf(job) : undefined;
    const heading = isIdentifier(job.name) && job.promptFile ? await this.promptHeading(job.promptFile) : undefined;
    const record: Partial<CronJobRecord> = {
      schedule: job.schedule ?? undefined, runAt: job.runAt ?? undefined, ...times, lastExitCode: job.lastExitCode ?? undefined, timezone: job.timezone ?? undefined, once: job.once ?? undefined,
      promptFile: job.promptFile ?? undefined, lastRunLog: job.lastRunLog && (await this.isRunLogOf(job.id, job.lastRunLog)) ? job.lastRunLog : undefined, lastRunPromptFile: job.lastRunPromptFile ?? undefined,
      session: job.scope === "session" && (typeof job.sessionId === "string" || typeof job.sessionFile === "string") ? defined({ id: job.sessionId ?? undefined, file: job.sessionFile ?? undefined }) : undefined,
      blocker,
    };
    return {
      id: job.id, name: job.name, displayName: displayName(job.name, heading), enabled: job.enabled, hasGuard: Boolean(job.guard),
      status: statusOf(job, times.completedAt !== undefined), ...defined(record),
    };
  }

  private async promptHeading(file: string): Promise<string | undefined> {
    const start = await this.readFile(file, HEADER_BYTES, true);
    return start.state === "loaded" ? headingOf(start.text) : undefined;
  }

  /** As in the Mac app, a log counts only while the job's run folder is there. */
  private async isRunLogOf(id: string, file: string): Promise<boolean> {
    const folder = path.join(this.cronDir, "runs", id);
    if (!isAbsoluteFilePath(file) || hasDotDot(file) || file.includes("\0") || folderKey(path.dirname(file)) !== folderKey(folder)) return false;
    return await stat(folder).then((info) => info.isDirectory(), () => false);
  }

  private async runsOf(job: CronJobRecord, start: number, end: number, budget: { reads: number; entries: number }): Promise<{ executions: CronExecution[]; truncated: boolean }> {
    if (job.id === "" || job.id === "." || job.id === ".." || /[\\/\0]/.test(job.id)) return { executions: [], truncated: false };
    const inRange = (at: number): boolean => at >= start && at < end;
    const executions: CronExecution[] = [];
    let truncated = false;
    const folder = path.join(this.cronDir, "runs", job.id);
    if (await isPlainFolderIn(this.cronDir, folder)) {
      for await (const entry of await opendir(folder)) {
        if (entry.name.startsWith(".")) continue;
        if (budget.entries <= 0) { truncated = true; break; }
        budget.entries -= 1;
        const at = runTime(entry.name);
        if (at === undefined || !inRange(at)) continue;
        if (budget.reads <= 0) { truncated = true; break; }
        budget.reads -= 1;
        const start = await this.readFile(path.join(folder, entry.name), HEADER_BYTES, true);
        const run = start.state === "loaded" ? runResult(job.id, start.text) : undefined;
        if (run) executions.push({ at: new Date(at).toISOString(), exitCode: run.exitCode });
      }
    }
    // The store has the time a run ended. Its log's name has the time it started, which is what counts, also when that lies outside.
    const latest = linkedRun(job);
    if (latest !== undefined && inRange(latest) && !executions.some((run) => Date.parse(run.at) === latest)) executions.push({ at: new Date(latest).toISOString(), exitCode: job.lastExitCode ?? null });
    return { executions: executions.sort((a, b) => a.at.localeCompare(b.at)), truncated };
  }

  /** Reads a file below the Cron folder. With `prefix` only its start, whatever its size. */
  private async readFile(file: string, limit: number, prefix = false): Promise<CronInstructions> {
    if (file.includes("\0") || !isAbsoluteFilePath(file) || hasDotDot(file)) return { state: "unsafePath" };
    let root: string;
    try {
      root = await realpath(this.cronDir);
    } catch (error) {
      return { state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable" };
    }
    const base = [this.cronDir, root].find((folder) => isInside(folder, file) && folderKey(folder) !== folderKey(file));
    if (base === undefined) return { state: "unsafePath" };
    const target = path.join(root, path.relative(base, file));
    const refusal = await walkRefusal(root, target);
    if (refusal) return { state: refusal };
    try {
      // NOFOLLOW where the system has it: the walk above already found no link.
      const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const info = await handle.stat();
        if (!info.isFile()) return { state: "unsafePath" };
        if (!prefix && info.size > limit) return { state: "tooLarge" };
        const buffer = Buffer.alloc(limit + (prefix ? 0 : 1));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (!prefix && bytesRead > limit) return { state: "tooLarge" };
        // The Mac app says of an empty file that it could not be read.
        if (bytesRead === 0) return { state: "unreadable" };
        // The start of a file can end inside a character.
        return { state: "loaded", text: new TextDecoder("utf-8", { fatal: !prefix }).decode(buffer.subarray(0, bytesRead)) };
      } finally {
        await handle.close();
      }
    } catch {
      return { state: "unreadable" };
    }
  }
}

export type CreateFolderFailure = "notMissing" | "isFile" | "failed";

/** Makes the working folder a blocked job lost, empty. Nothing for a job that is blocked by something else. */
export async function createMissingFolder(job: Pick<CronJobRecord, "blocker">): Promise<{ failure: CreateFolderFailure; message: string } | undefined> {
  const cwd = job.blocker?.reason === "missingFolder" ? job.blocker.cwd : undefined;
  if (cwd === undefined || !isAbsoluteFilePath(cwd)) return { failure: "notMissing", message: "This job's folder is not missing." };
  const existing = await stat(cwd).catch(() => undefined);
  if (existing) return existing.isDirectory() ? undefined : { failure: "isFile", message: "There is a file at this path." };
  try {
    await mkdir(cwd, { recursive: true });
    return undefined;
  } catch (error) {
    return { failure: "failed", message: error instanceof Error ? error.message : String(error) };
  }
}

function parseStore(data: string): z.infer<typeof StoreSchema> | undefined {
  try {
    const parsed = StoreSchema.safeParse(JSON.parse(data.replace(/^\uFEFF/, "")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function statusOf(job: StoredJob, isCompleted: boolean): CronJobStatus {
  if (job.running === true) return "running";
  if (job.disabledReason === "error" || (job.lastExitCode ?? 0) !== 0) return "failed";
  if (job.disabledReason === "completed_once" || isCompleted) return "completed";
  return job.enabled ? "active" : "disabled";
}

async function blockerOf(job: StoredJob): Promise<CronJobBlocker | undefined> {
  if (!job.enabled || job.running === true) return undefined;
  const streak = job.guard ? Math.max(0, job.guardErrorStreak ?? 0) : 0;
  const cwd = job.cwd ?? undefined;
  const isMissing = cwd !== undefined && isAbsoluteFilePath(cwd) && !(await stat(cwd).then((info) => info.isDirectory(), () => false));
  if (!isMissing && streak < GUARD_FAILURES_THAT_BLOCK) return undefined;
  return {
    reason: isMissing ? "missingFolder" : "failingGuard", streak,
    ...defined({
      cwd, guard: job.guard || undefined, lastError: streak > 0 ? job.lastGuardError ?? undefined : undefined,
      since: streak > 0 ? isoTime(job.guardErrorSince) : undefined, lastCheck: isoTime(job.lastGuardAt),
    }),
  };
}

/** Running first, then the enabled ones by their next run, then the rest by their last; names decide a tie. */
function byUrgency(a: CronJobRecord, b: CronJobRecord): number {
  const last = (job: CronJobRecord): number | undefined => job.lastRunAt ?? job.completedAt;
  return Number(b.status === "running") - Number(a.status === "running")
    || Number(b.enabled) - Number(a.enabled)
    || presentFirst(a.nextRunAt, b.nextRunAt, (x, y) => x - y)
    || presentFirst(last(a), last(b), (x, y) => y - x)
    || a.name.localeCompare(b.name, undefined, { sensitivity: "accent" })
    || a.id.localeCompare(b.id, undefined, { sensitivity: "accent" });
}

function presentFirst(a: number | undefined, b: number | undefined, compare: (a: number, b: number) => number): number {
  if (a === undefined || b === undefined) return Number(a === undefined) - Number(b === undefined);
  return compare(a, b);
}

/** When the run the store remembers started: the time in its log's name, or without a usable log the time the store has. */
function linkedRun(job: CronJobRecord): number | undefined {
  const started = job.lastRunLog === undefined ? undefined : runTime(path.basename(job.lastRunLog));
  return started ?? job.lastRunAt ?? job.completedAt;
}

/** `2026-09-18T09-00-00-000Z.log`, the name of a run's log. */
export function runTime(name: string): number | undefined {
  const parts = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3}Z)\.log$/.exec(name);
  return parts ? parseTime(`${parts[1]}:${parts[2]}:${parts[3]}.${parts[4]}`) : undefined;
}

/** How a run ended, from the first lines of its log. A delivery to a conversation has no exit code; a log of something else is no run. */
function runResult(id: string, log: string): { exitCode: number | null } | undefined {
  const header = log.split("\n\n", 1)[0]!.split("\n");
  if (header[0] === `# cron run failure: ${id}`) return { exitCode: 1 };
  if (header[0] === `# cron session delivery: ${id}`) return { exitCode: null };
  if (header[0] !== `# cron run: ${id}`) return undefined;
  const codes = header.filter((line) => line.startsWith("exitCode: ")).map((line) => line.slice(10));
  return { exitCode: codes.length === 1 && /^[+-]?\d+$/.test(codes[0]!) ? Number(codes[0]) : null };
}

/** One word joined by `-` or `_`: a name written for the scheduler, not for a person. */
export const isIdentifier = (name: string): boolean => /[-_]/.test(name) && !/\s/.test(name);

/** The first `# ` heading a prompt opens with, without its final period. */
export function headingOf(prompt: string): string | undefined {
  const line = prompt.split(/[\n\r\u000B\u000C\u0085\u2028\u2029]/).map((part) => part.replace(/^[ \t\u00A0]+|[ \t\u00A0]+$/g, "")).find((part) => part !== "");
  if (!line?.startsWith("# ")) return undefined;
  const title = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(line.slice(2).trim().replace(/\.+$/, ""))].slice(0, 120).map(({ segment }) => segment).join("");
  return title || undefined;
}

function displayName(name: string, heading: string | undefined): string {
  return isIdentifier(name) ? heading ?? name.replace(/[-_]/g, " ") : name;
}

function parseTime(value: string | null | undefined): number | undefined {
  if (typeof value !== "string" || !/^\s*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.test(value)) return undefined;
  const time = Date.parse(value.trim());
  return Number.isNaN(time) ? undefined : time;
}

function isoTime(value: string | null | undefined): string | undefined {
  const time = parseTime(value);
  return time === undefined ? undefined : new Date(time).toISOString();
}

const hasDotDot = (file: string): boolean => file.split(/[\\/]/).includes("..");

/** Why a path below `root` may not be opened: a link on the way, a file where a folder should be, or nothing there. */
async function walkRefusal(root: string, target: string): Promise<"missing" | "unsafePath" | "unreadable" | undefined> {
  const parts = path.relative(root, target).split(path.sep);
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || (index < parts.length - 1 ? !info.isDirectory() : !info.isFile())) return "unsafePath";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable";
    }
  }
  return undefined;
}

async function isPlainFolderIn(root: string, folder: string): Promise<boolean> {
  try {
    const [realRoot, realFolder] = await Promise.all([realpath(root), realpath(folder)]);
    return folderKey(realFolder) === folderKey(path.join(realRoot, path.relative(root, folder))) && (await stat(folder)).isDirectory();
  } catch {
    return false;
  }
}

/** Without the fields that are undefined, so that they are absent on the wire. */
function defined<T extends object>(fields: T): { [Key in keyof T]: Exclude<T[Key], undefined> } {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as { [Key in keyof T]: Exclude<T[Key], undefined> };
}
