/**
 * Replacing a file so that a reader sees the old one or the new one: write a temporary file beside it, then rename it over the target.
 *
 * On Windows the rename fails while any other process has the target open (a reader, Defender, the search indexer, a sync tool), usually
 * for some milliseconds. There it is tried again for about a second, and then the last error is thrown; an error that will not pass, such
 * as a read-only target, costs that second too. On POSIX it is one `rename`.
 *
 * The caller names the temporary file (in the target's folder, unique per writer) and creates the folder, so each store keeps its own
 * names and modes. Writes to one target are not put in order here. The sync variants block the event loop while they wait.
 */
import { chmodSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { chmod, rename, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const RENAME_RETRY_DELAYS_MS: readonly number[] = [10, 20, 40, 80, 150, 200, 250, 250];
const LOCK_RETRY_DELAYS_MS: readonly number[] = [10, 20, 40, 80, 160];
const RENAME_RETRY_CODES: ReadonlySet<string> = new Set(["EPERM", "EACCES", "EBUSY"]);
const LOCK_RETRY_CODES: ReadonlySet<string> = new Set(["EPERM"]);

/** For tests: the platform's rule and the effects it uses. */
export interface RetryEffects {
  platform?: NodeJS.Platform;
  sleep?: (ms: number) => Promise<unknown>;
  rename?: (from: string, to: string) => Promise<void>;
}

export interface RetryEffectsSync {
  platform?: NodeJS.Platform;
  sleep?: (ms: number) => void;
  rename?: (from: string, to: string) => void;
}

export interface AtomicWriteOptions {
  /** The temporary file, in the same folder as the target. */
  temporaryPath: string;
  /** The mode the temporary file is created with (the umask applies). Default: Node's. */
  mode?: number;
  /** Also `chmod` the temporary file to `mode`, so neither the umask nor a leftover file changes it. */
  enforceMode?: boolean;
  /** Flush the data to the disk before the rename. */
  flush?: boolean;
  /** Leave the temporary file when the write fails. Default: it is removed. */
  keepTemporaryOnFailure?: boolean;
}

/** `rename`, tried again on Windows while the target is open elsewhere. Also for moving a folder. */
export async function renameWithRetry(from: string, to: string, effects: RetryEffects = {}): Promise<void> {
  await withRetry(() => (effects.rename ?? rename)(from, to), RENAME_RETRY_CODES, RENAME_RETRY_DELAYS_MS, effects);
}

export function renameWithRetrySync(from: string, to: string, effects: RetryEffectsSync = {}): void {
  withRetrySync(() => (effects.rename ?? renameSync)(from, to), RENAME_RETRY_CODES, RENAME_RETRY_DELAYS_MS, effects);
}

export async function writeFileAtomic(target: string, data: string | Uint8Array, options: AtomicWriteOptions, effects: RetryEffects = {}): Promise<void> {
  const { temporaryPath, mode } = options;
  try {
    await writeFile(temporaryPath, data, writeOptions(options));
    if (options.enforceMode && mode !== undefined) await chmod(temporaryPath, mode);
    await renameWithRetry(temporaryPath, target, effects);
  } catch (error) {
    if (!options.keepTemporaryOnFailure) await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function writeFileAtomicSync(target: string, data: string | Uint8Array, options: AtomicWriteOptions, effects: RetryEffectsSync = {}): void {
  const { temporaryPath, mode } = options;
  try {
    writeFileSync(temporaryPath, data, writeOptions(options));
    if (options.enforceMode && mode !== undefined) chmodSync(temporaryPath, mode);
    renameWithRetrySync(temporaryPath, target, effects);
  } catch (error) {
    if (!options.keepTemporaryOnFailure) removeQuietly(temporaryPath);
    throw error;
  }
}

/**
 * One attempt to take a lock (`mkdir`, an exclusive open, `lockfile.lock`). A lock that was just removed can stay "delete pending" on
 * Windows while another process still has it open, and taking it then fails with `EPERM` instead of "it exists". That is tried again for
 * about 0.3 s. Every other error, "somebody holds it" included, is thrown at once: waiting for a holder stays the caller's rule.
 */
export async function retryLockRace<T>(acquire: () => Promise<T>, effects: Pick<RetryEffects, "platform" | "sleep"> = {}): Promise<T> {
  return await withRetry(acquire, LOCK_RETRY_CODES, LOCK_RETRY_DELAYS_MS, effects);
}

export function retryLockRaceSync<T>(acquire: () => T, effects: Pick<RetryEffectsSync, "platform" | "sleep"> = {}): T {
  return withRetrySync(acquire, LOCK_RETRY_CODES, LOCK_RETRY_DELAYS_MS, effects);
}

async function withRetry<T>(work: () => Promise<T>, codes: ReadonlySet<string>, delays: readonly number[], effects: Pick<RetryEffects, "platform" | "sleep">): Promise<T> {
  if ((effects.platform ?? process.platform) !== "win32") return await work();
  for (const ms of delays) {
    try {
      return await work();
    } catch (error) {
      if (!hasCode(error, codes)) throw error;
      await (effects.sleep ?? delay)(ms);
    }
  }
  return await work();
}

function withRetrySync<T>(work: () => T, codes: ReadonlySet<string>, delays: readonly number[], effects: Pick<RetryEffectsSync, "platform" | "sleep">): T {
  if ((effects.platform ?? process.platform) !== "win32") return work();
  for (const ms of delays) {
    try {
      return work();
    } catch (error) {
      if (!hasCode(error, codes)) throw error;
      (effects.sleep ?? sleepSync)(ms);
    }
  }
  return work();
}

function writeOptions(options: AtomicWriteOptions): { mode?: number; flush?: boolean } {
  return { ...(options.mode === undefined ? {} : { mode: options.mode }), ...(options.flush ? { flush: true } : {}) };
}

function hasCode(error: unknown, codes: ReadonlySet<string>): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code !== undefined && codes.has(code);
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function removeQuietly(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // The write's own error is the one to report.
  }
}
