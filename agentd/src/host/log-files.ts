import { closeSync, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, rmSync, statSync, truncateSync, writeSync } from "node:fs";
import path from "node:path";
import { renameWithRetrySync } from "../platform/atomic-file.js";

/**
 * The log files of a background Host (docs/host-background-mode.md, "Logs"). The app no longer holds the Host's output pipe, so the Host
 * opens `Logs/agentd.stdout.log` and `Logs/agentd.stderr.log` itself, writes its own output there, and gives the same files to every
 * daemon it starts as stdout and stderr. A daemon keeps its descriptors after the Host is gone, so its lines still land in the files.
 *
 * Size and count follow the app's `PickyRotatingLogFile` (`PickyAgentDaemonLauncher.defaultMaxLogFileSize`, `defaultMaxLogRotations`).
 * Rotation copies the live file to `.1` and truncates it, instead of renaming it: the daemons' descriptors stay on the live path, and
 * they were opened with `O_APPEND`, so their next line goes to the start of the emptied file.
 */
export const AGENTD_STDOUT_LOG = "agentd.stdout.log";
export const AGENTD_STDERR_LOG = "agentd.stderr.log";
export const MAX_LOG_FILE_SIZE = 50 * 1024 * 1024;
export const MAX_LOG_ROTATIONS = 3;
/** How often the files are checked against the cap while the Host runs. */
export const LOG_ROTATION_INTERVAL_MS = 5 * 60_000;

export function logsDir(appSupportDir: string): string {
  return path.join(appSupportDir, "Logs");
}

export interface HostLogFilesOptions {
  maxSize?: number;
  maxRotations?: number;
}

export class HostLogFiles {
  private timer: NodeJS.Timeout | undefined;

  private constructor(
    private readonly paths: { stdout: string; stderr: string },
    readonly stdout: number,
    readonly stderr: number,
    private readonly maxSize: number,
    private readonly maxRotations: number,
  ) {}

  /** Rotates a file that is already over the cap, then opens both for appending. */
  static open(appSupportDir: string, options: HostLogFilesOptions = {}): HostLogFiles {
    const directory = logsDir(appSupportDir);
    mkdirSync(directory, { recursive: true });
    const paths = { stdout: path.join(directory, AGENTD_STDOUT_LOG), stderr: path.join(directory, AGENTD_STDERR_LOG) };
    const maxSize = options.maxSize ?? MAX_LOG_FILE_SIZE;
    const maxRotations = options.maxRotations ?? MAX_LOG_ROTATIONS;
    rotateLogFile(paths.stdout, maxSize, maxRotations);
    rotateLogFile(paths.stderr, maxSize, maxRotations);
    return new HostLogFiles(paths, openSync(paths.stdout, "a", 0o644), openSync(paths.stderr, "a", 0o644), maxSize, maxRotations);
  }

  /** Checks both files now and then every `intervalMs`. The timer does not keep the Host alive. */
  startRotation(intervalMs = LOG_ROTATION_INTERVAL_MS): void {
    this.rotateIfNeeded();
    this.timer = setInterval(() => this.rotateIfNeeded(), intervalMs);
    this.timer.unref();
  }

  rotateIfNeeded(): void {
    rotateLogFile(this.paths.stdout, this.maxSize, this.maxRotations, this.stdout);
    rotateLogFile(this.paths.stderr, this.maxSize, this.maxRotations, this.stderr);
  }

  /**
   * The Host's own `process.stdout` and `process.stderr` (launchd points them at /dev/null) write to the files instead, and an uncaught
   * exception is written to the error file before Node prints it to the stderr it was given.
   */
  redirectProcessOutput(): void {
    redirect(process.stdout, this.stdout);
    redirect(process.stderr, this.stderr);
    process.on("uncaughtExceptionMonitor", (error) => {
      safeWrite(this.stderr, `${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    });
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    for (const fd of [this.stdout, this.stderr]) {
      try {
        closeSync(fd);
      } catch {
        // Closed already.
      }
    }
  }
}

/**
 * Copy-and-truncate rotation: `<file>.N-1` moves to `<file>.N` (the oldest is dropped), the live file is copied to `<file>.1`, then
 * truncated. `openFd`, when given, is measured instead of the path. Returns whether it rotated. Never throws: a log that cannot rotate
 * keeps growing rather than stopping the Host.
 */
export function rotateLogFile(file: string, maxSize: number, maxRotations: number, openFd?: number): boolean {
  try {
    const size = openFd !== undefined ? fstatSync(openFd).size : existsSync(file) ? statSync(file).size : 0;
    if (maxSize <= 0 || size < maxSize) return false;
    if (maxRotations >= 1) {
      rmSync(`${file}.${maxRotations}`, { force: true });
      for (let index = maxRotations - 1; index >= 1; index -= 1) {
        if (existsSync(`${file}.${index}`)) renameWithRetrySync(`${file}.${index}`, `${file}.${index + 1}`);
      }
      copyFileSync(file, `${file}.1`);
    }
    truncateSync(file, 0);
    return true;
  } catch {
    return false;
  }
}

function redirect(stream: NodeJS.WriteStream, fd: number): void {
  const write = (chunk: unknown, encodingOrCallback?: unknown, callback?: unknown): boolean => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array);
    safeWrite(fd, text);
    const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
    if (typeof done === "function") (done as (error?: Error | null) => void)();
    return true;
  };
  stream.write = write as typeof stream.write;
}

function safeWrite(fd: number, data: string | Buffer): void {
  try {
    if (typeof data === "string") writeSync(fd, data);
    else writeSync(fd, data);
  } catch {
    // A full disk must not take the Host down.
  }
}
