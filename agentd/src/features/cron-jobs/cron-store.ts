/**
 * The job store of the Cron extension (`cron/jobs.json` in the Pi folder, version 2), for the systems where Picky is the scheduler itself.
 * Same file, same fields, and the same lock file as the extension's `store.ts` and `store-lock.mjs`, so a folder can move between a Mac
 * and a PC and everything that reads it (the calendar, `picky`, the statistics) knows one format. Fields this code does not know stay.
 *
 * Different on purpose: a file that cannot be read is an error and is never written over (the extension starts an empty list), nothing is
 * written when nothing changed, and waiting for the lock does not block the process.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { retryLockRace, writeFileAtomic } from "../../platform/atomic-file.js";
import { isPidAlive } from "../../platform/process-control.js";
import { safeFileName } from "../../platform/paths.js";
import type { CronJobRemovalOutcome } from "./cron-job-store.js";

export interface CronJob {
  id: string;
  name: string;
  enabled: boolean;
  kind: "cron" | "at" | "delay";
  once?: boolean;
  schedule?: string;
  runAt?: string;
  timezone?: string;
  cwd?: string;
  promptFile: string;
  /** Absent in jobs from before scopes: `user`. */
  scope?: "user" | "project" | "session";
  projectId?: string;
  sessionId?: string;
  sessionFile?: string;
  createdAt?: string;
  updatedAt?: string;
  lastRunAt?: string;
  nextRunAt?: string;
  running?: boolean;
  runToken?: string;
  runPromptFile?: string;
  lastRunPromptFile?: string;
  lastExitCode?: number;
  disabledReason?: "completed_once" | "user_disabled" | "error";
  completedAt?: string;
  lastRunLog?: string;
  lastDeliveryOutcome?: "queued" | "settled" | "aborted" | "failed";
  lastDeliveryError?: string;
  model?: string;
  guard?: string;
  guardMode?: "exit" | "changed";
  guardTimeoutMs?: number;
  lastGuardAt?: string;
  lastGuardExit?: number | "timeout";
  lastGuardHash?: string;
  lastGuardError?: string;
  guardErrorStreak?: number;
  guardErrorSince?: string;
}

export interface CronStore {
  version: 2;
  jobs: CronJob[];
  history: CronJob[];
}

export class CronStoreUnreadableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CronStoreUnreadableError";
  }
}

export const cronDirectory = (agentDir: string): string => join(agentDir, "cron");
export const jobScope = (job: Pick<CronJob, "scope">): "user" | "project" | "session" => job.scope ?? "user";
export const isOneShot = (job: Pick<CronJob, "kind" | "once">): boolean => job.kind !== "cron" || job.once === true;

const LOCK_WAIT_MS = 15_000;
const LOCK_POLL_MS = 15;
/** A change takes milliseconds, so a lock this old was left by a process that ended, whatever runs under its pid now. */
const LOCK_STALE_MS = 30_000;

export class CronStoreFile {
  readonly jobsPath: string;

  constructor(readonly cronDir: string) {
    this.jobsPath = join(cronDir, "jobs.json");
  }

  async load(): Promise<CronStore> {
    return parseCronStore(await this.readText());
  }

  /** Changes the store under the lock. `update` works on the list in place; what it returns is returned. */
  async transaction<T>(update: (store: CronStore) => T): Promise<T> {
    await mkdir(this.cronDir, { recursive: true });
    return await this.withLock(async () => {
      const store = parseCronStore(await this.readText());
      const before = JSON.stringify(store);
      const result = update(store);
      if (JSON.stringify(store) !== before) await this.write(store);
      return result;
    });
  }

