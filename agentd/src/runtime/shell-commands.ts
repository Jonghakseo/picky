import type { ChildProcess } from "node:child_process";
import { listGitShellProcesses, type GitShellProcess } from "../platform/git-shell-processes.js";
import { hasSignalableProcessGroups } from "../platform/process-control.js";
import { processTiming, WINDOWS_COMMAND_END_MS } from "../platform/process-timing.js";
import { killProcessTree, type KillProcessTreeOptions } from "../platform/process-tree.js";
import { loadPiSdkDistModule } from "./picky-mcp.js";

/** What the SDK's `utils/shell.js` gives; the last two come from Picky's patch to the SDK. */
interface PiShellInternals {
  killTrackedDetachedChildren(): void;
  setWindowsTreeKiller(killer: (child: ChildProcess) => void): void;
  trackedShellChildren(): ChildProcess[];
}

export interface ShellCommands {
  /**
   * Ends every command the shells of this process's agents still run, with all it started, before this process exits: afterwards a command
   * lives on without an owner, and on Windows nothing could find it any more. Call it when the shutdown starts, and the function it returns
   * once the session writes are on disk; on Windows the first already reads what the second needs, which can take longer than the kill.
   */
  beginShutdown(): () => Promise<void>;
}

/** For the mock runtime, which runs no commands, and for an SDK whose shells cannot be reached. */
export const NO_SHELL_COMMANDS: ShellCommands = { beginShutdown: () => async () => {} };

/**
 * Pi records the shells of its agents and ends them in its own entry points; a process that embeds the SDK has to do it itself. On Windows
 * this also takes over how Pi ends a command that is aborted or times out: Pi's `taskkill /T` does not find what Git Bash started
 * (`platform/git-shell-processes.ts`).
 *
 * Loaded while the daemon starts, not when it stops: the package does not export these functions. Pi's CLI, which runs Tasks and
 * subagents, is a program of its own; `platform/git-shell-kill-route.ts` does the same there.
 */
export async function loadShellCommands(seams: Pick<KillProcessTreeOptions, "platform"> & { sdk?: PiShellInternals } = {}): Promise<ShellCommands> {
  const sdk = seams.sdk ?? ((await loadPiSdkDistModule("./utils/shell.js")) as Record<string, unknown> & PiShellInternals);
  for (const name of ["killTrackedDetachedChildren", "setWindowsTreeKiller", "trackedShellChildren"] as const) {
    if (typeof sdk[name] !== "function") throw new Error(`Pi SDK shell tracking moved: ${name}`);
  }
  if (hasSignalableProcessGroups(seams.platform)) return { beginShutdown: () => async () => sdk.killTrackedDetachedChildren() };

  const end = (child: ChildProcess, table?: Promise<GitShellProcess[]>): Promise<unknown> =>
    killProcessTree(child, { ...seams, signal: "SIGKILL", gitShell: child.spawnfile, ...(table ? { listShellProcesses: () => table } : {}) });
  sdk.setWindowsTreeKiller((child) => void end(child));
  return {
    beginShutdown: () => {
      // Inside the Host's grace. The tables are there, or given up, 3 s from now, so the kill has its time even after the slowest writes.
      const endBy = Date.now() + processTiming(seams.platform).shutdownWriteBarrierMs + WINDOWS_COMMAND_END_MS;
      const tables = new Map<string, Promise<GitShellProcess[]>>();
      for (const { spawnfile } of sdk.trackedShellChildren()) if (!tables.has(spawnfile)) tables.set(spawnfile, listGitShellProcesses(process.env, spawnfile));
      return async () => {
        const ended = Promise.all(sdk.trackedShellChildren().map((child) => end(child, tables.get(child.spawnfile))));
        await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, endBy - Date.now()).unref())]);
      };
    },
  };
}
