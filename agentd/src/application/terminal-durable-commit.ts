import { stoppedTurnMarker } from "../domain/turn-stop-marker.js";
import { shouldIgnoreAsyncCycleTerminal } from "../domain/async-work-aggregate.js";
import type { PickyActivitySummary, PickyAgentSession, PickyArtifact, PickySessionMessage, PickySessionProjectionMutation } from "../protocol.js";
import { buildSessionProjectionMutations, finalizeTerminalSession, type TerminalRuntimeStatusEvent, type TerminalTransientReset } from "../domain/terminal-session-finalization.js";
export { buildSessionProjectionMutations } from "../domain/terminal-session-finalization.js";
export { commitSessionProjection, projectionCommitRevision, publishSessionProjectionCommit, sessionProjectionCommitMutations, type SessionCommit } from "./session-projection-commit-publisher.js";
import { cleanFinalAnswer } from "../domain/session-summary.js";
import { failedTurnPresentation } from "../domain/failed-turn-presentation.js";
import { hasActivity, zeroActivitySummary } from "../domain/activity-summary.js";
import { projectionCommitRevision } from "./session-projection-commit-publisher.js";
import type { RuntimeEvent } from "../runtime/types.js";
import type { RuntimeTerminalSnapshot } from "./runtime-event-handler.js";
import type { SessionMessageTerminalSnapshot } from "../session-message-builder.js";
import { randomUUID } from "node:crypto";

export interface TerminalDurableCommitDependencies {
  runExclusiveMessageOperation(sessionId: string, work: () => Promise<void>): Promise<void>;
  runSessionWrite(sessionId: string, work: () => Promise<void>): Promise<void>;
  getSession(sessionId: string): PickyAgentSession;
  messageSnapshot(sessionId: string): SessionMessageTerminalSnapshot;
  runtimeSnapshot(sessionId: string): RuntimeTerminalSnapshot;
  turnActivity(sessionId: string): PickyActivitySummary | undefined;
  materialize(session: PickyAgentSession): Promise<{ artifacts: PickyArtifact[]; emittedArtifacts: PickyArtifact[] } | undefined>;
  save(session: PickyAgentSession): Promise<void>;
  aggregateSession?(before: PickyAgentSession, proposed: PickyAgentSession, event: Extract<RuntimeEvent, { type: "status" }>): PickyAgentSession;
  setSession(sessionId: string, session: PickyAgentSession): void;
  rehydrateMessageSession(sessionId: string, messages: readonly PickySessionMessage[]): void;
  resetTerminalAssistantDraft(sessionId: string): void;
  resetTerminalThinkingDraft(sessionId: string): void;
  resetTerminalThinkingActive(sessionId: string): void;
  clearTerminalPendingThinkingFlush(sessionId: string): void;
  markTerminalRunProcessed(sessionId: string): void;
  clearTurnActivity(sessionId: string): void;
  publish(sessionId: string, publication: TerminalCommitPublication, committedActivity: boolean, emittedArtifacts: readonly PickyArtifact[]): Promise<void>;
  isPickleSession(sessionId: string): boolean;
  notifyPickleCompletion(sessionId: string, session: PickyAgentSession): Promise<void>;
  logNotificationFailure(sessionId: string, error: unknown): void;
}

export interface TerminalCommitPublication {
  readonly before: PickyAgentSession;
  readonly after: PickyAgentSession;
  readonly mutations: readonly PickySessionProjectionMutation[];
  readonly revision: number;
}

/**
 * Runs the terminal transaction in the same journal chain as every message operation, then in
 * the supervisor write chain. The nested order ensures new journal work queues behind terminal
 * persistence instead of retaining a stale pre-terminal journal while its save is in flight.
 *
 * The completion is announced after both chains have released, and this function does not wait for
 * it: the forward can wait a minute for the Host's link, and nothing that writes the Pickle (a
 * follow-up, a rename, an archive, a lease return) may queue behind that.
 */
