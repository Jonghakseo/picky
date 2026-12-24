import type { ChildProcess } from "node:child_process";
import { copyEnvironment, pathOf, setEnvironmentValue, setPath } from "../../platform/env.js";
import { hasSignalableProcessGroups } from "../../platform/process-control.js";
import { killProcessTree, type StartedBetween } from "../../platform/process-tree.js";
import { spawn } from "../../platform/spawn.js";
import { extraToolDirectories } from "../../platform/tool-path.js";
import { withExtraDirectories } from "../github/gh-environment.js";
import { locateGhSync } from "../github/gh-locator.js";

/**
 * Starts every `git` and `gh` process the Host runs for review, with the guarantees the Mac app's
 * Swift code gave until step 3a-3c deleted it (`PickyGitRepositoryStatus.runProcessWithTimeoutData` and its queues):
 * a wall-clock timeout, SIGTERM then SIGKILL, a drain that cannot hang on a pipe someone else holds,
 * and a fixed number of processes at once per lane.
 *
 * This module is loaded inside a worker thread: keep it free of Host routing imports.
 */

/** Which queue a request waits in. The widths are the Swift queues' (`maxConcurrentOperationCount = 2`). */
export type ProcessLane =
  /** HUD chip probes (Swift: `subprocessQueue`). */
  | "summary"
  /**
   * The PR badge's `gh pr list`. Swift ran it in `subprocessQueue` with the chip probes; a call that waits seconds on GitHub then held
   * one of the chips' two places, so after a restart, when every card asks at once, the chips waited for GitHub.
   */
  | "pullRequest"
  /** The review window's loads (Swift: `PickyReviewLiveLoader.queue`). */
  | "review"
  /** User-initiated push and pull (Swift: `userInitiatedSubprocessQueue`). */
  | "remote";

export const LANE_WIDTH: Readonly<Record<ProcessLane, number>> = { summary: 2, pullRequest: 2, review: 2, remote: 2 };

/** The deleted Swift code's budgets: `subprocessTimeout`, `PickyReviewGitService.commandTimeout`, `userInitiatedSubprocessTimeout` (and, below, the PR badge's own). */
export const SUMMARY_TIMEOUT_MS = 5_000;
export const REVIEW_TIMEOUT_MS = 30_000;
export const REMOTE_TIMEOUT_MS = 300_000;
/** `gh pr list` may make a network call, so it gets more than the local git probes: Swift's `PickyGitHubPullRequestStatus.subprocessTimeout`. */
export const PULL_REQUEST_TIMEOUT_MS = 6_000;

export const DEFAULT_MAX_STDOUT_BYTES = 64 * 1024 * 1024;
export const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;

export interface ProcessRequest {
  lane: ProcessLane;
  /** `/usr/bin/find` is the macOS folder walk (`platform/plain-folder-walk.ts`), run in `cwd`. */
  command: "git" | "gh" | "/usr/bin/find";
  /**
   * Arguments after the command. For `git` the runner prepends `-C <cwd>` (as Swift does), so a
   * folder that is gone is a git failure (exit 128), not a spawn failure.
   */
  args: readonly string[];
  cwd: string;
  timeoutMs: number;
  /** Stdout past this many bytes ends the process and sets `outputTruncated`. */
  maxStdoutBytes?: number;
  /**
   * Ends the process once stdout holds more than `count` records ended by the byte `separator`, and sets `outputTruncated`.
   * For a listing that only keeps its first records, so the program stops walking instead of printing everything.
   */
  maxStdoutRecords?: { separator: number; count: number };
  /** Stderr past this many bytes is dropped; it never ends the process. */
  maxStderrBytes?: number;
  /**
   * Adds `GIT_OPTIONAL_LOCKS=0` so a background probe does not refresh the index under a foreground
   * git command. Default true; push and pull pass false to run with an unchanged environment.
   */
  disablesOptionalLocks?: boolean;
  /** Added to the environment; an `undefined` value removes the variable. For tests. */
  env?: Readonly<Record<string, string | undefined>>;
  signal?: AbortSignal;
}

