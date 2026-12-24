/**
 * Ends a process together with everything it started.
 *
 * - POSIX: the signal goes to the process group `pid` leads, so the process must have been started with `detached: true`. The signal is
 *   sent before the function returns; a caller that wants a grace period calls again with `SIGKILL`.
 * - Windows has no groups and no signals: `taskkill /T /F` ends the tree at once, whatever `signal` says. It has to run while the leader
 *   lives, because the tree is found through parent pids. Ask a process to stop by other means first when it has work to finish.
 *
 * A process that is already gone is not an error, and the promise never rejects, so it can be left alone (`void`). It resolves when the
 * request is done, which is not yet the exit of the processes.
 */
import { spawn, windowsSystemProgram } from "./spawn.js";

export interface KillProcessTreeOptions {
  signal: NodeJS.Signals;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Sends a POSIX signal. Default: `process.kill`. */
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  /** Runs a program to its end; false when it could not be started. */
  run?: (file: string, args: readonly string[]) => Promise<boolean>;
}

export async function killProcessTree(pid: number | undefined, options: KillProcessTreeOptions): Promise<void> {
  // Not only a missing pid: `kill(-1)` signals every process of the user, and `kill(-0)` this process's own group.
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 1) return;
  const kill = options.kill ?? ((target, signal) => { process.kill(target, signal); });
  if ((options.platform ?? process.platform) !== "win32") {
    killQuietly(kill, -pid, options.signal);
    return;
  }
  const started = await (options.run ?? runDetached)(windowsSystemProgram("taskkill.exe", options.env), ["/T", "/F", "/PID", String(pid)]).catch(() => false);
  if (!started) killQuietly(kill, pid, "SIGKILL");
}

function killQuietly(kill: (pid: number, signal: NodeJS.Signals) => void, pid: number, signal: NodeJS.Signals): void {
  try {
    kill(pid, signal);
  } catch {
    // Already gone.
  }
}

/** Detached, because Windows ends a normal child with its parent, and a caller may exit right after it asked for the kill. */
function runDetached(file: string, args: readonly string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: "ignore", detached: true });
    child.once("error", () => resolve(false));
    child.once("exit", () => resolve(true));
  });
}
