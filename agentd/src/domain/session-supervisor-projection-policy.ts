import { changesReleaseSafety, hasAsyncExecutionObligations, isAsyncTracked } from "./async-work-aggregate.js";
import { summaryFromFinalAnswer } from "./session-summary.js";
import type { PickyAgentSession, PickyContextPacket, PickyMainAgentMessage, PickyMainAgentState, PickyMessagePresentation, PickySubagentRun } from "../protocol.js";
import { zeroActivitySummary } from "./activity-summary.js";
import type { MainRolloverPickleSession } from "./main-agent-policy.js";
import { quickReplyOriginFromContextSource } from "./main-agent-policy.js";
import { appendUniqueLog } from "./pi-session-files.js";
import { isTerminalStatus } from "./session-status.js";
import { settleActiveTools } from "./tool-activity.js";

/**
 * Pure session shapes consumed by SessionSupervisor. The supervisor remains the
 * only owner that mutates, persists, or emits these projections.
 */
export function buildResumedHandoffPickleSession(input: {
  id: string;
  title: string;
  cwd: string | undefined;
  now: string;
  sessionFilePath: string;
  sourceSessionFilePath: string;
  artifacts: PickyAgentSession["artifacts"];
  notifyMainOnCompletion: boolean;
  notifyMacOSOnCompletion: boolean;
}): PickyAgentSession {
  return {
    id: input.id,
    revision: 0,
    title: input.title,
    status: "queued",
    cwd: input.cwd,
    createdAt: input.now,
    updatedAt: input.now,
    lastSummary: "Resuming source Pi session",
    logs: [
      `pi session: ${input.sessionFilePath}`,
      `source pi session snapshot: ${input.sourceSessionFilePath}`,
    ],
    notifyMainOnCompletion: input.notifyMainOnCompletion,
    notifyMacOSOnCompletion: input.notifyMacOSOnCompletion,
    tools: [],
    artifacts: input.artifacts,
    changedFiles: [],
    activitySummary: zeroActivitySummary(),
    piSessionFilePath: input.sessionFilePath,
  };
}

export function buildEmptyPickleSession(input: {
  id: string;
  title: string;
  cwd: string | undefined;
  now: string;
  notifyMainOnCompletion: boolean;
  notifyMacOSOnCompletion: boolean;
}): PickyAgentSession {
  return {
    id: input.id,
    revision: 0,
    title: input.title,
    status: "waiting_for_input",
    cwd: input.cwd,
    createdAt: input.now,
    updatedAt: input.now,
    lastSummary: "Ready for instructions",
    logs: [],
    notifyMainOnCompletion: input.notifyMainOnCompletion,
    notifyMacOSOnCompletion: input.notifyMacOSOnCompletion,
    tools: [],
    artifacts: [],
    changedFiles: [],
    activitySummary: zeroActivitySummary(),
  };
}

export function buildDuplicatedPickleSession(input: {
  id: string;
  source: PickyAgentSession;
  cwd: string | undefined;
  now: string;
  sessionFilePath: string;
}): PickyAgentSession {
  const sourceMessages = input.source.messages ?? [];
  return {
    id: input.id,
    revision: 0,
    // The copy shows the source's title. A name the user gave stays theirs; an automatic one keeps following Pi's own name,
    // which the copied transcript carries.
    title: input.source.title,
    ...(input.source.titleOrigin ? { titleOrigin: input.source.titleOrigin } : {}),
    status: "waiting_for_input",
    cwd: input.cwd,
    createdAt: input.now,
    updatedAt: input.now,
    lastSummary: "Duplicated from existing Pickle",
    logs: [
      `duplicated from session: ${input.source.id}`,
      ...(input.cwd ? [`source cwd: ${input.cwd}`] : []),
      `pi session: ${input.sessionFilePath}`,
    ],
    notifyMainOnCompletion: input.source.notifyMainOnCompletion ?? false,
    notifyMacOSOnCompletion: input.source.notifyMacOSOnCompletion ?? false,
    tools: [],
    artifacts: [],
    changedFiles: [],
    activitySummary: zeroActivitySummary(),
    messages: sourceMessages.map((message) => ({ ...message })),
    piSessionFilePath: input.sessionFilePath,
  };
}

