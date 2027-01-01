import { randomUUID } from "node:crypto";
import { hasActivity } from "./domain/activity-summary.js";
import { failedTurnPresentation } from "./domain/failed-turn-presentation.js";
import { stripAnsiEscapeSequences } from "./domain/ansi.js";
import type { PickyGithubActivityReference } from "./protocol-github-activity.js";
import type { PickyInboxItemReference } from "./protocol-inbox-item.js";
import type { PickyReplyReference } from "./protocol-reply-reference.js";
import { toolImageMessage } from "./domain/tool-image-message.js";
import type { PickyActivitySummary, PickyAssistantRunMetadata, PickyCommandReceipt, PickyCompactionResult, PickyExtensionUiRequest, PickyMessagePresentation, PickyQuestionAnswerRow, PickyQuestionAnswerValues, PickyScreenContextAttachment, PickySessionMessage, PickySubagentInvocation, PickyToolImage } from "./protocol.js";

type MessageOrigin = "user" | "main_agent" | "pi_extension";

export interface SessionMessageSyncPatch {
  thinkingPreview: string;
}

interface SessionMessageBuilderDeps {
  emitAppended(sessionId: string, message: PickySessionMessage, seq: number): Promise<void>;
  emitImported(sessionId: string, messages: readonly PickySessionMessage[], seq: number): Promise<void>;
  emitReplaced(sessionId: string, messageId: string, message: PickySessionMessage, seq: number): Promise<void>;
  emitRemoved(sessionId: string, messageId: string, seq: number): Promise<void>;
  nextSeq(sessionId: string): number;
  now(): string;
  syncSessionMessages(sessionId: string, messages: readonly PickySessionMessage[], patch?: SessionMessageSyncPatch): Promise<void>;
}

interface JournalEntry {
  seq: number;
  message: PickySessionMessage;
}

interface SessionState {
  journal: JournalEntry[];
  removedIds: Set<string>;
  cancelledIds: Set<string>;
  assistantDraft: string;
  thinkingDraft: string;
  activeThinkingId?: string;
}

/**
 * Immutable view of the message-builder state a future terminal transaction needs.
 * This deliberately exposes no operation-chain promise: W5.4 reserves this builder's operation
 * chain before taking the snapshot, then nests the supervisor durable-write boundary inside it.
 */
export interface SessionMessageTerminalSnapshot {
  readonly journal: readonly PickySessionMessage[];
  readonly removedIds: readonly string[];
  readonly cancelledIds: readonly string[];
  readonly assistantDraft: string;
  readonly thinkingDraft: string;
  readonly activeThinkingId?: string;
}

export class SessionMessageBuilder {
  private readonly states = new Map<string, SessionState>();
  private readonly operationChains = new Map<string, Promise<void>>();

  constructor(private readonly deps: SessionMessageBuilderDeps) {}

  async recordUserText(
    sessionId: string,
    text: string,
    originatedBy: MessageOrigin,
    options: { attachedImagesCount?: number; screenContext?: PickyScreenContextAttachment; inboxItem?: PickyInboxItemReference; githubActivity?: PickyGithubActivityReference; replyTo?: PickyReplyReference } = {},
  ): Promise<void> {
    await this.flushAssistantText(sessionId);
    await this.flushThinking(sessionId);
    const trimmed = text.trim();
    if (!trimmed) return;
    const attachedImagesCount =
      options.attachedImagesCount && options.attachedImagesCount > 0
        ? options.attachedImagesCount
        : undefined;
    await this.appendInternal(sessionId, {
      id: `msg-user-${randomUUID()}`,
      kind: "user_text",
      createdAt: this.deps.now(),
      originatedBy,
      text: trimmed,
      ...(attachedImagesCount !== undefined ? { attachedImagesCount } : {}),
      ...(options.screenContext ? { screenContext: options.screenContext } : {}),
      ...(options.inboxItem ? { inboxItem: options.inboxItem } : {}),
      ...(options.githubActivity ? { githubActivity: options.githubActivity } : {}),
      ...(options.replyTo ? { replyTo: options.replyTo } : {}),
    });
  }