export interface ProcessResult {
  /** Null when a signal ended the process, or when it never started. Windows has no signals: a process the runner ended there has exit code 1. */
  exitCode: number | null;
  /** Always null on Windows for a process the runner ended. Ask `timedOut`, `cancelled`, and `outputTruncated` why it ended. */
  signal: NodeJS.Signals | null;
  stdout: Uint8Array;
  /** Decoded leniently; at most `maxStderrBytes` of the start of it. */
  stderr: string;
  timedOut: boolean;
  /** The caller's signal aborted, or `killAll` ran. A request cancelled while queued never started. */
  cancelled: boolean;
  outputTruncated: boolean;
  /** The process could not start (for example `gh` is not installed). The other fields are empty. */
  spawnError?: string;
}

export interface ProcessRunnerOptions {
  /** Time between SIGTERM and SIGKILL. Default 500 ms, Swift's. On Windows the first request already ends the whole tree. */
  killGraceMs?: number;
  /** Time a closed process may keep its pipes open before the runner stops waiting. Default 500 ms. */
  drainGraceMs?: number;
  /** Read at each start, so it follows the process environment. */
  baseEnv?: () => NodeJS.ProcessEnv;
  /** Directories appended to `PATH` when missing from it. Default: `extraToolDirectories()`, asked at each start. For tests. */
  extraPathDirectories?: readonly string[];
  /**
   * The app support folder, where the `gh` Picky downloaded lives. `gh` is started from the binary the GitHub connector's locator
   * finds (`github/gh-locator.ts`), so the PR badge and the connector card run the same one; without the folder only the `PATH`
   * and the extra directories are searched.
   */
  appSupportDir?: string;
  /**
   * Called with the pid of each process group (on Windows: process tree) the runner starts, and again when its leader has exited. The
   * repository worker passes these to the Host's main thread, which ends the groups still running if the worker dies. `started` tells
   * the process from a later one with its pid.
   */
  onGroupStarted?: (pid: number, started: StartedBetween) => void;
  onGroupEnded?: (pid: number) => void;
}

/** Node's clock and the start time the system keeps for a process are read in different ways. */
const CLOCK_MARGIN_MS = 1_000;

type EndReason = "timedOut" | "cancelled" | "outputTruncated";

interface QueuedJob {
  request: ProcessRequest;
  resolve: (result: ProcessResult) => void;
  /** Present once the job has started. */
  live?: LiveProcess;
  removeAbortListener: () => void;
}

interface LiveProcess {
  end(reason: EndReason): void;
  done: Promise<ProcessResult>;
}

interface Lane {
  width: number;
  running: number;
  queue: QueuedJob[];
}

export class ProcessRunner {
  private readonly lanes: Record<ProcessLane, Lane> = {
    summary: { width: LANE_WIDTH.summary, running: 0, queue: [] },
    pullRequest: { width: LANE_WIDTH.pullRequest, running: 0, queue: [] },
    review: { width: LANE_WIDTH.review, running: 0, queue: [] },
    remote: { width: LANE_WIDTH.remote, running: 0, queue: [] },
  };
  private readonly live = new Set<LiveProcess>();
  private readonly killGraceMs: number;
  private readonly drainGraceMs: number;
  private readonly baseEnv: () => NodeJS.ProcessEnv;
  private readonly extraPathDirectories: readonly string[] | undefined;
  private readonly appSupportDir: string | undefined;
  private readonly onGroupStarted: ((pid: number, started: StartedBetween) => void) | undefined;
  private readonly onGroupEnded: ((pid: number) => void) | undefined;

  constructor(options: ProcessRunnerOptions = {}) {
    this.killGraceMs = options.killGraceMs ?? 500;
    this.drainGraceMs = options.drainGraceMs ?? 500;
    this.baseEnv = options.baseEnv ?? (() => process.env);
    this.extraPathDirectories = options.extraPathDirectories;
    this.appSupportDir = options.appSupportDir;
    this.onGroupStarted = options.onGroupStarted;
    this.onGroupEnded = options.onGroupEnded;
  }

