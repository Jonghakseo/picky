/**
 * Completes the `taskkill /T` of code Picky does not own, in a process of its own: Pi's CLI, which runs Tasks, subagents, and scheduled
 * jobs. A program that Git Bash started is not found by `taskkill` (`git-shell-processes.ts`). The daemon hands Pi another way to end a
 * command (`runtime/shell-commands.ts`); the CLI is one bundled file without such a door, so its calls are caught where they start.
 *
 * Everything here is synchronous, also for a `spawn`: the table of the shell has to be read before the kill, and Pi may exit right after
 * it asked. An abort then holds the process up for the 0.2 to 0.5 s that `ps` takes. Only shells this process started itself are looked
 * at; any other `taskkill` goes through untouched, and on POSIX nothing is replaced.
 */
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { win32 } from "node:path";
import { parseGitShellProcesses, psProgramOfShell, startedByGitShells, type GitShellProcess } from "./git-shell-processes.js";

type Spawn = (command: string, args?: readonly string[], options?: childProcess.SpawnOptions) => childProcess.ChildProcess;
type SpawnSync = (command: string, args?: readonly string[], options?: childProcess.SpawnSyncOptions) => childProcess.SpawnSyncReturns<string | Buffer>;

const TABLE_TIMEOUT_MS = 2_000;
const KILL_TIMEOUT_MS = 5_000;
/** On the process, because a reload of Pi's extensions loads this module again. */
const INSTALLED = Symbol.for("picky.gitShellKillRoute");

export interface GitShellKillRouteOptions {
  platform?: NodeJS.Platform;
  /** The `ps` that belongs to a shell. */
  psOf?: (shell: string) => string | undefined;
}

/** Returns the function that puts Node's own functions back. */
export function routeGitShellKills({ platform = process.platform, psOf = psProgramOfShell }: GitShellKillRouteOptions = {}): () => void {
  const flags = globalThis as { [INSTALLED]?: boolean };
  if (platform !== "win32" || flags[INSTALLED]) return () => undefined;
  flags[INSTALLED] = true;
  const spawn = childProcess.spawn as Spawn;
  const spawnSync = childProcess.spawnSync as SpawnSync;
  const shells = new Map<number, string>();

  const table = (ps: string): GitShellProcess[] => {
    const { stdout } = spawnSync(ps, [], { encoding: "utf8", timeout: TABLE_TIMEOUT_MS, windowsHide: true });
    return parseGitShellProcesses(String(stdout ?? ""));
  };
  /** Ends the trees of the shells among `pids`, with what they started. */
  const endShells = (command: string, pids: readonly number[]): void => {
    const programs = new Set(pids.flatMap((pid) => psOf(shells.get(pid) ?? "") ?? []));
    // Read before the kill: a shell that has ended is no longer in the table. Each installation numbers its processes by itself.
    const tables = [...programs].map(table).filter((entries) => entries.length > 0);
    if (tables.length === 0) return;
    const force = (targets: readonly number[]) => spawnSync(command, ["/F", "/T", ...targets.flatMap((pid) => ["/PID", String(pid)])], { encoding: "latin1", timeout: KILL_TIMEOUT_MS, windowsHide: true });
    // One line for each process that was ended, with its number and its parent's.
    const ended = new Set([...pids, ...(String(force(pids).stdout ?? "").match(/\d+/g) ?? []).map(Number)]);
    const rest = tables.flatMap((entries) => startedByGitShells(entries, ended));
    if (rest.length > 0) force(rest);
  };
  const before = (command: string, args: unknown): void => {
    const pids = treeKillTargets(command, args).filter((pid) => shells.has(pid));
    if (pids.length === 0) return;
    try {
      endShells(command, pids);
    } catch {
      // The caller's own `taskkill` still runs.
    }
  };

  const install = (functions: { spawn: Spawn; spawnSync: SpawnSync }): void => {
    Object.assign(childProcess, functions);
    syncBuiltinESMExports();
  };
  install({
    spawn: (command, ...rest) => {
      before(command, rest[0]);
      const child = spawn(command, ...rest);
      const { pid } = child;
      if (pid !== undefined && psOf(command) !== undefined) {
        shells.set(pid, command);
        child.once("exit", () => shells.delete(pid));
      }
      return child;
    },
    spawnSync: (command, ...rest) => {
      before(command, rest[0]);
      return spawnSync(command, ...rest);
    },
  });
  return () => {
    install({ spawn, spawnSync });
    delete flags[INSTALLED];
  };
}

/** The pids of a `taskkill /T`; none for any other program. */
function treeKillTargets(command: string, args: unknown): number[] {
  if (!Array.isArray(args) || !/^taskkill(?:\.exe)?$/i.test(win32.basename(String(command)))) return [];
  const words = args.map((word) => String(word).toUpperCase());
  if (!words.includes("/T")) return [];
  return words.flatMap((word, index) => (word === "/PID" && /^\d+$/.test(words[index + 1] ?? "") ? [Number(words[index + 1])] : []));
}