  async recordExtensionText(sessionId: string, text: string, customType?: string): Promise<void> {
    await this.flushAssistantText(sessionId);
    await this.flushThinking(sessionId);
    const trimmed = text.trim();
    if (!trimmed) return;
    const trimmedCustomType = customType?.trim();
    await this.appendInternal(sessionId, {
      id: `msg-extension-${randomUUID()}`,
      kind: "system",
      createdAt: this.deps.now(),
      originatedBy: "pi_extension",
      text: trimmed,
      ...(trimmedCustomType ? { customType: trimmedCustomType } : {}),
    });
  }

  async seedPinnedSession(sessionId: string, transcript: string | undefined, finalAnswer: string | undefined, title: string): Promise<void> {
    const goal = firstNonEmptyLine(transcript) ?? (title.trim() || "(no goal supplied)");
    await this.appendInternal(sessionId, {
      id: `msg-pin-user-${sessionId}`,
      kind: "user_text",
      createdAt: this.deps.now(),
      originatedBy: "pi_extension",
      text: goal,
    });
    await this.appendInternal(sessionId, {
      id: `msg-pin-system-${sessionId}`,
      kind: "system",
      createdAt: this.deps.now(),
      text: "Pinned from idle Pi session",
      presentation: { code: "sessionPinnedFromIdlePi" },
    });
    if (finalAnswer?.trim()) {
      await this.appendInternal(sessionId, {
        id: `msg-pin-agent-${sessionId}`,
        kind: "agent_text",
        createdAt: this.deps.now(),
        text: finalAnswer.trim(),
      });
    }
  }

  async recordExtensionQuestion(sessionId: string, request: PickyExtensionUiRequest): Promise<void> {
    const state = this.stateFor(sessionId);
    const cancelledAt = state.cancelledIds.has(request.id) ? this.deps.now() : undefined;
    state.cancelledIds.delete(request.id);
    await this.appendInternal(sessionId, {
      id: request.id,
      kind: "agent_question",
      createdAt: this.deps.now(),
      question: request,
      ...(cancelledAt ? { cancelledAt } : {}),
    });
  }

  /** Returns whether the question bubble now shows the answer. */
  async recordExtensionAnswer(sessionId: string, requestId: string, answerRows: PickyQuestionAnswerRow[], answerValues?: PickyQuestionAnswerValues): Promise<boolean> {
    const state = this.stateFor(sessionId);
    const entry = state.journal.find((candidate) => candidate.message.id === requestId);
    if (!entry || state.removedIds.has(requestId) || entry.message.cancelledAt) return false;
    await this.replaceInternal(sessionId, requestId, { ...entry.message, answerRows, ...(answerValues ? { answerValues } : {}) });
    return true;
  }

  async recordExtensionNotification(sessionId: string, request: PickyExtensionUiRequest): Promise<void> {
    const text = extensionNotifyText(request);
    if (!text) return;
    await this.appendInternal(sessionId, {
      id: request.id,
      kind: "system",
      createdAt: request.createdAt,
      text,
      notifyType: request.notifyType ?? "info",
    });
  }

  async cancelExtensionQuestion(sessionId: string, requestId: string): Promise<void> {
    const state = this.stateFor(sessionId);
    const entry = state.journal.find((candidate) => candidate.message.id === requestId);
    if (!entry) {
      if (!state.removedIds.has(requestId)) state.cancelledIds.add(requestId);
      return;
    }
    // A question answered just before an abort keeps its answer; the bubble is its only record.
    if (state.removedIds.has(requestId) || entry.message.cancelledAt || entry.message.answerRows) return;
    await this.replaceInternal(sessionId, requestId, { ...entry.message, cancelledAt: this.deps.now() });
  }

  async recordError(
    sessionId: string,
    errorMessage: string,
    options: { errorContext?: string; presentation?: PickyMessagePresentation } = {},
  ): Promise<void> {
    await this.appendInternal(sessionId, {
      id: `msg-error-${randomUUID()}`,
      kind: "agent_error",
      createdAt: this.deps.now(),
      errorMessage,
      ...(options.errorContext ? { errorContext: options.errorContext } : {}),
      // No caller can leave the user with only the raw text.
      presentation: options.presentation ?? failedTurnPresentation(errorMessage),
    });
  }

