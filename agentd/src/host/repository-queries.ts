import type { LogField } from "../local-log.js";
import type { QueryRepositoryCommand, RunRepositoryRemoteCommand } from "./repository-protocol.js";
import type { AnswerPart, QueryHandle, RepositoryQueryRunner } from "./repository/repository-worker-host.js";

/**
 * One client connection's repository queries (docs/multi-platform-plan.md 7.2 decision 3, step 3a-3). It starts a query on the
 * Host's worker, sends each part of the answer to this client only, and paces the parts: the next one is asked for only when the
 * client's socket holds less than `HANDOFF_BYTES`, so frames of other sessions interleave between parts and an answer can never fill
 * the 64 MiB backlog at which the relay closes a slow client.
 *
 * The command's own id is the correlation id. A client that disconnects (`stop`) or sends `cancelRepositoryQuery` ends its queries:
 * the worker ends their git processes and no more parts are sent.
 *
 * A push or pull (`remote`, step 3a-4) is different: nothing of the client's ends it. It runs to its end when the client
 * disconnects, sends `cancelRepositoryQuery`, or stops registering the capability (`stop` only marks it abandoned, so its result
 * is dropped), because a push cut halfway is worse than a result nobody reads. Only the Host's shutdown ends it.
 *
 * Logs name the command id, the query kind or the action, sizes, exit codes, and timings. Never a body, a path, file content, or
 * the output of a push or pull (it can hold remote URLs).
 */

/** The next part is asked for while the client's socket holds less than this (two parts of the largest ASCII size). */
export const HANDOFF_BYTES = 1024 * 1024;
const DEFAULT_POLL_MS = 5;
/** A client that has not taken the previous part for this long is given up on: its query ends with an error. */
const DEFAULT_STALL_MS = 60_000;

export interface RepositoryClientConnection {
  /** Sends an event of the Host to the client (the relay adds the envelope). */
  sendEvent(body: Record<string, unknown>): void;
  sendError(commandId: string, code: string, message: string): void;
  bufferedAmount(): number;
}

export interface RepositoryClientQueriesOptions {
  pollMs?: number;
  stallMs?: number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

interface ActiveQuery {
  commandId: string;
  kind: string;
  fingerprintOnly: boolean;
  startedAt: number;
  parts: number;
  handle?: QueryHandle;
  pacing?: NodeJS.Timeout;
  /** When the client first did not take the part that was sent. */
  waitingSince?: number;
}

interface ActiveRemote {
  commandId: string;
  action: string;
  startedAt: number;
  /** The client went away or stopped taking repository answers: the run goes on, its result is dropped. */
  abandoned: boolean;
}

export class RepositoryClientQueries {
  private readonly active = new Map<string, ActiveQuery>();
  private readonly remotes = new Map<string, ActiveRemote>();
  private readonly pollMs: number;
  private readonly stallMs: number;

  constructor(
    private readonly runner: RepositoryQueryRunner,
    private readonly client: RepositoryClientConnection,
    private readonly options: RepositoryClientQueriesOptions = {},
  ) {
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    this.stallMs = options.stallMs ?? DEFAULT_STALL_MS;
  }

  query(command: QueryRepositoryCommand): void {
    if (this.isRunning(command.id)) {
      this.client.sendError(command.id, "invalidCommand", "A repository query with this id is already running.");
      return;
    }
    const entry: ActiveQuery = {
      commandId: command.id,
      kind: command.query.kind,
      fingerprintOnly: command.fingerprintOnly === true,
      startedAt: Date.now(),
      parts: 0,
    };
    // Registered before the runner starts, so an answer that fails at once still finds its entry.
    this.active.set(command.id, entry);
    entry.handle = this.runner.start(
      { cwd: command.cwd, query: command.query, fingerprintOnly: entry.fingerprintOnly },
      {
        part: (part) => this.deliver(entry, part),
        failed: () => this.fail(entry, "The repository service is not available."),
      },
    );
  }