export function buildPinnedPickleSession(input: {
  id: string;
  title: string;
  context: PickyContextPacket;
  now: string;
  logs: string[];
  sessionFilePath: string | undefined;
  artifacts: PickyAgentSession["artifacts"];
}): PickyAgentSession {
  return {
    id: input.id,
    revision: 0,
    title: input.title,
    status: "completed",
    cwd: input.context.cwd,
    createdAt: input.now,
    updatedAt: input.now,
    lastSummary: "Pinned completed Pi session",
    finalAnswer: "Pinned from an idle Pi session. No Pickle run has been started yet.",
    logs: input.logs,
    piSessionFilePath: input.sessionFilePath,
    ...(input.context.transcript?.trim() ? { lastRequest: { source: "transcript" as const, text: input.context.transcript.trim() } } : {}),
    notifyMainOnCompletion: false,
    notifyMacOSOnCompletion: false,
    pinned: true,
    tools: [],
    artifacts: input.artifacts,
    changedFiles: [],
    activitySummary: zeroActivitySummary(),
  };
}

export function buildVisibleSession(input: {
  id: string;
  title: string;
  cwd: string | undefined;
  now: string;
  notifyMainOnCompletion: boolean | undefined;
  notifyMacOSOnCompletion: boolean | undefined;
  artifacts: PickyAgentSession["artifacts"];
}): PickyAgentSession {
  return {
    id: input.id,
    revision: 0,
    title: input.title,
    status: "queued",
    cwd: input.cwd,
    createdAt: input.now,
    updatedAt: input.now,
    logs: [],
    ...(input.notifyMainOnCompletion === undefined ? {} : { notifyMainOnCompletion: input.notifyMainOnCompletion }),
    ...(input.notifyMacOSOnCompletion === undefined ? {} : { notifyMacOSOnCompletion: input.notifyMacOSOnCompletion }),
    tools: [],
    artifacts: input.artifacts,
    changedFiles: [],
    activitySummary: zeroActivitySummary(),
  };
}

/**
 * A new session once its runtime is attached: running, unless the runtime already moved it on. The runtime starts the prompt as soon as
 * it exists, so a short first turn can be over (or waiting on a question) by then, and that status stays.
 */
export function startedVisibleSession(current: PickyAgentSession, now: string): PickyAgentSession {
  return current.status === "queued" ? { ...current, status: "running", lastSummary: "Started", thinkingPreview: undefined, updatedAt: now } : current;
}

/** No run survives a restart of the runtime that tracked it; one still recorded as running ended with it, outcome unknown. */
function settleRunningSubagentRuns(runs: readonly PickySubagentRun[]): PickySubagentRun[] {
  return runs.map((run) => (run.status === "running" ? { ...run, status: "error", errorClass: "interrupted" } : run));
}

export function buildInterruptedRuntimeLiveStatePatch(session: PickyAgentSession): Partial<PickyAgentSession> {
  return {
    pendingExtensionUiRequest: undefined,
    thinkingPreview: undefined,
    tools: settleActiveTools(session.tools, "Tool was interrupted by a Picky daemon restart."),
    subagentRuns: settleRunningSubagentRuns(session.subagentRuns ?? []),
    queuedSteers: [],
    queuedFollowUps: [],
    activitySummary: zeroActivitySummary(),
  };
}

export function buildOrphanedChildRecoverySession(
  session: PickyAgentSession,
  interruptedPatch: Partial<PickyAgentSession>,
  now: string,
  markerLog: string,
  summary: string,
): PickyAgentSession {
  return {
    ...session,
    ...interruptedPatch,
    status: "blocked",
    lastSummary: summary,
    logs: session.logs.filter((line) => line !== markerLog),
    updatedAt: now,
  };
}

export function buildArchivedSessionRestartCancellation(
  session: PickyAgentSession,
  interruptedPatch: Partial<PickyAgentSession>,
  now: string,
): PickyAgentSession {
  return {
    ...session,
    ...interruptedPatch,
    status: isAsyncTracked(session) ? "blocked" : "cancelled",
    lastSummary: "Archived session was not resumed after daemon restart",
    updatedAt: now,
  };
}

