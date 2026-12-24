import { spawn } from "node:child_process";
import { forceKill, isPidAlive, processCommand, requestTermination, TERMINATED_BEFORE_HANDLER_EXIT_CODE, usesPipes, type ProcessControlSeams } from "../platform/process-control.js";

export { isPidAlive, processCommand };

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

/**
 * Whether a live pid is one of our daemons: its command line runs the daemon entry. A pid recorded
 * by an earlier Host may have been recycled by now, and only a process that passes this is ever
 * terminated without having answered `hello`.
 */
export function isDaemonProcess(pid: number, entryPath: string): boolean {
  return processCommand(pid)?.includes(entryPath) ?? false;
}

/** Whether a live pid runs a Host entry, of any build: `host/index.js` (built) or `host/index.ts` (tsx). */
export function isHostProcess(pid: number): boolean {
  return HOST_ENTRY.test(processCommand(pid) ?? "");
}

const HOST_ENTRY = /[/\\]host[/\\]index\.(?:js|ts)(?:\s|$)/;

/** How the launcher reaches a daemon's shutdown. The token is what a daemon's Windows endpoint asks for. */
export interface DaemonControl extends ProcessControlSeams {
  token?: string;
}

/**
 * The stop requests of one daemon. POSIX delivers them as signals and reports them in the exit. On Windows SIGTERM is a request on the
 * daemon's control pipe and a killed process only leaves exit code 1, so this remembers what was asked and reports the exit the same
 * way (audit HP-02, HP-04).
 */
class StopRequests {
  private termination = false;
  private killedBy: NodeJS.Signals | undefined;

  constructor(private readonly pid: number, private readonly control: DaemonControl) {}

  /** `killIfUnreachable`: the daemon is still starting, so one with no endpoint yet has no shutdown to run either. */
  send(signal: "SIGTERM" | "SIGKILL", killIfUnreachable: () => boolean): void {
    if (signal === "SIGKILL") {
      this.killedBy = "SIGKILL";
      forceKill(this.pid);
      return;
    }
    this.termination = true;
    const result = requestTermination({ role: "daemon", pid: this.pid, token: this.control.token ?? "" }, this.control);
    if (!(result instanceof Promise)) return;
    void result.then((outcome) => {
      if (outcome !== "no-endpoint" || this.killedBy || !killIfUnreachable()) return;
      this.killedBy = "SIGTERM";
      forceKill(this.pid);
    });
  }

  exitSeen(exit: ProcessExit): ProcessExit {
    if (!usesPipes(this.control)) return exit;
    if (this.termination && exit.code === TERMINATED_BEFORE_HANDLER_EXIT_CODE) return { code: null, signal: "SIGTERM" };
    return this.killedBy && (exit.code === 1 || exit.signal) ? { code: null, signal: this.killedBy } : exit;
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
    private readonly control: DaemonControl = {},
  ) {}

  spawn(request: SpawnDaemonRequest): DaemonProcess {
    // stdout and stderr are the Host's own, or the log files a background Host opened, so daemon logs reach the same place whether or
    // not this Host is still alive. Readiness comes back over the extra pipe.
    const files = this.outputFiles?.();
    const child = spawn(process.execPath, [...process.execArgv, this.entryPath], {
      env: request.env,
      stdio: ["ignore", files?.stdout ?? "inherit", files?.stderr ?? "inherit", "pipe"],
      // libuv puts every child that is not detached into a job object Windows kills together with this process, and a daemon must
      // outlive its Host (audit HP-01). Detached means no console and a process group of its own; the stdio handles, the ready pipe
      // among them, are passed in the startup info either way.
      ...(usesPipes(this.control) ? { detached: true, windowsHide: true } : {}),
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
    const pid = child.pid ?? 0;
    const stops = new StopRequests(pid, this.control);
    child.on("exit", (code, signal) => finish(stops.exitSeen({ code, signal })));
    child.on("error", () => finish({ code: null, signal: null }));

    return {
      pid,
      adopted: false,
      signal: (signal) => { if (!exited && pid > 0) stops.send(signal, () => !exited && readyPort === undefined); },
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
    const stops = new StopRequests(pid, this.control);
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
        // One with no endpoint is on its way out, or its pid is another program's by now: not a reason to kill it.
        stops.send(signal, () => false);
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