export async function finalizeTerminalOperation(
  dependencies: TerminalDurableCommitDependencies,
  sessionId: string,
  event: Extract<RuntimeEvent, { type: "status" }>,
): Promise<void> {
  let completed: PickyAgentSession | undefined;
  await dependencies.runExclusiveMessageOperation(sessionId, async () => {
    await dependencies.runSessionWrite(sessionId, async () => {
      const before = dependencies.getSession(sessionId);
      if (shouldIgnoreAsyncCycleTerminal(before, event.cycleId)) return;
      const messageSnapshot = dependencies.messageSnapshot(sessionId);
      const runtimeSnapshot = dependencies.runtimeSnapshot(sessionId);
      const now = new Date().toISOString();
      const activitySnapshot = dependencies.turnActivity(sessionId);
      // SessionMessageBuilder owns uncommitted journal text. A non-empty runtime draft with an
      // empty builder draft means that text already crossed a boundary such as tool start and was
      // persisted. Reusing it here would append the same bubble again on cancellation. Only use
      // the terminal payload fallback when the runtime delivered the whole response without deltas.
      const assistantDraft = messageSnapshot.assistantDraft
        || (runtimeSnapshot.assistantDraft ? "" : cleanFinalAnswer(event.finalAnswer))
        || "";
      const messages = stageTerminalMessages(
        before,
        messageSnapshot.journal,
        assistantDraft,
        activitySnapshot,
        event,
        now,
      );
      const prepared = {
        messages,
        artifacts: before.artifacts,
        activitySummary: activitySnapshot ? zeroActivitySummary() : before.activitySummary,
      };
      const provisional = finalizeTerminalSession({
        currentSession: before,
        messageSnapshot,
        runtimeSnapshot,
        event: event as TerminalRuntimeStatusEvent,
        prepared,
        now,
      });
      const materialized = await dependencies.materialize(provisional.nextSession);
      const finalization = materialized
        ? finalizeTerminalSession({
          currentSession: before,
          messageSnapshot,
          runtimeSnapshot,
          event: event as TerminalRuntimeStatusEvent,
          prepared: { ...prepared, artifacts: materialized.artifacts },
          now,
        })
        : provisional;
      const { after, mutations } = aggregateTerminalCommit(dependencies, before, finalization, event);

      // The one terminal persistence effect. No reset, projection event, or notification precedes it.
      await dependencies.save(after);
      dependencies.setSession(sessionId, after);
      applyTransientResets(dependencies, sessionId, finalization.transientResets, after.messages ?? []);
      dependencies.markTerminalRunProcessed(sessionId);
      dependencies.clearTurnActivity(sessionId);
      await dependencies.publish(sessionId, {
        before,
        after,
        mutations,
        revision: after.revision ?? 0,
      }, Boolean(activitySnapshot), materialized?.emittedArtifacts ?? []);
      // Completion is produced exactly once from the durable terminal commit,
      // after save and projection publication. Failed/cancelled/no-turn status
      // events never enter the success-notification route. Whether a completion
      // that asks for no channel still goes anywhere (it does under a Host) is
      // the completion coordinator's decision, not made here.
      if (!dependencies.isPickleSession(sessionId)
          || after.status !== "completed"
          || event.noTurnRan === true) return;
      completed = after;
    });
  });
  if (completed) announceCompletion(dependencies, sessionId, completed);
}

/** Starts the announcement of the committed state, outside every lock. A failure is logged; the commit it follows already stands. */
function announceCompletion(dependencies: TerminalDurableCommitDependencies, sessionId: string, committed: PickyAgentSession): void {
  void (async () => {
    try {
      await dependencies.notifyPickleCompletion(sessionId, committed);
    } catch (error) {
      dependencies.logNotificationFailure(sessionId, error);
    }
  })();
}

function aggregateTerminalCommit(
  dependencies: TerminalDurableCommitDependencies,
  before: PickyAgentSession,
  finalization: ReturnType<typeof finalizeTerminalSession>,
  event: Extract<RuntimeEvent, { type: "status" }>,
) {
  const proposed = dependencies.aggregateSession?.(before, finalization.nextSession, event) ?? finalization.nextSession;
  const mutations = proposed === finalization.nextSession ? finalization.mutations : buildSessionProjectionMutations(before, proposed);
  return { after: { ...proposed, revision: projectionCommitRevision(before.revision ?? 0, mutations) }, mutations };
}

function applyTransientResets(
  dependencies: TerminalDurableCommitDependencies,
  sessionId: string,
  resets: readonly TerminalTransientReset[],
  messages: readonly PickySessionMessage[],
): void {
  for (const reset of resets) {
    switch (reset) {
      case "SessionMessageBuilder.states":
        dependencies.rehydrateMessageSession(sessionId, messages);
        break;
      case "RuntimeEventHandler.assistantDrafts":
        dependencies.resetTerminalAssistantDraft(sessionId);
        break;
      case "RuntimeEventHandler.thinkingDrafts":
        dependencies.resetTerminalThinkingDraft(sessionId);
        break;
      case "RuntimeEventHandler.thinkingActive":
        dependencies.resetTerminalThinkingActive(sessionId);
        break;
      case "RuntimeEventHandler.pendingThinkingFlushes":
        dependencies.clearTerminalPendingThinkingFlush(sessionId);
        break;
      default: {
        const unhandled: never = reset;
        throw new Error(`Unhandled terminal transient reset: ${String(unhandled)}`);
      }
    }
  }
}