export function buildUnattachedRuntimeBlock(
  session: PickyAgentSession,
  interruptedPatch: Partial<PickyAgentSession>,
  now: string,
  failureLog: string,
): PickyAgentSession {
  return {
    ...session,
    ...interruptedPatch,
    status: "blocked",
    lastSummary: failureLog,
    logs: appendUniqueLog(session.logs, failureLog),
    updatedAt: now,
  };
}

export function buildRuntimeReattachPatch(
  session: PickyAgentSession,
  interruptedPatch: Partial<PickyAgentSession>,
  hadPendingExtensionUiRequest: boolean,
): Partial<PickyAgentSession> {
  if (isTerminalStatus(session.status)) return { ...interruptedPatch };
  // A never-started async Pickle has no model run to report as interrupted.
  if (session.status === "waiting_for_input" && hasNoAsyncReentryObligations(session)) return { ...interruptedPatch };
  return {
    ...interruptedPatch,
    status: "blocked",
    lastSummary: hadPendingExtensionUiRequest
      ? "Picky daemon restarted; the previous question can no longer be answered. Send a follow-up or steer message to continue."
      : "Previous run was interrupted by daemon restart; send a follow-up or steer message to continue.",
  };
}

/**
 * Journal line for a Pickle that a daemon restart stopped mid-work. The runtime that held its queued
 * steers and follow-ups is gone, so they are cleared and never sent; their text, as the user wrote
 * it, is quoted here so it stays on screen instead of disappearing. Nothing is resent automatically.
 */
export function buildRestartInterruptionNotice(session: PickyAgentSession): {
  text: string;
  presentation: Extract<PickyMessagePresentation, { code: "sessionInterruptedByRestart" }>;
} {
  const unsent = [...(session.queuedSteers ?? []), ...(session.queuedFollowUps ?? [])]
    .sort((left, right) => left.enqueuedAt.localeCompare(right.enqueuedAt))
    .map((item) => (item.displayText ?? item.text).trim())
    .filter((text) => text.length > 0);
  const detail = unsent.join("\n\n");
  const sentence = "Picky restarted while this Pickle was working, so the work stopped. Send a message to continue.";
  return detail
    ? { text: `${sentence}\n\nNot sent:\n\n${detail}`, presentation: { code: "sessionInterruptedByRestart", params: { detail } } }
    : { text: sentence, presentation: { code: "sessionInterruptedByRestart" } };
}

export function buildRuntimeSessionReplacementPatch(input: {
  cwd: string | undefined;
  title: string;
  /** Carried through explicitly so a reset title also clears its user-assigned origin. */
  titleOrigin: PickyAgentSession["titleOrigin"];
  sessionFilePath: string | undefined;
}): Partial<PickyAgentSession> {
  return {
    title: input.title,
    titleOrigin: input.titleOrigin,
    status: "waiting_for_input",
    cwd: input.cwd,
    lastSummary: "Ready for instructions",
    finalAnswer: undefined,
    lastRequest: undefined,
    thinkingPreview: undefined,
    pendingExtensionUiRequest: undefined,
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    todoState: undefined,
    subagentRuns: [],
    messages: [],
    queuedSteers: [],
    queuedFollowUps: [],
    activitySummary: zeroActivitySummary(),
    contextUsage: undefined,
    piSessionFilePath: input.sessionFilePath,
    pinned: false,
  };
}

/** What a user message was sent with, drawn under its bubble. */
export type MainMessageReferences = Pick<PickyMainAgentMessage, "screenContext" | "inboxItem" | "meeting" | "replyTo">;

