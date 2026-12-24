/**
 * Asking a child process to stop with its work finished, and ending it when it does not.
 *
 * On POSIX that is SIGTERM, then SIGKILL. Windows has no signals: `child.kill()` ends the process at once, with writes still pending. So
 * there a child that supports it (`listens`) gets a pipe as its stdin, and the end of that pipe is the request; it also ends when the
 * parent dies. Any other child is ended at once with everything it started.
 */
import type { ChildProcess } from "node:child_process";
import type { Readable } from "node:stream";
import { killProcessTree } from "./process-tree.js";

/** Tells the child that its stdin is the stop request. Never set on POSIX. */
const STOP_ON_STDIN_END_ENV = "PICKY_STOP_ON_STDIN_END";

/** The stdin and the environment to start a child with, so that `requestChildStop` reaches it. */
export function stoppableSpawnOptions(env: NodeJS.ProcessEnv, listens: boolean, platform: NodeJS.Platform = process.platform): { stdin: "ignore" | "pipe"; env: NodeJS.ProcessEnv } {
  return platform === "win32" && listens ? { stdin: "pipe", env: { ...env, [STOP_ON_STDIN_END_ENV]: "1" } } : { stdin: "ignore", env };
}

/** The polite request. The caller waits for the exit and calls `forceChildStop` after its grace period. */
export function requestChildStop(child: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  if (platform !== "win32") {
    child.kill("SIGTERM");
  } else if (child.stdin) {
    // The child may be gone already, which breaks the pipe.
    child.stdin.once("error", () => {});
    child.stdin.end();
  } else {
    void killProcessTree(child.pid, { signal: "SIGKILL", platform });
  }
}

export function forceChildStop(child: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  if (platform === "win32") void killProcessTree(child.pid, { signal: "SIGKILL", platform });
  else child.kill("SIGKILL");
}

/** In the child: calls `stop` once when the parent asks for it through stdin. Does nothing in a child not started that way. */
export function onStopRequest(stop: () => void, env: NodeJS.ProcessEnv = process.env, stdin: () => Readable = () => process.stdin): void {
  if (env[STOP_ON_STDIN_END_ENV] !== "1") return;
  const input = stdin();
  let requested = false;
  const request = (): void => {
    if (requested) return;
    requested = true;
    stop();
  };
  for (const event of ["end", "close", "error"]) input.once(event, request);
  input.resume();
}
