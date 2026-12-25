/**
 * Every Pickle the Host lists, folded with the shared reducer (`agentd/src/domain/session-projection-reducer.ts`). Sessions
 * outlive the connection: they leave only when a complete bootstrap no longer lists them or a deletion names them.
 */
import {
  applySessionProjectionSnapshot,
  applySessionProjectionTransaction,
  sectionValue,
  type SessionProjectionMeta,
  type SessionProjectionState,
} from "@src/domain/session-projection-reducer";
import { AsyncTaskDetailSchema } from "@src/domain/async-task-contract";
import { PickySessionProjectionMutationVariantSchema, type PickyAgentSession, type PickySessionProjectionMutation } from "@src/protocol";
import type { HostFrame } from "../host/host-client";
import type { Log } from "../log";
import type { SessionRetry } from "../page/protocol";
import { BootstrapTracker } from "./bootstrap";
import { SessionRecovery, type OrderedSnapshot, type OrderedTransaction } from "./session-recovery";

interface SnapshotFrame extends OrderedSnapshot {
  complete: boolean;
  omittedFields: string[];
  projection: PickyAgentSession;
}

interface TransactionFrame extends OrderedTransaction {
  mutations: PickySessionProjectionMutation[];
}

export interface HeldSession {
  readonly state: SessionProjectionState;
  /** Fields the newest snapshot left out and nothing restated as a whole since. A single `toolUpsert` does not make the list whole. */
  readonly incomplete: ReadonlySet<string>;
}

export interface Presence {
  readonly writing: boolean;
  readonly preparingTool: boolean;
  readonly retry: SessionRetry | null;
}

const NO_PRESENCE: Presence = { writing: false, preparingTool: false, retry: null };

/** `deleted`: somebody deleted it for good. `unlisted`: a complete list left it out, which an empty list after a restart does to every one. */
export type RemovalReason = "deleted" | "unlisted";

export interface SessionsHandlers {
  requestSnapshot(sessionId: string, requestId: string): void;
  onChanged(sessionId: string): void;
  /** Together, so several Pickles leave the dock in one step. */
  onRemoved(sessionIds: string[], reason: RemovalReason): void;
  onListed(outcome: "partial" | "complete"): void;
  /** Only a new connection repairs this session. */
  onStalled(sessionId: string): void;
}

const MUTATION_TYPES: ReadonlySet<string> = new Set(PickySessionProjectionMutationVariantSchema.options.map((option) => option.shape.type.value));

/** The mutations that carry a whole list, and the snapshot fields they make complete again. */
const RESTATES: Partial<Record<PickySessionProjectionMutation["type"], readonly string[]>> = {
  logsSet: ["logs"],
  toolsSet: ["tools"],
  todoSet: ["todoState"],
  subagentRunsSet: ["subagentRuns"],
  asyncTaskDetailSet: ["asyncTasks", "completionTickets"],
  asyncControlSet: ["asyncControl"],
  artifactsSet: ["artifacts"],
  changedFilesSet: ["changedFiles"],
  queueSet: ["queuedSteers", "queuedFollowUps", "scheduledMessages", "heldInputs"],
  finalAnswerSet: ["finalAnswer"],
  extensionUiRequestSet: ["pendingExtensionUiRequest"],
};

export function metaOf(session: HeldSession): SessionProjectionMeta | undefined {
  return sectionValue(session.state.sections.meta);
}

export class Sessions {
  private readonly held = new Map<string, HeldSession>();
  private readonly presences = new Map<string, Presence>();
  private readonly bootstrap = new BootstrapTracker();
  private readonly recovery: SessionRecovery<SnapshotFrame, TransactionFrame>;
  /** Sessions whose lists were asked for once on this connection. The Host cuts a session that is too large the same way every time. */
  private readonly refreshed = new Set<string>();

  constructor(private readonly handlers: SessionsHandlers, private readonly log: Log, recoveryDeadlineMs?: number) {
    this.recovery = new SessionRecovery<SnapshotFrame, TransactionFrame>({
      requestSnapshot: (sessionId, requestId) => handlers.requestSnapshot(sessionId, requestId),
      applySnapshot: (frame) => this.applySnapshot(frame),
      applyTransaction: (frame) => this.applyTransaction(frame),
      onStalled: (sessionId) => handlers.onStalled(sessionId),
    }, recoveryDeadlineMs);
  }