export function buildAppendedMainMessageState(
  state: PickyMainAgentState,
  role: PickyMainAgentMessage["role"],
  text: string,
  createdAt: string,
  messageLimit: number,
  presentation?: PickyMainAgentMessage["presentation"],
  references: MainMessageReferences = {},
): { message: PickyMainAgentMessage; patch: Partial<PickyMainAgentState> } {
  const { screenContext, inboxItem, meeting, replyTo } = references;
  const message: PickyMainAgentMessage = {
    role,
    text,
    createdAt,
    ...(presentation ? { presentation } : {}),
    ...(screenContext ? { screenContext } : {}),
    ...(inboxItem ? { inboxItem } : {}),
    ...(meeting ? { meeting } : {}),
    ...(replyTo ? { replyTo } : {}),
  };
  const patch: Partial<PickyMainAgentState> = { messages: [...state.messages, message].slice(-messageLimit) };
  if (role === "user") {
    patch.epochTurnCount = (state.epochTurnCount ?? 0) + 1;
    patch.epochStartedAt = state.epochStartedAt ?? createdAt;
  }
  return { message, patch };
}

export function projectMainAgentSessionInfo(state: PickyMainAgentState): { sessionFilePath?: string; cwd?: string } {
  const sessionFilePath = state.sessionFilePath?.trim();
  const cwd = state.cwd?.trim();
  return {
    ...(sessionFilePath ? { sessionFilePath } : {}),
    ...(cwd ? { cwd } : {}),
  };
}

export function projectMainRolloverPickleSessions(
  sessions: Iterable<PickyAgentSession>,
  pickleSessionIds: ReadonlySet<string>,
  limit: number,
): MainRolloverPickleSession[] {
  return [...sessions]
    .filter((session) => pickleSessionIds.has(session.id))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, limit)
    .map((session) => ({ id: session.id, title: session.title, status: session.status }));
}

export type MainReplyMetadata = {
  originSource: ReturnType<typeof quickReplyOriginFromContextSource> | "system";
  replyKind: "pickleCompletion" | "taskCompletion" | "main";
  sessionId?: string;
  /** Set for a turn a phone or a messenger started (`remoteContextChannel`). */
  remoteChannel?: string;
};

export function projectMainReplyMetadata(
  contextId: string,
  currentContext: PickyContextPacket | undefined,
  pickleSessionIds: ReadonlySet<string>,
  externalPickleReplyContexts: ReadonlySet<string>,
  didStreamNarration = false,
): MainReplyMetadata & { didStreamNarration?: true } {
  const isPickleReply = pickleSessionIds.has(contextId) || externalPickleReplyContexts.has(contextId);
  return {
    originSource: contextId === currentContext?.id ? quickReplyOriginFromContextSource(currentContext.source) : "system",
    replyKind: isPickleReply ? "pickleCompletion" : "main",
    ...(isPickleReply ? { sessionId: contextId } : {}),
    ...(didStreamNarration ? { didStreamNarration: true } : {}),
  };
}

export const ARCHIVED_SESSION_RETENTION_DAYS = 30;
const ARCHIVED_SESSION_RETENTION_MS = ARCHIVED_SESSION_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/**
 * Every archived Pickle is deleted once it has been archived for the retention period, whatever its
 * status or background work, exactly as the setting note says (user decision, 2026-10-13). This
 * replaces the async design's TTL exemption for unknown or unsettled work. The caller deletes through
 * the explicit delete path, which stops attached work first and keeps the Pickle when that cleanup
 * cannot be confirmed, so it is retried at the next start.
 */
export function shouldPurgeArchivedSession(session: PickyAgentSession, now: number): boolean {
  if (session.archived !== true) return false;
  const ageSource = session.archivedAt ?? session.updatedAt;
  return now - new Date(ageSource).getTime() >= ARCHIVED_SESSION_RETENTION_MS;
}

/** An absent runtime cannot turn old-owner resources or delivery obligations into empty work. */
/** Startup restore must persist a session when recovery or Pickle defaults changed it from disk. */
export function restoredSessionNeedsCommit(session: PickyAgentSession, persisted: PickyAgentSession, releasedOwner: boolean): boolean {
  return isAsyncTracked(session) && !releasedOwner || session.piSessionFilePath !== persisted.piSessionFilePath
    || session.notifyMainOnCompletion !== persisted.notifyMainOnCompletion
    || session.notifyMacOSOnCompletion !== persisted.notifyMacOSOnCompletion;
}