export interface TerminalV1PublicationDependencies {
  nextSeq(sessionId: string): number;
  chainEmit(sessionId: string, work: () => Promise<void>): Promise<void>;
  emitMessageAppended(sessionId: string, message: PickySessionMessage, seq: number): void;
  emitMessageRemoved(sessionId: string, messageId: string, seq: number): void;
  emitMessageReplaced(sessionId: string, messageId: string, message: PickySessionMessage, seq: number): void;
  emitActivityUpdated(sessionId: string, activity: PickyActivitySummary, seq: number): void;
  emitSessionMeta(session: PickyAgentSession): void;
  emitArtifact(sessionId: string, artifact: PickyArtifact): void;
}

/** Replays the unchanged v1 event dialect from the single committed terminal projection. */
export async function emitTerminalV1Compatibility(
  dependencies: TerminalV1PublicationDependencies,
  sessionId: string,
  before: PickyAgentSession,
  after: PickyAgentSession,
  committedActivity: boolean,
  emittedArtifacts: readonly PickyArtifact[],
): Promise<void> {
  const previousMessages = new Map((before.messages ?? []).map((message) => [message.id, message]));
  const nextMessages = new Map((after.messages ?? []).map((message) => [message.id, message]));
  const appended = (after.messages ?? []).filter((message) => !previousMessages.has(message.id));
  const removed = (before.messages ?? []).filter((message) => !nextMessages.has(message.id));
  const replaced = (after.messages ?? []).filter((message) => {
    const previous = previousMessages.get(message.id);
    return previous !== undefined && JSON.stringify(previous) !== JSON.stringify(message);
  });
  const emit = async (type: "append" | "remove" | "replace", message: PickySessionMessage): Promise<void> => {
    const seq = dependencies.nextSeq(sessionId);
    await dependencies.chainEmit(sessionId, async () => {
      if (type === "append") dependencies.emitMessageAppended(sessionId, message, seq);
      else if (type === "remove") dependencies.emitMessageRemoved(sessionId, message.id, seq);
      else dependencies.emitMessageReplaced(sessionId, message.id, message, seq);
    });
  };

  for (const message of appended.filter((message) => message.kind === "agent_text")) await emit("append", message);
  for (const message of removed) await emit("remove", message);
  for (const message of appended.filter((message) => message.kind === "agent_activity")) await emit("append", message);
  if (committedActivity) {
    const seq = dependencies.nextSeq(sessionId);
    await dependencies.chainEmit(sessionId, async () => { dependencies.emitActivityUpdated(sessionId, zeroActivitySummary(), seq); });
  }
  for (const message of appended.filter((message) => message.kind !== "agent_text" && message.kind !== "agent_activity")) await emit("append", message);
  for (const message of replaced) await emit("replace", message);
  dependencies.emitSessionMeta(after);
  for (const artifact of emittedArtifacts) dependencies.emitArtifact(sessionId, artifact);
}

function stageTerminalMessages(
  session: PickyAgentSession,
  journal: readonly PickySessionMessage[],
  assistantDraft: string,
  activitySnapshot: PickyActivitySummary | undefined,
  event: Extract<RuntimeEvent, { type: "status" }>,
  now: string,
): PickySessionMessage[] {
  const messages = journal
    .filter((message) => message.kind !== "agent_thinking")
    .map((message) => (
      !session.asyncWorkSummary && session.pendingExtensionUiRequest?.id === message.id
        ? { ...message, cancelledAt: now }
        : structuredClone(message)
    ));
  if (assistantDraft) {
    messages.push({
      id: `msg-agent-text-${randomUUID()}`,
      kind: "agent_text",
      createdAt: now,
      text: assistantDraft,
      ...(event.assistantRun ? { assistantRun: event.assistantRun } : {}),
    });
  }
  if (activitySnapshot && hasActivity(activitySnapshot)) {
    messages.push({
      id: `msg-activity-${randomUUID()}`,
      kind: "agent_activity",
      createdAt: now,
      activitySnapshot: structuredClone(activitySnapshot),
    });
  }
  if (event.status === "failed" && !event.compactionFailed) {
    // The agent's own summary stays verbatim; Picky's own sentence travels as a localizable code.
    const presentation = failedTurnPresentation(event.summary, { provider: event.failedProvider, account: event.failedAccount });
    messages.push({
      id: `msg-error-${randomUUID()}`,
      kind: "agent_error",
      createdAt: now,
      errorMessage: event.summary ?? "Agent failed",
      presentation,
    });
  }
  if (event.status === "cancelled") {
    const marker = stoppedTurnMarker(event.stoppedFor);
    if (marker) messages.push({ id: `msg-system-${randomUUID()}`, kind: "system", createdAt: now, ...marker });
  }
  return messages;
}
