import type { LogField } from "../local-log.js";
import { CONTROL_ID_ENV, forceKill, identifyProcess, isPidAlive, newControlId, parseControlMovedLine, processCommand, requestTermination, TERMINATED_BEFORE_HANDLER_EXIT_CODE, usesPipes, type ProcessControlSeams } from "../platform/process-control.js";
import { spawn } from "../platform/spawn.js";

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
  /** Windows only: the name it can be asked under, for the registry. It may change until the daemon is ready. */
  readonly controlId?: string | undefined;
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

export type DaemonRole = "primary" | "child";

export interface SpawnDaemonRequest {
  env: NodeJS.ProcessEnv;
}

/** The seam the supervisor spawns and adopts through; tests substitute fakes for it. */
export interface DaemonProcessLauncher {
  spawn(request: SpawnDaemonRequest): DaemonProcess;
  /** Watches a process this Host did not start. */
  attach(daemon: { pid: number; role: DaemonRole; controlId?: string | undefined }): DaemonProcess;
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

/** How often an adopted daemon is asked who it is, on Windows: in passing, and while it is being stopped. */
const IDENTITY_POLL_MS = 5_000;
const STOPPING_IDENTITY_POLL_MS = 500;
/** An adopted daemon's pipe is gone and its pid still runs: the rest of its exit takes no longer than this, or the pid is another program's. */
const EXIT_REMAINDER_MS = 500;
/** Asked right before a forced kill, which a stopping Host cannot put off. A hung daemon costs this long. */
const KILL_CHECK_TIMEOUT_MS = 200;

/** How the launcher reaches a daemon's shutdown on Windows. */
export interface DaemonControl extends ProcessControlSeams {
  /** The support folder's control key (`platform/control-key.ts`). */
  key?: () => string | undefined;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

/**
 * The stop requests of one daemon. POSIX delivers them as signals and reports them in the exit. On Windows SIGTERM is a request on the
 * daemon's control pipe and a killed process only leaves exit code 1, so this remembers what was asked and reports the exit the same
 * way (audit HP-02, HP-04).
 */
class StopRequests {
  private termination = false;
  private killedBy: NodeJS.Signals | undefined;

  constructor(private readonly daemon: { pid: number; role: DaemonRole; controlId: () => string | undefined }, private readonly control: DaemonControl) {}

