/**
 * The processes remote access runs under the Host (the gateway and `cloudflared`), behind a small interface so the
 * supervisor's rules can be tested without spawning anything.
 */
import { closeSync, mkdirSync, openSync, rmSync, statSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { renameWithRetrySync } from "../../platform/atomic-file.js";
import { CONTROL_ID_ENV, newControlId, parseControlMovedLine, requestTermination, usesPipes, type ProcessControlSeams } from "../../platform/process-control.js";
import { signalChild } from "../../platform/process-tree.js";
import { spawn } from "../../platform/spawn.js";

export interface RemoteProcessSpec {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
  /** Every line of the process's stdout and stderr, without the newline. */
  onLine: (stream: "stdout" | "stderr", line: string) => void;
  /** Raw output is appended here, rotated by size. */
  logs: { stdout?: RotatingLog; stderr?: RotatingLog };
  /** Set for the gateway, which stops for a request on its control endpoint where there is no SIGTERM (Windows). */
  gatewayControl?: ProcessControlSeams & { key: () => string | undefined };
}

export interface RemoteProcess {
  readonly pid: number | undefined;
  /** Windows only: the name the gateway can be asked under. */
  readonly controlId?: string | undefined;
  /** Resolves once the process has exited; `code` is null when a signal ended it. */
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** SIGTERM, then SIGKILL after the grace period; resolves when it is gone. On Windows the first already ends it, with
   * what it started, unless it is a gateway that answers its control endpoint. */
  terminate: () => Promise<void>;
}

export type RemoteProcessSpawner = (spec: RemoteProcessSpec) => RemoteProcess;

/** Swift gives a SIGTERM'd gateway the same 2 s (`PickyRemoteGatewayTermination.gracePeriod`). */
export const REMOTE_PROCESS_GRACE_MS = 2_000;

export const spawnRemoteProcess: RemoteProcessSpawner = (spec) => {
  const control = spec.gatewayControl;
  let controlId = control && usesPipes(control) ? newControlId() : undefined;
  const child = spawn(spec.command, spec.args, { env: controlId === undefined ? spec.env : { ...spec.env, [CONTROL_ID_ENV]: controlId }, ...(spec.cwd ? { cwd: spec.cwd } : {}), stdio: ["ignore", "pipe", "pipe"] });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    // A spawn that failed (missing executable) emits `error` and never `exit`.
    child.once("error", () => resolve({ code: null, signal: null }));
  });
  for (const stream of ["stdout", "stderr"] as const) {
    let buffer = "";
    const readable = child[stream];
    readable?.on("data", (chunk: Buffer) => {
      spec.logs[stream]?.append(chunk);
      buffer += chunk.toString("utf8");
      for (let newline = buffer.indexOf("\n"); newline !== -1; newline = buffer.indexOf("\n")) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (controlId !== undefined && stream === "stdout") controlId = parseControlMovedLine(line) ?? controlId;
        spec.onLine(stream, line);
      }
    });
    readable?.on("error", () => {});
  }
  return {
    pid: child.pid,
    get controlId() { return controlId; },
    exited,
    terminate: async () => {
      if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
      const timer = setTimeout(() => signalChild(child, "SIGKILL"), REMOTE_PROCESS_GRACE_MS);
      timer.unref();
      if (!control) signalChild(child, "SIGTERM");
      // One that cannot be asked has no shutdown to wait for.
      else if ((await requestTermination({ role: "gateway", pid: child.pid, controlId, key: control.key() }, control)) !== "delivered") signalChild(child, "SIGTERM");
      await exited;
      clearTimeout(timer);
    },
  };
};

/** After a rotation that failed, the log grows this long before the next try: on Windows a viewer can hold the file, and each try waits. */
const ROTATION_RETRY_MS = 60_000;

/**
 * Appends to a log file and rotates it by size (`<name>.1` ... `<name>.<rotations>`), the sizes the app's launcher used
 * for the same files (`PickyRemoteGatewayLauncher`, `PickyCloudflareQuickTunnel`). The file is opened per write: these
 * processes log little, and a moved file is never written through a stale descriptor.
 */
export class RotatingLog {
  private rotateAfter = 0;

  constructor(private readonly path: string, private readonly maxBytes: number, private readonly rotations: number) {}

  append(data: Buffer | string): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      this.rotateIfNeeded();
      const fd = openSync(this.path, "a", 0o600);
      try {
        writeSync(fd, typeof data === "string" ? Buffer.from(data) : data);
      } finally {
        closeSync(fd);
      }
    } catch {
      // A log that cannot be written must never stop remote access.
    }
  }

  private rotateIfNeeded(): void {
    let size = 0;
    try {
      size = statSync(this.path).size;
    } catch {
      return;
    }
    if (size < this.maxBytes || Date.now() < this.rotateAfter) return;
    rmSync(`${this.path}.${this.rotations}`, { force: true });
    for (let index = this.rotations - 1; index >= 1; index -= 1) {
      try {
        renameWithRetrySync(`${this.path}.${index}`, `${this.path}.${index + 1}`);
      } catch {
        // That rotation does not exist yet.
      }
    }
    try {
      renameWithRetrySync(this.path, `${this.path}.1`);
    } catch {
      this.rotateAfter = Date.now() + ROTATION_RETRY_MS;
    }
  }
}
