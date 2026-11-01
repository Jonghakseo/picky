import { logAgentd } from "../local-log.js";
import type { PickyAgentSession, PickySessionMessage } from "../protocol.js";
import type { RewindBranchMessage, RewindTarget, RewindUndoRef, RuntimeSessionHandle } from "../runtime/types.js";

/** What the user sees about a finished rewind: how many sent messages left, and whether it can be undone. */
export interface RewindOutcome {
  removedMessageCount: number;
  undoAvailable: boolean;
}

interface UndoRecord {
  ref: RewindUndoRef;
  /** Journal messages the rewind removed, in order, so an undo can show them again. */
  removedMessages: PickySessionMessage[];
  /** Last journal message after the rewind. If it changed, the user moved on and undo is refused. */
  tailMessageId: string | undefined;
  statusBefore: PickyAgentSession["status"];
}

/**
 * The one rewind each session can still undo. It lives in memory only: it is gone after a daemon
 * restart, and a newer rewind replaces it. Staleness is decided when an undo is asked for (the Pi
 * leaf and the journal tail must be where the rewind left them), so no input path has to remember
 * to clear it.
 */
export class RewindUndoRegistry {
  private readonly records = new Map<string, UndoRecord>();
  get(sessionId: string): UndoRecord | undefined { return this.records.get(sessionId); }
  set(sessionId: string, record: UndoRecord): void { this.records.set(sessionId, record); }
  delete(sessionId: string): void { this.records.delete(sessionId); }
}

/**
 * Collaborators the rewind orchestration needs from the supervisor. Passed as closures so the
 * feature lives outside the `session-supervisor.ts` facade without exposing its private surface.
 */
export interface RewindDeps {
  handle(sessionId: string, action: string): Promise<RuntimeSessionHandle>;
  session(sessionId: string): PickyAgentSession;
  removeMessages(sessionId: string, ids: readonly string[]): Promise<void>;
  restoreMessages(sessionId: string, messages: readonly PickySessionMessage[]): Promise<void>;
  undo: RewindUndoRegistry;
  drainQueue(sessionId: string, handle: RuntimeSessionHandle): Promise<void>;
  patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
  updateTodoState(sessionId: string, todoState: PickyAgentSession["todoState"]): Promise<void>;
  emitRewound(sessionId: string, editorText: string | undefined, removedIds: string[], outcome: RewindOutcome): void;
  emitUndone(sessionId: string, restoredIds: string[]): void;
  waitSettled(sessionId: string): Promise<void>;
}

/** The collaborators the facade needs from the supervisor, beyond what the orchestration functions take. */
export interface RewindHost extends Omit<RewindDeps, "undo"> {
  /** Runs before a rewind: refuses a Pickle child, readies async work, and ends the turn in flight. */
  beforeRewind(sessionId: string): Promise<void>;
  refuseChild(sessionId: string, action: string): void;
}

/** What the supervisor exposes for rewinding: the picker's rows, the rewind itself, and its undo. */
export class SessionRewind {
  private readonly registry = new RewindUndoRegistry();
  private readonly deps: RewindDeps;
  constructor(private readonly host: RewindHost) { this.deps = { ...host, undo: this.registry }; }

  listTargets(sessionId: string): Promise<RewindTarget[]> { return listRewindTargets(this.deps, sessionId); }

  async rewindToEntry(sessionId: string, entryId: string): Promise<PickyAgentSession> {
    await this.host.beforeRewind(sessionId);
    return rewindToEntry(this.deps, sessionId, entryId);
  }

  undo(sessionId: string): Promise<PickyAgentSession> {
    this.host.refuseChild(sessionId, "undo rewind");
    return undoRewind(this.deps, sessionId);
  }

  /** Drops what is held for a session whose files are gone. */
  forget(sessionId: string): void { this.registry.delete(sessionId); }
}

export async function listRewindTargets(deps: RewindDeps, sessionId: string): Promise<RewindTarget[]> {
  const handle = await deps.handle(sessionId, "list rewind targets");
  return handle.listRewindTargets?.() ?? [];
}