export function hasQuiescentReleasedAsyncOwner(session: PickyAgentSession): boolean {
  const control = session.asyncControl;
  const approval = control?.releasePrepared;
  const result = session.asyncControlJournal?.find((entry) => entry.result.operationId === approval?.operationId)?.result;
  return session.archived === true && !!approval && !!result && releaseEvidenceMatches(session, approval, result)
    && control?.admissionState === "closed" && session.asyncWorkSummary?.canReleaseRuntime === true
    && session.asyncWorkSummary.tracking === "ready" && !hasAsyncExecutionObligations(session.asyncTasks ?? [])
    && (session.completionTickets ?? []).every((ticket) => ticket.state === "handled" || ticket.state === "suppressed")
    && !control.operations.some((operation) => operation.outcome === "accepted" || operation.outcome === "blocked_cleanup" || operation.outcome === "blocked_delivery");
}

/**
 * A released archive has no runtime until a fresh owner resumes it, so a daemon that saves it in that
 * state (a title read from Pi while loading, a rename) cannot observe async work. When the save leaves
 * every release fact as it was, the summary the release was approved against still holds. Recomputing
 * it without a runtime would read "reconciling" and move the work revision past the approval, and
 * `unarchive` would then refuse the archive.
 */
export function keepsReleasedArchiveSummary(before: PickyAgentSession, proposed: PickyAgentSession): boolean {
  if (!hasQuiescentReleasedAsyncOwner(before)) return false;
  const kept = { ...proposed, asyncWorkSummary: before.asyncWorkSummary };
  return hasQuiescentReleasedAsyncOwner(kept) && !changesReleaseSafety(before, kept);
}

function releaseEvidenceMatches(session: PickyAgentSession, approval: NonNullable<NonNullable<PickyAgentSession["asyncControl"]>["releasePrepared"]>, result: NonNullable<PickyAgentSession["asyncControlJournal"]>[number]["result"]): boolean {
  return result.outcome === "settled" && result.releaseApproval?.releaseToken === approval.releaseToken
    && approval.sessionId === session.id && approval.archiveIntentId === session.asyncArchiveIntentId
    && approval.daemonInstanceId === result.daemonInstanceId && approval.runtimeInstanceId === result.runtimeInstanceId
    && approval.workRevision === session.asyncWorkSummary?.workRevision && approval.controlGeneration === session.asyncControl?.controlGeneration;
}

export function shouldRestoreInterruptedRuntime(session: PickyAgentSession, releasedOwner: boolean): boolean {
  return !isTerminalStatus(session.status) && !(session.archived === true && releasedOwner);
}

export function shouldResumeIdleAsyncSession(session: PickyAgentSession, releasedOwner: boolean, hasPiSessionFile: boolean): boolean {
  return isAsyncTracked(session) && !releasedOwner && session.archived !== true && session.status === "completed" && hasPiSessionFile;
}

export const ASYNC_RESTART_SUMMARY = "Async owner restarted; resource and delivery reconciliation required";

/**
 * The state `recoverAsyncSession` holds an async session in until its restarted runtime reconciles
 * it. Only the daemon's own startup produces it; no client has seen it when it resolves.
 */
export function isAsyncRestartPlaceholder(session: Pick<PickyAgentSession, "status" | "lastSummary">): boolean {
  return session.status === "blocked" && session.lastSummary === ASYNC_RESTART_SUMMARY;
}

function hasNoInterruptedSessionActivity(session: PickyAgentSession): boolean {
  return !session.pendingExtensionUiRequest && !(session.queuedSteers?.length || session.queuedFollowUps?.length)
    && !session.tools.some((tool) => tool.status === "running")
    && !subagentMirrorShowsRunningWork(session);
}

/**
 * The subagent list is a display mirror of work the async task records track. A tracked session's tasks say what was in
 * flight, so a `running` mirror record alone is not evidence of cut-off work: it can outlive its run (a number reused
 * after a runtime replacement, a missed settle). Only a session without work records has nothing but the mirror to go by.
 */