  async recordSystemMessage(
    sessionId: string,
    text: string,
    options: { compaction?: PickyCompactionResult; presentation?: PickyMessagePresentation } = {},
  ): Promise<void> {
    await this.appendInternal(sessionId, {
      id: `msg-system-${randomUUID()}`,
      kind: "system",
      createdAt: this.deps.now(),
      text,
      ...(options.compaction ? { compaction: options.compaction } : {}),
      ...(options.presentation ? { presentation: options.presentation } : {}),
    });
  }

  async recordCommandReceipt(sessionId: string, command: string): Promise<string> {
    await this.flushAssistantText(sessionId);
    await this.flushThinking(sessionId);
    const trimmed = command.trim();
    const messageId = `msg-command-${randomUUID()}`;
    if (!trimmed) return messageId;
    await this.appendInternal(sessionId, {
      id: messageId,
      kind: "command_receipt",
      createdAt: this.deps.now(),
      text: trimmed,
      commandReceipt: { command: trimmed, status: "submitted" },
    });
    return messageId;
  }

  async markCommandReceiptFailed(sessionId: string, messageId: string | undefined, detail?: string): Promise<void> {
    if (!messageId) return;
    await this.enqueue(sessionId, async () => {
      const state = this.states.get(sessionId);
      const entry = state?.journal.find((candidate) => candidate.message.id === messageId);
      if (!entry || entry.message.kind !== "command_receipt") return;
      const previousReceipt = entry.message.commandReceipt;
      const command = previousReceipt?.command ?? entry.message.text?.trim();
      if (!command) return;
      const nextReceipt: PickyCommandReceipt = {
        command,
        status: "failed",
        ...(detail?.trim() ? { detail: detail.trim() } : {}),
      };
      await this.replaceInternal(sessionId, messageId, {
        ...entry.message,
        text: command,
        commandReceipt: nextReceipt,
      });
    });
  }

  async upsertSystemMessage(sessionId: string, messageId: string, text: string): Promise<void> {
    await this.enqueue(sessionId, async () => {
      const state = this.stateFor(sessionId);
      const existing = state.journal.find((entry) => entry.message.id === messageId);
      const message: PickySessionMessage = {
        id: messageId,
        kind: "system",
        createdAt: existing?.message.createdAt ?? this.deps.now(),
        text,
      };
      if (existing) {
        await this.replaceInternal(sessionId, messageId, message);
      } else {
        await this.appendInternal(sessionId, message);
      }
    });
  }

  async recordTerminalSessionMessages(sessionId: string, messages: readonly PickySessionMessage[]): Promise<void> {
    await this.flushAssistantText(sessionId);
    await this.flushThinking(sessionId);
    // Pi terminal imports carry their own timestamps from the Pi JSONL transcript. Routing them
    // through monotonicCreatedAt would clamp every back-dated entry to the current journal max,
    // collapsing whole back-filled turns onto a single instant. That breaks per-turn slices
    // (PickyTurnSummary.elapsed, agentActivityScope) because priorUserText.createdAt and
    // activity.createdAt become identical, leaving a zero-width range with zero matching tools.
    // Preserve the Pi-supplied timestamps so the in-batch chronology survives.
    //
    // The whole batch is journaled first, persisted once, and emitted as a single
    // `sessionMessagesImported` event. Per-message appendInternal emits used to interleave a
    // store sync + WebSocket frame per message, which the HUD rendered as a message-by-message
    // "timelapse" replay after closing the terminal overlay or restoring from history.
    const state = this.stateFor(sessionId);
    const importedIndices: number[] = [];
    for (const message of messages) {
      if (state.journal.some((entry) => entry.message.id === message.id) || state.removedIds.has(message.id)) continue;
      importedIndices.push(state.journal.push({ seq: 0, message }) - 1);
    }
    if (importedIndices.length === 0) return;
    await this.sync(sessionId, state);
    const seq = this.deps.nextSeq(sessionId);
    const imported: PickySessionMessage[] = [];
    for (const index of importedIndices) {
      const entry = state.journal[index]!;
      state.journal[index] = { seq, message: entry.message };
      imported.push(entry.message);
    }
    await this.deps.emitImported(sessionId, imported, seq);
  }

