import { createRequire } from "node:module";
import { extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { LogField } from "../../local-log.js";
import { hasSignalableProcessGroups } from "../../platform/process-control.js";
import { killProcessTree, type StartedBetween } from "../../platform/process-tree.js";
import type { RepositoryRemoteAction } from "./repository-service.js";
import type { RepositoryQuery } from "./repository-types.js";
import type { AnswerStats, FromWorkerMessage, ToWorkerMessage } from "./worker-messages.js";

/**
 * The Host's one repository worker thread, shared by every client (docs/multi-platform-plan.md 7.2 decision 1, step 3a-3).
 *
 * It starts on the first query and stops after `idleMs` with nothing in flight. It owns the `ProcessRunner` and the service:
 * the main thread never runs git, reads a repository file, parses, or serializes a document. If the worker dies (a crash, the
 * heap limit), every query in flight fails and the next query starts a new worker, so a repository failure never reaches the
 * Host's relaying. On shutdown the worker ends every git process group first (`shutdown`), then it is terminated.
 */

/** A query's answer, part by part (`worker-messages.ts`). */
export interface AnswerPart {
  part: number;
  final: boolean;
  body: string;
  /** On the final part. */
  fingerprint?: string;
  /** On the final part. */
  stats?: AnswerStats;
}

export interface AnswerSink {
  part(part: AnswerPart): void;
  /** The query will not be answered: the worker failed or stopped, or the query broke it. No more parts follow. */
  failed(): void;
}

export interface QueryHandle {
  /** Asks for the next part. Call it after the previous part has been handed to the client's socket. */
  next(): void;
  /** Ends the query without telling the sink. */
  cancel(): void;
}

/** The end of a push or pull. */
export interface RemoteOutcome {
  /** -1 when git could not run, timed out, or was ended. */
  exitCode: number;
  /** git's own text. It can hold remote URLs: never log it. */
  output: string;
  durationMs: number;
}

export interface RemoteSink {
  result(outcome: RemoteOutcome): void;
  /** The run was cut short: the worker died or the Host shut down. */
  failed(): void;
}

/** What the relay's per-connection query code needs from the worker host. */
export interface RepositoryQueryRunner {
  start(request: { cwd: string; query: RepositoryQuery; fingerprintOnly: boolean }, sink: AnswerSink): QueryHandle;
  /**
   * `git push` or `git pull`. There is no handle: nothing but the Host's shutdown ends it (a push cut halfway is worse than a
   * result nobody reads), and the worker is kept alive while it runs.
   */
  runRemote(request: { cwd: string; action: RepositoryRemoteAction }, sink: RemoteSink): void;
}

/**
 * The worker's heap. The largest answer is a 64 MiB document (`MAX_DOCUMENT_BYTES`, twice the largest diff measured): git's output
 * (capped at 64 MiB) is parsed into objects several times its size, and the text is built from a second copy of them while both are
 * alive, at two bytes a character when a name is not Latin-1. 1 GiB holds that with room, and a runaway query ends the worker, not
 * the Host (the Host's own heap is not shared with it).
 */
export const WORKER_MAX_HEAP_MB = 1024;
export const DEFAULT_WORKER_IDLE_MS = 60_000;
/** After this the worker is terminated even if a git process group has not ended yet. */
export const DEFAULT_SHUTDOWN_WAIT_MS = 1_000;
/** Time between SIGTERM and SIGKILL for the git processes a dead worker left behind (the runner's own grace). */
export const ORPHAN_KILL_GRACE_MS = 500;

export interface RepositoryWorkerHostOptions {
  /** Time with nothing in flight before the worker stops. */
  idleMs?: number;
  maxHeapMb?: number;
  /** The app support folder, so the worker's `gh` is the one the GitHub connector finds, the downloaded copy included (`github/gh-locator.ts`). */
  appSupportDir?: string;
  log?: (event: string, fields?: Record<string, LogField>) => void;
  /** Test hook: the worker that was just started. */
  onWorkerStarted?: (worker: Worker) => void;
}

type Inflight = { kind: "query"; sink: AnswerSink } | { kind: "remote"; sink: RemoteSink };

export class RepositoryWorkerHost implements RepositoryQueryRunner {
  private worker: Worker | undefined;
  private readonly inflight = new Map<number, Inflight>();
  private nextId = 0;
  private idleTimer: NodeJS.Timeout | undefined;
  /** The git process groups the current worker started and has not reported ended: the leader's pid, and when it was started. */
  private runningGroups = new Map<number, StartedBetween>();
  private stopped = false;
  private readonly idleMs: number;
  private readonly maxHeapMb: number;

  constructor(private readonly options: RepositoryWorkerHostOptions = {}) {
    this.idleMs = options.idleMs ?? DEFAULT_WORKER_IDLE_MS;
    this.maxHeapMb = options.maxHeapMb ?? WORKER_MAX_HEAP_MB;
  }

  /** Queries that have not ended. */
  get inFlight(): number {
    return this.inflight.size;
  }

  get running(): boolean {
    return this.worker !== undefined;
  }

  start(request: { cwd: string; query: RepositoryQuery; fingerprintOnly: boolean }, sink: AnswerSink): QueryHandle {
    const id = (this.nextId += 1);
    if (this.stopped) {
      queueMicrotask(() => sink.failed());
      return { next: () => {}, cancel: () => {} };
    }
    this.clearIdleTimer();
    let worker: Worker;
    try {
      worker = this.ensureWorker();
    } catch (error) {
      this.options.log?.("repository worker start failed", { message: error instanceof Error ? error.message : String(error) });
      queueMicrotask(() => sink.failed());
      return { next: () => {}, cancel: () => {} };
    }
    this.inflight.set(id, { kind: "query", sink });
    worker.postMessage({ type: "query", id, ...request } satisfies ToWorkerMessage);
    return {
      next: () => {
        if (this.inflight.has(id)) this.worker?.postMessage({ type: "next", id } satisfies ToWorkerMessage);
      },
      cancel: () => {
        if (!this.inflight.delete(id)) return;
        this.worker?.postMessage({ type: "cancel", id } satisfies ToWorkerMessage);
        this.armIdleTimer();
      },
    };
  }

  runRemote(request: { cwd: string; action: RepositoryRemoteAction }, sink: RemoteSink): void {
    const id = (this.nextId += 1);
    if (this.stopped) {
      queueMicrotask(() => sink.failed());
      return;
    }
    this.clearIdleTimer();
    let worker: Worker;
    try {
      worker = this.ensureWorker();
    } catch (error) {
      this.options.log?.("repository worker start failed", { message: error instanceof Error ? error.message : String(error) });
      queueMicrotask(() => sink.failed());
      return;
    }
    this.inflight.set(id, { kind: "remote", sink });
    worker.postMessage({ type: "remote", id, ...request } satisfies ToWorkerMessage);
  }

  /**
   * Host shutdown: queries in flight fail, the worker ends every git process group, and it is terminated after at most `waitMs`.
   * Later queries fail at once.
   */
  async shutdown(waitMs: number = DEFAULT_SHUTDOWN_WAIT_MS): Promise<void> {
    this.stopped = true;
    this.clearIdleTimer();
    this.failAll();
    const worker = this.worker;
    this.worker = undefined;
    if (worker) await this.stopWorker(worker, waitMs);
  }

  // MARK: Worker

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = createRepositoryWorker(this.maxHeapMb, this.options.appSupportDir);
    worker.unref();
    worker.on("message", (message: FromWorkerMessage) => this.handle(worker, message));
    worker.on("error", (error) => this.workerGone(worker, `error: ${error.message}`));
    worker.on("exit", (code) => this.workerGone(worker, `exit ${code}`));
    this.worker = worker;
    this.runningGroups = new Map();
    this.options.log?.("repository worker started", { maxHeapMb: this.maxHeapMb });
    this.options.onWorkerStarted?.(worker);
    return worker;
  }

  private handle(worker: Worker, message: FromWorkerMessage): void {
    if (worker !== this.worker || message.type === "stopped") return;
    if (message.type === "processStarted") {
      this.runningGroups.set(message.pid, message.started);
      return;
    }
    if (message.type === "processEnded") {
      this.runningGroups.delete(message.pid);
      return;
    }
    const entry = this.inflight.get(message.id);
    if (!entry) return;
    if (message.type === "failed") {
      this.inflight.delete(message.id);
      this.options.log?.("repository query failed in the worker", { message: message.message });
      entry.sink.failed();
      this.armIdleTimer();
      return;
    }
    if (message.type === "remoteResult") {
      this.inflight.delete(message.id);
      if (entry.kind === "remote") entry.sink.result({ exitCode: message.exitCode, output: message.output, durationMs: message.durationMs });
      this.armIdleTimer();
      return;
    }
    // A part answers a query, never a push or pull.
    if (entry.kind !== "query") return;
    if (message.final) this.inflight.delete(message.id);
    entry.sink.part({
      part: message.part,
      final: message.final,
      body: message.body,
      ...(message.fingerprint === undefined ? {} : { fingerprint: message.fingerprint }),
      ...(message.stats === undefined ? {} : { stats: message.stats }),
    });
    if (message.final) this.armIdleTimer();
  }

  /** The worker ended without being asked to (`error` is followed by `exit`; the first one counts). */
  private workerGone(worker: Worker, reason: string): void {
    if (worker !== this.worker) return;
    this.worker = undefined;
    this.clearIdleTimer();
    this.options.log?.("repository worker ended", { reason, inFlight: this.inflight.size, runningGroups: this.runningGroups.size });
    this.failAll();
    this.endOrphanedGroups();
  }

  /**
   * The OS ended the worker without a shutdown, so nobody ended its git processes: they are children of this process and
   * would run until their own timeout, or forever. Only groups whose leader was not reported exited are signaled, so a pid
   * the system has since given to someone else is never touched.
   */
  private endOrphanedGroups(): void {
    const groups = [...this.runningGroups];
    this.runningGroups = new Map();
    if (groups.length === 0) return;
    signalGroups(groups, "SIGTERM");
    // Without groups that ended the whole trees already.
    if (!hasSignalableProcessGroups()) return;
    const timer = setTimeout(() => signalGroups(groups, "SIGKILL"), ORPHAN_KILL_GRACE_MS);
    timer.unref();
  }

  private failAll(): void {
    const ended = [...this.inflight.values()];
    this.inflight.clear();
    for (const entry of ended) entry.sink.failed();
  }

  // MARK: Idle

  private armIdleTimer(): void {
    if (this.inflight.size > 0 || !this.worker || this.stopped) return;
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => this.stopWhenIdle(), this.idleMs);
    this.idleTimer.unref();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private stopWhenIdle(): void {
    this.idleTimer = undefined;
    const worker = this.worker;
    if (!worker || this.inflight.size > 0) return;
    // A query that arrives from now on starts a new worker.
    this.worker = undefined;
    this.options.log?.("repository worker stopped", { reason: "idle" });
    void this.stopWorker(worker, DEFAULT_SHUTDOWN_WAIT_MS);
  }

  /** Asks the worker to end its git processes, then terminates it; at most `waitMs` is spent waiting for the first. */
  private async stopWorker(worker: Worker, waitMs: number): Promise<void> {
    const stopped = new Promise<void>((resolve) => {
      worker.on("message", (message: FromWorkerMessage) => { if (message.type === "stopped") resolve(); });
      worker.once("exit", () => resolve());
      worker.once("error", () => resolve());
    });
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); timer.unref(); });
    worker.postMessage({ type: "shutdown" } satisfies ToWorkerMessage);
    await Promise.race([stopped, bound]);
    if (timer) clearTimeout(timer);
    await worker.terminate();
  }
}