function subagentMirrorShowsRunningWork(session: PickyAgentSession): boolean {
  return !isAsyncTracked(session) && (session.subagentRuns ?? []).some((run) => run.status === "running");
}

/** A tracked session whose work records owe nothing has no live run; mirror records still `running` are stale and are settled. */
function settleStaleSubagentRuns(session: PickyAgentSession): PickyAgentSession {
  if (!isAsyncTracked(session) || !(session.subagentRuns ?? []).some((run) => run.status === "running")) return session;
  return { ...session, subagentRuns: settleRunningSubagentRuns(session.subagentRuns ?? []) };
}

function hasNoAsyncReentryObligations(session: PickyAgentSession): boolean {
  return !!session.asyncWorkSummary && !!session.asyncControl && !session.agentCycle && !session.asyncWorkSummary.episode
    && hasNoInterruptedSessionActivity(session) && !session.asyncControl.releasePrepared
    && !hasAsyncExecutionObligations(session.asyncTasks ?? [])
    && (session.completionTickets ?? []).every((ticket) => ticket.state === "handled" || ticket.state === "suppressed")
    && !session.asyncControl?.operations.some((operation) => ["accepted", "blocked_cleanup", "blocked_delivery"].includes(operation.outcome));
}

function idleReentryStatus(session: PickyAgentSession): PickyAgentSession["status"] | undefined {
  if (session.archived || !hasNoAsyncReentryObligations(session)
    || session.asyncWorkSummary?.tracking !== "ready" || !session.asyncWorkSummary.canReleaseRuntime) return undefined;
  if (session.status === "completed") return "completed";
  if (session.status === "waiting_for_input") return "waiting_for_input";
  if (!isAsyncRestartPlaceholder(session)) return undefined;
  return session.finalAnswer ? "completed" : "waiting_for_input";
}

/**
 * No runtime survives a daemon restart, so a cycle the previous owner left `responding` or
 * `compacting` can never finish. Left open it keeps the Pickle running and fences every later
 * input as busy runtime work.
 *
 * - Compaction after a finalized response reuses that response's cycle id: the answer stands,
 *   only the cycle phase is closed.
 * - A response cut off mid-way drops the dead cycle and its unfinished episode. The Pickle then
 *   takes the same "interrupted by daemon restart" path as a non-async Pickle and is resumed.
 *   Finalizing it as cancelled instead would make it terminal, and startup would skip its resume.
 */
function endInterruptedCycle(session: PickyAgentSession): PickyAgentSession {
  const cycle = session.agentCycle;
  if (!cycle || (cycle.phase !== "responding" && cycle.phase !== "compacting")) return session;
  const summary = session.asyncWorkSummary;
  const episode = summary?.episode;
  if (episode?.finalizedCycleId === cycle.cycleId && episode.outcome) {
    return { ...session, agentCycle: { ...cycle, phase: "settled", outcome: episode.outcome } };
  }
  return { ...session, agentCycle: undefined,
    asyncWorkSummary: summary ? { ...summary, episode: undefined } : summary };
}

/**
 * Whether the last runtime of a session left a turn in flight: a running or queued status, a response or compaction cycle
 * that never finished, a question or queued input, or a tool or subagent still running. A child Pickle's session in this
 * state shows blocked with guidance while no child runs it; an idle one (finished, or waiting for input) does not.
 */
export function wasInterruptedMidTurn(session: PickyAgentSession): boolean {
  const phase = session.agentCycle?.phase;
  return session.status === "running" || session.status === "queued" || phase === "responding" || phase === "compacting"
    || !hasNoInterruptedSessionActivity(session);
}

/**
 * Async work, a delivery, or a control operation the last runtime still owed. No runtime survives a restart, so its
 * outcome is unknown until a runtime reconciles it.
 */
function owesAsyncWork(session: PickyAgentSession): boolean {
  return hasAsyncExecutionObligations(session.asyncTasks ?? [])
    || !(session.completionTickets ?? []).every((ticket) => ticket.state === "handled" || ticket.state === "suppressed")
    || (session.asyncControl?.operations ?? []).some((operation) => ["accepted", "blocked_cleanup", "blocked_delivery"].includes(operation.outcome));
}