export async function rewindToEntry(deps: RewindDeps, sessionId: string, entryId: string): Promise<PickyAgentSession> {
  const handle = await deps.handle(sessionId, "rewind session");
  if (!handle.rewindToEntry) throw new Error("Runtime session does not support rewind");
  logAgentd("session rewind requested", { sessionId, entryId, streaming: handle.isStreaming });

  if (handle.isStreaming) {
    // Clear queued input before aborting, as a full abort does, so input held for a pending
    // plugin reload cannot be delivered when the aborted turn settles.
    await deps.drainQueue(sessionId, handle);
    await handle.abort();
    await deps.waitSettled(sessionId);
  }
  await deps.drainQueue(sessionId, handle);

  const targets = handle.listRewindTargets?.() ?? [];
  const picked = targets.find((target) => target.entryId === entryId);
  // The newest answer has nothing after it, so there is nothing to remove.
  if (picked && !picked.selectable) throw new Error("There is nothing after this message to rewind");
  const messagesBefore = deps.session(sessionId).messages ?? [];
  const statusBefore = deps.session(sessionId).status;
  const result = await handle.rewindToEntry(entryId);
  deps.undo.delete(sessionId);
  const newBranch = handle.getActiveBranchTranscript?.() ?? [];
  const removedIds = rewindRemovedMessageIds(messagesBefore, newBranch);
  const removedIdSet = new Set(removedIds);
  const removedMessages = messagesBefore.filter((message) => removedIdSet.has(message.id));
  await deps.removeMessages(sessionId, removedIds);
  await reconcileAfterBranchChange(deps, sessionId, handle, newBranch);

  const remaining = deps.session(sessionId).messages ?? [];
  // Pi moved its leaf but the HUD journal lost nothing (no branch message matched it): there is
  // nothing to show again, so an undo would restore an empty list and a "N removed" notice would lie.
  const journalUnchanged = removedMessages.length === 0;
  if (journalUnchanged) logAgentd("session rewind removed no journal messages", { sessionId, entryId, branchMessages: newBranch.length, journalMessages: messagesBefore.length });
  const removedMessageCount = journalUnchanged ? 0 : countRemovedSentMessages(targets, picked, removedMessages);
  const undoable = !journalUnchanged && result.undo !== undefined && !result.cancelled;
  if (undoable && result.undo) {
    deps.undo.set(sessionId, { ref: result.undo, removedMessages, tailMessageId: remaining.at(-1)?.id, statusBefore });
  }
  deps.emitRewound(sessionId, result.editorText, removedIds, { removedMessageCount, undoAvailable: undoable });
  logAgentd("session rewound", { sessionId, entryId, removedCount: removedIds.length, branchMessages: newBranch.length, undoable });
  return deps.session(sessionId);
}

/** Undoes the session's last rewind while nothing has been added since. */
export async function undoRewind(deps: RewindDeps, sessionId: string): Promise<PickyAgentSession> {
  const handle = await deps.handle(sessionId, "undo rewind");
  const record = deps.undo.get(sessionId);
  if (!record || !handle.undoRewind) throw new Error("There is no rewind to undo");
  const journal = deps.session(sessionId).messages ?? [];
  if (journal.at(-1)?.id !== record.tailMessageId || handle.isStreaming) {
    deps.undo.delete(sessionId);
    throw new Error("This rewind can no longer be undone");
  }
  try {
    await handle.undoRewind(record.ref);
  } catch (error) {
    deps.undo.delete(sessionId);
    throw error;
  }
  deps.undo.delete(sessionId);
  await deps.restoreMessages(sessionId, record.removedMessages);
  const branch = handle.getActiveBranchTranscript?.() ?? [];
  await reconcileAfterBranchChange(deps, sessionId, handle, branch);
  if (record.statusBefore === "failed" || record.statusBefore === "cancelled") await deps.patch(sessionId, { status: record.statusBefore });
  deps.emitUndone(sessionId, record.removedMessages.map((message) => message.id));
  logAgentd("session rewind undone", { sessionId, restoredCount: record.removedMessages.length });
  return deps.session(sessionId);
}

