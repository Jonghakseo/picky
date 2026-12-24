/**
 * Ends a process together with everything it started.
 *
 * - POSIX: the signal goes to the process group the target leads, so it must have been started with `detached: true`. The signal is sent
 *   before the function returns; a caller that wants a grace period calls again with `SIGKILL`. A group can outlive its leader and is
 *   still signalled: the system does not give its number out while a member lives.
 * - Windows has no groups and no signals: `taskkill /T /F` ends the tree at once, whatever `signal` says. There is no second call: the
 *   tree is found through its leader, and once that has ended its pid may already belong to another program. Ask a process to stop by
 *   other means first when it has work to finish.
 *
 * Pass the `ChildProcess`, not its pid: Node keeps the pid from being reused until the exit is seen, and after that nothing is done on
 * Windows. For a pid from a record pass `startedAt` too (`inspectProcess`), which Windows checks right before the kill; that takes
 * seconds. A bare pid is only safe while the caller knows by itself that the process runs, or says `leaderExited`.
 *
 * The promise never rejects, so it can be left alone (`void`). It resolves when the request is done, not when the processes have exited.
 */
import type { ChildProcess } from "node:child_process";
import { forceKill, hasSignalableProcessGroups } from "./process-control.js";
import { inspectProcess, type ProcessInfo } from "./process-inspector.js";
import { spawn, windowsSystemProgram } from "./spawn.js";

export type ProcessTreeTarget = number | undefined | Pick<ChildProcess, "pid" | "exitCode" | "signalCode">;

/**
 * - `delivered`: the group was signalled, or Windows ended the tree.
 * - `gone`: there was nothing to end: no such process or group, or the pid is another process now.
 * - `failed`: not allowed, or the system could not be asked. Something may still run.
 */
export type KillTreeResult = "delivered" | "gone" | "failed";

export interface KillProcessTreeOptions {
  signal: NodeJS.Signals;
  /** With a pid: when the process that is meant started. On Windows any other process with that pid is left alone. */
  startedAt?: number;
  /** With a pid: the leader's exit was seen. A POSIX group is still signalled; on Windows nothing is done. */
  leaderExited?: boolean;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Sends a POSIX signal. Default: `process.kill`. */
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  /** Runs a Windows program and gives its exit code, or undefined when it did not end in time. Rejects when it could not start. */
  run?: (file: string, args: readonly string[]) => Promise<number | undefined>;
  /** Ends only the leader, when `taskkill` could not. */
  forceKill?: (pid: number) => void;
  inspect?: (pid: number) => Promise<ProcessInfo | undefined>;
}

const TASKKILL_TIMEOUT_MS = 10_000;
/** `taskkill`: no process has that pid. */
const TASKKILL_NOT_FOUND = 128;

export async function killProcessTree(target: ProcessTreeTarget, options: KillProcessTreeOptions): Promise<KillTreeResult> {
  const pid = typeof target === "object" ? target.pid : target;
  // It never started.
  if (pid === undefined) return "gone";
  // `kill(-1)` signals every process of the user, and `kill(-0)` this process's own group.
  if (!Number.isSafeInteger(pid) || pid <= 1) return "failed";
  if (hasSignalableProcessGroups(options.platform)) return signalGroup(pid, options);
  const exited = (): boolean => options.leaderExited === true || (typeof target === "object" && (target.exitCode !== null || target.signalCode !== null));
  if (exited()) return "gone";
  if (typeof target === "number" && options.startedAt !== undefined) {
    const found = await isSameProcess(pid, options.startedAt, options);
    if (found !== "same") return found;
  }
  return await endWindowsTree(pid, exited, options);
}

/**
 * Asks a child that leads no process group to stop: `child.kill(signal)` on POSIX, where the child ends its own children. On Windows it
 * would only end the child and leave what it started running, so the whole tree goes.
 */
export function signalChild(
  child: Pick<ChildProcess, "kill" | "pid" | "exitCode" | "signalCode">,
  signal: NodeJS.Signals,
  options: Omit<KillProcessTreeOptions, "signal"> = {},
): void {
  if (hasSignalableProcessGroups(options.platform)) child.kill(signal);
  else void killProcessTree(child, { ...options, signal });
}

function signalGroup(pid: number, options: KillProcessTreeOptions): KillTreeResult {
  try {
    if (options.kill) options.kill(-pid, options.signal);
    else process.kill(-pid, options.signal);
    return "delivered";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH" ? "gone" : "failed";
  }
}

async function isSameProcess(pid: number, startedAt: number, options: KillProcessTreeOptions): Promise<"same" | "gone" | "failed"> {
  try {
    const info = await (options.inspect ?? ((target) => inspectProcess(target, { maxAgeMs: 0 })))(pid);
    if (info === undefined) return "gone";
    if (info.startedAt === undefined) return "failed";
    return info.startedAt === startedAt ? "same" : "gone";
  } catch {
    return "failed";
  }
}

async function endWindowsTree(pid: number, exited: () => boolean, options: KillProcessTreeOptions): Promise<KillTreeResult> {
  let code: number | undefined;
  let timedOut = false;
  try {
    code = await (options.run ?? runDetached)(windowsSystemProgram("taskkill.exe", options.env), ["/T", "/F", "/PID", String(pid)]);
    timedOut = code === undefined;
  } catch {
    // It could not start; the leader can still be ended.
  }
  if (code === 0) return "delivered";
  if (code === TASKKILL_NOT_FOUND) return "gone";
  // After a timeout the pid is old news.
  if (!timedOut && !exited()) (options.forceKill ?? forceKill)(pid);
  return "failed";
}

/** Detached, because Windows ends a normal child with its parent, and a caller may exit right after it asked for the kill. */
function runDetached(file: string, args: readonly string[]): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: "ignore", detached: true });
    const timer = setTimeout(() => {
      child.kill();
      resolve(undefined);
    }, TASKKILL_TIMEOUT_MS);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code ?? undefined);
    });
  });
}
