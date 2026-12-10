import { execFileSync, spawn } from "node:child_process";

export interface ProcessExit {
  /** Null when killed by a signal, or when the exit status of an adopted process is unknowable. */
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** One daemon process, whether this Host spawned it or adopted it after a restart. */
export interface DaemonProcess {
  readonly pid: number;
  readonly adopted: boolean;
  /** Never throws: a process that is already gone is not an error for a stop request. */
  signal(signal: "SIGTERM" | "SIGKILL"): void;
  /**
   * Called once with the bound port when the daemon reports ready on its ready fd. An adopted
   * process never calls it: it reported ready to the Host that started it.
   */
  onReady(listener: (port: number) => void): void;
  /** Called once, when the process is really gone. */
  onExit(listener: (exit: ProcessExit) => void): void;
}

export interface SpawnDaemonRequest {
  env: NodeJS.ProcessEnv;
}

/** The seam the supervisor spawns and adopts through; tests substitute fakes for it. */
export interface DaemonProcessLauncher {
  spawn(request: SpawnDaemonRequest): DaemonProcess;
  /** Watches a process this Host did not start. */
  attach(pid: number): DaemonProcess;
}

/** The extra pipe every daemon is spawned with; its read end is the Host's. */
export const READY_FD = 3;

/** How often an adopted daemon is polled once it has been told to stop. */
const ADOPTED_STOP_POLL_INTERVAL_MS = 50;

const LISTENING_LINE = /^picky-agentd listening on [^:\s]+:(\d+)\s*$/;

/** The port in a `picky-agentd listening on 127.0.0.1:<port>` line, if the line is one. */
export function parseListeningPort(line: string): number | undefined {
  const match = LISTENING_LINE.exec(line.trim());
  return match ? Number(match[1]) : undefined;
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, we just may not signal it.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Whether a live pid is one of our daemons: its command line runs the daemon entry. A pid recorded
 * by an earlier Host may have been recycled by now, and only a process that passes this is ever
 * terminated without having answered `hello`.
 */
export function isDaemonProcess(pid: number, entryPath: string): boolean {
  try {
    const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "ignore"] });
    return command.includes(entryPath);
  } catch {
    return false;
  }
}

/** Whether a live pid runs a Host entry, of any build: `host/index.js` (built) or `host/index.ts` (tsx). */
export function isHostProcess(pid: number): boolean {
  try {
    const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "ignore"] });
    return HOST_ENTRY.test(command);
  } catch {
    return false;
  }
}

const HOST_ENTRY = /[/\\]host[/\\]index\.(?:js|ts)(?:\s|$)/;

/** Whether a live pid runs a daemon entry of any build or copy: `dist/index.js` (built) or `src/index.ts` (tsx). */
export function isAnyDaemonProcess(pid: number): boolean {
  try {
    const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "ignore"] });
    return DAEMON_ENTRY.test(command);
  } catch {
    return false;
  }
}

const DAEMON_ENTRY = /[/\\](?:dist[/\\]index\.js|src[/\\]index\.ts)(?:\s|$)/;

function sendSignal(pid: number, signal: "SIGTERM" | "SIGKILL"): void {
  try {
    process.kill(pid, signal);
  } catch {
    // Already gone; the exit is reported separately.
  }
}

/**
 * Real processes. Daemons run the same Node (`process.execPath` and `execArgv`) as the Host, so a
 * Host started under tsx starts `src/index.ts` and a built Host starts `dist/index.js`.
 */
export class NodeDaemonLauncher implements DaemonProcessLauncher {
  constructor(
    private readonly entryPath: string,
    private readonly adoptedPollIntervalMs = 1_000,
    /**
     * The files a background Host gives its daemons as stdout and stderr (`host/log-files.ts`). Without it they inherit the Host's own,
     * which the app reads.
     */
    private readonly outputFiles?: () => { stdout: number; stderr: number } | undefined,
  ) {}

  spawn(request: SpawnDaemonRequest): DaemonProcess {
    // stdout and stderr are the Host's own, or the log files a background Host opened, so daemon logs reach the same place whether or
    // not this Host is still alive. Readiness comes back over the extra pipe.
    const files = this.outputFiles?.();
    const child = spawn(process.execPath, [...process.execArgv, this.entryPath], {
      env: request.env,
      stdio: ["ignore", files?.stdout ?? "inherit", files?.stderr ?? "inherit", "pipe"],
    });
    const readyListeners: Array<(port: number) => void> = [];
    let readyPort: number | undefined;
    const reportReady = (port: number): void => {
      if (readyPort !== undefined) return;
      readyPort = port;
      readyListeners.forEach((listener) => listener(port));
    };
    const readyPipe = child.stdio[READY_FD];
    if (readyPipe && "setEncoding" in readyPipe) {
      let buffer = "";
      readyPipe.setEncoding("utf8");
      readyPipe.on("data", (chunk: string) => {
        buffer += chunk;
        for (let newline = buffer.indexOf("\n"); newline !== -1 && readyPort === undefined; newline = buffer.indexOf("\n")) {
          const port = parseListeningPort(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
          if (port !== undefined) reportReady(port);
        }
      });
      readyPipe.on("error", () => {});
    }

    const exitListeners: Array<(exit: ProcessExit) => void> = [];
    let exited = false;
    const finish = (exit: ProcessExit): void => {
      if (exited) return;
      exited = true;
      exitListeners.forEach((listener) => listener(exit));
    };
    child.on("exit", (code, signal) => finish({ code, signal }));
    child.on("error", () => finish({ code: null, signal: null }));

    const pid = child.pid ?? 0;
    return {
      pid,
      adopted: false,
      signal: (signal) => { if (!exited && pid > 0) sendSignal(pid, signal); },
      onReady: (listener) => {
        readyListeners.push(listener);
        if (readyPort !== undefined) listener(readyPort);
      },
      onExit: (listener) => { exitListeners.push(listener); },
    };
  }

  attach(pid: number): DaemonProcess {
    const exitListeners: Array<(exit: ProcessExit) => void> = [];
    let exited = false;
    // Not our child, so there is no exit event and no status: poll the pid.
    const check = (): void => {
      if (isPidAlive(pid)) return;
      clearInterval(timer);
      exited = true;
      exitListeners.forEach((listener) => listener({ code: null, signal: null }));
    };
    let timer = setInterval(check, this.adoptedPollIntervalMs);
    timer.unref();
    let fast = false;
    return {
      pid,
      adopted: true,
      signal: (signal) => {
        if (exited) return;
        sendSignal(pid, signal);
        // A stop was asked for: notice the exit quickly, the shutdown deadline is short.
        if (!fast && this.adoptedPollIntervalMs > ADOPTED_STOP_POLL_INTERVAL_MS) {
          fast = true;
          clearInterval(timer);
          timer = setInterval(check, ADOPTED_STOP_POLL_INTERVAL_MS);
          timer.unref();
        }
      },
      onReady: () => {},
      onExit: (listener) => { exitListeners.push(listener); },
    };
  }
}