function signalGroups(groups: ReadonlyArray<readonly [number, StartedBetween]>, signal: NodeJS.Signals): void {
  for (const [pid, startedAt] of groups) void killProcessTree(pid, { signal, startedAt, gitShell: true });
}

/**
 * Starts the worker for the entry next to this module. The packaged Host runs compiled JavaScript and starts it directly. Under
 * tsx (the dev Host, the tests) a worker does not inherit tsx's loader hooks, so a relative `.js` import of a `.ts` file fails in
 * it: the worker first registers tsx itself, then imports the TypeScript entry.
 */
function createRepositoryWorker(maxHeapMb: number, appSupportDir: string | undefined): Worker {
  const extension = extname(fileURLToPath(import.meta.url));
  const entry = new URL(`./repository-worker${extension}`, import.meta.url);
  const resourceLimits = { maxOldGenerationSizeMb: maxHeapMb, maxYoungGenerationSizeMb: 32 };
  if (extension !== ".ts") return new Worker(entry, { resourceLimits, workerData: { appSupportDir } });
  const tsxApi = pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm/api")).href;
  const bootstrap = [
    'const { workerData } = require("node:worker_threads");',
    "(async () => {",
    "  (await import(workerData.tsxApi)).register();",
    "  await import(workerData.entry);",
    "})().catch((error) => setImmediate(() => { throw error; }));",
  ].join("\n");
  return new Worker(bootstrap, { eval: true, workerData: { tsxApi, entry: entry.href, appSupportDir }, resourceLimits });
}
