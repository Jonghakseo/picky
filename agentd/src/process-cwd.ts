import { mkdirSync } from "node:fs";
import { neutralProcessFolder, presentProcessFolder, processFolderIsLocked } from "./platform/process-folder.js";
import type { AgentRuntime } from "./runtime/types.js";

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
 * On Windows it is Picky's support folder (`platform/process-folder.ts`).
 */
export function fallbackProcessCwd(targetDir: string): string {
  return neutralProcessFolder(targetDir);
}

/**
 * Enters a session's folder. On Windows, which locks the folder a process stands in, the child only presents it: it stands in
 * `fallbackProcessCwd` and `process.cwd()` answers the session's folder.
 */
function enterSessionFolder(targetDir: string): void {
  if (processFolderIsLocked()) presentProcessFolder(targetDir, fallbackProcessCwd(targetDir));
  else process.chdir(targetDir);
}

/**
 * The process folder of a child daemon. A child that creates its Pickle makes the folder (a new Pickle may name one that is not
 * there yet). A child that resumes one never does: the folder is gone because the user deleted it, which is not a reason to
 * recreate it empty, and the recovery flow (`WorkingDirectoryRecovery`) lets the user choose. It stands in `fallbackProcessCwd`
 * until a recovery moves it.
 */
export function stabilizeChildProcessCwd(targetDir: string, options: ProcessCwdStabilizerOptions & { resume: boolean }): ProcessCwdStabilizerResult {
  const chdir = options.chdir ?? enterSessionFolder;
  if (!options.resume) return stabilizeProcessCwd(targetDir, { ...options, chdir });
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
    (options.chdir ?? enterSessionFolder)(targetDir);
    return true;
  } catch (error) {
    options.onError?.(error);
    return false;
  }
}

/**
 * Child only, for a child that started in `fallbackProcessCwd` because its session's folder was missing: after the first resume
 * that succeeds, the process enters the folder the runtime resumed in. The folder came back without a recovery (the user restored
 * it by hand), and a process left in the filesystem root would run extension commands from there for the rest of its life. A move
 * that fails is tried again at the next resume.
 */
export function enterFolderAfterResume(runtime: AgentRuntime, move: (cwd: string) => boolean): void {
  const resume = runtime.resume?.bind(runtime);
  if (!resume) return;
  let pending = true;
  runtime.resume = async (sessionFilePath, options) => {
    const handle = await resume(sessionFilePath, options);
    if (pending && options.cwd && move(options.cwd)) pending = false;
    return handle;
  };
}
