import type { ChildProcess, ExecFileException } from "node:child_process";
import { hasSignalableProcessGroups } from "../../platform/process-control.js";
import { killProcessTree } from "../../platform/process-tree.js";
import { execFile, spawn } from "../../platform/spawn.js";

/**
 * The two ways the connector starts a process itself, behind small ports so tests never run a real `gh`, `codesign`, or login.
 * One-shot reads and the repository queries use the Host's `ProcessRunner` instead.
 */

export interface StreamExit {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  /** Everything the process wrote, decoded leniently and capped. */
  stdout: string;
  stderr: string;
  /** The process could not start. */
  spawnError?: string;
}

export interface StreamHandle {
  /** Ends the process group: SIGTERM, then SIGKILL after a short grace (on Windows the process tree, at once). Resolves `done` once it is gone. */
  kill(): void;
  done: Promise<StreamExit>;
}

export interface StreamRequest {
  command: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
}

/** Starts a process with no terminal and hands its output to the caller as it arrives. */
export type StreamSpawner = (request: StreamRequest, onOutput: (text: string) => void) => StreamHandle;

const MAX_CAPTURE_BYTES = 64 * 1024;
const KILL_GRACE_MS = 500;

export const spawnStreaming: StreamSpawner = (request, onOutput) => {
  let stdout = "";
  let stderr = "";
  let resolveDone: (exit: StreamExit) => void = () => {};
  const done = new Promise<StreamExit>((resolve) => { resolveDone = resolve; });
  let settled = false;
  const settle = (exit: StreamExit): void => {
    if (settled) return;
    settled = true;
    resolveDone(exit);
  };

  let child: ChildProcess;
  try {
    child = spawn(request.command, [...request.args], { cwd: request.cwd, env: request.env, detached: hasSignalableProcessGroups(), stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    settle({ exitCode: null, signal: null, stdout, stderr, spawnError: error instanceof Error ? error.message : String(error) });
    return { kill: () => {}, done };
  }

  const append = (current: string, chunk: Buffer): string => (current.length >= MAX_CAPTURE_BYTES ? current : current + chunk.toString("utf8").slice(0, MAX_CAPTURE_BYTES - current.length));
  child.stdout?.on("data", (chunk: Buffer) => { stdout = append(stdout, chunk); onOutput(chunk.toString("utf8")); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr = append(stderr, chunk); onOutput(chunk.toString("utf8")); });
  child.on("error", (error) => {
    if (child.pid === undefined) settle({ exitCode: null, signal: null, stdout, stderr, spawnError: error.message });
  });
  child.on("close", (exitCode, signal) => settle({ exitCode, signal, stdout, stderr }));

  const signalGroup = (signal: NodeJS.Signals): void => {
    void killProcessTree(child, { signal });
  };
  return {
    kill: () => {
      if (settled) return;
      signalGroup("SIGTERM");
      // Without groups that already ended the whole tree.
      if (!hasSignalableProcessGroups()) return;
      const timer = setTimeout(() => signalGroup("SIGKILL"), KILL_GRACE_MS);
      timer.unref();
      void done.then(() => clearTimeout(timer));
    },
    done,
  };
};

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** The process could not start, or the signal or timeout ended it. */
  failed: boolean;
}

/** Runs a short command to its end: the installer's `codesign` and `ditto`, and `gh --version`. */
export type CommandRunner = (command: string, args: readonly string[], options?: { signal?: AbortSignal; timeoutMs?: number; env?: NodeJS.ProcessEnv }) => Promise<CommandResult>;

export const runCommand: CommandRunner = (command, args, options = {}) =>
  new Promise<CommandResult>((resolve) => {
    execFile(
      command,
      [...args],
      { timeout: options.timeoutMs ?? 30_000, maxBuffer: 4 * 1024 * 1024, encoding: "utf8", ...(options.signal ? { signal: options.signal } : {}), ...(options.env ? { env: options.env } : {}) },
      (error: ExecFileException | null, stdout: string, stderr: string) => {
        // A process that ran and exited non-zero has its status in `code`; one that never ran (or was killed) has a name or none.
        const exitCode = error === null ? 0 : typeof error.code === "number" ? error.code : null;
        resolve({ exitCode, stdout: stdout ?? "", stderr: stderr ?? "", failed: error !== null && exitCode === null });
      },
    );
  });
