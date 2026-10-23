import { PiSessionTailWatcher, type PiSessionTailEntry } from "./pi-session-tail-watcher.js";
import { piSessionEntriesToPickyMessages, readPiTerminalSessionMessages } from "./pi-session-syncer.js";
import { inferTerminalStatusFromEntries } from "./terminal-tail-status.js";
import { appendUniqueLog, piSessionFilePathForSession } from "../domain/pi-session-files.js";
import { FOLLOWUP_PREFIX } from "../domain/log-prefixes.js";
import { logAgentd } from "../local-log.js";
import type { PickyAgentSession, PickySessionMessage } from "../protocol.js";

export interface TerminalSessionSyncOutcome {
  baselineFound: boolean;
  importedMessageCount: number;
  activeLastMessageId?: string;
  baselinePiMessageId?: string;
}

interface TerminalSessionMessageRecorder {
  recordTerminalSessionMessages(sessionId: string, messages: readonly PickySessionMessage[]): Promise<void>;
}

interface TerminalSessionCoordinatorDeps {
  getSession(sessionId: string): PickyAgentSession | undefined;
  getSessionOrThrow(sessionId: string): PickyAgentSession;
  hasRuntimeHandle(sessionId: string): boolean;
  retainedAsyncWork?(sessionId: string): boolean;
  isRuntimeStreaming(sessionId: string): boolean;
  detachRuntimeHandle(sessionId: string): Promise<void>;
  patchSession(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
  updateTodoState(sessionId: string, todoState: PickyAgentSession["todoState"]): Promise<void>;
  messageRecorder: TerminalSessionMessageRecorder;
  emitSyncOutcome(sessionId: string, outcome: TerminalSessionSyncOutcome): void;
  /**
   * Reverse any Pi server-side input rewrite (slash-command / `>subagent` mention expansion) on
   * an imported Pi transcript line back to the raw text the user submitted, so dedup can match it
   * against the raw HUD bubble Picky already recorded. Falls back to identity when the runtime has
   * not learned a mapping (e.g. reattached-from-history sessions with no live handle).
   */
  reverseInputExpansion(sessionId: string, text: string): string;
}

/**
 * Owns terminal-overlay JSONL watching and reconciliation. SessionSupervisor keeps the
 * public command surface, while this coordinator owns watcher lifecycle and sync rules.
 */
export class TerminalSessionCoordinator {
  private readonly tailWatchers = new Map<string, PiSessionTailWatcher>();

  constructor(private readonly deps: TerminalSessionCoordinatorDeps) {}

  hasTailWatcher(sessionId: string): boolean {
    return this.tailWatchers.has(sessionId);
  }