  /** `git push` or `git pull`; see the header for what ends it. */
  remote(command: RunRepositoryRemoteCommand): void {
    if (this.isRunning(command.id)) {
      this.client.sendError(command.id, "invalidCommand", "A repository query with this id is already running.");
      return;
    }
    const entry: ActiveRemote = { commandId: command.id, action: command.action, startedAt: Date.now(), abandoned: false };
    this.remotes.set(command.id, entry);
    this.runner.runRemote(
      { cwd: command.cwd, action: command.action },
      {
        result: (outcome) => {
          this.remotes.delete(entry.commandId);
          this.options.log?.("repository remote finished", {
            commandId: entry.commandId,
            action: entry.action,
            exitCode: outcome.exitCode,
            outputBytes: Buffer.byteLength(outcome.output),
            workerMs: outcome.durationMs,
            totalMs: Date.now() - entry.startedAt,
            delivered: !entry.abandoned,
          });
          if (entry.abandoned) return;
          this.client.sendEvent({ type: "repositoryRemoteResult", commandId: entry.commandId, exitCode: outcome.exitCode, output: outcome.output });
        },
        failed: () => {
          this.remotes.delete(entry.commandId);
          this.options.log?.("repository remote failed", { commandId: entry.commandId, action: entry.action, totalMs: Date.now() - entry.startedAt, delivered: !entry.abandoned });
          if (!entry.abandoned) this.client.sendError(entry.commandId, "repositoryUnavailable", "The repository service is not available.");
        },
      },
    );
  }

  cancel(commandId: string): void {
    const entry = this.active.get(commandId);
    if (entry) this.end(entry, "repository query cancelled");
  }

  /** The connection is gone, or the client no longer takes repository answers. */
  stop(): void {
    for (const entry of [...this.active.values()]) this.end(entry, "repository query cancelled", { reason: "client gone" });
    for (const entry of this.remotes.values()) entry.abandoned = true;
  }

  private isRunning(commandId: string): boolean {
    return this.active.has(commandId) || this.remotes.has(commandId);
  }

  private deliver(entry: ActiveQuery, part: AnswerPart): void {
    if (this.active.get(entry.commandId) !== entry) return;
    entry.parts += 1;
    entry.waitingSince = undefined;
    this.client.sendEvent({
      type: "repositoryResult",
      commandId: entry.commandId,
      part: part.part,
      final: part.final,
      body: part.body,
      ...(part.fingerprint === undefined ? {} : { fingerprint: part.fingerprint }),
    });
    if (part.final) {
      this.active.delete(entry.commandId);
      this.options.log?.("repository query answered", {
        commandId: entry.commandId,
        kind: entry.kind,
        fingerprintOnly: entry.fingerprintOnly,
        parts: entry.parts,
        bytes: part.stats?.bytes,
        workerMs: part.stats?.workerMs,
        totalMs: Date.now() - entry.startedAt,
      });
      return;
    }
    this.askForNextPart(entry);
  }

  /** Asks for the next part once the client's socket has room, looking again every `pollMs` until then. */
  private askForNextPart(entry: ActiveQuery): void {
    entry.pacing = undefined;
    if (this.active.get(entry.commandId) !== entry) return;
    if (this.client.bufferedAmount() < HANDOFF_BYTES) {
      entry.handle?.next();
      return;
    }
    const now = Date.now();
    entry.waitingSince ??= now;
    if (now - entry.waitingSince >= this.stallMs) {
      this.options.log?.("repository query stalled", { commandId: entry.commandId, kind: entry.kind, parts: entry.parts });
      entry.handle?.cancel();
      this.fail(entry, "The client did not take the answer in time.");
      return;
    }
    entry.pacing = setTimeout(() => this.askForNextPart(entry), this.pollMs);
  }

  private fail(entry: ActiveQuery, message: string): void {
    if (this.active.get(entry.commandId) !== entry) return;
    this.active.delete(entry.commandId);
    if (entry.pacing) clearTimeout(entry.pacing);
    this.options.log?.("repository query failed", { commandId: entry.commandId, kind: entry.kind, parts: entry.parts, totalMs: Date.now() - entry.startedAt });
    this.client.sendError(entry.commandId, "repositoryUnavailable", message);
  }

  private end(entry: ActiveQuery, event: string, extra: Record<string, LogField> = {}): void {
    this.active.delete(entry.commandId);
    if (entry.pacing) clearTimeout(entry.pacing);
    entry.handle?.cancel();
    this.options.log?.(event, { commandId: entry.commandId, kind: entry.kind, parts: entry.parts, totalMs: Date.now() - entry.startedAt, ...extra });
  }
}