/**
 * A child Pickle's session as the primary holds it (design item 2 of docs/multi-platform-plan.md 2c). The primary never
 * runs it, so the restart recovery `recoverAsyncSession` applies, which assumes the owner reattaches a runtime next and
 * turns every tracked Pickle with a past cycle blocked, applies only when work was cut off. An idle session keeps what it
 * showed, and one an earlier start left on the restart placeholder with nothing owed returns to idle. The child runs the
 * full recovery, and reattaches, when it next starts.
 */
export function recoverHeldChildSession(persisted: PickyAgentSession): PickyAgentSession {
  if (!isAsyncTracked(persisted) || hasQuiescentReleasedAsyncOwner(persisted)) return persisted;
  if (wasInterruptedMidTurn(persisted) || owesAsyncWork(persisted)) return recoverAsyncSession(persisted);
  if (!isAsyncRestartPlaceholder(persisted)) return settleStaleSubagentRuns(persisted);
  return { ...settleStaleSubagentRuns(persisted), status: persisted.finalAnswer ? "completed" : "waiting_for_input",
    lastSummary: persisted.finalAnswer ? summaryFromFinalAnswer(persisted.finalAnswer) : "Ready for instructions" };
}

/**
 * A turn that ended cancelled or failed, whose episode settled on that outcome, with nothing owed: the restart cut nothing
 * off, and the next save's aggregate settles the session on that outcome again in any case. Keeping it, instead of the
 * blocked placeholder, keeps startup from resuming a runtime only to throw it away (a settled session takes no runtime work),
 * after every extension had run its session_start and session_shutdown in it. The admission still closes below.
 */
function settledEndStatus(session: PickyAgentSession): "cancelled" | "failed" | undefined {
  if (session.status !== "cancelled" && session.status !== "failed") return undefined;
  const episode = session.asyncWorkSummary?.episode;
  if (session.archived || episode?.settled !== true || episode.outcome !== session.status) return undefined;
  if (session.agentCycle && session.agentCycle.cycleId !== episode.finalizedCycleId) return undefined;
  if (wasInterruptedMidTurn(session) || owesAsyncWork(session) || session.asyncControl?.releasePrepared) return undefined;
  return session.status;
}

export function recoverAsyncSession(persisted: PickyAgentSession): PickyAgentSession {
  if (!isAsyncTracked(persisted) || hasQuiescentReleasedAsyncOwner(persisted)) return persisted;
  const session = endInterruptedCycle(persisted);
  const idleStatus = idleReentryStatus(session) ?? settledEndStatus(session);
  const lastSummary = idleStatus === undefined
    ? session.status === "blocked" && session.lastSummary && session.lastSummary !== ASYNC_RESTART_SUMMARY ? session.lastSummary : ASYNC_RESTART_SUMMARY
    : session.status !== "blocked" ? session.lastSummary
      : session.finalAnswer ? summaryFromFinalAnswer(session.finalAnswer) : "Ready for instructions";
  return { ...(idleStatus === undefined ? session : settleStaleSubagentRuns(session)), status: idleStatus ?? "blocked", lastSummary,
    asyncTasks: session.asyncTasks?.map((task) => hasAsyncExecutionObligations([task]) && task.presence !== "unknown" ? { ...task, presence: "unknown", execution: "interrupted" } : task),
    completionTickets: session.completionTickets?.map((ticket) => ["handled", "suppressed"].includes(ticket.state) ? ticket : { ...ticket, state: "unknown" }),
    asyncControl: session.asyncControl ? { ...session.asyncControl, admissionState: "closed", releasePrepared: undefined,
      operations: session.asyncControl.operations.map((operation) => operation.outcome === "accepted" ? { ...operation, outcome: "blocked_cleanup", reason: "Owner restarted before operation settlement" } : operation) } : undefined,
    asyncWorkSummary: session.asyncWorkSummary ? { ...session.asyncWorkSummary, tracking: "reconciling", canReleaseRuntime: false } : undefined };
}
