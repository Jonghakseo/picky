import { mkdirSync } from "node:fs";
import { parse, resolve } from "node:path";

type MkdirSync = typeof mkdirSync;
type Chdir = typeof process.chdir;
type Cwd = typeof process.cwd;

interface ProcessCwdStabilizerOptions {
  mkdir?: MkdirSync;
  chdir?: Chdir;
  cwd?: Cwd;
  onError?: (error: unknown) => void;
}

export interface ProcessCwdStabilizerResult {
  ok: boolean;
  cwd: string;
  error?: unknown;
  /** The folder is gone and was not created: the process stands in `fallbackProcessCwd` instead. */
  missing?: boolean;
}

export function cwdOrFallback(fallback: string, cwd: Cwd = process.cwd): string {
  try {
    return cwd();
  } catch {
    return fallback;
  }
}

export function stabilizeProcessCwd(targetDir: string, options: ProcessCwdStabilizerOptions = {}): ProcessCwdStabilizerResult {
  const mkdir = options.mkdir ?? mkdirSync;
  const chdir = options.chdir ?? process.chdir;
  const cwd = options.cwd ?? process.cwd;

  try {
    mkdir(targetDir, { recursive: true });
    chdir(targetDir);
    return { ok: true, cwd: cwdOrFallback(targetDir, cwd) };
  } catch (error) {
    options.onError?.(error);
    return { ok: false, cwd: cwdOrFallback(targetDir, cwd), error };
  }
}

/**
 * Where a child that resumes a session stands while the session's folder is gone: the filesystem root, outside the user's home
 * tree. Nothing there names a project or Pi configuration, and a stray relative write fails instead of landing in a folder the
 * user did not choose. The session's own work never uses the process folder: the runtime is handed the session's folder.
 */
export function fallbackProcessCwd(targetDir: string): string {
  return parse(resolve(targetDir)).root;
}

/**
 * The process folder of a child daemon. A child that creates its Pickle makes the folder (a new Pickle may name one that is not
 * there yet). A child that resumes one never does: the folder is gone because the user deleted it, which is not a reason to
 * recreate it empty, and the recovery flow (`WorkingDirectoryRecovery`) lets the user choose. It stands in `fallbackProcessCwd`
 * until a recovery moves it.
 */
export function stabilizeChildProcessCwd(targetDir: string, options: ProcessCwdStabilizerOptions & { resume: boolean }): ProcessCwdStabilizerResult {
  if (!options.resume) return stabilizeProcessCwd(targetDir, options);
  const chdir = options.chdir ?? process.chdir;
  const cwd = options.cwd ?? process.cwd;
  try {
    chdir(targetDir);
    return { ok: true, cwd: cwdOrFallback(targetDir, cwd) };
  } catch (error) {
    if (!isMissingFolder(error)) {
      options.onError?.(error);
      return { ok: false, cwd: cwdOrFallback(targetDir, cwd), error };
    }
  }
  const fallback = fallbackProcessCwd(targetDir);
  try {
    chdir(fallback);
    return { ok: true, cwd: cwdOrFallback(fallback, cwd), missing: true };
  } catch (error) {
    options.onError?.(error);
    return { ok: false, cwd: cwdOrFallback(fallback, cwd), error, missing: true };
  }
}

function isMissingFolder(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Moves the process into a folder a recovery made available. A failure is only reported: the session still works from its own folder. */
export function moveProcessCwd(targetDir: string, options: Pick<ProcessCwdStabilizerOptions, "chdir" | "onError"> = {}): boolean {
  try {
    (options.chdir ?? process.chdir)(targetDir);
    return true;
  } catch (error) {
    options.onError?.(error);
    return false;
  }
}