async function reconcileAfterBranchChange(deps: RewindDeps, sessionId: string, handle: RuntimeSessionHandle, branch: readonly RewindBranchMessage[]): Promise<void> {
  const todoResolution = handle.getTodoStateResolution?.();
  if (todoResolution?.resolved) await deps.updateTodoState(sessionId, todoResolution.todoState);
  const latestAssistantText = [...branch].reverse().find((message) => message.role === "assistant")?.text.trim();
  const current = deps.session(sessionId);
  const patch: Partial<PickyAgentSession> = {
    thinkingPreview: undefined,
    lastSummary: latestAssistantText || undefined,
    finalAnswer: latestAssistantText || undefined,
  };
  if ((current.status === "failed" || current.status === "cancelled") && latestAssistantText) patch.status = "completed";
  await deps.patch(sessionId, patch);
}

function countRemovedSentMessages(targets: readonly RewindTarget[], picked: RewindTarget | undefined, removedMessages: readonly PickySessionMessage[]): number {
  return picked ? sentMessagesRemoved(targets, picked) : removedMessages.filter((message) => message.kind === "user_text").length;
}

/** Messages the user sent that leave the conversation: the picked one counts when it goes back to the input box. */
function sentMessagesRemoved(targets: readonly RewindTarget[], picked: RewindTarget): number {
  const index = targets.indexOf(picked);
  const gone = targets.slice(picked.role === "user" ? index : index + 1);
  return gone.filter((target) => target.role === "user").length;
}

export function rewindRemovedMessageIds(messages: readonly PickySessionMessage[], branch: readonly RewindBranchMessage[]): string[] {
  // Rewinding to user message U moves the live Pi leaf to U's parent, so the HUD journal must drop U
  // and every message after it. The Pi branch and the HUD journal are NOT 1:1: the branch also carries
  // entries the journal never recorded (the kickoff prompt, handoff/source-context messages, tool-only
  // turns). Matching the last branch message by text alone picks the wrong journal entry when the
  // conversation repeats itself (a "continue" kickoff, a repeated "done"), so the branch is walked in
  // order as a subsequence of the journal: each branch message claims the first matching journal
  // message after the previous claim, and branch messages with no journal counterpart are skipped.
  // The cut goes after the journal message the LAST branch message claimed. If some branch messages
  // matched but the last one has no counterpart we return [] (no removal) rather than risk dropping
  // messages that must remain. If NONE matched, what is left of the branch is all branch-only entries
  // (a kickoff prompt before the user's first HUD message), so the rewind went back to the journal's
  // first conversation message: that message and everything after it go, and the context cards before
  // it stay. An empty branch means we rewound past the first message (leaf reset to null), so the
  // whole journal is dropped.
  if (branch.length === 0) return messages.map((message) => message.id);
  let cursor = 0;
  let anchorIndex = -1;
  let matchedAny = false;
  for (const branchMessage of branch) {
    let found = -1;
    for (let index = cursor; index < messages.length; index += 1) {
      const message = messages[index];
      if (message && journalMessageMatchesBranch(message, branchMessage)) {
        found = index;
        break;
      }
    }
    if (found >= 0) {
      matchedAny = true;
      anchorIndex = found;
      cursor = found + 1;
    } else {
      anchorIndex = -1;
    }
  }
  if (anchorIndex < 0) {
    if (matchedAny) return [];
    const firstConversation = messages.findIndex(isConversationMessage);
    return firstConversation < 0 ? [] : messages.slice(firstConversation).map((entry) => entry.id);
  }
  return messages.slice(anchorIndex + 1).map((entry) => entry.id);
}

function isHudUserOrigin(message: PickySessionMessage): boolean {
  return message.originatedBy === "user" || message.originatedBy === "pi_extension" || message.originatedBy === undefined;
}

/** A journal message the Pi branch could have recorded as a user or assistant turn. */
function isConversationMessage(message: PickySessionMessage): boolean {
  return message.kind === "agent_text" || (message.kind === "user_text" && isHudUserOrigin(message));
}

function journalMessageMatchesBranch(message: PickySessionMessage, branchMessage: RewindBranchMessage): boolean {
  const text = message.text?.trim();
  if (!text || text !== branchMessage.text.trim()) return false;
  if (branchMessage.role === "user") {
    // Accept HUD-originated user turns and Pi-derived user turns (terminal sync imports them as
    // originatedBy "pi_extension"; legacy entries may omit the field).
    return message.kind === "user_text" && isHudUserOrigin(message);
  }
  return message.kind === "agent_text";
}
