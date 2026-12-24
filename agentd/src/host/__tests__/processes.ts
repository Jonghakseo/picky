/** Stopping and reaping the real processes of the end-to-end tests, on every system the Host runs on. */
import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { forceKill, identifyProcess, requestTermination, type ProcessRole } from "../../platform/process-control.js";
import { isDaemonProcess } from "../process.js";

/** The entry every daemon of these tests runs. */
export const DAEMON_ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "index.ts");

/** Only ever kills a process that is still one of this checkout's daemons, never a pid the OS reused. */
export async function killIfDaemon(pid: number): Promise<void> {
  if (await runsDaemonEntry(pid)) forceKill(pid);
}

async function runsDaemonEntry(pid: number): Promise<boolean> {
  if (process.platform !== "win32") return isDaemonProcess(pid, DAEMON_ENTRY);
  const identity = await identifyProcess("daemon", pid);
  return typeof identity === "object" && path.relative(identity.entryPath, DAEMON_ENTRY) === "";
}

/** Asks a Host or daemon to shut down the way SIGTERM does (which it is, except on Windows). The caller waits for the exit. */
export async function terminate(role: ProcessRole, child: ChildProcess, token: string): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const result = await requestTermination({ role, pid: child.pid, token });
  if (result !== "delivered") throw new Error(`the ${role} could not be asked to stop: ${result}`);
}
