import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Removes one job from the Cron extension's store (`@ryan_nookpi/pi-extension-cron`).
 *
 * The Hub calendar needs this for jobs the Cron tool itself cannot reach: a `scope: "session"` job is
 * visible only from the Pi session that created it, and once that session's worktree is deleted no one
 * can open it again. The change goes through the extension's own `store-lock.mjs`, the lock and atomic
 * write its daemon and tool use, so a concurrent daemon tick never sees a half-written store.
 *
 * The store format mirrors the extension's `store.ts` (version 2: `jobs` and `history`). Anything else
 * is left untouched: a file this code cannot read is never rewritten.
 */
export interface CronStoreLock {
  withStoreLock<T>(cronDir: string, action: () => T): T;
  writeAtomicFile(path: string, content: string): void;
}

export type CronJobRemovalOutcome =
  | { ok: true }
  | { ok: false; code: "notFound" | "running" | "unreadable"; message: string };

const STORE_VERSION = 2;

/** Loads the lock helpers the installed extension ships next to its entry file. */
export async function loadCronStoreLock(extensionDir: string): Promise<CronStoreLock> {
  const module = await import(pathToFileURL(join(extensionDir, "store-lock.mjs")).href) as Partial<CronStoreLock>;
  if (typeof module.withStoreLock !== "function" || typeof module.writeAtomicFile !== "function") {
    throw new Error("The installed Cron package does not provide its store lock");
  }
  return { withStoreLock: module.withStoreLock, writeAtomicFile: module.writeAtomicFile };
}

export function removeCronJob(input: { cronDir: string; jobId: string }, lock: CronStoreLock): CronJobRemovalOutcome {
  const jobsPath = join(input.cronDir, "jobs.json");
  return lock.withStoreLock(input.cronDir, () => {
    let store: { version?: unknown; jobs?: unknown; history?: unknown };
    try {
      store = JSON.parse(readFileSync(jobsPath, "utf8")) as typeof store;
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException)?.code === "ENOENT";
      return missing
        ? { ok: false, code: "notFound", message: `No Cron job "${input.jobId}"` }
        : { ok: false, code: "unreadable", message: "The Cron job list could not be read, so it was left unchanged" };
    }
    if (store.version !== STORE_VERSION || !Array.isArray(store.jobs) || !Array.isArray(store.history)) {
      return { ok: false, code: "unreadable", message: "The Cron job list has a format Picky does not change" };
    }
    const jobs = store.jobs as Array<{ id?: unknown; running?: unknown }>;
    const index = jobs.findIndex((job) => job?.id === input.jobId);
    if (index === -1) return { ok: false, code: "notFound", message: `No Cron job "${input.jobId}"` };
    if (jobs[index]?.running === true) {
      return { ok: false, code: "running", message: `Cron job "${input.jobId}" is running; try again after it finishes` };
    }
    const next = { ...store, jobs: jobs.filter((_, position) => position !== index) };
    lock.writeAtomicFile(jobsPath, `${JSON.stringify(next, null, 2)}\n`);
    return { ok: true };
  });
}