  async recordActivitySnapshot(sessionId: string, activitySnapshot: PickyActivitySummary): Promise<void> {
    if (!hasActivity(activitySnapshot)) return;
    await this.appendInternal(sessionId, {
      id: `msg-activity-${randomUUID()}`,
      kind: "agent_activity",
      createdAt: this.deps.now(),
      activitySnapshot,
    });
  }

  async recordSubagentInvocation(sessionId: string, subagentInvocation: PickySubagentInvocation): Promise<void> {
    await this.flushAssistantText(sessionId);
    await this.flushThinking(sessionId);
    const messageId = `msg-subagent-invocation-${subagentInvocation.invocationId}`;
    const existing = this.stateFor(sessionId).journal.find((entry) => entry.message.id === messageId);
    if (existing) {
      await this.replaceInternal(sessionId, messageId, { ...existing.message, subagentInvocation });
      return;
    }
    await this.appendInternal(sessionId, {
      id: messageId,
      kind: "subagent_invocation",
      createdAt: this.deps.now(),
      subagentInvocation,
    });
  }

  async recordToolImage(sessionId: string, toolImage: PickyToolImage): Promise<void> {
    await this.flushAssistantText(sessionId);
    await this.flushThinking(sessionId);
    const messageId = `msg-tool-image-${toolImage.toolCallId ?? randomUUID()}`;
    await this.appendInternal(sessionId, toolImageMessage(messageId, this.deps.now(), toolImage));
  }

  appendAssistantDelta(sessionId: string, delta: string): void {
    if (!delta) return;
    void this.flushThinking(sessionId);
    const state = this.stateFor(sessionId);
    state.assistantDraft += delta;
  }

  async flushAssistantText(sessionId: string, assistantRun?: PickyAssistantRunMetadata): Promise<void> {
    const state = this.states.get(sessionId);
    if (!state?.assistantDraft) return;
    const text = state.assistantDraft;
    state.assistantDraft = "";
    await this.enqueue(sessionId, async () => this.appendAssistantTextNow(sessionId, text, assistantRun));
  }

  async appendThinkingDelta(sessionId: string, delta: string, patch?: SessionMessageSyncPatch): Promise<void> {
    await this.runOperation(sessionId, async () => this.appendThinkingDeltaNow(sessionId, delta, patch));
  }

  /** Runs a caller-owned journal mutation in this session's serialized operation chain. */
  async runOperation(sessionId: string, operation: () => Promise<void>): Promise<void> {
    await this.enqueue(sessionId, operation);
  }

  /** RuntimeEventHandler uses this only while it already owns runOperation's chain slot. */
  async appendThinkingDeltaInOperation(sessionId: string, delta: string, patch?: SessionMessageSyncPatch): Promise<void> {
    await this.appendThinkingDeltaNow(sessionId, delta, patch);
  }

  /**
   * Reserves the same operation chain used by every journal write for a terminal transaction.
   * New journal work submitted after this call queues behind the terminal durable save.
   */
  async runExclusiveTerminalOperation(sessionId: string, operation: () => Promise<void>): Promise<void> {
    await this.enqueue(sessionId, operation);
  }

  async flushThinking(sessionId: string): Promise<void> {
    await this.enqueue(sessionId, async () => this.flushThinkingNow(sessionId));
  }

  async clearAllThinking(sessionId: string): Promise<void> {
    await this.enqueue(sessionId, async () => this.clearAllThinkingNow(sessionId));
  }

  async removeMessages(sessionId: string, messageIds: readonly string[]): Promise<void> {
    await this.enqueue(sessionId, async () => {
      for (const messageId of messageIds) await this.removeInternal(sessionId, messageId);
    });
  }

  /**
   * Puts messages that a rewind removed back at the end of the journal, in order, keeping their ids
   * and timestamps. The caller guarantees the journal still ends where the rewind left it.
   */
  async restoreMessages(sessionId: string, messages: readonly PickySessionMessage[]): Promise<void> {
    await this.enqueue(sessionId, async () => {
      const state = this.stateFor(sessionId);
      for (const message of messages) {
        state.removedIds.delete(message.id);
        await this.appendInternal(sessionId, message, { preserveTimestamp: true });
      }
    });
  }