  /** Never rejects: every outcome, including a failed start, is a result. */
  run(request: ProcessRequest): Promise<ProcessResult> {
    return new Promise<ProcessResult>((resolve) => {
      const { signal } = request;
      if (signal?.aborted) {
        resolve(emptyResult({ cancelled: true }));
        return;
      }
      const job: QueuedJob = { request, resolve, removeAbortListener: () => {} };
      if (signal) {
        const onAbort = () => this.cancel(job);
        signal.addEventListener("abort", onAbort, { once: true });
        job.removeAbortListener = () => signal.removeEventListener("abort", onAbort);
      }
      const lane = this.lanes[request.lane];
      lane.queue.push(job);
      this.pump(lane);
    });
  }

  /**
   * For Host shutdown: drops every queued request, ends every live process group (SIGTERM, then
   * SIGKILL), and resolves when they are gone. The runner stays usable afterwards.
   */
  async killAll(): Promise<void> {
    for (const lane of Object.values(this.lanes)) {
      for (const job of lane.queue.splice(0)) this.settleQueued(job);
    }
    const ending = [...this.live];
    for (const process of ending) process.end("cancelled");
    await Promise.all(ending.map((process) => process.done));
  }

  private cancel(job: QueuedJob): void {
    if (job.live) {
      job.live.end("cancelled");
      return;
    }
    const queue = this.lanes[job.request.lane].queue;
    const index = queue.indexOf(job);
    if (index < 0) return;
    queue.splice(index, 1);
    this.settleQueued(job);
  }

  private settleQueued(job: QueuedJob): void {
    job.removeAbortListener();
    job.resolve(emptyResult({ cancelled: true }));
  }

  private pump(lane: Lane): void {
    while (lane.running < lane.width) {
      const job = lane.queue.shift();
      if (!job) return;
      lane.running += 1;
      const live = this.start(job.request);
      job.live = live;
      this.live.add(live);
      void live.done.then((result) => {
        this.live.delete(live);
        lane.running -= 1;
        job.removeAbortListener();
        job.resolve(result);
        this.pump(lane);
      });
    }
  }

  private start(request: ProcessRequest): LiveProcess {
    let ended: ((reason: EndReason) => void) | undefined;
    const done = new Promise<ProcessResult>((resolve) => {
      ended = this.launch(request, resolve);
    });
    return { end: (reason) => ended?.(reason), done };
  }

