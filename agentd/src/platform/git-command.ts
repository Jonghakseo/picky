/**
 * One `git` command run to its end, for callers outside the repository service (`host/repository/process-runner.ts` is its own).
 *
 * On POSIX this is `execFile`. On Windows there is no console window, paths over 260 characters are allowed (Git for Windows refuses them
 * unless `core.longpaths` is set), and a timeout ends git's helpers and hooks too, not only git.
 */
import type { ExecFileException } from "node:child_process";
import { killProcessTree } from "./process-tree.js";
import { execFile } from "./spawn.js";

export interface GitCommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxBuffer?: number;
}

/** The arguments git gets for a command: `args`, on Windows after `-c core.longpaths=true`. */
export function gitArguments(args: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  return platform === "win32" ? ["-c", "core.longpaths=true", ...args] : [...args];
}

export function runGitCommand(args: readonly string[], options: GitCommandOptions, done: (error: ExecFileException | null, stdout: string, stderr: string) => void): void {
  const { timeoutMs, ...rest } = options;
  if (process.platform !== "win32") {
    execFile("git", gitArguments(args), { ...rest, encoding: "utf8", timeout: timeoutMs }, done);
    return;
  }
  const child = execFile("git", gitArguments(args), { ...rest, encoding: "utf8" }, (error, stdout, stderr) => {
    clearTimeout(timer);
    done(error, stdout, stderr);
  });
  const timer = setTimeout(() => {
    void killProcessTree(child, { signal: "SIGTERM", gitShell: true }).then(() => {
      // Something outside the tree may hold the pipes open; the command has ended without it.
      child.stdout?.destroy();
      child.stderr?.destroy();
    });
  }, timeoutMs);
}