  private async readText(): Promise<string | undefined> {
    try {
      return await readFile(this.jobsPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw new CronStoreUnreadableError(`The Cron job list could not be read (${(error as NodeJS.ErrnoException).code ?? "unknown error"})`);
    }
  }

  private async write(store: CronStore): Promise<void> {
    const finishedAt = (job: CronJob): string => job.completedAt ?? job.lastRunAt ?? job.updatedAt ?? "";
    const sorted: CronStore = {
      ...store,
      jobs: [...store.jobs].sort((a, b) => a.id.localeCompare(b.id)),
      history: [...store.history].sort((a, b) => finishedAt(b).localeCompare(finishedAt(a)) || a.id.localeCompare(b.id)),
    };
    await writeFileAtomic(this.jobsPath, `${JSON.stringify(sorted, null, 2)}\n`, { temporaryPath: `${this.jobsPath}.${process.pid}.${randomUUID()}.tmp`, mode: 0o600 });
  }

  private async withLock<T>(action: () => Promise<T>): Promise<T> {
    const lockPath = join(this.cronDir, "jobs.lock");
    const token = randomUUID();
    const deadline = Date.now() + LOCK_WAIT_MS;
    while (!(await takeLock(lockPath, token))) {
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for cron store lock: ${lockPath}`);
      await delay(LOCK_POLL_MS);
    }
    try {
      return await action();
    } finally {
      if ((await readLockOwner(lockPath))?.token === token) await rm(lockPath, { force: true }).catch(() => undefined);
    }
  }
}

async function takeLock(lockPath: string, token: string): Promise<boolean> {
  try {
    const file = await retryLockRace(() => open(lockPath, "wx", 0o600));
    try {
      await file.writeFile(`${JSON.stringify({ pid: process.pid, token })}\n`);
    } finally {
      await file.close();
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  await removeAbandonedLock(lockPath);
  return false;
}

async function readLockOwner(lockPath: string): Promise<{ pid: number; token: string } | undefined> {
  try {
    const owner = JSON.parse(await readFile(lockPath, "utf8")) as { pid?: unknown; token?: unknown };
    return typeof owner.pid === "number" && typeof owner.token === "string" ? { pid: owner.pid, token: owner.token } : undefined;
  } catch {
    return undefined;
  }
}

async function removeAbandonedLock(lockPath: string): Promise<void> {
  const owner = await readLockOwner(lockPath);
  const age = await stat(lockPath).then((info) => Date.now() - info.mtimeMs, () => 0);
  // Without an owner the lock is being written this moment, unless it is old.
  if (age < LOCK_STALE_MS && (!owner || isPidAlive(owner.pid))) return;
  // Renamed first, so that of two processes that find it abandoned only one removes it.
  const abandoned = `${lockPath}.stale-${randomUUID()}`;
  try {
    await rename(lockPath, abandoned);
    // The other process was faster and somebody has the lock again: it goes back to its owner.
    if ((await readLockOwner(abandoned))?.token !== owner?.token) await rename(abandoned, lockPath);
    else await rm(abandoned, { recursive: true, force: true });
  } catch {
    // The other one was first.
  }
}

/** The list in the text of a `jobs.json`; no file is an empty list. Version 1 kept finished one-time jobs among the others. */
export function parseCronStore(text: string | undefined): CronStore {
  if (text === undefined) return { version: 2, jobs: [], history: [] };
  let parsed: { version?: unknown; jobs?: unknown; history?: unknown };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    throw new CronStoreUnreadableError("The Cron job list is damaged");
  }
  const jobs = Array.isArray(parsed?.jobs) ? (parsed.jobs as CronJob[]) : undefined;
  if (jobs && parsed.version === 1) {
    const isFinished = (job: CronJob): boolean => job.disabledReason === "completed_once";
    return { version: 2, jobs: jobs.filter((job) => !isFinished(job)), history: jobs.filter(isFinished) };
  }
  if (!jobs || parsed.version !== 2 || !Array.isArray(parsed.history)) throw new CronStoreUnreadableError("The Cron job list has a format Picky does not know");
  return { ...parsed, version: 2, jobs, history: parsed.history as CronJob[] };
}

/** `removeCronJob` for a store without the extension: the same answers as `cron-job-store.ts`. */
export async function removeStoredCronJob(cronDir: string, jobId: string): Promise<CronJobRemovalOutcome> {
  try {
    return await new CronStoreFile(cronDir).transaction((store): CronJobRemovalOutcome => {
      const index = store.jobs.findIndex((job) => job.id === jobId);
      if (index === -1) return { ok: false, code: "notFound", message: `No Cron job "${jobId}"` };
      if (store.jobs[index]!.running === true) return { ok: false, code: "running", message: `Cron job "${jobId}" is running; try again after it finishes` };
      store.jobs.splice(index, 1);
      return { ok: true };
    });
  } catch (error) {
    if (error instanceof CronStoreUnreadableError) return { ok: false, code: "unreadable", message: `${error.message}, so it was left unchanged` };
    throw error;
  }
}

/** Writes a job's instructions; one line break ends the file, as the extension writes it. */
export async function writeCronPrompt(cronDir: string, id: string, markdown: string): Promise<string> {
  assertCronJobId(id);
  const directory = join(cronDir, "prompts");
  await mkdir(directory, { recursive: true });
  const file = join(directory, `${id}.md`);
  await writeFileAtomic(file, `${markdown.trimEnd()}\n`, { temporaryPath: `${file}.${process.pid}.${randomUUID()}.tmp`, mode: 0o600 });
  return file;
}

export function assertCronJobId(id: string): void {
  // The id names files and a folder. `.` and `..` pass the extension's rule, and so do names Windows cannot store (`nul`).
  if (!/^[a-zA-Z0-9._-]+$/.test(id) || /^\.+$/.test(id) || safeFileName(id, "win32") !== id) throw new Error(`Invalid cron job id "${id}". Allowed characters: a-z A-Z 0-9 . _ -`);
}

/** One line in `daemon.log`, where the extension's daemon writes. A log that cannot be written does not stop a job. */
export async function appendCronLog(cronDir: string, at: Date, message: string, details?: Record<string, unknown>): Promise<void> {
  try {
    await mkdir(cronDir, { recursive: true });
    await writeFile(join(cronDir, "daemon.log"), `[${at.toISOString()}] ${message}${details === undefined ? "" : ` ${JSON.stringify(details)}`}\n`, { flag: "a" });
  } catch {
    // Nothing reads it to decide anything.
  }
}