  hydrateSession(sessionId: string, messages: readonly PickySessionMessage[] | undefined): void {
    if (!messages?.length) return;
    this.states.set(sessionId, {
      journal: messages.map((message, index) => ({ seq: index + 1, message })),
      removedIds: new Set(),
      cancelledIds: new Set(),
      assistantDraft: "",
      thinkingDraft: "",
    });
  }

  onSessionRemoved(sessionId: string): void {
    this.states.delete(sessionId);
    this.operationChains.delete(sessionId);
  }

  /**
   * Installs the durable terminal journal after its sole supervisor-owned save succeeds.
   * No message event is emitted here: SessionSupervisor replays the v1 compatibility sequence
   * from the same committed projection before it notifies Pickle completion listeners.
   */
  commitTerminalSession(sessionId: string, messages: readonly PickySessionMessage[]): void {
    this.states.set(sessionId, {
      journal: messages.map((message, index) => ({ seq: index + 1, message: structuredClone(message) })),
      removedIds: new Set(),
      cancelledIds: new Set(),
      assistantDraft: "",
      thinkingDraft: "",
    });
  }

  /**
   * Returns a detached, read-only terminal snapshot without flushing, persisting, or emitting.
   * The terminal transaction planner consumes this while it owns the builder operation boundary.
   */
  terminalSnapshot(sessionId: string): SessionMessageTerminalSnapshot {
    const state = this.states.get(sessionId);
    return {
      journal: structuredClone(state?.journal.map((entry) => entry.message) ?? []),
      removedIds: [...(state?.removedIds ?? [])],
      cancelledIds: [...(state?.cancelledIds ?? [])],
      assistantDraft: state?.assistantDraft ?? "",
      thinkingDraft: state?.thinkingDraft ?? "",
      ...(state?.activeThinkingId ? { activeThinkingId: state.activeThinkingId } : {}),
    };
  }

  private async appendAssistantTextNow(sessionId: string, text: string, assistantRun?: PickyAssistantRunMetadata): Promise<void> {
    if (!text) return;
    await this.appendInternal(sessionId, {
      id: `msg-agent-text-${randomUUID()}`,
      kind: "agent_text",
      createdAt: this.deps.now(),
      text,
      ...(hasAssistantRunMetadata(assistantRun) ? { assistantRun } : {}),
    });
  }

  private async appendThinkingDeltaNow(sessionId: string, delta: string, patch?: SessionMessageSyncPatch): Promise<void> {
    if (!delta) return;
    const state = this.stateFor(sessionId);
    state.thinkingDraft += delta;
    if (!state.activeThinkingId) {
      const id = `msg-thinking-${randomUUID()}`;
      state.activeThinkingId = id;
      await this.appendInternal(sessionId, {
        id,
        kind: "agent_thinking",
        createdAt: this.deps.now(),
        text: state.thinkingDraft,
      }, { patch });
      return;
    }
    const index = state.journal.findIndex((candidate) => candidate.message.id === state.activeThinkingId);
    if (index < 0) return;
    const entry = state.journal[index]!;
    const message = { ...entry.message, text: state.thinkingDraft };
    if (entry.seq === 0) {
      // The initial sync failed before its append event was emitted. Keep the cumulative draft,
      // retry the same append, and never send a replacement for an ID the client has not seen.
      state.journal[index] = { seq: 0, message };
      await this.sync(sessionId, state, patch);
      const seq = this.deps.nextSeq(sessionId);
      state.journal[index] = { seq, message };
      await this.deps.emitAppended(sessionId, message, seq);
      return;
    }
    await this.replaceInternal(sessionId, state.activeThinkingId, message, { patch });
  }

  private async flushThinkingNow(sessionId: string): Promise<void> {
    const state = this.states.get(sessionId);
    if (!state?.activeThinkingId) return;
    state.activeThinkingId = undefined;
    state.thinkingDraft = "";
  }

  private async clearAllThinkingNow(sessionId: string): Promise<void> {
    const state = this.states.get(sessionId);
    if (!state) return;
    state.activeThinkingId = undefined;
    state.thinkingDraft = "";
    const thinkingIds = state.journal.filter((entry) => entry.message.kind === "agent_thinking").map((entry) => entry.message.id);
    for (const id of thinkingIds) await this.removeInternal(sessionId, id);
  }