  get(sessionId: string): HeldSession | undefined {
    return this.held.get(sessionId);
  }

  entries(): ReadonlyMap<string, HeldSession> {
    return this.held;
  }

  presence(sessionId: string): Presence {
    return this.presences.get(sessionId) ?? NO_PRESENCE;
  }

  registering(bootstrapId: string): void {
    this.bootstrap.begin(bootstrapId);
    this.refreshed.clear();
  }

  disconnected(): void {
    this.bootstrap.end();
    this.recovery.reset();
    // Nothing restores or clears live presence after a connection is lost.
    const live = [...this.presences.keys()];
    this.presences.clear();
    for (const sessionId of live) this.handlers.onChanged(sessionId);
  }

  /** Someone opened the Pickle: if the Host left lists out, ask for them once. */
  complete(sessionId: string): void {
    const session = this.held.get(sessionId);
    if (!session || session.incomplete.size === 0 || this.refreshed.has(sessionId)) return;
    this.refreshed.add(sessionId);
    this.recovery.refresh(sessionId);
  }

  requestRefused(sessionId: string, requestId: string): void {
    this.recovery.requestRefused(sessionId, requestId);
  }

  /** A deletion was confirmed, here or by another client. */
  remove(sessionIds: readonly string[], reason: RemovalReason = "deleted"): void {
    const removed = sessionIds.filter((sessionId) => {
      this.recovery.forget(sessionId);
      this.presences.delete(sessionId);
      return this.held.delete(sessionId);
    });
    if (removed.length > 0) this.handlers.onRemoved(removed, reason);
  }

  /** Takes a frame that is about sessions; returns false for any other. */
  receive(frame: HostFrame): boolean {
    switch (frame.type) {
      case "sessionProjectionSnapshot":
        if (isSnapshot(frame)) {
          if (frame.requestId === undefined) this.bootstrap.noteSnapshot(frame.epoch);
          this.recovery.receiveSnapshot(frame);
        } else this.dropMalformed(frame);
        return true;
      case "sessionProjectionTransaction":
        // Dropped whole when one change is unreadable: the next one then shows a gap, and a snapshot repairs it.
        if (isTransaction(frame)) this.recovery.receiveTransaction(frame);
        else this.dropMalformed(frame);
        return true;
      case "sessionProjectionBootstrapComplete":
        this.completeBootstrap(frame);
        return true;
      case "sessionProjectionRemoved":
        if (typeof frame.sessionId === "string") this.remove([frame.sessionId]);
        return true;
      case "sessionReplyWritingUpdated":
        this.updatePresence(frame, { writing: frame.writing === true });
        return true;
      case "sessionToolCallPreparingUpdated":
        this.updatePresence(frame, { preparingTool: frame.preparing === true });
        return true;
      case "sessionAutoRetryUpdated":
        this.updatePresence(frame, { retry: (frame.retry as SessionRetry | null | undefined) ?? null });
        return true;
      default:
        return false;
    }
  }

  private completeBootstrap(frame: HostFrame): void {
    const { bootstrapId, epoch, sessionIds } = frame;
    if (typeof bootstrapId !== "string" || typeof epoch !== "string" || !Array.isArray(sessionIds)) return this.dropMalformed(frame);
    const outcome = this.bootstrap.complete({ bootstrapId, epoch, partial: frame.partial === true });
    if (outcome === "discard") return this.log("bootstrap completion discarded");
    if (outcome === "complete") {
      const listed = new Set(sessionIds as unknown[]);
      this.remove([...this.held.keys()].filter((sessionId) => !listed.has(sessionId)), "unlisted");
    }
    this.handlers.onListed(outcome);
  }

  private applySnapshot(frame: SnapshotFrame): void {
    const previous = this.held.get(frame.sessionId)?.state;
    const readable = withReadableTasks(frame);
    const state = applySessionProjectionSnapshot(previous, readable);
    this.held.set(frame.sessionId, { state, incomplete: new Set(readable.omittedFields) });
    this.dropReplacedPresence(previous, state);
    this.handlers.onChanged(frame.sessionId);
  }