  /** `killIfUnreachable`: the daemon is still starting, so one with no endpoint yet has no shutdown to run either. */
  send(signal: "SIGTERM" | "SIGKILL", killIfUnreachable: () => boolean): void {
    if (signal === "SIGKILL") {
      this.killedBy = "SIGKILL";
      forceKill(this.daemon.pid);
      return;
    }
    this.termination = true;
    const { pid, role, controlId } = this.daemon;
    const result = requestTermination({ role: "daemon", pid, controlId: controlId(), key: this.control.key?.() }, this.control);
    if (!(result instanceof Promise)) return;
    void result.then((outcome) => {
      // It gets no graceful stop: the forced kill after its grace is what ends it.
      if (outcome === "refused" || outcome === "unanswered") this.control.log?.("daemon stop request failed", { role, pid, outcome });
      if (outcome !== "no-endpoint" || this.killedBy || !killIfUnreachable()) return;
      this.killedBy = "SIGTERM";
      forceKill(pid);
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
    const role: DaemonRole = request.env.PICKY_AGENTD_MODE === "child" ? "child" : "primary";
    let controlId = usesPipes(this.control) ? newControlId() : undefined;
    const child = spawn(process.execPath, [...process.execArgv, this.entryPath], {
      env: controlId === undefined ? request.env : { ...request.env, [CONTROL_ID_ENV]: controlId },
      stdio: ["ignore", files?.stdout ?? "inherit", files?.stderr ?? "inherit", "pipe"],
      // libuv puts every child that is not detached into a job object Windows kills together with this process, and a daemon must
      // outlive its Host (audit HP-01). Detached means no console and a process group of its own; the stdio handles, the ready pipe
      // among them, are passed in the startup info either way.
      ...(usesPipes(this.control) ? { detached: true } : {}),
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
          const line = buffer.slice(0, newline);
          const port = parseListeningPort(line);
          if (controlId !== undefined) controlId = parseControlMovedLine(line) ?? controlId;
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
    const stops = new StopRequests({ pid, role, controlId: () => controlId }, this.control);
    child.on("exit", (code, signal) => finish(stops.exitSeen({ code, signal })));
    child.on("error", () => finish({ code: null, signal: null }));

    return {
      pid,
      adopted: false,
      get controlId() { return controlId; },
      signal: (signal) => { if (!exited && pid > 0) stops.send(signal, () => !exited && readyPort === undefined); },
      onReady: (listener) => {
        readyListeners.push(listener);
        if (readyPort !== undefined) listener(readyPort);
      },
      onExit: (listener) => { exitListeners.push(listener); },
    };
  }

  attach({ pid, role, controlId }: { pid: number; role: DaemonRole; controlId?: string | undefined }): DaemonProcess {
    const exitListeners: Array<(exit: ProcessExit) => void> = [];
    let exited = false;
    const stops = new StopRequests({ pid, role, controlId: () => controlId }, this.control);
    // Not our child, so there is no exit event and no status: poll the pid.
    const check = (): void => {
      if (isPidAlive(pid) && !watch?.isGone()) return;
      clearInterval(timer);
      exited = true;
      exitListeners.forEach((listener) => listener({ code: null, signal: null }));
    };
    const watch = usesPipes(this.control) ? new AdoptedIdentity({ pid, controlId }, this.control) : undefined;
    let timer = setInterval(check, this.adoptedPollIntervalMs);
    timer.unref();
    let fast = false;
    return {
      pid,
      adopted: true,
      controlId,
      signal: (signal) => {
        if (exited) return;
        watch?.stopping();
        if (watch && signal === "SIGKILL") {
          // Not our child, so the number may be another program's by now.
          void watch.isStillOurs().then((ours) => {
            if (exited) return;
            if (ours) stops.send(signal, () => false);
            else this.control.log?.("daemon not killed", { role, pid, reason: "its pid could not be shown to be the daemon's" });
          });
        } else {
          // One with no endpoint is on its way out, or its pid is another program's by now: not a reason to kill it.
          stops.send(signal, () => false);
        }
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

/**
 * Whether an adopted daemon still is the process behind its pid, on Windows, which gives a pid out again quickly. A daemon that had its
 * pipe and has it no more is gone, whatever runs under its number now.
 */
class AdoptedIdentity {
  private startedAt: string | undefined;
  private seen = false;
  private goneSince: number | undefined;
  private askedAt = 0;
  private asking = false;
  private pollMs = IDENTITY_POLL_MS;

  constructor(private readonly daemon: { pid: number; controlId?: string | undefined }, private readonly control: DaemonControl) {
    void this.ask();
  }

  stopping(): void {
    this.pollMs = STOPPING_IDENTITY_POLL_MS;
  }

  /** Called with every look at the pid; asks the daemon itself less often. */
  isGone(): boolean {
    if (!this.asking && Date.now() - this.askedAt >= this.pollMs) void this.ask();
    return this.goneSince !== undefined && Date.now() - this.goneSince >= EXIT_REMAINDER_MS;
  }

  async isStillOurs(): Promise<boolean> {
    await this.ask(KILL_CHECK_TIMEOUT_MS);
    return this.seen && this.goneSince === undefined;
  }

  private async ask(timeoutMs?: number): Promise<void> {
    this.asking = true;
    this.askedAt = Date.now();
    const identity = await identifyProcess({ role: "daemon", ...this.daemon, key: this.control.key?.() }, { ...this.control, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
    this.asking = false;
    const startedAt = typeof identity === "object" ? identity.startedAt : undefined;
    const ours = identity === "unanswered" || (startedAt !== undefined && (this.startedAt ?? startedAt) === startedAt);
    if (ours) {
      this.seen = true;
      this.startedAt ??= startedAt;
      this.goneSince = undefined;
    } else if (this.seen) {
      this.goneSince ??= Date.now();
    }
  }
}
