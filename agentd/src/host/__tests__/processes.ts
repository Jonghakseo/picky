/** Stopping and reaping the real processes of the end-to-end tests, on every system the Host runs on. */
import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readControlKey } from "../../platform/control-key.js";
import { forceKill, identifyProcess, isPidAlive, requestTermination, type ProcessRole } from "../../platform/process-control.js";
import { inspectProcess } from "../../platform/process-inspector.js";
import { readHostControlId } from "../lifetime.js";
import { isDaemonProcess } from "../process.js";
import { registryEntries, registryPath, RegistryStore } from "../registry.js";

/** The entry every daemon of these tests runs. */
export const DAEMON_ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "index.ts");

/**
 * Only ever kills a process that is still one of this checkout's daemons, never a pid the OS reused. `supportDir` is where a Host
 * recorded it: on Windows its record is asked first, since reading a command line there takes seconds.
 */
export async function killIfDaemon(pid: number, supportDir: string): Promise<void> {
  if (await runsDaemonEntry(pid, supportDir)) forceKill(pid);
}

async function runsDaemonEntry(pid: number, supportDir: string): Promise<boolean> {
  if (process.platform !== "win32") return isDaemonProcess(pid, DAEMON_ENTRY);
  if (!isPidAlive(pid)) return false;
  const recorded = new RegistryStore(registryPath(supportDir)).read();
  const controlId = recorded && registryEntries(recorded).find((entry) => entry.pid === pid)?.controlId;
  const identity = await identifyProcess({ role: "daemon", pid, controlId, key: readControlKey(supportDir) });
  if (typeof identity === "object") return path.relative(identity.entryPath, DAEMON_ENTRY) === "";
  return (await inspectProcess(pid, { maxAgeMs: 0 }))?.commandLine?.toLowerCase().includes(DAEMON_ENTRY.toLowerCase()) ?? false;
}

/**
 * Asks a Host or daemon to shut down the way SIGTERM does (which it is, except on Windows). The caller waits for the exit. A Host's
 * control id is in its support folder; a daemon no Host started has only the one the test gave it.
 */
export async function terminate(role: ProcessRole, child: ChildProcess, supportDir: string, controlId?: string): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const result = await requestTermination({ role, pid: child.pid, controlId: controlId ?? readHostControlId(supportDir, child.pid), key: readControlKey(supportDir) });
  if (result !== "delivered") throw new Error(`the ${role} could not be asked to stop: ${result}`);
}