  /** Spawns the process and returns the function that ends it; `resolve` is called exactly once. */
  private launch(request: ProcessRequest, resolve: (result: ProcessResult) => void): (reason: EndReason) => void {
    const maxStdout = request.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
    const maxStderr = request.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;

    let child: ChildProcess;
    let spawnedFrom: number;
    try {
      const env = this.environment(request);
      spawnedFrom = Date.now();
      child = spawn(this.executable(request.command, env), spawnArguments(request), {
        // Swift passes `git -C <cwd>` and leaves the working folder alone; `gh` and `find` have no such flag.
        cwd: request.command === "git" ? undefined : request.cwd,
        env,
        detached: hasSignalableProcessGroups(),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve(emptyResult({ spawnError: describeError(error) }));
      return () => {};
    }

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let endReason: EndReason | undefined;
    let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    let spawnError: string | undefined;
    let settled = false;
    let ending: Promise<unknown> | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let drainTimer: NodeJS.Timeout | undefined;
    let backstopTimer: NodeJS.Timeout | undefined;

    const signalGroup = (signal: NodeJS.Signals) => killProcessTree(child, { signal, gitShell: request.command === "git" });

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      clearTimeout(drainTimer);
      clearTimeout(backstopTimer);
      // A group we ended must not outlive its result, even a member that ignored SIGTERM while its leader
      // exited. The signal cannot reach another group: the kernel keeps a group's number while any member
      // lives, and once none does it gives the number out again only after the pid counter wraps around.
      if (endReason && hasSignalableProcessGroups()) void signalGroup("SIGKILL");
      // A grandchild outside the group may still hold the pipes; stop reading them.
      child.stdout?.destroy();
      child.stderr?.destroy();
      const result: ProcessResult = {
        exitCode: exit?.code ?? null,
        signal: exit?.signal ?? null,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut: endReason === "timedOut",
        cancelled: endReason === "cancelled",
        outputTruncated: endReason === "outputTruncated",
        ...(spawnError === undefined ? {} : { spawnError }),
      };
      // On Windows the leader can be gone before the rest of its tree is; the caller may end this process once it has the result.
      if (ending) void ending.then(() => resolve(result));
      else resolve(result);
    };

    const end = (reason: EndReason) => {
      if (settled || exit || endReason) return;
      endReason = reason;
      clearTimeout(timeoutTimer);
      ending = signalGroup("SIGTERM");
      killTimer = setTimeout(() => {
        // Without groups the first request ends everything. It is a program there, which a busy machine can take longer over than the grace.
        if (hasSignalableProcessGroups()) void signalGroup("SIGKILL");
        void ending?.then(() => {
          // If even SIGKILL produces no exit event, stop waiting for one.
          if (!settled) backstopTimer = setTimeout(finish, this.killGraceMs);
        });
      }, this.killGraceMs);
    };

    const recordCap = request.maxStdoutRecords;
    let stdoutRecords = 0;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (endReason === "outputTruncated") return;
      const room = maxStdout - stdoutBytes;
      const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
      stdoutChunks.push(kept);
      stdoutBytes += kept.length;
      if (recordCap) {
        for (let at = kept.indexOf(recordCap.separator); at >= 0; at = kept.indexOf(recordCap.separator, at + 1)) stdoutRecords += 1;
      }
      if (chunk.length > room || (recordCap !== undefined && stdoutRecords > recordCap.count)) end("outputTruncated");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const room = maxStderr - stderrBytes;
      if (room <= 0) return;
      stderrChunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      stderrBytes += Math.min(chunk.length, room);
    });
    // The streams are done and the process is gone: nothing more can arrive.
    child.on("close", finish);
    child.on("exit", (code, signal) => {
      exit = { code, signal };
      if (child.pid !== undefined) this.onGroupEnded?.(child.pid);
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      // The pipes normally close with the process. Something outside its group may hold them open.
      drainTimer = setTimeout(finish, this.drainGraceMs);
    });
    child.on("error", (error) => {
      // A start failure never emits `exit`. Any later error (a failed kill) leaves the outcome alone.
      if (child.pid !== undefined) return;
      spawnError = describeError(error);
      finish();
    });

    if (child.pid !== undefined) {
      this.onGroupStarted?.(child.pid, { from: spawnedFrom - CLOCK_MARGIN_MS, to: Date.now() + CLOCK_MARGIN_MS });
      timeoutTimer = setTimeout(() => end("timedOut"), request.timeoutMs);
    }
    return end;
  }

  /** `gh` is the binary the connector's locator finds in the environment the process gets; a `gh` it does not find fails to start like any missing command. */
  private executable(command: ProcessRequest["command"], env: NodeJS.ProcessEnv): string {
    if (command !== "gh") return command;
    const located = locateGhSync({ pathValue: pathOf(env), extraDirectories: [], appSupportDir: this.appSupportDir });
    return located?.path ?? command;
  }

  private environment(request: ProcessRequest): NodeJS.ProcessEnv {
    // In the repository worker `process.env` is a plain copy, where Windows' `Path` is not found as `PATH`.
    const env = copyEnvironment(this.baseEnv());
    if (request.disablesOptionalLocks ?? true) setEnvironmentValue(env, "GIT_OPTIONAL_LOCKS", "0");
    for (const [key, value] of Object.entries(request.env ?? {})) setEnvironmentValue(env, key, value);
    setPath(env, withExtraDirectories(pathOf(env), this.extraPathDirectories ?? extraToolDirectories()));
    return env;
  }
}

function spawnArguments(request: ProcessRequest): string[] {
  return request.command === "git" ? ["-C", request.cwd, ...request.args] : [...request.args];
}

function emptyResult(overrides: Partial<ProcessResult>): ProcessResult {
  return {
    exitCode: null,
    signal: null,
    stdout: new Uint8Array(0),
    stderr: "",
    timedOut: false,
    cancelled: false,
    outputTruncated: false,
    ...overrides,
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