  async setTailEnabled(sessionId: string, enabled: boolean): Promise<void> {
    if (enabled) {
      if (this.tailWatchers.has(sessionId)) return;
      const session = this.deps.getSession(sessionId);
      if (!session) {
        logAgentd("terminal tail skipped", { sessionId, reason: "unknown session" });
        return;
      }
      const sessionFilePath = piSessionFilePathForSession(session);
      if (!sessionFilePath) {
        logAgentd("terminal tail skipped", { sessionId, reason: "no pi session file" });
        return;
      }
      const watcher = new PiSessionTailWatcher(
        sessionFilePath,
        (entries) => this.handleTailEntries(sessionId, entries),
        (error) => logAgentd("terminal tail error", { sessionId, error: error instanceof Error ? error.message : String(error) }),
        { onTruncate: () => this.handleTailTruncation(sessionId, sessionFilePath) },
      );
      try {
        await watcher.start();
        this.tailWatchers.set(sessionId, watcher);
        logAgentd("terminal tail started", { sessionId, sessionFilePath });
      } catch (error) {
        logAgentd("terminal tail start failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    const watcher = this.tailWatchers.get(sessionId);
    if (!watcher) return;
    this.tailWatchers.delete(sessionId);
    await watcher.stop().catch(() => undefined);
    logAgentd("terminal tail stopped", { sessionId });
  }

  invalidateRuntimeHandleAfterSync(
    sessionId: string,
    outcome: { activeLastMessageId?: string; baselinePiMessageId?: string; importedMessageCount: number },
  ): void {
    const activeLastMessageId = outcome.activeLastMessageId?.trim();
    if (!activeLastMessageId) return;
    const baselinePiMessageId = outcome.baselinePiMessageId?.trim();
    const activePathAdvanced = baselinePiMessageId
      ? activeLastMessageId !== baselinePiMessageId
      : outcome.importedMessageCount > 0;
    if (!activePathAdvanced || !this.deps.hasRuntimeHandle(sessionId)) return;
    // A live Picky-owned runtime naturally advances this same JSONL. Keep its handle attached so
    // sync can repair HUD history without disconnecting the still-running Pi turn. Idle handles
    // are still invalidated below because append-only changes then imply an external TUI advanced
    // the session and the in-memory branch is stale.
    if (this.deps.isRuntimeStreaming(sessionId)) {
      logAgentd("terminal session sync retained streaming runtime handle after pi session advanced", {
        sessionId,
        activeLastMessageId,
        ...(baselinePiMessageId ? { baselinePiMessageId } : {}),
        importedMessageCount: outcome.importedMessageCount,
      });
      return;
    }
    if (this.deps.retainedAsyncWork?.(sessionId)) { void this.conflict(sessionId); return; }
    void this.deps.detachRuntimeHandle(sessionId).catch(() => this.conflict(sessionId));
    logAgentd("terminal session sync invalidated runtime handle after pi session advanced", {
      sessionId,
      activeLastMessageId,
      ...(baselinePiMessageId ? { baselinePiMessageId } : {}),
      importedMessageCount: outcome.importedMessageCount,
    });
  }

  async sync(sessionId: string, baselinePiMessageId?: string): Promise<PickyAgentSession> {
    const session = this.deps.getSessionOrThrow(sessionId);
    if (this.deps.retainedAsyncWork?.(sessionId)) { await this.conflict(sessionId); throw new Error("Terminal sync blocked by outstanding async work or coverage"); }
    const sessionFilePath = piSessionFilePathForSession(session);
    if (!sessionFilePath) throw new Error(`Session has no Pi session file to sync: ${sessionId}`);
    logAgentd("terminal session sync requested", { sessionId, sessionFilePath, baselinePiMessageId });
    const result = await readPiTerminalSessionMessages(sessionFilePath, baselinePiMessageId);
    if (result.todoStateResolved) await this.deps.updateTodoState(sessionId, result.todoState);
    if (!result.baselineFound) {
      logAgentd("terminal session sync skipped", { sessionId, reason: "baseline pi message not found", baselinePiMessageId, activeLastMessageId: result.activeLastMessageId });
      this.emitSyncOutcome(sessionId, false, 0, result.activeLastMessageId, baselinePiMessageId);
      return this.deps.getSessionOrThrow(sessionId);
    }

    const existingMessages = this.deps.getSessionOrThrow(sessionId).messages ?? [];
    const existingIds = new Set(existingMessages.map((message) => message.id));
    const baselineCreatedAt = result.baselineCreatedAt;
    const hudUserTextsInWindow = existingMessages
      .filter((message) => message.kind === "user_text" && message.originatedBy === "user" && typeof message.text === "string" && message.text.trim().length > 0)
      .filter((message) => !baselineCreatedAt || message.createdAt >= baselineCreatedAt)
      .map((message) => (message.text ?? "").trim());
    const hudAgentTextsInWindow = existingMessages
      .filter((message) => message.kind === "agent_text" && typeof message.text === "string" && message.text.trim().length > 0)
      .filter((message) => !baselineCreatedAt || message.createdAt >= baselineCreatedAt)
      .map((message) => (message.text ?? "").trim());
    const messagesToImport = result.messages.filter((message) => {
      if (existingIds.has(message.id)) return false;
      const text = (message.text ?? "").trim();
      if (!text) return true;
      const candidates = message.kind === "user_text"
        ? hudUserTextsInWindow
        : message.kind === "agent_text"
          ? hudAgentTextsInWindow
          : undefined;
      if (!candidates) return true;
      // Pi rewrites `>name` subagent mentions (and slash commands) into an expanded form in its
      // JSONL. Reverse that rewrite via the runtime's learned mapping so the expanded import
      // matches the raw HUD bubble instead of surviving as a duplicate.
      const comparisonText = message.kind === "user_text" ? this.deps.reverseInputExpansion(sessionId, text) : text;
      const index = candidates.indexOf(comparisonText);
      if (index < 0) return true;
      candidates.splice(index, 1);
      return false;
    });
    this.invalidateRuntimeHandleAfterSync(sessionId, {
      activeLastMessageId: result.activeLastMessageId,
      baselinePiMessageId,
      importedMessageCount: messagesToImport.length,
    });
    if (messagesToImport.length === 0) {
      logAgentd("terminal session sync noop", { sessionId, activeLastMessageId: result.activeLastMessageId });
      this.emitSyncOutcome(sessionId, true, 0, result.activeLastMessageId, baselinePiMessageId);
      return this.deps.getSessionOrThrow(sessionId);
    }

    await this.deps.messageRecorder.recordTerminalSessionMessages(sessionId, messagesToImport);
    const latestAssistantText = [...messagesToImport].reverse().find((message) => message.kind === "agent_text")?.text?.trim();
    const latestUserText = [...messagesToImport].reverse().find((message) => message.kind === "user_text")?.text?.trim();
    const runtimeStreaming = this.deps.isRuntimeStreaming(sessionId);
    const patch: Partial<PickyAgentSession> = {
      thinkingPreview: undefined,
      ...(latestAssistantText ? { lastSummary: latestAssistantText } : {}),
      ...(latestUserText ? { logs: appendUniqueLog(this.deps.getSessionOrThrow(sessionId).logs, `${FOLLOWUP_PREFIX}${latestUserText}`), lastRequest: { source: "followUp" as const, text: latestUserText } } : {}),
    };
    if (runtimeStreaming) {
      patch.status = "running";
      patch.finalAnswer = undefined;
    } else if (latestAssistantText) {
      patch.status = "completed";
      patch.finalAnswer = latestAssistantText;
    }
    await this.deps.patchSession(sessionId, patch);
    logAgentd("terminal session synced", { sessionId, importedMessages: messagesToImport.length, activeLastMessageId: result.activeLastMessageId });
    this.emitSyncOutcome(sessionId, true, messagesToImport.length, result.activeLastMessageId, baselinePiMessageId);
    return this.deps.getSessionOrThrow(sessionId);
  }

  private handleTailTruncation(sessionId: string, sessionFilePath: string): void {
    if (!this.deps.hasRuntimeHandle(sessionId)) return;
    if (this.deps.retainedAsyncWork?.(sessionId)) { void this.conflict(sessionId); return; }
    void this.deps.detachRuntimeHandle(sessionId).catch(() => this.conflict(sessionId));
    logAgentd("terminal tail invalidated runtime handle after pi session rewrite", { sessionId, sessionFilePath });
  }

  private async handleTailEntries(sessionId: string, entries: PiSessionTailEntry[]): Promise<void> {
    if (await this.deferForAsyncWork(sessionId)) return;
    await this.importTailEntries(sessionId, entries);
  }

  private async importTailEntries(sessionId: string, entries: PiSessionTailEntry[]): Promise<void> {
    const session = this.deps.getSession(sessionId);
    if (!session) return;

    const inferred = inferTerminalStatusFromEntries(entries);
    const patch: Partial<PickyAgentSession> = {};
    if (!this.deps.isRuntimeStreaming(sessionId)) {
      const existingIds = new Set((session.messages ?? []).map((message) => message.id));
      const messagesToImport = piSessionEntriesToPickyMessages(entries, session.cwd)
        .map((message) => message.kind === "user_text" && message.text
          ? { ...message, text: this.deps.reverseInputExpansion(sessionId, message.text) }
          : message)
        .filter((message) => !existingIds.has(message.id));
      if (messagesToImport.length > 0) {
        if (this.deps.hasRuntimeHandle(sessionId)) {
          await this.deps.detachRuntimeHandle(sessionId);
          logAgentd("terminal tail invalidated idle runtime handle after pi session advanced", { sessionId });
        }
        await this.deps.messageRecorder.recordTerminalSessionMessages(sessionId, messagesToImport);
        const latestAssistantText = [...messagesToImport].reverse().find((message) => message.kind === "agent_text")?.text?.trim();
        const latestUserText = [...messagesToImport].reverse().find((message) => message.kind === "user_text")?.text?.trim();
        if (latestUserText) {
          patch.logs = appendUniqueLog(this.deps.getSessionOrThrow(sessionId).logs, `${FOLLOWUP_PREFIX}${latestUserText}`);
          patch.lastRequest = { source: "followUp", text: latestUserText };
          patch.finalAnswer = undefined;
          patch.thinkingPreview = undefined;
        }
        if (latestAssistantText) {
          patch.lastSummary = latestAssistantText;
          if (inferred === "completed") patch.finalAnswer = latestAssistantText;
        }
        logAgentd("terminal tail messages imported", { sessionId, messages: messagesToImport.length });
      }
    }

    const current = this.deps.getSessionOrThrow(sessionId);
    const statusAllowed = inferred
      && current.status !== inferred
      && !(current.status === "cancelled" && inferred !== "completed");
    if (statusAllowed) {
      patch.status = inferred;
      logAgentd("terminal tail status patch", { sessionId, from: current.status, to: inferred });
    }
    if (Object.keys(patch).length > 0) await this.deps.patchSession(sessionId, patch);
  }

  private async deferForAsyncWork(sessionId: string): Promise<boolean> {
    if (!this.deps.retainedAsyncWork?.(sessionId)) return false;
    await this.conflict(sessionId); return true;
  }

  private async conflict(sessionId: string): Promise<void> {
    logAgentd("terminal transcript conflict retained async runtime", { sessionId });
    try { await this.deps.patchSession(sessionId, { status: "blocked", lastSummary: "Terminal transcript changed while async work or coverage remains unresolved; sync deferred" }); }
    catch (error) { logAgentd("terminal conflict persistence failed", { sessionId, error: String(error) }); }
  }

  private emitSyncOutcome(
    sessionId: string,
    baselineFound: boolean,
    importedMessageCount: number,
    activeLastMessageId?: string,
    baselinePiMessageId?: string,
  ): void {
    this.deps.emitSyncOutcome(sessionId, {
      baselineFound,
      importedMessageCount,
      activeLastMessageId,
      baselinePiMessageId,
    });
  }
}
