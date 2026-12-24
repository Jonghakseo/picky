/**
 * An archived Pickle's process ends once the user can no longer undo the archive and nothing of it runs any more
 * (`PickySessionArchiveCoordinator`, `PickyAsyncOwnerControlCoordinator.releaseArchivedAsyncSession`). The Host does not do this by
 * itself: it never puts an archived Pickle to sleep. Only the desktop client does it, and only for archives it saw happen; a child
 * from an earlier run ended with that run, or ends by the orphan rule of a background Host.
 *
 * The daemon that owns the Pickle has the last word: it approves the release for one state of the work, and refuses the commit when
 * that changed, as it does after a restore.
 */
import { randomUUID } from "node:crypto";
import type { AsyncControlState, AsyncTaskCommandResult } from "@src/domain/async-task-contract";
import type { PickyAgentSession } from "@src/protocol";
import type { HostCommand, HostFrame } from "../host/host-client";
import { errorMessage, type Log } from "../log";

/** How long the "undo" of an archive shows (`PickyHUDArchiveUndoToast`). */
export const ARCHIVE_UNDO_MS = 6_000;

type ReleaseApproval = NonNullable<AsyncControlState["releasePrepared"]>;
export type ReleaseState = Pick<PickyAgentSession, "status" | "archived" | "agentCycle" | "asyncWorkSummary">;

interface ControlContext {
  daemonInstanceId: string;
  runtimeInstanceId?: string;
  workRevision: number;
  controlGeneration: number;
  noRuntimeOwner?: boolean;
  releasesRuntime?: boolean;
  archiveIntentId?: string;
  releasePrepared?: ReleaseApproval;
}

export interface ArchiveReleaseOptions {
  state(sessionId: string): ReleaseState | undefined;
  send(command: HostCommand): Promise<void>;
  request(command: HostCommand): Promise<HostFrame>;
  sendForOutcome(command: HostCommand, id: string, matches: (frame: HostFrame) => boolean): Promise<HostFrame | undefined>;
  /** Ends the Pickle's process as the Host runs it. Nothing to do when there is none. */
  releaseProcess(sessionId: string): Promise<void>;
  undoMs?: number;
  log: Log;
}

export class ArchiveRelease {
  /** Archived and not released: `ready` once the undo is over. */
  private readonly pending = new Map<string, { ready: boolean; timer: NodeJS.Timeout; busy: boolean }>();

  constructor(private readonly options: ArchiveReleaseOptions) {}

  archived(sessionId: string): void {
    this.drop(sessionId);
    const timer = setTimeout(() => {
      this.pending.set(sessionId, { ready: true, timer, busy: false });
      this.changed(sessionId);
    }, this.options.undoMs ?? ARCHIVE_UNDO_MS);
    this.pending.set(sessionId, { ready: false, timer, busy: false });
  }

  /** The Pickle was restored or deleted, or this client is not the desktop any more. */
  drop(sessionId: string): void {
    clearTimeout(this.pending.get(sessionId)?.timer);
    this.pending.delete(sessionId);
  }

  stop(): void {
    for (const sessionId of [...this.pending.keys()]) this.drop(sessionId);
  }

  /** A Pickle still at work is released when it is done. */
  changed(sessionId: string): void {
    const entry = this.pending.get(sessionId);
    if (!entry?.ready || entry.busy || !this.mayRelease(sessionId)) return;
    entry.busy = true;
    this.release(sessionId, () => this.pending.get(sessionId) === entry && this.mayRelease(sessionId)).then((released) => {
      if (released && this.pending.get(sessionId) === entry) this.pending.delete(sessionId);
    }, (error: unknown) => this.options.log("archived Pickle not released", { sessionId, error: errorMessage(error) })).finally(() => { entry.busy = false; });
  }

  private mayRelease(sessionId: string): boolean {
    const state = this.options.state(sessionId);
    if (state?.archived !== true) return false;
    const { status, agentCycle, asyncWorkSummary: work } = state;
    if (!work) return ["completed", "failed", "cancelled", "blocked"].includes(status) && agentCycle === undefined;
    return status !== "running" && status !== "queued" && agentCycle?.phase !== "responding" && agentCycle?.phase !== "compacting" && work.canReleaseRuntime;
  }

  /** True when nothing is left to release. */
  private async release(sessionId: string, stillWanted: () => boolean): Promise<boolean> {
    if (this.options.state(sessionId)?.asyncWorkSummary === undefined) {
      await this.options.releaseProcess(sessionId);
      return true;
    }
    const context = await this.options.request({ type: "getAsyncControlContext", sessionId }) as HostFrame & ControlContext;
    if (!stillWanted()) return false;
    if (context.noRuntimeOwner && !context.runtimeInstanceId && !context.releasePrepared) {
      await this.options.releaseProcess(sessionId);
      return true;
    }
    if (context.releasesRuntime === false) return true;
    const approval = context.releasePrepared ?? await this.prepare(sessionId, context);
    if (!approval || !stillWanted()) return false;
    const { releaseToken, daemonInstanceId, runtimeInstanceId } = approval;
    await this.options.send({ type: "commitRuntimeRelease", sessionId, releaseToken, daemonInstanceId, runtimeInstanceId });
    return true;
  }

  private async prepare(sessionId: string, context: ControlContext): Promise<ReleaseApproval | undefined> {
    const { daemonInstanceId, runtimeInstanceId, workRevision, controlGeneration, archiveIntentId } = context;
    if (!runtimeInstanceId || !archiveIntentId) return undefined;
    const id = randomUUID();
    const command = { type: "prepareRuntimeRelease", requestId: id, sessionId, daemonInstanceId, runtimeInstanceId, workRevision, controlGeneration, archiveIntentId };
    const answer = await this.options.sendForOutcome({ type: "asyncTaskCommand", sessionId, command }, id, (frame) => resultOf(frame)?.requestId === id);
    const result = answer && resultOf(answer);
    return result?.outcome === "settled" ? result.releaseApproval : undefined;
  }
}

function resultOf(frame: HostFrame): AsyncTaskCommandResult | undefined {
  return frame.type === "asyncTaskCommandResult" ? (frame.result as AsyncTaskCommandResult) : undefined;
}