  /** The tail of every session's journal operations still in flight (assistant text and thinking appends and flushes). */
  pendingOperations(): Promise<void>[] {
    return [...this.operationChains.values()];
  }

  private async enqueue(sessionId: string, operation: () => Promise<void>): Promise<void> {
    const previous = this.operationChains.get(sessionId) ?? Promise.resolve();
    const next = previous.then(operation);
    const tracked = next.catch(() => undefined);
    this.operationChains.set(sessionId, tracked);
    try {
      await next;
    } finally {
      if (this.operationChains.get(sessionId) === tracked) this.operationChains.delete(sessionId);
    }
  }

  private async appendInternal(
    sessionId: string,
    message: PickySessionMessage,
    options: { preserveTimestamp?: boolean; patch?: SessionMessageSyncPatch } = {},
  ): Promise<void> {
    const state = this.stateFor(sessionId);
    if (state.journal.some((entry) => entry.message.id === message.id) || state.removedIds.has(message.id)) return;
    const createdAt = options.preserveTimestamp ? message.createdAt : this.monotonicCreatedAt(state, message.createdAt);
    const normalizedMessage = { ...message, createdAt };
    const index = state.journal.push({ seq: 0, message: normalizedMessage }) - 1;
    await this.sync(sessionId, state, options.patch);
    const seq = this.deps.nextSeq(sessionId);
    state.journal[index] = { seq, message: normalizedMessage };
    await this.deps.emitAppended(sessionId, normalizedMessage, seq);
  }

  private async replaceInternal(
    sessionId: string,
    messageId: string,
    message: PickySessionMessage,
    options: { patch?: SessionMessageSyncPatch } = {},
  ): Promise<void> {
    const state = this.states.get(sessionId);
    if (!state || state.removedIds.has(messageId)) return;
    const index = state.journal.findIndex((entry) => entry.message.id === messageId);
    if (index < 0) return;
    const previousSeq = state.journal[index]!.seq;
    state.journal[index] = { seq: previousSeq, message };
    await this.sync(sessionId, state, options.patch);
    const seq = this.deps.nextSeq(sessionId);
    state.journal[index] = { seq, message };
    await this.deps.emitReplaced(sessionId, messageId, message, seq);
  }

  private async removeInternal(sessionId: string, messageId: string): Promise<void> {
    const state = this.states.get(sessionId);
    if (!state || state.removedIds.has(messageId)) return;
    const index = state.journal.findIndex((entry) => entry.message.id === messageId);
    if (index < 0) return;
    state.journal.splice(index, 1);
    state.removedIds.add(messageId);
    await this.sync(sessionId, state);
    const seq = this.deps.nextSeq(sessionId);
    await this.deps.emitRemoved(sessionId, messageId, seq);
  }

  private async sync(sessionId: string, state: SessionState, patch?: SessionMessageSyncPatch): Promise<void> {
    await this.deps.syncSessionMessages(sessionId, state.journal.map((entry) => entry.message), patch);
  }

  private monotonicCreatedAt(state: SessionState, proposed: string): string {
    const latest = state.journal.reduce<string | undefined>((max, entry) => {
      if (!max || Date.parse(entry.message.createdAt) > Date.parse(max)) return entry.message.createdAt;
      return max;
    }, undefined);
    if (!latest || Date.parse(proposed) >= Date.parse(latest)) return proposed;
    return latest;
  }

  private stateFor(sessionId: string): SessionState {
    const existing = this.states.get(sessionId);
    if (existing) return existing;
    const state: SessionState = { journal: [], removedIds: new Set(), cancelledIds: new Set(), assistantDraft: "", thinkingDraft: "" };
    this.states.set(sessionId, state);
    return state;
  }
}

function hasAssistantRunMetadata(metadata: PickyAssistantRunMetadata | undefined): metadata is PickyAssistantRunMetadata {
  return Boolean(metadata?.model || metadata?.thinkingLevel);
}

function firstNonEmptyLine(value: string | undefined): string | undefined {
  return value?.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0);
}

function extensionNotifyText(request: PickyExtensionUiRequest): string | undefined {
  const text = request.prompt ?? request.text ?? request.title;
  const trimmed = text ? stripAnsiEscapeSequences(text).trim() : undefined;
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}
