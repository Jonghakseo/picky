/**
 * The programs Git's own shell started on Windows, for `killProcessTree`.
 *
 * Git for Windows runs hooks and `!` aliases with an MSYS `sh`, and Pi runs an agent's commands with the MSYS `bash` of that installation. To start a program it forks, and the fork becomes the program by starting a
 * new Windows process and ending itself, so Windows sees a program whose parent is gone and `taskkill /T` does not find it. MSYS keeps
 * the real relation in a table of its own, which the `ps` beside that `sh` prints together with the Windows pids.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { environmentValue } from "./env.js";
import { findExecutable } from "./find-executable.js";
import { execFile } from "./spawn.js";

export interface GitShellProcess {
  /** MSYS's own numbers. */
  pid: number;
  parentPid: number;
  groupId: number;
  /** The number Windows knows the process by. */
  windowsPid: number;
}

const PS_TIMEOUT_MS = 3_000;

/**
 * Every process of the MSYS that belongs to the `git` on `PATH`, or to `shell` (a path); none when there is no `ps` with it or it fails.
 * `ps` took 0.16 to 0.45 s in a Windows 11 ARM64 VM and 2 s the first time; it is given up after 3 s.
 */
export async function listGitShellProcesses(env: NodeJS.ProcessEnv = process.env, shell?: string): Promise<GitShellProcess[]> {
  const ps = shell === undefined ? gitPsProgram(env) : psProgramOfShell(shell);
  if (ps === undefined) return [];
  return await new Promise((resolve) => {
    execFile(ps, [], { encoding: "utf8", env, timeout: PS_TIMEOUT_MS }, (_error, stdout) => resolve(parseGitShellProcesses(stdout ?? "")));
  });
}

/** `git.exe` is in `cmd`, `bin`, or `mingw64\bin` of the folder that holds `usr\bin\ps.exe`. */
export function gitPsProgram(env: NodeJS.ProcessEnv, exists: (file: string) => boolean = existsSync): string | undefined {
  const git = findExecutable("git", { platform: "win32", env, isExecutable: exists });
  const programFiles = environmentValue(env, "ProgramFiles", "win32");
  const roots = [
    ...(git === undefined ? [] : [path.win32.resolve(git, "..", ".."), path.win32.resolve(git, "..", "..", "..")]),
    ...(programFiles ? [path.win32.join(programFiles, "Git")] : []),
  ];
  return roots.map((root) => path.win32.join(root, "usr", "bin", "ps.exe")).find(exists);
}

/**
 * The `ps` of the installation a shell belongs to: `usr\bin\bash.exe` has it beside it, the launcher `bin\bash.exe` in `usr\bin`. Another
 * MSYS on the PC has a table and numbers of its own. PowerShell and `cmd` have none and need none.
 */
export function psProgramOfShell(shell: string, exists: (file: string) => boolean = existsSync): string | undefined {
  const folder = path.win32.dirname(shell);
  return [path.win32.join(folder, "ps.exe"), path.win32.join(folder, "..", "usr", "bin", "ps.exe")].find(exists);
}

/** Reads the table `ps` prints: a status letter or none, then PID, PPID, PGID, WINPID, and columns that are not needed. */
export function parseGitShellProcesses(output: string): GitShellProcess[] {
  const processes: GitShellProcess[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^[A-Z]?\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(line);
    if (match) processes.push({ pid: Number(match[1]), parentPid: Number(match[2]), groupId: Number(match[3]), windowsPid: Number(match[4]) });
  }
  return processes;
}

/** The Windows pids of what the shells among `ended` had started, directly or not, without `ended` itself. */
export function startedByGitShells(processes: readonly GitShellProcess[], ended: ReadonlySet<number>): number[] {
  const members = new Set(processes.filter((entry) => ended.has(entry.windowsPid)));
  for (let before = -1; before !== members.size;) {
    before = members.size;
    const pids = new Set([...members].map((entry) => entry.pid));
    const groups = new Set([...members].map((entry) => entry.groupId));
    for (const entry of processes) if (pids.has(entry.parentPid) || groups.has(entry.groupId)) members.add(entry);
  }
  return [...members].map((entry) => entry.windowsPid).filter((pid) => !ended.has(pid));
}