  private applyTransaction(frame: TransactionFrame): void {
    const session = this.held.get(frame.sessionId);
    const state = applySessionProjectionTransaction(session?.state, frame);
    if (!session || !state) return;
    this.held.set(frame.sessionId, { state, incomplete: withoutRestated(session.incomplete, frame.mutations) });
    this.dropReplacedPresence(session.state, state);
    this.handlers.onChanged(frame.sessionId);
  }

  /** `/new`, or a snapshot of another Pi session: what the old one was doing says nothing about this one. */
  private dropReplacedPresence(previous: SessionProjectionState | undefined, next: SessionProjectionState): void {
    if (previous && next.signals.localPresentationResets > previous.signals.localPresentationResets) this.presences.delete(next.sessionId);
  }

  private updatePresence(frame: HostFrame, change: Partial<Presence>): void {
    if (typeof frame.sessionId !== "string" || !this.held.has(frame.sessionId)) return;
    this.presences.set(frame.sessionId, { ...this.presence(frame.sessionId), ...change });
    this.handlers.onChanged(frame.sessionId);
  }

  private dropMalformed(frame: HostFrame): void {
    this.log("malformed session frame dropped", { type: frame.type, sessionId: typeof frame.sessionId === "string" ? frame.sessionId : undefined });
  }
}

function withoutRestated(incomplete: ReadonlySet<string>, mutations: readonly PickySessionProjectionMutation[]): ReadonlySet<string> {
  if (incomplete.size === 0) return incomplete;
  const restated = new Set(mutations.flatMap((mutation) => RESTATES[mutation.type] ?? []));
  return restated.size === 0 ? incomplete : new Set([...incomplete].filter((field) => !restated.has(field)));
}

/**
 * Background work of a state this build does not know, or a list that does not hold together, says nothing: shown, it could read as
 * success. The card then says that the details are missing (`PickyAsyncTaskDetail.validate`).
 */
function isReadableDetail(detail: unknown): boolean {
  const parsed = AsyncTaskDetailSchema.safeParse(detail);
  // More about a task than this build knows is no fault of the list.
  return parsed.success || parsed.error.issues.every(({ code }) => code === "unrecognized_keys");
}

const TASK_FIELDS = ["asyncTasks", "completionTickets"] as const;

function withReadableTasks(frame: SnapshotFrame): SnapshotFrame {
  const { asyncTasks, completionTickets = [], ...projection } = frame.projection;
  if (asyncTasks === undefined || isReadableDetail({ tasks: asyncTasks, tickets: completionTickets })) return frame;
  return { ...frame, complete: false, omittedFields: [...new Set([...frame.omittedFields, ...TASK_FIELDS])], projection: projection as PickyAgentSession };
}

function isSnapshot(frame: HostFrame): frame is HostFrame & SnapshotFrame {
  const projection = frame.projection as { id?: unknown } | null | undefined;
  return typeof frame.sessionId === "string"
    && typeof frame.epoch === "string"
    && typeof frame.revision === "number"
    && Array.isArray(frame.omittedFields)
    && projection?.id === frame.sessionId;
}

function isTransaction(frame: HostFrame): frame is HostFrame & TransactionFrame {
  return typeof frame.sessionId === "string"
    && typeof frame.epoch === "string"
    && typeof frame.baseRevision === "number"
    && typeof frame.revision === "number"
    && frame.revision > frame.baseRevision
    && Array.isArray(frame.mutations)
    && frame.mutations.length > 0
    && (frame.mutations as unknown[]).every((mutation) => isMutationFor(mutation, frame.sessionId as string));
}

/** A known change that holds together, and not another Pickle's question or background work. */
function isMutationFor(mutation: unknown, sessionId: string): boolean {
  if (typeof mutation !== "object" || mutation === null) return false;
  const { type } = mutation as { type?: unknown };
  if (typeof type !== "string" || !MUTATION_TYPES.has(type)) return false;
  const change = mutation as PickySessionProjectionMutation;
  if (change.type === "extensionUiRequestSet") return !change.request || change.request.sessionId === sessionId;
  if (change.type === "messageReplace") return change.message.id === change.messageId;
  if (change.type === "asyncTaskDetailSet") return !change.detail || (isReadableDetail(change.detail) && [...change.detail.tasks, ...change.detail.tickets].every((owned) => owned.sessionId === sessionId));
  return true;
}
