import { isAsyncTracked } from "./domain/async-work-aggregate.js";
/* eslint-disable max-lines -- SessionSupervisor remains the single mutable session owner; scripts/check-architecture-rules.js enforces its no-growth ratchet. */
import { aggregateAsyncSession, finalizeAsyncCycle, publishAsyncWorkCompletion, retryAsyncWorkPersistence, asyncTaskRuntimeOptions } from "./application/async-task-coordinator.js";
import { AsyncControlCoordinator, ControlFailure, RuntimeReleaseCommitFailure, type RuntimeReleaseCommit } from "./application/async-control-coordinator.js";
import { drainWriteChains, type WriteBacklog } from "./application/write-barrier.js";
import { subscribeThinningToolProgress } from "./application/tool-progress-coalescer.js";
import { pendingFileWrites } from "./session-store.js";
import { ChildSessionLease, SILENT_PROJECTION_EMITTER } from "./application/child-session-lease.js";
import { ChildSessionRuntimeRefused, ExtensionUiQuestionExpired } from "./domain/session-input-errors.js";
import { RELEASE_COMMIT_WRITE_BARRIER_MS } from "./domain/shutdown-policy.js";
import type { AsyncTaskCommand } from "./domain/async-task-contract.js";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { extractSessionLinkArtifacts } from "./artifact-store.js";
import { ArtifactMaterializer } from "./application/artifact-materializer.js";
import { MainAgentCoordinator } from "./application/main-agent-coordinator.js";
import { FollowUpLifecycleDiagnostics } from "./application/follow-up-lifecycle-diagnostics.js";
import { disposeRuntimeHandle } from "./application/runtime-handle-disposal.js";
import { RuntimeDisposalGate } from "./application/runtime-disposal-gate.js";
import { RuntimeTeardownRecovery } from "./application/runtime-teardown-recovery.js";
import { WorkingDirectoryRecovery } from "./application/working-directory-recovery.js";
import { SessionCommandCatalog } from "./application/session-command-catalog.js";
import { parkUnrestorableSession } from "./application/session-restore-failure.js";
import type { ExternalPickleCompletionRequest } from "./application/pickle-completion-coordinator.js";
import type { ReloadPluginsSummary, SessionSupervisorOptions } from "./application/session-supervisor-options.js";
import { migrateFlatPickles } from "./application/flat-pickle-migration.js";
import { reloadPiAuthenticationOnHandles } from "./application/pi-authentication-reload.js";
import { reloadPluginsWithoutInterruption } from "./application/plugin-reload.js";
import { QueueDeliveryEchoes } from "./application/queue-delivery-echoes.js";
import { RuntimeEventHandler } from "./application/runtime-event-handler.js";
import { emitTerminalV1Compatibility, finalizeTerminalOperation, commitSessionProjection, publishSessionProjectionCommit, type SessionCommit, type TerminalDurableCommitDependencies } from "./application/terminal-durable-commit.js";
import { SessionRenameCoordinator } from "./application/session-rename.js";
import { SubagentRunUpdater } from "./application/subagent-run-updater.js";
import { TerminalManualCompactionCoordinator } from "./application/terminal-manual-compaction.js";
import { makeAnnotationOverlayRequestForContext, makePointerOverlayRequestForContext, type MainTurnOverlayContext } from "./application/overlay-context-resolver.js";
import { awaitPendingRuntimeHandle, registerPendingRuntimeHandle } from "./application/pending-runtime-handle.js";
import { readRecentPinnedSourceState, snapshotPiSessionFile } from "./application/pinned-session-source.js";
import { TerminalSessionCoordinator } from "./application/terminal-session-coordinator.js";
import { NoTurnStateRestores } from "./application/no-turn-state-restores.js";
import { extensionUiAnswerRows, extensionUiAnswerValues, summarizeExtensionUiAnswer } from "./application/extension-ui-request-mapper.js";
import { buildFollowUpPrompt, buildInitialTaskPrompt, buildPicklePrompt, buildSteerPrompt, type BuiltPrompt } from "./prompt-builder.js";
import type { PickyActivitySummary, PickyAgentSession, PickyAnnotationOverlayRequest, PickyContextPacket, PickyExtensionUiRequest, PickyMainActivity, PickyMainAgentMessage, PickyMainAgentModelOption, PickyQueueItem, PickyQueueMode, PickyScheduledMessage, PickyScreenContextAttachment, PickySessionMessage } from "./protocol.js";
import { type PickyShowPointerRequest, type PickyShowPointerResult } from "./application/pointer-overlay-request.js";
import type { PickyShowAnnotationsRequest, PickyShowAnnotationsResult } from "./application/annotation-overlay-request.js";
import { PickleVisualDslCoordinator, type PickleVisualDslLease } from "./application/pickle-visual-dsl-coordinator.js";
import { PickleSessionTitleRefresher } from "./application/pickle-session-title-refresher.js";
import { type SessionStore } from "./session-store.js";
import { sessionWithAppendedLog } from "./session-log-append.js";
import type { AgentRuntime, RuntimeCreateOptions, RuntimeAutocompleteApplyRequest, RuntimeAutocompleteCapabilities, RuntimeAutocompleteCompletion, RuntimeAutocompleteQuery, RuntimeAutocompleteSuggestions, RuntimeEvent, RuntimeLoadedResources, RuntimeSessionHandle, RuntimeSlashCommand, RuntimeSteerResult, ThinkingLevel } from "./runtime/types.js";
import { ToolHistoryDetailService, type ToolHistoryDetailRequest } from "./application/tool-history-detail.js";
import { KeyedSerialQueue } from "./domain/keyed-serial-queue.js";
import { executeUserBash as runUserBash, type UserBashDeps } from "./application/user-bash-execution.js";
import { UserOperationTracker } from "./application/user-operation-tracker.js";
import { cancelPendingExtensionUiForUserInput, deliverClosingPendingQuestion, userInputAnswersPendingQuestion, type PendingExtensionUiCancellationDeps } from "./application/pending-extension-ui-cancellation.js";
import { SessionRewind } from "./application/session-rewind.js";
import { SessionRuntimeControls } from "./application/session-runtime-controls.js";
import { hasActivity, zeroActivitySummary } from "./domain/activity-summary.js";
import { githubActivityReference, inboxItemReference, replyReference } from "./domain/inbox-item-reference.js";
import type { PickyInboxItemReference } from "./protocol-inbox-item.js";
import { screenContextAttachment } from "./domain/screen-context-attachment.js";
import { deliveryReferences, diffQueueRemovedItems, dropAlreadyMaterializedQueueEntries, extractPickyPromptUserInstruction, queueItems, queueSubmissionSummary, queueTextMatchesUserText, withoutDelivery, resendInputs, sameQueueItems, type PendingQueueDelivery } from "./domain/queue-policy.js";
import { sameScheduledMessages } from "./domain/delayed-action-store.js";
import { ScheduledMessageProjector } from "./application/scheduled-message-projector.js";
import { ScheduledMessageRuntime } from "./application/scheduled-message-runtime.js";
import { SessionQueueCommandService, type SessionQueueCommandDeps } from "./application/session-queue-command-service.js";
import { selfMutatedQueueItems, type SelfQueueMutation } from "./domain/session-queue-commands.js";
import { isTerminalStatus } from "./domain/session-status.js";
import { muteCompletionUnreadPatch, withUnreadAfterCommit } from "./domain/session-unread.js";
import { countSystemMessages, sameTodoState, stoppedTurnMarker, type TurnStopReason } from "./domain/session-state-policy.js";
import { isSemanticNoOpPatch } from "./domain/session-patch-policy.js";
import { ARCHIVED_SESSION_RETENTION_DAYS, buildRestartInterruptionNotice, buildDuplicatedPickleSession, buildEmptyPickleSession, buildInterruptedRuntimeLiveStatePatch, buildPinnedPickleSession, buildResumedHandoffPickleSession, buildRuntimeReattachPatch, buildRuntimeSessionReplacementPatch, buildVisibleSession, startedVisibleSession } from "./domain/session-supervisor-projection-policy.js";
import { purgeStaleArchivedSessions } from "./application/archived-session-purge.js";
import { HANDOFF_PREFIX, FOLLOWUP_PREFIX, STEER_PREFIX, EXTENSION_ANSWER_PREFIX } from "./domain/log-prefixes.js";
import { settleActiveTools } from "./domain/tool-activity.js";
import { titleFromContext, withExplicitSessionName } from "./domain/session-title.js";
import { normalizeOptionalString } from "./domain/strings.js";
import { parseUserBashInput, type UserBashInput } from "./domain/user-bash-format.js";
import { isNonSkillSlashCommand, isNoTurnStateRestoringSlashCommand, isReloadSlashCommand } from "./domain/slash-commands.js";
import { piSessionFilePathForSession, piSessionFilePathFromLogLine } from "./domain/pi-session-files.js";
import { buildPinnedPickleSessionLogs, piSessionFilePathFromHandoffTranscript, titleForEmptyPickleSession } from "./domain/pickle-handoff-context.js";
import { quickReplyOriginFromContextSource, type QuickReplyMetadata } from "./domain/main-agent-policy.js";
import type { ToolCategory } from "./domain/tool-categorizer.js";
import { logAgentd } from "./local-log.js";
import { SessionMessageBuilder, type SessionMessageSyncPatch } from "./session-message-builder.js";
export class SessionSupervisor extends EventEmitter {
  readonly asyncControls = new AsyncControlCoordinator({
    read: (id) => this.mustGet(id), patch: (id, patch) => this.patch(id, patch), handle: (id) => this.runtimeHandles.get(id), runtimeBlocked: (id) => this.runtimeDisposalGate.isBlocked(id), pendingInput: (id) => (this.pendingQueueDeliveries.get(id)?.length ?? 0) > 0, commit: (id, build) => this.commitSession(id, build),
    abortModel: async (id, handle) => { await this.queueCommands.discardQueueForStop(id); if (handle.isStreaming || handle.isCompacting || handle.hasPendingAsyncWork) await handle.abort(); await this.waitForRuntimeEvents(id); },
    drain: (id) => this.waitForRuntimeEvents(id), archived: (id, archived) => this.emit("sessionArchivedAuthoritative", id, archived), resumeReleased: (id) => this.tryResumeRuntimeHandle(this.mustGet(id)), resumeDetached: (id) => this.tryResumeRuntimeHandle(this.mustGet(id)), pendingRuntimeHandle: (id, action) => this.pendingRuntimeHandle(id, action), missingWorkingDirectory: (id) => this.workingDirectoryRecovery.missingFolder(this.mustGet(id)),
    recreateWorkingDirectory: (id) => this.workingDirectoryRecovery.recreateForRestore(id),
  });
  executeAsyncTaskCommand(command: AsyncTaskCommand) { return this.asyncControls.execute(command); }

  /**
   * Waits until every session write this process has started is on disk, or `timeoutMs` passes (false
   * then; `backlog` gives writes that still progress more time). The chains, in the order a write travels them:
   *  - `runtimeEventChains`: runtime events (status, logs, tool results) on their way to a patch.
   *  - `queueUpdateChains`: queue reconciliation, which persists queued items.
   *  - `messageBuilder` operation chains: assistant text and thinking journal appends and flushes.
   *  - `activityUpdates`: tool-activity counters.
   *  - `patchChains`: every session-state write, serialized per session.
   *  - the store's per-target atomic writes (temp file, then rename), which are what lands on disk.
   * `emitChains` only fan out events in memory and write nothing, so they are not waited for.
   * Every daemon exit path calls this before `process.exit`.
   */
  drainWrites(timeoutMs: number, backlog?: WriteBacklog): Promise<boolean> {
    return drainWriteChains([
      () => [...this.runtimeEventChains.values()],
      () => [...this.queueUpdateChains.values()],
      () => this.messageBuilder.pendingOperations(),
      () => this.activityUpdates.pending(),
      () => this.patchChains.pending(),
      pendingFileWrites,
    ], timeoutMs, backlog);
  }

  /** True only in the child daemon that owns this session: it alone approves and commits the session's runtime release. */
  releasesRuntime(sessionId: string): boolean { return this.options.childSessionId === sessionId; }

  /**
   * Child daemons: the last step of releasing an archived tracked Pickle. `beginReleaseCommit` checks the approval
   * this process issued and fences the session in one synchronous turn; after that nothing starts work for the
   * session. The runtime is disposed (so Pi's session file is final), its bindings are released, and every write
   * chain is drained. The caller answers only after this resolves and then exits. A rejection before the fence
   * (`ControlFailure`) changes nothing; a failure after it (`RuntimeReleaseCommitFailure`) leaves a half torn-down
   * process, so the caller exits after answering.
   */
  async commitRuntimeRelease(commit: RuntimeReleaseCommit): Promise<void> {
    if (this.options.childSessionId !== commit.sessionId) {
      throw new ControlFailure("rejected", "Only the child daemon that owns this session commits its runtime release");
    }
    await this.tearDownReleasedRuntime(commit.sessionId, this.asyncControls.beginReleaseCommit(commit), "committed-runtime-release");
  }

  /** Child daemons: the idle release's commit. The Pickle stays unarchived; the fence and teardown are the archive release's. */
  async commitIdleRuntimeRelease(sessionId: string): Promise<void> {
    if (!this.releasesRuntime(sessionId)) throw new ControlFailure("rejected", "Only the child daemon that owns this session releases its runtime");
    await this.tearDownReleasedRuntime(sessionId, this.asyncControls.beginIdleRelease(sessionId), "idle-runtime-release");
  }

  private async tearDownReleasedRuntime(sessionId: string, handle: RuntimeSessionHandle | undefined, label: string): Promise<void> {
    // A runtime started now would be killed mid-write: every resume of this session is refused from here on.
    this.runtimeDisposalGate.fence(sessionId);
    try {
      await this.runtimeDisposalGate.dispose(sessionId, handle, label);
      await this.releaseHandleBindings(sessionId);
      if (!await this.drainWrites(RELEASE_COMMIT_WRITE_BARRIER_MS)) throw new Error("Session writes did not finish in time");
    } catch (error) {
      throw new RuntimeReleaseCommitFailure(error instanceof Error ? error.message : String(error));
    }
  }

  /** Idle release readers: a terminal overlay tails the Pi file, or input is running or on its way into the runtime. */
  hasTerminalTail(sessionId: string): boolean { return this.terminalSessionCoordinator.hasTailWatcher(sessionId); }
  hasInputInFlight(sessionId: string): boolean { return this.userOperations.isActive(sessionId) || (this.pendingQueueDeliveries.get(sessionId)?.length ?? 0) > 0; }
  readonly workingDirectoryRecovery = new WorkingDirectoryRecovery({
    session: (id) => this.mustGet(id), isPickle: (id) => this.isPickleSession(id), attachedHandle: (id) => this.runtimeHandles.get(id), patch: (id, patch) => this.patch(id, patch), appendLog: (id, line) => this.appendLog(id, line),
    attachRuntime: async (id) => { if (isAsyncTracked(this.mustGet(id))) await this.asyncControls.attachDetachedOwner(id); return this.runtimeHandles.get(id) ?? await this.pendingRuntimeHandle(id, "recover working folder") ?? await this.tryResumeRuntimeHandle(this.mustGet(id)); },
    recordSystemMessage: (id, text, presentation) => this.messageBuilder.recordSystemMessage(id, text, { presentation }),
    folderReady: (cwd) => this.options.onWorkingFolderRecovered?.(cwd),
  });
  private readonly commandCatalog = new SessionCommandCatalog({ session: (id) => this.mustGet(id), attachedHandle: (id) => this.runtimeHandles.get(id), pendingHandle: (id, action) => this.pendingRuntimeHandle(id, action), resumeHandle: (session) => this.tryResumeRuntimeHandle(session),
    mainHandle: async (cwd) => !this.options.mainRuntime ? undefined : this.mainAgent.currentHandle ?? await this.mainAgent.pendingHandlePromise ?? await this.mainAgent.ensurePrewarmedMainHandle(cwd) });
  private sessions = new Map<string, PickyAgentSession>();
  private runtimeHandles = new Map<string, RuntimeSessionHandle>();
  private runtimeHandleUnsubscribes = new Map<string, () => void>();
  private readonly artifactMaterializer: ArtifactMaterializer;
  private readonly mainAgent: MainAgentCoordinator;
  private readonly runtimeEventHandler: RuntimeEventHandler;
  private readonly subagentRunUpdater: SubagentRunUpdater;
  private readonly pickleSessionTitleRefresher: PickleSessionTitleRefresher;
  private readonly sessionRename: SessionRenameCoordinator;
  private readonly pickleSessionIds = new Set<string>();
  /** Primary only: sessions with a child home (`sessions/<id>/`); their runtime only ever lives in a child daemon (application/child-session-lease.ts). */
  private readonly childSessionIds = new Set<string>();
  private readonly lease: ChildSessionLease;
  private sessionContexts = new Map<string, PickyContextPacket>();
  private pendingRuntimeHandles = new Map<string, Promise<RuntimeSessionHandle>>();
  private readonly runtimeDisposalGate = new RuntimeDisposalGate();
  private readonly runtimeTeardownRecovery = new RuntimeTeardownRecovery({ session: (id) => this.sessions.get(id), forkPiSessionFile: snapshotPiSessionFile, sourcePiSessionFile: (id) => this.resolveSourcePiSessionFile(this.mustGet(id)), abandonRuntime: async (id) => { const handle = this.runtimeHandles.get(id); await this.releaseHandleBindings(id); this.clearPendingQueueDeliveries(id); this.runtimeDisposalGate.abandon(id); void handle?.abort().catch(() => undefined); }, fenceRuntime: (id) => this.runtimeDisposalGate.fence(id), resume: async (id) => (await this.tryResumeRuntimeHandle(this.mustGet(id))) !== undefined, continueAsyncWork: async (id) => { await this.asyncControls.input(id, async () => undefined); }, patch: (id, patch) => this.patch(id, patch) });
  private pendingRuntimeAbortControllers = new Map<string, AbortController>();
  private pendingAbortOperations = new Map<string, Promise<PickyAgentSession>>();
  private readonly inputAbortOperations = new WeakSet<Promise<PickyAgentSession>>();
  private sessionSeq = new Map<string, number>();
  private readonly sessionProjectionEpoch = randomUUID();
  private queueUpdateChains = new Map<string, Promise<void>>();
  private readonly activityUpdates = new KeyedSerialQueue();
  private turnActivity = new Map<string, PickyActivitySummary>();
  private runtimeEventChains = new Map<string, Promise<void>>();
  private emitChains = new Map<string, Promise<void>>();
  readonly messageBuilder: SessionMessageBuilder;
  private readonly sessionIdFactory: () => string;
  private readonly noTurnRestores = new NoTurnStateRestores();
  private pendingResourceReloadSessionIDs = new Set<string>();
  private readonly userOperations = new UserOperationTracker(async (id) => { if (this.sessions.has(id)) await this.commitSession(id, (current) => current); });
  private lastEmittedSteeringMode = new Map<string, PickyQueueMode>();
  private lastEmittedFollowUpMode = new Map<string, PickyQueueMode>();
  // Track follow-up/steer prompts that Pi has queued but not yet started processing. We defer the
  // user_text journal write until Pi actually dequeues the prompt, so the HUD can render queued
  // items as pending bubbles instead of (incorrectly) hiding them behind a duplicate user bubble.
  private pendingQueueDeliveries = new Map<string, PendingQueueDelivery[]>();
  private readonly queueReads = new Map<string, number>(); // Times a session's queue was read from its runtime; a queue event older than the last read is stale.
  private materializedQueueDeliveries = new Map<string, PendingQueueDelivery[]>();
  // Per-item queue edit Picky itself is performing, held only for that command. The queue update
  // it triggers is reconciled against this instead of by text, so a rewritten or promoted message
  // is never mistaken for one the agent consumed.
  private selfQueueMutations = new Map<string, SelfQueueMutation>(); private readonly queueDeliveryEchoes = new QueueDeliveryEchoes();
  private readonly pendingPickleVisualDslLeases = new Map<string, PickleVisualDslLease>();
  private readonly pickleVisualDslCoordinator: PickleVisualDslCoordinator;
  // Serialize all session-state writes per session id. Without this, concurrent patch/sync calls
  // capture stale snapshots in their `{ ...mustGet(), ...patch }` spread and overwrite each
  // other's in-memory cache + persisted state. The status:running patch and the synthetic
  // status:completed (from /name interception) racing against session_info/log patches was
  // observed to revert the session back to 'running' after a /name slash command.
  private patchChains = new KeyedSerialQueue();
  private readonly terminalSessionCoordinator: TerminalSessionCoordinator;
  private readonly terminalManualCompactionCoordinator: TerminalManualCompactionCoordinator;
  private readonly followUpLifecycleDiagnostics: FollowUpLifecycleDiagnostics;
  // Timed messages live in the delayed-action extension's store, not in Picky. The projector
  // mirrors that file so the HUD can list them next to the follow-up queue.
  private readonly scheduledMessages: ScheduledMessageProjector;
  readonly queueCommands: SessionQueueCommandService;
  constructor(private readonly runtime: AgentRuntime, private readonly store: SessionStore, private readonly options: SessionSupervisorOptions = {}) {
    super();
    this.scheduledMessages = new ScheduledMessageProjector((sessionId, messages) => this.applyScheduledMessages(sessionId, messages), options.scheduledMessageProjector);
    this.queueCommands = new SessionQueueCommandService(this.queueCommandDeps());
    this.followUpLifecycleDiagnostics = new FollowUpLifecycleDiagnostics({
      getSession: (sessionId) => this.sessions.get(sessionId),
      getSessionOrThrow: (sessionId) => this.mustGet(sessionId),
      getRuntimeHandle: (sessionId) => this.runtimeHandles.get(sessionId),
      getPendingQueueDeliveries: (sessionId) => this.pendingQueueDeliveries.get(sessionId),
      waitForRuntimeEvents: (sessionId) => this.waitForRuntimeEvents(sessionId),
      waitForQueuedStateToSettle: (sessionId) => this.waitForQueuedStateToSettle(sessionId),
      drainPendingTextOnce: (sessionId, text) => this.drainPendingTextOnce(sessionId, text),
      discardPendingTextOnce: (sessionId, text) => this.discardPendingTextOnce(sessionId, text),
      markCommandReceiptFailed: (sessionId, commandReceiptId, message) => this.messageBuilder.markCommandReceiptFailed(sessionId, commandReceiptId, message),
      appendLog: (sessionId, line) => this.appendLog(sessionId, line),
      patchSession: (sessionId, patch) => this.patch(sessionId, patch),
      recordError: (sessionId, message, options) => this.messageBuilder.recordError(sessionId, message, options),
      lifecycleEventLogger: options.lifecycleEventLogger,
      followUpStallDelayMs: options.followUpStallDelayMs,
      scheduleFollowUpStall: options.scheduleFollowUpStall,
      clearFollowUpStall: options.clearFollowUpStall,
    });
    this.mainAgent = new MainAgentCoordinator({
      options,
      store,
      emit: (event, ...args) => { this.emit(event, ...args); },
      sessions: () => this.sessions.values(),
      getSession: (sessionId) => this.sessions.get(sessionId),
      pickleSessionIds: this.pickleSessionIds,
    });
    this.sessionIdFactory = options.sessionIdFactory ?? (() => `session-${randomUUID()}`);
    this.pickleSessionTitleRefresher = new PickleSessionTitleRefresher({ isPickleSession: (sessionId) => this.isPickleSession(sessionId) && !this.childSessionIds.has(sessionId), getSession: (sessionId) => this.sessions.get(sessionId), applyAutoTitle: (sessionId, name, expectedPiSessionFilePath) => this.sessionRename.applyAutoTitle(sessionId, name, expectedPiSessionFilePath) });
    this.sessionRename = new SessionRenameCoordinator({ getSession: (id) => this.sessions.get(id), commit: (id, build) => this.commitSession(id, build), commitMetadataOnly: (id, build) => commitSessionProjection({ ...this.sessionCommitDependencies(), runWrite: (sid, work) => this.runSessionWrite(sid, work), aggregate: (_before, proposed) => proposed, afterCommit: async () => {} }, id, build), runSessionWrite: (id, work) => this.runSessionWrite(id, work), setSession: (id, session) => { this.sessions.set(id, session); this.messageBuilder.hydrateSession(id, session.messages); }, store: this.store, hasLocalRuntime: (id) => this.runtimeHandles.has(id) || this.pendingRuntimeHandles.has(id), isChildSession: (id) => this.childSessionIds.has(id) || id === this.options.childSessionId, emitSessionMeta: (session) => this.emit("sessionMeta", session), publishProjectionSnapshot: (session) => publishSessionProjectionCommit(this, undefined, session, [], this.sessionProjectionEpoch) });
    this.artifactMaterializer = new ArtifactMaterializer();
    this.pickleVisualDslCoordinator = new PickleVisualDslCoordinator((event) => {
      if (event.type === "quickReply") {
        this.emitQuickReply(event.contextId, event.text, {
          originSource: event.originSource,
          replyKind: event.replyKind,
          sessionId: event.sessionId,
          inputId: event.inputId,
          didStreamNarration: event.didStreamNarration,
        });
        return;
      }
      const { type, ...payload } = event;
      this.emit(type, payload);
    });
    this.messageBuilder = new SessionMessageBuilder({
      emitAppended: async (sessionId, message, seq) => { await this.chainEmit(sessionId, async () => { this.emit("messageAppended", sessionId, message, seq); }); },
      emitImported: async (sessionId, messages, seq) => { await this.chainEmit(sessionId, async () => { this.emit("messagesImported", sessionId, messages, seq); }); },
      emitReplaced: async (sessionId, messageId, message, seq) => { await this.chainEmit(sessionId, async () => { this.emit("messageReplaced", sessionId, messageId, message, seq); }); },
      emitRemoved: async (sessionId, messageId, seq) => { await this.chainEmit(sessionId, async () => { this.emit("messageRemoved", sessionId, messageId, seq); }); },
      nextSeq: (sessionId) => this.nextSeq(sessionId),
      now: () => new Date().toISOString(),
      syncSessionMessages: async (sessionId, messages, patch) => { await this.syncSessionMessages(sessionId, messages, patch); },
    });
    this.lease = this.createChildSessionLease(store, options);
    this.terminalSessionCoordinator = new TerminalSessionCoordinator({
      getSession: (sessionId) => this.sessions.get(sessionId),
      getSessionOrThrow: (sessionId) => this.mustGet(sessionId),
      hasRuntimeHandle: (sessionId) => this.runtimeHandles.has(sessionId),
      isRuntimeStreaming: (sessionId) => this.runtimeHandles.get(sessionId)?.isStreaming === true,
      detachRuntimeHandle: (sessionId) => this.detachRuntimeHandle(sessionId),
      retainedAsyncWork: (sessionId) => this.asyncControls.retained(sessionId),
      patchSession: (sessionId, patch) => this.patch(sessionId, patch),
      updateTodoState: (sessionId, todoState) => this.updateTodoState(sessionId, todoState),
      messageRecorder: this.messageBuilder,
      emitSyncOutcome: (sessionId, outcome) => this.emit("terminalSessionSyncOutcome", sessionId, outcome),
      reverseInputExpansion: (sessionId, text) => this.runtimeHandles.get(sessionId)?.reverseInputExpansion?.(text) ?? text,
    });
    this.subagentRunUpdater = new SubagentRunUpdater({
      currentRuns: (sessionId) => this.mustGet(sessionId).subagentRuns ?? [],
      patchSession: (sessionId, patch, options) => this.patch(sessionId, patch, options),
      nextSeq: (sessionId) => this.nextSeq(sessionId),
      emitUpdated: (sessionId, runs, seq) => this.chainEmit(sessionId, async () => { this.emit("subagentRunsUpdated", sessionId, runs, seq); }),
    });
    this.runtimeEventHandler = new RuntimeEventHandler({
      reconcileAsyncWork: async (id) => { await this.commitSession(id, (session) => session); },
      getSession: (sessionId) => this.mustGet(sessionId),
      patchSession: (sessionId, patch, options) => this.patch(sessionId, patch, options), applyAutoTitle: (sessionId, name) => this.sessionRename.applyAutoTitle(sessionId, name),
      emitToolActivityUpdated: (sessionId, tool) => this.emit("toolActivityUpdated", sessionId, tool),
      emitArtifactUpdated: (sessionId, artifact) => this.emit("artifact", sessionId, artifact),
      updateTodoState: (sessionId, todoState) => this.updateTodoState(sessionId, todoState),
      updateSubagentRuns: (sessionId, update) => this.subagentRunUpdater.update(sessionId, update),
      consumeNoTurnRanSessionStateRestore: (sessionId) => this.noTurnRestores.consume(sessionId),
      appendLog: (sessionId, line) => this.appendLog(sessionId, line),
      materializeTerminalArtifacts: (sessionId) => this.materializeTerminalArtifacts(sessionId),
      finalizeTerminal: (sessionId, event) => this.finalizeTerminal(sessionId, event),
      applyQueueUpdate: (sessionId, steering, followUp) => this.applyQueueUpdate(sessionId, steering, followUp),
      incrementActivity: (sessionId, category) => this.incrementActivity(sessionId, category),
      commitTurnActivity: (sessionId) => this.commitTurnActivity(sessionId),
      notifyPickleCompletion: (sessionId) => this.mainAgent.notifyLocalPickleCompletion(sessionId),
      isPickleSession: (sessionId) => this.pickleSessionIds.has(sessionId),
      emitExtensionUiRequest: (request) => this.emit("extensionUiRequest", request),
      onInputMessage: (sessionId, event) => this.handleRuntimeInputMessage(sessionId, event),
      onAssistantTurnStart: (sessionId) => this.preparePickleSessionForUserInput(sessionId),
      transformAssistantDelta: (sessionId, delta) => this.pickleVisualDslCoordinator.consumeAssistantDelta(sessionId, delta),
      sanitizeAssistantText: (sessionId, text) => this.pickleVisualDslCoordinator.sanitizeCompleteText(sessionId, text),
      finishAssistantMessage: (sessionId) => this.pickleVisualDslCoordinator.finishAssistantMessage(sessionId),
      finishAssistantRun: (sessionId, finalAnswer) => {
        this.pickleVisualDslCoordinator.completeAssistantRun(sessionId, finalAnswer);
        this.pickleVisualDslCoordinator.deactivate(sessionId, "runtime terminal");
      },
      setLiveOutput: (sessionId, signal, active) => this.emit(signal, sessionId, active),
      setAutoRetry: (sessionId, retry) => this.emit("autoRetry", sessionId, retry ?? null),
      messageBuilder: this.messageBuilder,
    });
    this.terminalManualCompactionCoordinator = new TerminalManualCompactionCoordinator({
      sessionStatus: (sessionId) => this.mustGet(sessionId).status,
      cancelPendingExtensionUi: (sessionId, handle) => this.cancelPendingExtensionUiForUserInput(sessionId, handle),
      resetAssistantDraft: (sessionId) => this.runtimeEventHandler.resetAssistantDraft(sessionId),
      beginTerminalManualCompaction: (sessionId, status) => this.runtimeEventHandler.beginManualTerminalCompaction(sessionId, status),
      clearTerminalManualCompaction: (sessionId) => this.runtimeEventHandler.clearManualTerminalCompaction(sessionId), finishTerminalManualCompaction: (sessionId) => this.runtimeEventHandler.finishManualTerminalCompaction(sessionId),
      waitForRuntimeEvents: (sessionId) => this.waitForRuntimeEvents(sessionId),
      logLifecycle: (event, sessionId, handle, fields) => this.followUpLifecycleDiagnostics.logLifecycle(event, sessionId, handle, fields),
    });
  }
  private asyncRuntimeOptions(id: string): ReturnType<typeof asyncTaskRuntimeOptions> { return asyncTaskRuntimeOptions(this.options.enableAsyncTasksForSession?.(id) === true, () => this.mustGet(id), (build) => this.commitSession(id, build), () => this.awaitAsyncResponsePersistence(id), () => this.asyncControls.admissionDecision(id), (text, deliverAs) => this.scheduledMessageRuntime.claimExtensionMessage(id, text, deliverAs)); }
  private readonly scheduledMessageRuntime = new ScheduledMessageRuntime({ session: (id) => this.sessions.get(id), isChildSession: (id) => this.childSessionIds.has(id), hasRuntime: (id) => this.runtimeHandles.has(id), asyncHosted: (id) => this.options.enableAsyncTasksForSession?.(id) === true, releaseCommitted: (id) => this.asyncControls.releaseCommitted(id), resume: (session) => this.tryResumeRuntimeHandle(session), steer: (id, text) => this.steer(id, text), followUp: (id, text) => this.followUp(id, text) });
  private createChildSessionLease(store: SessionStore, options: SessionSupervisorOptions): ChildSessionLease {
    return new ChildSessionLease({
      store, isPrimary: options.childSessionId === undefined, startedByHost: options.liveChildSessionIds !== undefined, childSessionIds: this.childSessionIds, sessions: this.sessions, pickleSessionIds: this.pickleSessionIds, messages: this.messageBuilder,
      commit: (session) => this.commitSession(session, undefined, { restored: true }), commitBuilt: (id, build) => this.commitSession(id, build), refreshTitle: (id) => { void this.pickleSessionTitleRefresher.refresh(id); },
      interruptedLiveState: async (id) => (await this.interruptedRuntimeLiveStatePatch(id)).patch, resume: (session, resumeOptions) => this.tryResumeRuntimeHandle(session, resumeOptions),
      parkUnrestorable: (persisted, error) => parkUnrestorableSession(persisted, error, { current: (id) => this.sessions.get(id), commit: (blocked) => this.commitSession(blocked.id, () => blocked), keepInMemory: (blocked) => this.sessions.set(blocked.id, blocked) }),
      settleQueuedWrites: async (id) => { await this.waitForRuntimeEvents(id); await Promise.allSettled([this.queueUpdateChains.get(id), ...this.messageBuilder.pendingOperations()]); },
      runSessionWrite: (id, work) => this.runSessionWrite(id, work), forgetSession: (id) => this.forgetSessionState(id), publishSnapshot: (session) => publishSessionProjectionCommit(this, undefined, session, [], this.sessionProjectionEpoch),
    });
  }

  async load(): Promise<void> {
    await migrateFlatPickles(this.store.appSupportDir, this.options);
    await this.mainAgent.load(); await this.store.consolidateFlatCopies({ skipSessionIds: this.options.liveChildSessionIds }); // before loadAll, so one copy per session is read; a live child owns its files (the Host restarted this primary and kept it), so neither step touches them
    const persisted = await this.store.loadAll({ skipSessionIds: this.options.liveChildSessionIds });
    // Load first: it may quarantine a new bad file, which this then leaves alone for 30 days.
    const prunedCorruptCopies = await this.store.pruneCorruptCopies().catch(() => []);
    if (prunedCorruptCopies.length > 0) logAgentd("old corrupt session copies removed", { count: prunedCorruptCopies.length });
    logAgentd("sessions loading", { count: persisted.length });
    // The idle admission reopens in the turn after a resume (tests pin this order); it is undecided from before the restore, whose runtime runs extensions' session_start (a due scheduled prompt goes out there), until the reopen ends.
    for (const persistedSession of persisted) {
      const decided = this.asyncControls.holdAdmissionDecision(persistedSession.id); let restored = false;
      try { restored = await this.lease.restore(persistedSession) || await this.scheduledMessageRuntime.resumeAtStartup(persistedSession.id); } finally { if (restored) void this.asyncControls.reopenIdleAdmission(persistedSession.id, "restart").finally(decided); else decided(); }
    }
    // Run after Pickle sessions are hydrated so the carried summary can reference them.
    await this.mainAgent.rolloverMainAgentForRestart();
    if (this.options.purgeStaleArchivedSessions !== false) await this.purgeStaleArchivedSessions();
    else logAgentd("archived session purge disabled", { retentionDays: ARCHIVED_SESSION_RETENTION_DAYS });
  }

  private purgeStaleArchivedSessions(now: number = Date.now()): Promise<void> {
    return purgeStaleArchivedSessions(this.sessions.values(), (id) => this.deleteSession(id), now);
  }

  list(): PickyAgentSession[] {
    return [...this.sessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  listPickleSessions(): PickyAgentSession[] {
    return this.list().filter((session) => this.pickleSessionIds.has(session.id));
  }
  isPickleSession(sessionId: string): boolean {
    return this.pickleSessionIds.has(sessionId);
  }

  get(id: string): PickyAgentSession | undefined {
    return this.sessions.get(id);
  }
  projectionEpoch(): string {
    return this.sessionProjectionEpoch;
  }
  async withSessionProjectionBarrier(sessionId: string, work: (snapshot: { session: PickyAgentSession; epoch: string }) => Promise<void>): Promise<void> { await this.runSessionWrite(sessionId, async () => { await this.chainEmit(sessionId, async () => { await work({ session: this.mustGet(sessionId), epoch: this.sessionProjectionEpoch }); }); }); }
  async prewarmMainAgent(cwd = process.cwd()): Promise<void> { await this.mainAgent.prewarmMainAgent(cwd); }
  listMainMessages(): PickyMainAgentMessage[] { return this.mainAgent.listMainMessages(); }
  mainPendingExtensionUi(): PickyExtensionUiRequest | undefined { return this.mainAgent.mainPendingExtensionUi(); }
  mainActiveActivity(): PickyMainActivity | undefined { return this.mainAgent.mainActiveActivity(); }
  mainAgentSessionInfo(): { sessionFilePath?: string; cwd?: string } { return this.mainAgent.mainAgentSessionInfo(); }
  async answerMainExtensionUi(requestId: string, value: unknown): Promise<void> { await this.mainAgent.answerMainExtensionUi(requestId, value); }
  async resetMainAgent(): Promise<void> { await this.mainAgent.resetMainAgent(); }
  async abortMainAgent(): Promise<void> { await this.mainAgent.abortMainAgent(); }
  async setMainAgentThinkingLevel(level: ThinkingLevel): Promise<void> { await this.mainAgent.setMainAgentThinkingLevel(level); }
  setMainAgentFastMode(enabled: boolean): void { this.mainAgent.setMainAgentFastMode(enabled); }
  setMainAgentDisplayName(name: string): void { this.mainAgent.setMainAgentDisplayName(name); }
  mainAgentDisplayName(): string { return this.mainAgent.mainAgentDisplayName(); }
  isMainTurnRemote(): boolean { return this.mainAgent.isMainTurnRemote(); }
  isMainTurnExternal(): boolean { return this.mainAgent.isMainTurnExternal(); }
  askMainQuestion(request: PickyExtensionUiRequest): Promise<unknown> { return this.mainAgent.askMainQuestion(request); }
  withdrawMainQuestion(requestId: string): void { this.mainAgent.withdrawMainQuestion(requestId); }
  mainQuestions(): Pick<MainAgentCoordinator, "postMainQuestion" | "whenNoMainQuestion" | "withdrawMainQuestion"> { return this.mainAgent; }
  async listMainAgentModels(): Promise<PickyMainAgentModelOption[]> { return this.mainAgent.listMainAgentModels(); }
  async setMainAgentModel(pattern: string): Promise<void> { await this.mainAgent.setMainAgentModel(pattern); }
  async setDisabledBuiltinTools(names: readonly string[], options?: { restore?: boolean }): Promise<void> { await this.mainAgent.setDisabledBuiltinTools(names, options); }
  getTTSEnabled(): boolean { return this.mainAgent.getTTSEnabled(); }
  setTTSEnabled(enabled: boolean): void { this.mainAgent.setTTSEnabled(enabled); }
  onTTSEnabledChange(listener: (enabled: boolean) => void): () => void { return this.mainAgent.onTTSEnabledChange(listener); }
  deliverMainAgentPickleCompletion(requestOrSessionId: ExternalPickleCompletionRequest | string, legacyPrompt?: string, legacyCwd?: string): Promise<void> {
    return this.mainAgent.deliverMainAgentPickleCompletion(requestOrSessionId, legacyPrompt, legacyCwd);
  }
  listSlashCommands(sessionId: string): Promise<RuntimeSlashCommand[]> { return this.commandCatalog.listSlashCommands(sessionId); }
  getAutocompleteCapabilities(sessionId: string): Promise<RuntimeAutocompleteCapabilities> { return this.commandCatalog.getAutocompleteCapabilities(sessionId); }
  queryAutocomplete(sessionId: string, query: RuntimeAutocompleteQuery): Promise<RuntimeAutocompleteSuggestions> { return this.commandCatalog.queryAutocomplete(sessionId, query); }
  applyAutocomplete(sessionId: string, request: RuntimeAutocompleteApplyRequest): Promise<RuntimeAutocompleteCompletion> { return this.commandCatalog.applyAutocomplete(sessionId, request); }

  private beginPendingRuntimeHandle(sessionId: string) { return registerPendingRuntimeHandle(this.pendingRuntimeHandles, this.pendingRuntimeAbortControllers, sessionId); }

  private async markSessionFailed(sessionId: string, reason: string): Promise<void> {
    await this.patch(sessionId, { status: "failed", lastSummary: reason, logs: [...this.mustGet(sessionId).logs, reason] });
  }

  private async pendingRuntimeHandle(sessionId: string, action = "pending runtime"): Promise<RuntimeSessionHandle | undefined> {
    const pending = this.pendingRuntimeHandles.get(sessionId);
    if (!pending) return undefined;
    const signal = this.pendingRuntimeAbortControllers.get(sessionId)?.signal;
    try {
      return await awaitPendingRuntimeHandle(pending, signal);
    } catch (error) {
      logAgentd(`${action} pending runtime failed`, { sessionId, error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }

  private async runtimeHandleForUserInput(session: PickyAgentSession, action: string): Promise<RuntimeSessionHandle | undefined> {
    this.refuseChildRuntime(session.id, action);
    const attached = this.runtimeHandles.get(session.id);
    if (attached) return attached;
    const hadPending = this.pendingRuntimeHandles.has(session.id);
    const pending = await this.pendingRuntimeHandle(session.id, action);
    if (pending) return pending;
    if (hadPending && ["cancelled", "failed"].includes(this.mustGet(session.id).status)) return undefined;
    return await this.tryResumeRuntimeHandle(session);
  }

  private async assertNotTerminalForUserInput(sessionId: string, action: string): Promise<PickyAgentSession | undefined> {
    const current = this.mustGet(sessionId);
    if (!["cancelled", "failed"].includes(current.status)) return undefined;
    await this.appendLog(sessionId, `${action} ignored: session is ${current.status}`);
    return current;
  }

  async requestPointerOverlay(request: PickyShowPointerRequest): Promise<PickyShowPointerResult> {
    const captured = this.contextForPointerRequest();
    if (!captured) throw new Error("No captured Picky context is available for pointer overlay validation.");
    return this.requestPointerOverlayForContext(captured, request);
  }

  private requestPointerOverlayForContext(captured: MainTurnOverlayContext, request: PickyShowPointerRequest): PickyShowPointerResult {
    const overlayRequest = makePointerOverlayRequestForContext(captured.context, request, captured.generation);
    this.emit("pointerOverlayRequested", overlayRequest);
    return { request: overlayRequest };
  }

  async requestAnnotationOverlay(request: PickyShowAnnotationsRequest): Promise<PickyShowAnnotationsResult> {
    if (request.mode === "clear") {
      const overlayRequest: PickyAnnotationOverlayRequest = {
        id: `annotations-${randomUUID()}`,
        mode: "clear",
        annotations: [],
      };
      this.emit("annotationOverlayRequested", overlayRequest);
      return { request: overlayRequest };
    }

    const captured = this.contextForPointerRequest();
    if (!captured) throw new Error("No captured Picky context is available for annotation overlay validation.");
    return this.requestAnnotationOverlayForContext(captured, request);
  }

  private requestAnnotationOverlayForContext(captured: MainTurnOverlayContext, request: PickyShowAnnotationsRequest): PickyShowAnnotationsResult {
    const overlayRequest = makeAnnotationOverlayRequestForContext(captured.context, request, captured.generation);
    this.emit("annotationOverlayRequested", overlayRequest);
    return { request: overlayRequest };
  }

  private contextForPointerRequest(): { context: PickyContextPacket; generation: number } | undefined {
    const mainContext = this.mainAgent.currentContext;
    if (mainContext) return { context: mainContext, generation: this.mainAgent.currentContextGeneration };
    const context = [...this.sessionContexts.values()].at(-1);
    return context ? { context, generation: 0 } : undefined;
  }

  mainLoadedResources(): RuntimeLoadedResources | undefined { return this.mainAgent.loadedResources(); }

  async reloadPlugins(): Promise<ReloadPluginsSummary> {
    return reloadPluginsWithoutInterruption({
      mainHandle: () => this.mainAgent.currentHandle,
      pendingMainHandle: () => this.mainAgent.pendingHandlePromise,
      pickles: () => this.listPickleSessions(),
      pickleHandle: (id) => this.runtimeHandles.get(id),
      isTerminal: (session) => isTerminalStatus(session.status),
      retainedAsyncWork: (id) => this.asyncControls.retained(id),
      followUpReload: async (id) => { await this.followUp(id, "/reload"); },
      appendLog: (id, line) => this.appendLog(id, line),
    });
  }

  async reloadPiAuthentication(): Promise<number> {
    return reloadPiAuthenticationOnHandles({
      mainHandle: () => this.mainAgent.currentHandle,
      pendingMainHandle: () => this.mainAgent.pendingHandlePromise,
      pickleHandles: () => this.runtimeHandles.values(),
      pendingPickleHandles: () => this.pendingRuntimeHandles,
    });
  }

  async route(context: PickyContextPacket): Promise<PickyAgentSession | undefined> {
    logAgentd("route requested", { contextId: context.id, source: context.source, transcriptChars: context.transcript?.length, screenshots: context.screenshots.length });
    if (this.options.mainRuntime) {
      await this.mainAgent.cancelMainPendingExtensionUi();
      await this.mainAgent.routeThroughMainAgent(context);
      return undefined;
    }
    if (!this.options.taskRouter) return this.create(context);
    const decision = await this.options.taskRouter.route(context);
    if (decision.route === "quick_reply") {
      logAgentd("quick reply routed", { contextId: context.id, textChars: decision.reply.length });
      this.emitQuickReply(context.id, decision.reply, { originSource: quickReplyOriginFromContextSource(context.source), replyKind: "router" });
      return undefined;
    }
    return this.create(context);
  }

  async create(context: PickyContextPacket): Promise<PickyAgentSession> {
    return this.createVisibleSession(context, titleFromContext(context), buildInitialTaskPrompt(context));
  }

  private emitQuickReply(contextId: string, text: string, metadata: Partial<QuickReplyMetadata> = {}): void {
    this.emit("quickReply", contextId, text, metadata);
  }

  async createPickleFromHandoff(context: PickyContextPacket, handoff: { title: string; instructions: string; cwd?: string; notifyMainOnCompletion?: boolean; notifyMacOSOnCompletion?: boolean; runtimeDefaults?: RuntimeCreateOptions }): Promise<PickyAgentSession> {
    const cwd = normalizeOptionalString(handoff.cwd) ?? context.cwd;
    const handoffContext = cwd ? { ...context, cwd } : context;
    const sourceSessionFilePath = piSessionFilePathFromHandoffTranscript(handoffContext.transcript);
    logAgentd("pickle session create requested", { contextId: context.id, titleChars: handoff.title.length, instructionChars: handoff.instructions.length, cwd: handoffContext.cwd, sourceSessionFilePath });
    if (sourceSessionFilePath && this.runtime.resume) {
      return this.createPickleFromResumedHandoff(handoffContext, handoff, sourceSessionFilePath);
    }
    const session = await this.createVisibleSession(handoffContext, handoff.title.trim() || titleFromContext(context), buildPicklePrompt(handoffContext, handoff), {
      runtimeDefaults: withExplicitSessionName(handoff.runtimeDefaults, handoff.title), notifyMainOnCompletion: handoff.notifyMainOnCompletion ?? false, notifyMacOSOnCompletion: handoff.notifyMacOSOnCompletion ?? false, pickle: true,
    });
    await this.appendLog(session.id, `${HANDOFF_PREFIX}${handoff.instructions}`);
    if (handoffContext.cwd) await this.appendLog(session.id, `Picky handoff cwd: ${handoffContext.cwd}`);
    return this.mustGet(session.id);
  }

  private async createPickleFromResumedHandoff(context: PickyContextPacket, handoff: { title: string; instructions: string; cwd?: string; notifyMainOnCompletion?: boolean; notifyMacOSOnCompletion?: boolean }, sourceSessionFilePath: string): Promise<PickyAgentSession> {
    const now = new Date().toISOString();
    const id = this.sessionIdFactory();
    const cwd = normalizeOptionalString(context.cwd);
    const newFilePath = await snapshotPiSessionFile(sourceSessionFilePath, id);
    const title = handoff.title.trim() || titleFromContext(context);
    const session = buildResumedHandoffPickleSession({
      id,
      title,
      cwd,
      now,
      sessionFilePath: newFilePath,
      sourceSessionFilePath,
      artifacts: extractSessionLinkArtifacts(context.transcript ?? "", now),
      notifyMainOnCompletion: handoff.notifyMainOnCompletion ?? false,
      notifyMacOSOnCompletion: handoff.notifyMacOSOnCompletion ?? false,
    });
    this.pickleSessionIds.add(id);
    this.sessionContexts.set(id, context);
    const pendingHandle = this.beginPendingRuntimeHandle(id);
    try {
      await this.upsert(session);
      logAgentd("pickle handoff resume queued", { sessionId: id, sourceSessionFilePath, sessionFilePath: newFilePath, cwd });
      const resume = this.runtime.resume?.bind(this.runtime);
      if (!resume) throw new Error("Runtime cannot resume handoff sessions");
      const handle = await resume(newFilePath, { cwd, sessionId: id, ...this.asyncRuntimeOptions(id) });
      if (this.mustGet(id).status === "cancelled") {
        await disposeRuntimeHandle(handle, "cancelled-handoff-resume");
        logAgentd("pickle handoff resume resolved after session was cancelled", { sessionId: id });
        return this.mustGet(id);
      }
      await this.attachRuntimeHandle(id, handle);
      await this.patch(id, { status: "running", lastSummary: "Started", thinkingPreview: undefined, piSessionFilePath: newFilePath });
      pendingHandle.resolve(handle);
      await handle.followUp({ text: handoff.instructions, imagePaths: [] });
      await this.appendLog(id, `${HANDOFF_PREFIX}${handoff.instructions}`);
      if (cwd) await this.appendLog(id, `Picky handoff cwd: ${cwd}`);
      void this.pickleSessionTitleRefresher.refresh(id);
      return this.mustGet(id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logAgentd("pickle handoff resume failed", { sessionId: id, sourceSessionFilePath, sessionFilePath: newFilePath, error: message });
      if (this.sessions.has(id) && this.mustGet(id).status !== "cancelled") {
        await this.markSessionFailed(id, `Failed to resume handoff: ${message}`);
      }
      pendingHandle.reject(error);
      throw error;
    } finally {
      pendingHandle.release();
    }
  }

  async createEmptyPickleSession(context: PickyContextPacket, notifyMainOnCompletion = false, notifyMacOSOnCompletion = false): Promise<PickyAgentSession> {
    if (!this.runtime.prewarm) throw new Error("Runtime cannot prewarm empty Pickle sessions");
    const now = new Date().toISOString();
    const id = this.sessionIdFactory();
    const cwd = normalizeOptionalString(context.cwd);
    const pickleContext: PickyContextPacket = { ...context, cwd, transcript: undefined, screenshots: [] };
    const session = buildEmptyPickleSession({
      id,
      title: titleForEmptyPickleSession(pickleContext),
      cwd: pickleContext.cwd,
      now,
      notifyMainOnCompletion,
      notifyMacOSOnCompletion,
    });
    this.pickleSessionIds.add(id);
    this.sessionContexts.set(id, pickleContext);
    const pendingHandle = this.beginPendingRuntimeHandle(id);
    try {
      await this.upsert(session);
      logAgentd("empty pickle session queued", { sessionId: id, cwd: pickleContext.cwd, contextId: context.id });
      const handle = await this.runtime.prewarm({ cwd: pickleContext.cwd, sessionId: id, ...this.asyncRuntimeOptions(id) });
      if (this.mustGet(id).status === "cancelled") {
        await disposeRuntimeHandle(handle, "cancelled-empty-pickle-prewarm");
        logAgentd("empty pickle prewarm resolved after session was cancelled", { sessionId: id });
        return this.mustGet(id);
      }
      await this.attachRuntimeHandle(id, handle);
      await this.appendLog(id, "manual pickle: waiting for first instruction");
      if (pickleContext.cwd) await this.appendLog(id, `manual pickle cwd: ${pickleContext.cwd}`);
      pendingHandle.resolve(handle);
      return this.mustGet(id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logAgentd("empty pickle session prewarm failed", { sessionId: id, error: message });
      if (!this.sessions.has(id)) { pendingHandle.reject(error); throw error; }
      if (this.mustGet(id).status === "cancelled") {
        pendingHandle.reject(error);
        return this.mustGet(id);
      }
      await this.markSessionFailed(id, `Failed to start runtime: ${message}`);
      pendingHandle.reject(error);
      throw error;
    } finally {
      pendingHandle.release();
    }
  }

  /**
   * Fork an existing Pickle session into a brand-new sibling session that resumes from a snapshot
   * of the source's Pi JSONL transcript. The new session inherits cwd, message history, and
   * notification preference, but starts with empty activity counters / artifacts / changed-files
   * (per-session usage telemetry should not double-count). Forking is allowed regardless of the
   * source's status: a running source's JSONL is trimmed to the last complete
   * line and receives a fresh Pi session-header UUID, so the runtime resumes a
   * non-corrupt independent branch even mid-turn.
   *
   * The copy keeps the source's title and who chose it: a name the user gave stays on the copy, and an
   * automatic one keeps following Pi's own name through the title refresher.
   */

  async duplicatePickleSession(sourceSessionId: string): Promise<PickyAgentSession> {
    if (!this.runtime.resume) throw new Error("Runtime cannot duplicate sessions");
    // A child session is copied from its own file: it is the child's truth, and the primary may not know the session at all.
    const stored = this.childSessionIds.has(sourceSessionId) || !this.sessions.has(sourceSessionId) ? await this.store.loadAnyReadOnly(sourceSessionId) : undefined;
    const source = stored ?? this.mustGet(sourceSessionId);
    const sourceFilePath = this.resolveSourcePiSessionFile(source);
    if (!sourceFilePath) throw new Error(`Session has no Pi session file to duplicate: ${sourceSessionId}`);

    const now = new Date().toISOString();
    const id = this.sessionIdFactory();
    const cwd = normalizeOptionalString(source.cwd);
    const newFilePath = await snapshotPiSessionFile(sourceFilePath, id);
    const session = buildDuplicatedPickleSession({
      id,
      source,
      cwd,
      now,
      sessionFilePath: newFilePath,
    });

    this.pickleSessionIds.add(id);
    const pendingHandle = this.beginPendingRuntimeHandle(id);
    try {
      await this.upsert(session);
      // hydrate AFTER upsert so the in-memory journal exists before the resumed runtime emits
      // any tool/assistant deltas. Without hydration, the first appendInternal would build a
      // fresh empty journal and overwrite the persisted message history via syncSessionMessages.
      this.messageBuilder.hydrateSession(id, session.messages);
      logAgentd("pickle session duplicate queued", {
        sourceSessionId,
        newSessionId: id,
        sourceFilePath,
        newFilePath,
        messages: session.messages?.length ?? 0,
        cwd,
      });
      const handle = await this.runtime.resume(newFilePath, { cwd, sessionId: id, ...this.asyncRuntimeOptions(id) });
      await this.attachRuntimeHandle(id, handle);
      pendingHandle.resolve(handle);
      logAgentd("pickle session duplicate ready", { sourceSessionId, newSessionId: id });
      // Pull the freshly-resumed Pi session_info name (when present), as for any resumed Pickle; a
      // name the user gave is kept.
      void this.pickleSessionTitleRefresher.refresh(id);
      return this.mustGet(id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logAgentd("pickle session duplicate failed", { sourceSessionId, newSessionId: id, error: message });
      if (this.sessions.has(id)) await this.markSessionFailed(id, `Failed to duplicate session: ${message}`);
      pendingHandle.reject(error);
      throw error;
    } finally {
      pendingHandle.release();
    }
  }

  private resolveSourcePiSessionFile(session: PickyAgentSession): string | undefined {
    const fromSession = piSessionFilePathForSession(session);
    if (fromSession) return fromSession;
    const handle = this.runtimeHandles.get(session.id);
    return handle?.getSessionFilePath?.();
  }

  async pinPickleSession(context: PickyContextPacket, title?: string): Promise<PickyAgentSession> {
    const now = new Date().toISOString();
    const id = this.sessionIdFactory();
    const session = buildPinnedPickleSession({
      id,
      title: title?.trim() || titleFromContext(context),
      context,
      now,
      logs: buildPinnedPickleSessionLogs(context),
      sessionFilePath: piSessionFilePathFromHandoffTranscript(context.transcript),
      artifacts: extractSessionLinkArtifacts(context.transcript ?? "", now),
    });
    this.pickleSessionIds.add(id);
    // A pin makes no runtime and starts no process. Under a Host it still lives where every new Pickle lives: in a child home. The
    // primary holds the lease of every session no child runs, so it writes this one in place, never attaches a runtime to it, and
    // the first runtime command for it makes the Host lend the lease to a child like it does for any idle child Pickle.
    if (this.options.childSessionId === undefined && this.options.liveChildSessionIds !== undefined) {
      await this.store.createChildHome(id);
      this.childSessionIds.add(id);
    }
    logAgentd("pickle session pinned", { sessionId: id, titleChars: session.title.length, cwd: context.cwd, contextId: context.id });
    await this.upsert(session);

    const sourceState = await readRecentPinnedSourceState(session.piSessionFilePath);
    const sourceMessages = sourceState?.messages ?? [];
    if (sourceMessages.length > 0) {
      await this.messageBuilder.recordTerminalSessionMessages(id, sourceMessages);
      const latestAssistantText = [...sourceMessages].reverse().find((message) => message.kind === "agent_text")?.text?.trim();
      if (latestAssistantText) await this.patch(id, { lastSummary: latestAssistantText, finalAnswer: latestAssistantText });
    } else {
      await this.messageBuilder.seedPinnedSession(id, context.transcript, session.finalAnswer, session.title);
    }
    if (sourceState?.todoState) await this.patch(id, { todoState: sourceState.todoState });

    await this.materializeTerminalArtifacts(id);
    return this.mustGet(id);
  }

  private async createVisibleSession(context: PickyContextPacket, title: string, prompt = buildInitialTaskPrompt(context), options: { notifyMainOnCompletion?: boolean; notifyMacOSOnCompletion?: boolean; runtimeDefaults?: RuntimeCreateOptions; pickle?: boolean } = {}): Promise<PickyAgentSession> {
    const now = new Date().toISOString();
    const id = this.sessionIdFactory();
    if (options.pickle) this.pickleSessionIds.add(id); // before the runtime starts the prompt: a short first turn is announced as a Pickle's
    const session = buildVisibleSession({
      id,
      title,
      cwd: context.cwd,
      now,
      notifyMainOnCompletion: options.notifyMainOnCompletion,
      notifyMacOSOnCompletion: options.notifyMacOSOnCompletion,
      artifacts: extractSessionLinkArtifacts(context.transcript ?? "", now),
    });
    this.sessionContexts.set(id, context);
    const pendingHandle = this.beginPendingRuntimeHandle(id);
    try {
      await this.upsert(session);
      logAgentd("session queued", { sessionId: id, titleChars: title.length, cwd: context.cwd });
      this.runtimeEventHandler.resetAssistantDraft(id);
      const handle = await this.runtime.create(prompt, { ...options.runtimeDefaults, cwd: context.cwd, sessionId: id, ...this.asyncRuntimeOptions(id) });
      if (this.mustGet(id).status === "cancelled") {
        await disposeRuntimeHandle(handle, "cancelled-runtime-create");
        logAgentd("runtime create resolved after session was cancelled", { sessionId: id });
        return this.mustGet(id);
      }
      await this.attachRuntimeHandle(id, handle);
      logAgentd("runtime attached", { sessionId: id });
      const started = await this.commitSession(id, (current) => startedVisibleSession(current, new Date().toISOString()));
      if (started.changed) this.emit("sessionMeta", started.after);
      pendingHandle.resolve(handle);
      return this.mustGet(id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logAgentd("runtime start failed", { sessionId: id, error: message });
      if (!this.sessions.has(id)) { pendingHandle.reject(error); throw error; }
      if (this.mustGet(id).status === "cancelled") {
        pendingHandle.reject(error);
        return this.mustGet(id);
      }
      await this.markSessionFailed(id, `Failed to start runtime: ${message}`);
      pendingHandle.reject(error);
      throw error;
    } finally {
      pendingHandle.release();
    }
  }

  renamePickleSession(sessionId: string, title: string, validateCaller?: () => void): Promise<PickyAgentSession> { return this.sessionRename.renameOwnedSession(sessionId, title, validateCaller); }
  setNotifyMainOnCompletion(sessionId: string, enabled: boolean): Promise<PickyAgentSession> { return this.patchPickleSetting(sessionId, () => ({ notifyMainOnCompletion: enabled })); }
  setNotifyMacOSOnCompletion(sessionId: string, enabled: boolean): Promise<PickyAgentSession> { return this.patchPickleSetting(sessionId, () => ({ notifyMacOSOnCompletion: enabled })); }
  /** Hides or shows the unread dot a completed reply leaves (domain/session-unread.ts). */
  setMuteCompletionUnread(sessionId: string, enabled: boolean): Promise<PickyAgentSession> { return this.patchPickleSetting(sessionId, (session) => muteCompletionUnreadPatch(session, enabled)); }

  /** Applies a per-Pickle setting; the main agent has none. */
  private async patchPickleSetting(sessionId: string, patchFor: (session: PickyAgentSession) => Partial<PickyAgentSession>): Promise<PickyAgentSession> {
    if (!this.isPickleSession(sessionId)) throw new Error(`Session is not a Pickle: ${sessionId}`);
    await this.patch(sessionId, patchFor(this.mustGet(sessionId)));
    return this.mustGet(sessionId);
  }

  /** The user looked at the session on some client: clears the unread mark (domain/session-unread.ts). Not activity, so `updatedAt` stays. */
  async markSessionRead(sessionId: string): Promise<void> { this.mustGet(sessionId); await this.patch(sessionId, { unread: undefined }, { stampUpdatedAt: false }); }
  /**
   * Permanently deletes an archived Pickle: the user's Delete, and the archive auto-delete at load.
   * Distinct from runtime release, which keeps the record.
   */
  async deleteSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      // A session with a child home that this process does not know is not "already deleted": its folder is still on disk.
      if (this.options.childSessionId === undefined && await this.store.hasChildHome(sessionId)) throw new Error(`Unknown session: ${sessionId}`);
      logAgentd("deleteSession skipped: unknown session", { sessionId });
      return;
    }
    if (session.archived !== true) throw new Error(`Cannot delete a session that is not archived: ${sessionId}`);

    await this.asyncControls.prepareExplicitDeletion(sessionId);

    // No attached owner means archived history can be discarded, not that an
    // unknown process is safe to stop or that a release was approved.
    await this.detachRuntimeHandle(sessionId, true, true);
    await this.setTerminalSessionTailEnabled(sessionId, false);
    await this.runSessionWrite(sessionId, async () => {
      if (this.mustGet(sessionId).archived !== true) throw new Error(`Cannot delete a session that is not archived: ${sessionId}`);
      await this.store.deleteSession(sessionId);
      this.forgetSessionState(sessionId);
      logAgentd("session deleted", { sessionId });
    });
  }

  /** Drops everything this process holds in memory for a session whose files are gone. */
  private forgetSessionState(sessionId: string): void {
    this.sessions.delete(sessionId); this.messageBuilder.onSessionRemoved(sessionId); this.rewind.forget(sessionId); this.pickleSessionIds.delete(sessionId); this.childSessionIds.delete(sessionId);
    this.sessionContexts.delete(sessionId); this.sessionSeq.delete(sessionId); this.workingDirectoryRecovery.forget(sessionId); this.clearPendingQueueDeliveries(sessionId); this.queueCommands.held.forget(sessionId);
    this.pickleVisualDslCoordinator.deactivate(sessionId, "session deleted");
    this.materializedQueueDeliveries.delete(sessionId); this.queueReads.delete(sessionId); this.turnActivity.delete(sessionId); this.noTurnRestores.forget(sessionId); this.pendingResourceReloadSessionIDs.delete(sessionId);
    this.lastEmittedSteeringMode.delete(sessionId); this.lastEmittedFollowUpMode.delete(sessionId); this.mainAgent.clearLocalPickleTracking(sessionId);
  }

  // MARK: Write lease (primary only; application/child-session-lease.ts, docs/multi-platform-plan.md 6.5, step 2c-2b-2)

  /** True for a session whose runtime only ever lives in its child daemon: the primary never attaches one. */
  runsInChild(sessionId: string): boolean { return this.childSessionIds.has(sessionId); }
  private refuseChildRuntime(sessionId: string, action: string): void { if (this.childSessionIds.has(sessionId)) throw new ChildSessionRuntimeRefused(sessionId, action); }
  /** `lendSessionLease` (Host only): the primary finishes its writes for the session and stops writing it. */
  lendSessionLease(sessionId: string): Promise<void> { return this.lease.lend(sessionId); }
  /** `returnSessionLease` (Host only): the primary reloads the session from its file and takes the write lease back. */
  returnSessionLease(sessionId: string): Promise<void> { return this.lease.giveBack(sessionId); }
  /** `listLentSessionLeases` (Host only): the sessions this primary has lent, which a restarted Host gives back when no child holds them. */
  lentSessionLeases(): string[] { return this.lease.lentSessionIds(); }
  /** The Pickles whose write lease this daemon holds: what the Host's list of every Pickle is made of. */
  listOwnedPickleSessions(): PickyAgentSession[] { return this.listPickleSessions().filter((session) => !this.store.isLent(session.id)); }
  /** A primary the Host started: its children's Pickles are in other daemons, so only the Host can list them all. */
  hostStartedPrimary(): boolean { return this.options.childSessionId === undefined && this.options.liveChildSessionIds !== undefined; }
  async recoverWorkingDirectory(sessionId: string, targetCwd?: string): Promise<void> { this.refuseChildRuntime(sessionId, "working folder recovery"); await this.workingDirectoryRecovery.recover(sessionId, targetCwd); }

  async setSessionArchived(sessionId: string, archived: boolean, archiveMode?: "continue" | "stopThenArchive", requestId?: string): Promise<PickyAgentSession> {
    return this.asyncControls.archive(sessionId, archived, archiveMode, requestId);
  }

  async setGlobalModelScope(mode: "all" | "exact", patterns: string[] | undefined, expectedRevision: string): Promise<void> {
    if (!this.runtime.setGlobalModelScope) throw new Error("Runtime does not support global model scope changes");
    await this.runtime.setGlobalModelScope({ mode, patterns, expectedRevision });
  }

  /** Model, thinking level, and fast mode controls for one Pickle's live runtime. */
  readonly runtimeControls = new SessionRuntimeControls({
    handle: (id, action) => this.runtimeHandleForSessionCommand(id, action),
    session: (id) => this.mustGet(id),
    patch: (id, patch) => this.patch(id, patch),
    commit: (id, work) => this.runSessionWrite(id, work),
    // Runtime controls already hold runSessionWrite; reuse the same commit without relocking.
    commitPatch: async (id, patch) => {
      const commit = await commitSessionProjection({ ...this.sessionCommitDependencies(), runWrite: (_id, work) => work() }, id, (before) => ({ ...before, ...patch, updatedAt: new Date().toISOString() }));
      this.emit("sessionMeta", commit.after);
    },
  });

  private readonly toolHistoryDetail = new ToolHistoryDetailService(async (id) => this.runtimeHandles.has(id) ? this.sessions.get(id) : this.store.loadReadOnly(id));
  getToolHistoryDetail(request: ToolHistoryDetailRequest) { return this.toolHistoryDetail.read(request); }
  /** Message rewind: the picker's rows, the rewind itself, and its undo. */
  readonly rewind = new SessionRewind({
    handle: (id, action) => this.runtimeHandleForSessionCommand(id, action),
    session: (id) => this.mustGet(id),
    removeMessages: (id, ids) => this.messageBuilder.removeMessages(id, ids),
    restoreMessages: (id, messages) => this.messageBuilder.restoreMessages(id, messages),
    drainQueue: async (id, handle) => { this.clearPendingQueueDeliveries(id); this.materializedQueueDeliveries.delete(id); handle.clearQueue(); await this.applyQueueUpdate(id, [], []); },
    patch: (id, patch) => this.patch(id, patch),
    updateTodoState: (id, todoState) => this.updateTodoState(id, todoState),
    emitRewound: (id, editorText, removedIds, outcome) => this.emit("sessionRewound", id, editorText, removedIds, outcome),
    emitUndone: (id, restoredIds) => this.emit("sessionRewindUndone", id, restoredIds),
    waitSettled: (id) => this.waitForRuntimeEvents(id),
    refuseChild: (id, action) => this.refuseChildRuntime(id, action),
    beforeRewind: async (id) => { this.refuseChildRuntime(id, "rewind"); await this.asyncControls.prepareReplacement(id); this.emit("sessionTurnInterrupted", id); },
  });

  private async runtimeHandleForSessionCommand(sessionId: string, action: string): Promise<RuntimeSessionHandle> {
    this.refuseChildRuntime(sessionId, action);
    this.asyncControls.assertReleaseNotCommitted(sessionId); // queue, scheduled-message, and control commands: no writes after a committed release
    const session = this.mustGet(sessionId);
    const handle = this.runtimeHandles.get(sessionId)
      ?? await this.pendingRuntimeHandle(sessionId, action)
      ?? await this.tryResumeRuntimeHandle(session);
    if (!handle) {
      const reason = "Runtime session is not attached";
      await this.appendLog(sessionId, `${action} rejected: ${reason}`);
      throw new Error(reason);
    }
    return handle;
  }

  async steerPickleSession(sessionId: string, text: string): Promise<PickyAgentSession> {
    if (!this.isPickleSession(sessionId)) throw new Error(`Session is not a Pickle: ${sessionId}`);
    return this.steer(sessionId, text);
  }

  private async preparePickleSessionForUserInput(sessionId: string): Promise<void> {
    if (!this.isPickleSession(sessionId)) return;
    if (!this.mustGet(sessionId).asyncWorkSummary) this.mainAgent.clearLocalPickleTracking(sessionId);
    if (this.mustGet(sessionId).pinned) await this.patch(sessionId, { pinned: false });
  }

  async setTerminalSessionTailEnabled(sessionId: string, enabled: boolean): Promise<void> {
    if (enabled) this.refuseChildRuntime(sessionId, "terminal tail"); // turning it off is part of deleting a session and stays allowed
    await this.terminalSessionCoordinator.setTailEnabled(sessionId, enabled);
  }

  private invalidateRuntimeHandleAfterTerminalSync(
    sessionId: string,
    outcome: { activeLastMessageId?: string; baselinePiMessageId?: string; importedMessageCount: number },
  ): void {
    this.terminalSessionCoordinator.invalidateRuntimeHandleAfterSync(sessionId, outcome);
  }

  async syncTerminalSession(sessionId: string, baselinePiMessageId?: string): Promise<PickyAgentSession> {
    this.refuseChildRuntime(sessionId, "terminal sync");
    return this.terminalSessionCoordinator.sync(sessionId, baselinePiMessageId);
  }

  private async routeTerminalFollowUp(sessionId: string, text: string, context?: PickyContextPacket, visualDslEnabled = false): Promise<PickyAgentSession | undefined> {
    // A follow-up that arrives while the user's stop settles is taken after it, as if sent just after: sent on, Pi would
    // run it as a new turn whose reply the cancelled card drops. A stop that delivers a message (`input`) keeps follow-ups queued.
    const pendingAbort = context?.source === "voice-follow-up" ? this.pendingAbortOperations.get(sessionId) : this.userAbortInFlight(sessionId);
    if (pendingAbort) {
      logAgentd("follow-up waiting for abort", { sessionId, textChars: text.length, voice: context?.source === "voice-follow-up" ? 1 : 0 });
      await pendingAbort.catch(() => undefined);
    }
    const session = this.mustGet(sessionId);
    if (session.archived === true) throw new Error("Cannot follow up an archived session");
    if (this.isPickleSession(sessionId) && session.status === "cancelled" && context?.source === "voice-follow-up") {
      return this.steer(sessionId, text, context, visualDslEnabled);
    }
    if (["failed", "cancelled"].includes(session.status) && session.asyncControl?.admissionState !== "open") throw new Error(`Cannot follow up ${session.status} session`);
    return undefined;
  }

  private userAbortInFlight(sessionId: string): Promise<PickyAgentSession> | undefined { // the user's stop still settling; one that delivers a message (`input`) does not count
    const pending = this.pendingAbortOperations.get(sessionId);
    return pending && !this.inputAbortOperations.has(pending) ? pending : undefined;
  }

  async followUp(sessionId: string, text: string, context?: PickyContextPacket, visualDslEnabled = false): Promise<PickyAgentSession> {
    this.refuseChildRuntime(sessionId, "follow-up");
    const renamed = await this.sessionRename.interceptNameSlashCommand(sessionId, text); if (renamed) return renamed; // `/name` is Picky metadata, never Pi input.
    await this.runtimeTeardownRecovery.admitInput(sessionId);
    // Finish a pending plugin reload before input admission reopens; the reload would close it.
    await this.runtimeHandles.get(sessionId)?.settleResourceReload?.();
    return this.asyncControls.input(sessionId, () => userInputAnswersPendingQuestion(this.mustGet(sessionId), text, context) ? this.performSteer(sessionId, text, context, visualDslEnabled) : this.performFollowUp(sessionId, text, context, visualDslEnabled));
  }
  private async performFollowUp(sessionId: string, text: string, context?: PickyContextPacket, visualDslEnabled = false): Promise<PickyAgentSession> {
    if (/^\/(?:new|reload)(?:\s|$)/.test(text.trim())) await this.asyncControls.prepareReplacement(sessionId, true);
    const terminalFollowUp = await this.routeTerminalFollowUp(sessionId, text, context, visualDslEnabled);
    if (terminalFollowUp) return terminalFollowUp;
    const session = this.mustGet(sessionId);

    const userBash = parseUserBashInput(text);
    if (userBash) return this.executeUserBash(sessionId, userBash, context);
    await this.preparePickleSessionForUserInput(sessionId);
    const awaitedPendingHandle = this.pendingRuntimeHandles.has(sessionId);
    const handle = await this.runtimeHandleForUserInput(session, "follow-up");
    const terminalAfterHandle = awaitedPendingHandle ? await this.assertNotTerminalForUserInput(sessionId, "follow-up") : undefined;
    if (terminalAfterHandle) return terminalAfterHandle;
    const terminalAfterMissingHandle = !handle ? await this.assertNotTerminalForUserInput(sessionId, "follow-up") : undefined;
    if (terminalAfterMissingHandle) return terminalAfterMissingHandle;
    if (!handle) await this.workingDirectoryRecovery.rejectInput(sessionId, "follow-up");
    if (!handle) {
      const hasPiSessionFile = Boolean(piSessionFilePathForSession(session));
      const reason = this.runtime.resume
        ? hasPiSessionFile
          ? "Runtime session is not attached after daemon restart and automatic Pi session reattach failed; start a new task or open the Pi terminal overlay"
          : "Runtime session is not attached after daemon restart and no Pi session file is available to resume; start a new task"
        : "Runtime session is not attached after daemon restart; this runtime cannot resume saved Pi sessions, so start a new task or open the Pi terminal overlay";
      await this.appendLog(sessionId, `follow-up rejected: ${reason}`);
      throw await this.runtimeTeardownRecovery.unavailable(sessionId, reason);
    }
    if (await this.terminalManualCompactionCoordinator.execute(sessionId, text, handle)) return this.mustGet(sessionId);
    await this.cancelPendingExtensionUiForUserInput(sessionId, handle);
    this.runtimeEventHandler.resetAssistantDraft(sessionId);
    if (isNoTurnStateRestoringSlashCommand(text)) this.noTurnRestores.remember(sessionId, this.mustGet(sessionId));
    if (isReloadSlashCommand(text)) this.pendingResourceReloadSessionIDs.add(sessionId);
    const visualDslLease = this.makePickleVisualDslLease(sessionId, text, context, visualDslEnabled);
    const prompt: BuiltPrompt = this.workingDirectoryRecovery.decorate(sessionId, text, "followUp", buildFollowUpPrompt(text, context, { visualDslEnabled: visualDslLease !== undefined }));
    const runtimeActiveWhileTerminal = this.followUpLifecycleDiagnostics.logFollowUpRouting(
      sessionId,
      handle,
      text.length,
      prompt.imagePaths.length,
      context,
    );
    logAgentd("follow-up requested", { sessionId, textChars: text.length, contextId: context?.id, images: prompt.imagePaths.length, visualDsl: visualDslLease ? 1 : 0 });
    await this.appendLog(sessionId, `${FOLLOWUP_PREFIX}${text}`);
    await this.queueFollowUpDelivery(sessionId, handle, text, prompt, visualDslLease, runtimeActiveWhileTerminal, { screenContext: screenContextAttachment(context, prompt.imagePaths), inboxItem: inboxItemReference(context), githubActivity: githubActivityReference(context), replyTo: replyReference(context) }, resendInputs(context, visualDslEnabled));
    return this.mustGet(sessionId);
  }

  private async queueFollowUpDelivery(sessionId: string, handle: RuntimeSessionHandle, text: string, prompt: BuiltPrompt, visualDslLease: PickleVisualDslLease | undefined, runtimeActiveWhileTerminal: boolean, references: Pick<PendingQueueDelivery, "screenContext" | "inboxItem" | "githubActivity" | "replyTo">, resend?: PendingQueueDelivery["resend"]): Promise<void> {
    // Non-skill slash commands never enter the pending queue, so track them until Pi finishes
    // the command handler (the follow-up delivery settles) to keep the card visibly running.
    const releaseCommand = isNonSkillSlashCommand(text) ? this.userOperations.begin(sessionId) : undefined;
    try {
      const commandReceiptId = await this.recordNonSkillSlashCommandReceipt(sessionId, text);
      await this.patch(sessionId, { status: "running", lastSummary: queueSubmissionSummary(handle.isCompacting, "Follow-up queued"), finalAnswer: undefined, thinkingPreview: undefined });
      // A stop pressed after `routeTerminalFollowUp` looked: refuse it the same way. From here to `handle.followUp` nothing awaits.
      const lateStop = this.userAbortInFlight(sessionId);
      if (lateStop) {
        await lateStop.catch(() => undefined);
        const reason = "the session was stopped before the follow-up was delivered";
        await this.messageBuilder.markCommandReceiptFailed(sessionId, commandReceiptId, reason);
        await this.appendLog(sessionId, `follow-up rejected: ${reason}`);
        throw new Error("Cannot follow up cancelled session");
      }
      const delivery = this.pushPendingQueueDelivery(sessionId, text, "user", {
        kind: "followUp",
        queueText: prompt.text,
        attachedImagesCount: prompt.imagePaths.length,
        ...references,
        visualDslLease, ...(resend ? { resend } : {}),
      });
      this.activateImmediatePickleVisualDslDelivery(sessionId, delivery, visualDslLease, handle.isStreaming);
      this.followUpLifecycleDiagnostics.queueDelivery(sessionId, handle, prompt, text, commandReceiptId, runtimeActiveWhileTerminal, releaseCommand);
    } catch (error) {
      await releaseCommand?.();
      throw error;
    }
  }

  private async executeUserBash(sessionId: string, input: UserBashInput, context?: PickyContextPacket): Promise<PickyAgentSession> {
    return this.userOperations.track(sessionId, true, () => runUserBash(this.userBashDeps(), sessionId, input, context));
  }

  private userBashDeps(): UserBashDeps {
    return {
      session: (id) => this.mustGet(id),
      prepareForUserInput: (id) => this.preparePickleSessionForUserInput(id),
      hasPendingRuntimeHandle: (id) => this.pendingRuntimeHandles.has(id),
      handleForUserInput: (session, action) => this.runtimeHandleForUserInput(session, action),
      terminalSessionForUserInput: (id, kind) => this.assertNotTerminalForUserInput(id, kind),
      appendLog: (id, line) => this.appendLog(id, line),
      flushPendingAssistantOutput: async (id) => { await this.messageBuilder.flushAssistantText(id); await this.messageBuilder.flushThinking(id); },
      upsertSystemMessage: (id, messageId, text) => this.messageBuilder.upsertSystemMessage(id, messageId, text),
      recordError: (id, message, options) => this.messageBuilder.recordError(id, message, options),
      patch: (id, patch) => this.patch(id, patch),
      liveUpdateIntervalMs: this.options.userBashLiveUpdateIntervalMs ?? 1000,
    };
  }

  private readonly pendingUiDeps: PendingExtensionUiCancellationDeps = { session: (id) => this.mustGet(id), cancelExtensionQuestion: (id, requestId) => this.messageBuilder.cancelExtensionQuestion(id, requestId), patch: (id, patch) => this.patch(id, patch) };
  private async cancelPendingExtensionUiForUserInput(sessionId: string, handle: RuntimeSessionHandle): Promise<void> {
    await cancelPendingExtensionUiForUserInput(this.pendingUiDeps, sessionId, handle);
  }

  private clearPendingQueueDeliveries(sessionId: string): void {
    this.followUpLifecycleDiagnostics.clearFollowUpStalls(sessionId);
    this.selfQueueMutations.delete(sessionId); this.queueDeliveryEchoes.clear(sessionId);
    const pending = this.pendingQueueDeliveries.get(sessionId) ?? [];
    for (const delivery of pending) {
      if (delivery.visualDslLeaseId) this.pendingPickleVisualDslLeases.delete(delivery.visualDslLeaseId);
    }
    this.pendingQueueDeliveries.delete(sessionId);
  }

  async clearQueue(sessionId: string, _kind: "steering" | "followUp" | "all"): Promise<void> {
    await this.discardQueue(sessionId);
    this.queueCommands.completeIfNothingWaits(sessionId);
  }

  private async discardQueue(sessionId: string): Promise<void> {
    this.refuseChildRuntime(sessionId, "queue clear");
    this.asyncControls.assertReleaseNotCommitted(sessionId);
    const handle = this.runtimeHandles.get(sessionId);
    if (!handle) throw new Error(`Session has no attached runtime: ${sessionId}`);
    // Drop pending deliveries BEFORE applyQueueUpdate so the [] -> [] transition is not
    // mis-interpreted as Pi delivering the prompts; user explicitly discarded them.
    this.clearPendingQueueDeliveries(sessionId);
    this.materializedQueueDeliveries.delete(sessionId);
    handle.clearQueue();
    await this.applyQueueUpdate(sessionId, [], []);
  }

  removeQueuedInput(sessionId: string, itemId: string): Promise<void> { return this.queueCommands.removeQueuedInput(sessionId, itemId); }
  editQueuedFollowUp(sessionId: string, itemId: string, text: string): Promise<void> { return this.queueCommands.editQueuedFollowUp(sessionId, itemId, text); }
  sendQueuedFollowUpNow(sessionId: string, itemId: string): Promise<void> { return this.queueCommands.sendQueuedFollowUpNow(sessionId, itemId); }
  scheduleMessage(sessionId: string, text: string, delayMs: number): Promise<void> { return this.queueCommands.scheduleMessage(sessionId, text, delayMs); }
  cancelScheduledMessage(sessionId: string, scheduledId: string): Promise<void> { return this.queueCommands.cancelScheduledMessage(sessionId, scheduledId); }
  editScheduledMessage(sessionId: string, scheduledId: string, text: string): Promise<void> { return this.queueCommands.editScheduledMessage(sessionId, scheduledId, text); }
  sendScheduledMessageNow(sessionId: string, scheduledId: string): Promise<void> { return this.queueCommands.sendScheduledMessageNow(sessionId, scheduledId); }

  private queueCommandDeps(): SessionQueueCommandDeps {
    return {
      session: (id) => this.mustGet(id),
      handle: (id, action) => this.runtimeHandleForSessionCommand(id, action),
      pendingDeliveries: (id) => this.pendingQueueDeliveries.get(id),
      materializedDeliveries: (id) => this.materializedQueueDeliveries.get(id),
      dropPendingDelivery: (id, itemId) => this.discardPendingQueueDeliveryById(id, itemId),
      beginSelfMutation: (id, mutation) => { this.selfQueueMutations.set(id, mutation); },
      endSelfMutation: (id) => { this.selfQueueMutations.delete(id); },
      waitForQueuedStateToSettle: (id) => this.waitForQueuedStateToSettle(id),
      applyQueueUpdate: (id, steering, followUp) => this.applyQueueUpdate(id, steering, followUp), liveHandle: (id) => this.runtimeHandles.get(id), drainRuntimeEvents: (id) => this.waitForRuntimeEvents(id),
      scheduledMessages: this.scheduledMessages,
      send: (id, text) => this.steer(id, text), clearQueue: (id) => this.discardQueue(id), patchHeldInputs: (id, heldInputs) => this.patch(id, { heldInputs }), steerHeldInput: async (id, text, context, visualDslEnabled) => { if (!(await this.runtimeHandleForUserInput(this.mustGet(id), "send held input"))) throw new Error("This Pickle cannot take messages right now, so the held message was not sent."); return this.steer(id, text, context, visualDslEnabled); },
    };
  }

  private discardPendingQueueDeliveryById(sessionId: string, itemId: string): void {
    const pending = this.pendingQueueDeliveries.get(sessionId);
    const index = pending?.findIndex((entry) => entry.id === itemId) ?? -1;
    if (!pending || index < 0) return;
    const [entry] = pending.splice(index, 1);
    this.followUpLifecycleDiagnostics.clearFollowUpStall(itemId);
    this.discardPickleVisualDslLease(sessionId, entry);
    if (pending.length === 0) this.pendingQueueDeliveries.delete(sessionId);
  }

  private async applyScheduledMessages(sessionId: string, scheduledMessages: PickyScheduledMessage[]): Promise<void> {
    if (!this.sessions.has(sessionId)) return;
    if (sameScheduledMessages(this.mustGet(sessionId).scheduledMessages ?? [], scheduledMessages)) return;
    await this.patch(sessionId, { scheduledMessages });
  }

  private async recordNonSkillSlashCommandReceipt(sessionId: string, text: string): Promise<string | undefined> {
    if (!isNonSkillSlashCommand(text)) return undefined;
    return this.messageBuilder.recordCommandReceipt(sessionId, text);
  }

  private async drainPendingTextOnce(sessionId: string, text: string): Promise<void> {
    await this.drainPendingQueueDeliveryOnce(sessionId, (entry) => entry.text === text);
  }

  private async drainPendingQueueDeliveryOnce(
    sessionId: string,
    matches: (entry: PendingQueueDelivery) => boolean,
    options: { activateVisualDsl?: boolean } = {},
  ): Promise<PendingQueueDelivery | undefined> {
    const pending = this.pendingQueueDeliveries.get(sessionId);
    if (!pending || pending.length === 0) return undefined;
    const index = pending.findIndex(matches);
    if (index < 0) return undefined;
    const [entry] = pending.splice(index, 1);
    if (!entry) return undefined;
    this.followUpLifecycleDiagnostics.clearFollowUpStall(entry.id);
    if (pending.length === 0) this.pendingQueueDeliveries.delete(sessionId);
    if (options.activateVisualDsl) this.activatePickleVisualDslDelivery(sessionId, entry);
    this.rememberMaterializedQueueDelivery(sessionId, entry);
    await this.removeMaterializedQueueItem(sessionId, entry);
    await this.messageBuilder.recordUserText(sessionId, entry.text, entry.originatedBy, deliveryReferences(entry));
    return entry;
  }

  private discardPendingTextOnce(sessionId: string, text: string): void {
    const pending = this.pendingQueueDeliveries.get(sessionId);
    if (!pending || pending.length === 0) return;
    const index = pending.findIndex((entry) => entry.text === text);
    if (index < 0) return;
    const [entry] = pending.splice(index, 1);
    this.followUpLifecycleDiagnostics.clearFollowUpStall(entry?.id ?? "");
    this.discardPickleVisualDslLease(sessionId, entry);
    if (pending.length === 0) this.pendingQueueDeliveries.delete(sessionId);
  }

  private async removeMaterializedQueueItem(sessionId: string, delivery: PendingQueueDelivery): Promise<boolean> {
    const current = this.sessions.get(sessionId);
    if (!current) return false;

    const steers = current.queuedSteers ?? [];
    const followUps = current.queuedFollowUps ?? [];
    const removed = withoutDelivery(delivery.kind === "steering" ? steers : followUps, delivery);
    if (!removed) return false;
    const queuedSteers = delivery.kind === "steering" ? removed : steers;
    const queuedFollowUps = delivery.kind === "followUp" ? removed : followUps;
    await this.patch(sessionId, { queuedSteers, queuedFollowUps });
    const seq = this.nextSeq(sessionId);
    await this.chainEmit(sessionId, async () => {
      this.emit("queueUpdated", sessionId, queuedSteers, queuedFollowUps, undefined, undefined, seq);
    });
    return true;
  }

  private rememberMaterializedQueueDelivery(sessionId: string, delivery: PendingQueueDelivery): void {
    const list = this.materializedQueueDeliveries.get(sessionId) ?? [];
    if (!list.some((entry) => entry.id === delivery.id)) list.push(delivery);
    this.materializedQueueDeliveries.set(sessionId, list);
  }

  private makePickleVisualDslLease(
    sessionId: string,
    text: string,
    context: PickyContextPacket | undefined,
    requested: boolean,
  ): PickleVisualDslLease | undefined {
    if (!requested || !this.pickleSessionIds.has(sessionId) || !context || context.screenshots.length === 0) return undefined;
    if (isNonSkillSlashCommand(text) || this.mainAgent.currentDisabledBuiltinTools.has("picky_screen_overlay")) return undefined;
    return this.pickleVisualDslCoordinator.createLease(sessionId, context);
  }

  private activateImmediatePickleVisualDslDelivery(
    sessionId: string,
    delivery: PendingQueueDelivery | undefined,
    lease: PickleVisualDslLease | undefined,
    isStreaming: boolean,
  ): void {
    if (delivery && !isStreaming) this.activatePickleVisualDslDelivery(sessionId, delivery);
    if (!delivery && lease) this.pickleVisualDslCoordinator.deactivate(sessionId, "visual DSL delivery unavailable", lease.id);
  }

  private activatePickleVisualDslDelivery(sessionId: string, delivery: PendingQueueDelivery): void {
    const leaseId = delivery.visualDslLeaseId;
    if (!leaseId) {
      this.pickleVisualDslCoordinator.deactivate(sessionId, "non-visual input delivered");
      return;
    }
    const lease = this.pendingPickleVisualDslLeases.get(leaseId);
    if (!lease) return;
    this.pendingPickleVisualDslLeases.delete(leaseId);
    this.pickleVisualDslCoordinator.activate(lease);
  }

  private discardPickleVisualDslLease(sessionId: string, delivery: PendingQueueDelivery | undefined): void {
    if (!delivery?.visualDslLeaseId) return;
    this.pendingPickleVisualDslLeases.delete(delivery.visualDslLeaseId);
    this.pickleVisualDslCoordinator.deactivate(sessionId, "delivery discarded", delivery.visualDslLeaseId);
  }

  private pushPendingQueueDelivery(
    sessionId: string,
    text: string,
    originatedBy: "user" | "main_agent",
    options: { kind: "steering" | "followUp"; queueText?: string; attachedImagesCount?: number; screenContext?: PickyScreenContextAttachment; inboxItem?: PickyInboxItemReference; githubActivity?: PickyContextPacket["githubActivity"]; replyTo?: PendingQueueDelivery["replyTo"]; visualDslLease?: PickleVisualDslLease; resend?: PendingQueueDelivery["resend"] },
  ): PendingQueueDelivery | undefined {
    // Slash commands like /diff, /fix-tests, /name, /compact are not really chat input — they
    // either run an extension overlay, fire a prompt template, or trigger a Picky-intercepted
    // built-in. Recording them as user_text adds a misleading bubble to the conversation card.
    // Skills (/skill:<name>) ARE recorded because they expand into a real prompt and the user
    // expects to see what they invoked. The strict identifier match also exempts path-like
    // inputs (/Users/foo) which contain a second '/' before whitespace.
    //
    // For skills, Pi expands the slash command server-side and the queue snapshot carries the
    // expansion (e.g. SKILL.md body). The pi-sdk-runtime translates those entries back to this
    // raw text before they reach the supervisor, so `isPromptInRuntimeQueue` and
    // `drainDeliveredQueueItems` both see the raw text and exactly one user_text gets recorded
    // per submission.
    if (isNonSkillSlashCommand(text)) return undefined;
    const list = this.pendingQueueDeliveries.get(sessionId) ?? [];
    const entry: PendingQueueDelivery = {
      id: randomUUID(),
      kind: options.kind,
      text,
      originatedBy,
      ...(options.queueText && options.queueText !== text ? { queueText: options.queueText } : {}),
      ...(options.attachedImagesCount && options.attachedImagesCount > 0
        ? { attachedImagesCount: options.attachedImagesCount }
        : {}),
      ...(options.screenContext ? { screenContext: options.screenContext } : {}),
      ...(options.inboxItem ? { inboxItem: options.inboxItem } : {}), ...(options.githubActivity ? { githubActivity: options.githubActivity } : {}), ...(options.replyTo ? { replyTo: options.replyTo } : {}),
      ...(options.visualDslLease ? { visualDslLeaseId: options.visualDslLease.id } : {}), ...(options.resend ? { resend: options.resend } : {}),
    };
    list.push(entry);
    if (options.visualDslLease) this.pendingPickleVisualDslLeases.set(options.visualDslLease.id, options.visualDslLease);
    this.pendingQueueDeliveries.set(sessionId, list);
    return entry;
  }

  private async drainDeliveredQueueItems(sessionId: string, removedItems: readonly PickyQueueItem[]): Promise<void> {
    const pending = this.pendingQueueDeliveries.get(sessionId);
    if (!pending || pending.length === 0) return;
    for (const item of removedItems) {
      const indexById = item.id ? pending.findIndex((entry) => entry.id === item.id) : -1;
      const index = indexById >= 0 ? indexById : pending.findIndex((entry) => queueTextMatchesUserText(item.text, entry.text));
      if (index < 0) continue;
      const [entry] = pending.splice(index, 1);
      if (!entry) continue;
      this.followUpLifecycleDiagnostics.clearFollowUpStall(entry.id);
      this.activatePickleVisualDslDelivery(sessionId, entry);
      this.queueDeliveryEchoes.recordedAsSent(sessionId, entry);
      await this.messageBuilder.recordUserText(sessionId, entry.text, entry.originatedBy, deliveryReferences(entry));
    }
    if (pending.length === 0) this.pendingQueueDeliveries.delete(sessionId);
  }

  async applyQueueUpdate(sessionId: string, steering: readonly string[], followUp: readonly string[]): Promise<void> {
    const handle = this.runtimeHandles.get(sessionId);
    if (!handle || !this.sessions.has(sessionId)) return;
    this.queueReads.set(sessionId, (this.queueReads.get(sessionId) ?? 0) + 1);
    await this.applyQueueUpdateWithModes(sessionId, steering, followUp, handle.steeringMode, handle.followUpMode);
  }

  private async applyQueueUpdateWithModes(sessionId: string, steering: readonly string[], followUp: readonly string[], steeringMode: PickyQueueMode, followUpMode: PickyQueueMode): Promise<void> {
    const previous = this.queueUpdateChains.get(sessionId) ?? Promise.resolve();
    const next = previous.then(() => this.applyQueueUpdateNow(sessionId, steering, followUp, steeringMode, followUpMode));
    this.queueUpdateChains.set(sessionId, next.catch(() => undefined));
    await next;
  }

  private async waitForQueuedStateToSettle(sessionId: string): Promise<void> {
    await (this.queueUpdateChains.get(sessionId) ?? Promise.resolve());
  }

  // eslint-disable-next-line complexity -- Queue reconciliation is atomic so persisted items, delivery drains, modes, and emitted sequence numbers stay consistent.
  private async applyQueueUpdateNow(sessionId: string, steering: readonly string[], followUp: readonly string[], steeringMode: PickyQueueMode, followUpMode: PickyQueueMode): Promise<void> {
    if (!this.sessions.has(sessionId)) return;
    const enqueuedAt = new Date().toISOString();
    const current = this.mustGet(sessionId);
    const pendingDeliveries = this.pendingQueueDeliveries.get(sessionId) ?? [];
    const reconciliation = dropAlreadyMaterializedQueueEntries(
      { steering, followUp },
      pendingDeliveries,
      this.materializedQueueDeliveries.get(sessionId) ?? [],
    );
    const nextRuntimeQueues = reconciliation.queues;
    if (reconciliation.remainingMaterialized.length > 0) {
      this.materializedQueueDeliveries.set(sessionId, reconciliation.remainingMaterialized);
    } else {
      this.materializedQueueDeliveries.delete(sessionId);
    }
    // A per-item edit Picky issued republishes the queue with the same delivery ids under a new
    // text or kind, which by text alone is indistinguishable from the agent consuming a message.
    const selfMutated = selfMutatedQueueItems(this.selfQueueMutations.get(sessionId), { steering: current.queuedSteers, followUp: current.queuedFollowUps }, nextRuntimeQueues);
    if (selfMutated) this.selfQueueMutations.delete(sessionId);
    const queuedSteers = selfMutated?.steering ?? queueItems(nextRuntimeQueues.steering, enqueuedAt, current.queuedSteers, pendingDeliveries.filter((entry) => entry.kind === "steering"), randomUUID);
    const queuedFollowUps = selfMutated?.followUp ?? queueItems(nextRuntimeQueues.followUp, enqueuedAt, current.queuedFollowUps, pendingDeliveries.filter((entry) => entry.kind === "followUp"), randomUUID);
    const previousSteeringMode = this.lastEmittedSteeringMode.get(sessionId) ?? current.steeringMode ?? "one-at-a-time";
    const previousFollowUpMode = this.lastEmittedFollowUpMode.get(sessionId) ?? current.followUpMode ?? "one-at-a-time";
    const queueChanged = !sameQueueItems(current.queuedSteers ?? [], queuedSteers) || !sameQueueItems(current.queuedFollowUps ?? [], queuedFollowUps);
    const modeChanged = steeringMode !== (current.steeringMode ?? "one-at-a-time") || followUpMode !== (current.followUpMode ?? "one-at-a-time");
    const removedItems = selfMutated ? [] : diffQueueRemovedItems(current.queuedSteers ?? [], current.queuedFollowUps ?? [], nextRuntimeQueues.steering, nextRuntimeQueues.followUp);
    // Outside a self-mutation, an entry that left both queues reached the agent; a still-queued id never did.
    const survivingIds = new Set([...queuedSteers, ...queuedFollowUps].map((item) => item.id));
    const deliveredItems = removedItems.filter((item) => !item.id || !survivingIds.has(item.id));
    for (const item of deliveredItems) this.followUpLifecycleDiagnostics.clearFollowUpStallForQueueItem(sessionId, item);
    await this.patch(sessionId, { queuedSteers, queuedFollowUps, steeringMode, followUpMode });
    this.followUpLifecycleDiagnostics.logLifecycle("queueUpdateReconciled", sessionId, this.runtimeHandles.get(sessionId), {
      steeringCount: nextRuntimeQueues.steering.length,
      followUpCount: nextRuntimeQueues.followUp.length,
      removedCount: deliveredItems.length,
    });
    if (deliveredItems.length > 0 && !isTerminalStatus(current.status)) {
      await this.drainDeliveredQueueItems(sessionId, deliveredItems);
    }

    const emittedSteeringMode = steeringMode === previousSteeringMode ? undefined : steeringMode;
    const emittedFollowUpMode = followUpMode === previousFollowUpMode ? undefined : followUpMode;
    this.lastEmittedSteeringMode.set(sessionId, steeringMode);
    this.lastEmittedFollowUpMode.set(sessionId, followUpMode);
    if (!queueChanged && !modeChanged) return;
    const seq = this.nextSeq(sessionId);
    await this.chainEmit(sessionId, async () => { this.emit("queueUpdated", sessionId, queuedSteers, queuedFollowUps, emittedSteeringMode, emittedFollowUpMode, seq); });
  }

  private async handleRuntimeInputDelivery(sessionId: string, event: Extract<RuntimeEvent, { type: "input_delivery" }>): Promise<void> {
    if (!this.sessions.has(sessionId)) return;
    const deliveredText = extractPickyPromptUserInstruction(event.text) ?? event.text;
    this.followUpLifecycleDiagnostics.logLifecycle("runtimeInputDelivery", sessionId, this.runtimeHandles.get(sessionId), {
      queueKind: event.queueKind ?? "none",
      originatedBy: event.originatedBy,
      textChars: deliveredText.length,
    });
    if (this.queueDeliveryEchoes.consume(sessionId, event.queueKind, [deliveredText, event.text])) return;
    const exactMatch = await this.drainPendingQueueDeliveryOnce(sessionId, (entry) => (!event.queueKind || entry.kind === event.queueKind) && [deliveredText, event.text].includes(entry.text), { activateVisualDsl: true });
    if (exactMatch || !event.queueKind) return;

    // Some Pi SDK paths can surface the built prompt as the message_start text while Picky tracks
    // the raw user instruction in pendingQueueDeliveries. If there is exactly one pending item of
    // the delivered queue kind, the message_start is still authoritative evidence that Pi consumed
    // that pending input even when no trailing queue_update [] is emitted.
    const sameKindPending = (this.pendingQueueDeliveries.get(sessionId) ?? []).filter((entry) => entry.kind === event.queueKind);
    if (sameKindPending.length === 1) {
      await this.drainPendingQueueDeliveryOnce(sessionId, (entry) => entry.id === sameKindPending[0]!.id, { activateVisualDsl: true });
    }
  }

  private async handleRuntimeInputMessage(sessionId: string, event: Extract<RuntimeEvent, { type: "input_message" }>): Promise<void> {
    if (event.originatedBy !== "pi_extension") return;
    // Idle custom messages are journaled without unpinning or clearing completion tracking.
    if (event.role === "custom" && event.turnActive !== true) return;
    await this.preparePickleSessionForUserInput(sessionId);
  }

  private async incrementActivity(sessionId: string, category: ToolCategory): Promise<void> {
    await this.activityUpdates.run(sessionId, () => this.incrementActivityNow(sessionId, category));
  }

  private async incrementActivityNow(sessionId: string, category: ToolCategory): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    // activitySummary mirrors the in-progress turn so the HUD live strip resets on each
    // turn boundary. Per-turn snapshots are committed as agent_activity messages by
    // commitTurnActivityNow when the turn ends.
    const currentTurn = this.turnActivity.get(sessionId) ?? zeroActivitySummary();
    const nextTurn = { ...currentTurn, [category]: (currentTurn[category] ?? 0) + 1 };
    this.turnActivity.set(sessionId, nextTurn);
    // activitySummary is broadcast via the dedicated `sessionActivityUpdated` event; suppress the
    // accompanying full `sessionUpdated` so streaming tool/thinking turns do not flood the HUD
    // with redundant whole-session snapshots. Disk persistence still happens inside patch().
    await this.patch(sessionId, { activitySummary: nextTurn }, { emitSession: false });
    const seq = this.nextSeq(sessionId);
    await this.chainEmit(sessionId, async () => { this.emit("activityUpdated", sessionId, nextTurn, seq); });
  }

  private async commitTurnActivity(sessionId: string): Promise<void> {
    await this.activityUpdates.run(sessionId, () => this.commitTurnActivityNow(sessionId));
  }

  private async commitTurnActivityNow(sessionId: string): Promise<void> {
    const snapshot = this.turnActivity.get(sessionId);
    if (!snapshot || !hasActivity(snapshot)) return;
    await this.messageBuilder.recordActivitySnapshot(sessionId, snapshot);
    this.turnActivity.delete(sessionId);
    const reset = zeroActivitySummary();
    // Same rationale as incrementActivityNow: the live update is carried by `sessionActivityUpdated`,
    // so we suppress the accompanying full `sessionUpdated` here too.
    await this.patch(sessionId, { activitySummary: reset }, { emitSession: false });
    const seq = this.nextSeq(sessionId);
    await this.chainEmit(sessionId, async () => { this.emit("activityUpdated", sessionId, reset, seq); });
  }

  private async interruptedRuntimeLiveStatePatch(sessionId: string): Promise<{ patch: Partial<PickyAgentSession>; hadPendingExtensionUiRequest: boolean }> {
    let current = this.mustGet(sessionId);
    const pendingRequestId = current.pendingExtensionUiRequest?.id;
    if (pendingRequestId) {
      await this.messageBuilder.cancelExtensionQuestion(sessionId, pendingRequestId);
      current = this.mustGet(sessionId);
    }
    return {
      hadPendingExtensionUiRequest: Boolean(pendingRequestId),
      patch: buildInterruptedRuntimeLiveStatePatch(current),
    };
  }

  /**
   * `afterDaemonRestart` is set only by startup restore, whose sessions a restart really interrupted;
   * the teardown restart and on-demand resumes must not claim that Picky restarted.
   */
  private async tryResumeRuntimeHandle(session: PickyAgentSession, options: { afterDaemonRestart?: boolean } = {}): Promise<RuntimeSessionHandle | undefined> {
    this.refuseChildRuntime(session.id, "resume the runtime");
    const attached = this.runtimeHandles.get(session.id);
    if (attached) return attached;
    // Checking for an in-flight resume and registering this one must stay one synchronous step.
    // An await in between let same-tick app requests each start a resume, and the extra Pi runtime
    // kept running its extensions (a restored delayed-action timer) against the session.
    if (this.pendingRuntimeHandles.has(session.id)) {
      const pending = await this.pendingRuntimeHandle(session.id, "resume runtime");
      if (pending) return pending;
      // That resume failed. Another caller may have attached or started one while this one waited.
      const attachedMeanwhile = this.runtimeHandles.get(session.id);
      if (attachedMeanwhile) return attachedMeanwhile;
      if (this.pendingRuntimeHandles.has(session.id)) return this.pendingRuntimeHandle(session.id, "resume runtime");
    }
    if (!this.runtime.resume) return undefined;
    const sessionFilePath = piSessionFilePathForSession(session);
    if (!sessionFilePath) return undefined;
    if (this.workingDirectoryRecovery.missingFolder(this.mustGet(session.id))) return undefined; // Refused already; the user recovers it.

    const pendingHandle = this.beginPendingRuntimeHandle(session.id);

    try {
      await this.runtimeDisposalGate.wait(session.id);
      logAgentd("runtime resume requested", { sessionId: session.id, sessionFilePath });
      const handle = await this.runtime.resume(sessionFilePath, { cwd: session.cwd, sessionId: session.id, ...this.asyncRuntimeOptions(session.id) });
      const currentBeforeAttach = this.mustGet(session.id);
      if (["failed", "cancelled"].includes(currentBeforeAttach.status) && currentBeforeAttach.status !== session.status) {
        await disposeRuntimeHandle(handle, "discarded-terminal-runtime-resume");
        pendingHandle.reject(new Error(`Runtime resume discarded because session is ${currentBeforeAttach.status}`));
        return undefined;
      }
      const owner = await this.attachRuntimeHandle(session.id, handle);
      pendingHandle.resolve(owner);
      // Another path attached first; this resume was discarded and must not patch its state.
      if (owner !== handle) return owner;
      await this.appendLog(session.id, `runtime reattached from pi session: ${sessionFilePath}`);
      const interrupted = await this.interruptedRuntimeLiveStatePatch(session.id);
      const current = this.mustGet(session.id);
      const reattachPatch = buildRuntimeReattachPatch(
        current,
        interrupted.patch,
        interrupted.hadPendingExtensionUiRequest,
      );
      await this.patch(session.id, reattachPatch);
      // Only a restart that stopped live work blocks the session here; say so in the conversation,
      // with the input that was queued when Picky stopped. Attaching the fresh runtime already
      // mirrored its empty queues, so that input is read from the restored `session`.
      if (options.afterDaemonRestart === true && reattachPatch.status === "blocked") {
        const notice = buildRestartInterruptionNotice(session);
        await this.messageBuilder.recordSystemMessage(session.id, notice.text, { presentation: notice.presentation });
      }
      return handle;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      pendingHandle.reject(error);
      this.workingDirectoryRecovery.noteResumeFailure(session.id, error);
      logAgentd("runtime resume failed", { sessionId: session.id, sessionFilePath, error: message });
      await this.appendLog(session.id, `runtime reattach failed: ${message}`);
      return undefined;
    } finally {
      pendingHandle.release();
    }
  }

  async steer(sessionId: string, text: string, context?: PickyContextPacket, visualDslEnabled = false): Promise<PickyAgentSession> {
    this.refuseChildRuntime(sessionId, "steer");
    const renamed = await this.sessionRename.interceptNameSlashCommand(sessionId, text); if (renamed) return renamed;
    await this.runtimeTeardownRecovery.admitInput(sessionId);
    await this.runtimeHandles.get(sessionId)?.settleResourceReload?.();
    // Pi runs a steered slash command inline, so the whole steer call covers the command's lifetime.
    return this.asyncControls.input(sessionId, () => this.userOperations.track(sessionId, isNonSkillSlashCommand(text), () => this.performSteer(sessionId, text, context, visualDslEnabled)));
  }
  // eslint-disable-next-line complexity -- Steer owns one transactional flow across runtime attachment, rollback, queue journaling, and synchronous slash handling.
  private async performSteer(sessionId: string, text: string, context?: PickyContextPacket, visualDslEnabled = false): Promise<PickyAgentSession> {
    if (/^\/(?:new|reload)(?:\s|$)/.test(text.trim())) await this.asyncControls.prepareReplacement(sessionId, true);
    const pendingAbort = this.pendingAbortOperations.get(sessionId);
    if (pendingAbort) {
      logAgentd("steer waiting for abort", { sessionId, textChars: text.length });
      await pendingAbort;
    }
    const session = this.mustGet(sessionId);
    if (session.archived === true) throw new Error("Cannot steer an archived session");

    const userBash = parseUserBashInput(text);
    if (userBash) return this.executeUserBash(sessionId, userBash, context);
    await this.preparePickleSessionForUserInput(sessionId);
    const awaitedPendingHandle = this.pendingRuntimeHandles.has(sessionId);
    const handle = await this.runtimeHandleForUserInput(session, "steer");
    const terminalAfterHandle = awaitedPendingHandle ? await this.assertNotTerminalForUserInput(sessionId, "steer") : undefined;
    if (terminalAfterHandle) return terminalAfterHandle;
    const terminalAfterMissingHandle = !handle ? await this.assertNotTerminalForUserInput(sessionId, "steer") : undefined;
    if (terminalAfterMissingHandle) return terminalAfterMissingHandle;
    if (!handle) await this.workingDirectoryRecovery.rejectInput(sessionId, "steer");
    if (!handle) {
      const reason = "Runtime session is not attached";
      await this.appendLog(sessionId, `steer rejected: ${reason}`);
      throw await this.runtimeTeardownRecovery.unavailable(sessionId, reason);
    }
    if (await this.terminalManualCompactionCoordinator.execute(sessionId, text, handle)) return this.mustGet(sessionId);
    this.runtimeEventHandler.resetAssistantDraft(sessionId);
    const visualDslLease = this.makePickleVisualDslLease(sessionId, text, context, visualDslEnabled);
    const prompt = this.workingDirectoryRecovery.decorate(sessionId, text, "steer", buildSteerPrompt(text, context, { visualDslEnabled: visualDslLease !== undefined }));
    const previousSession = this.mustGet(sessionId);
    if (isNoTurnStateRestoringSlashCommand(text)) this.noTurnRestores.remember(sessionId, previousSession);
    const revivedTerminalSession = isTerminalStatus(previousSession.status);
    if (revivedTerminalSession) {
      await this.patch(sessionId, { status: "running", lastSummary: "Steering message sent", thinkingPreview: undefined });
    }
    logAgentd("steer requested", { sessionId, textChars: text.length, contextId: context?.id, images: prompt.imagePaths.length, isStreaming: handle.isStreaming, visualDsl: visualDslLease ? 1 : 0 });
    const commandReceiptId = await this.recordNonSkillSlashCommandReceipt(sessionId, text);
    const delivery = this.pushPendingQueueDelivery(sessionId, text, "user", {
      kind: "steering",
      queueText: prompt.text,
      attachedImagesCount: prompt.imagePaths.length,
      screenContext: screenContextAttachment(context, prompt.imagePaths),
      inboxItem: inboxItemReference(context), replyTo: replyReference(context),
      visualDslLease, resend: resendInputs(context, visualDslEnabled),
    });
    this.activateImmediatePickleVisualDslDelivery(sessionId, delivery, visualDslLease, handle.isStreaming);
    let outcome: RuntimeSteerResult | undefined;
    try {
      outcome = await deliverClosingPendingQuestion(this.pendingUiDeps, sessionId, handle, { text, context }, () => handle.steer(prompt));
    } catch (error) {
      await this.messageBuilder.markCommandReceiptFailed(sessionId, commandReceiptId, error instanceof Error ? error.message : String(error));
      this.discardPendingTextOnce(sessionId, text);
      if (revivedTerminalSession && this.mustGet(sessionId).status === "running") {
        await this.patch(sessionId, {
          status: previousSession.status,
          lastSummary: previousSession.lastSummary,
          finalAnswer: previousSession.finalAnswer,
          thinkingPreview: previousSession.thinkingPreview,
        });
      }
      throw error;
    }
    await this.appendLog(sessionId, `${STEER_PREFIX}${text}`);
    // Pi accepted the prompt: either it queued the steer (queue_update will eventually drain the
    // pending entry) or it executed inline. For the inline case the prompt is no longer in either
    // Pi queue, so drain immediately so the user_text journal entry surfaces without waiting for a
    // queue_update that will never fire.
    await this.waitForRuntimeEvents(sessionId);
    await this.waitForQueuedStateToSettle(sessionId);
    if (outcome?.handledSynchronously || !this.followUpLifecycleDiagnostics.isPromptInRuntimeQueue(handle, text)) {
      await this.drainPendingTextOnce(sessionId, text);
    }
    // Pi handles `/slash` extension commands and `input` handlers that return `handled` synchronously
    // inside `session.prompt()` without starting an agent turn. PiSdkRuntimeSession synthesizes a
    // `completed` runtime status for those and surfaces `handledSynchronously: true` here. Do not
    // leave the HUD card running if no synthetic status arrived after the pre-prompt revival patch.
    // Normal text steers still flip to `running` immediately so the existing UX contract is preserved.
    if (outcome?.handledSynchronously) {
      const current = this.mustGet(sessionId);
      if (revivedTerminalSession && current.status === "running") {
        await this.patch(sessionId, { status: previousSession.status, lastSummary: previousSession.lastSummary, thinkingPreview: previousSession.thinkingPreview });
      }
    } else {
      await this.patch(sessionId, { status: "running", lastSummary: queueSubmissionSummary(handle.isCompacting, "Steering message sent"), finalAnswer: undefined, thinkingPreview: undefined });
    }
    return this.mustGet(sessionId);
  }

  async abort(sessionId: string): Promise<PickyAgentSession> {
    if (this.childSessionIds.has(sessionId)) return this.mustGet(sessionId); // nothing runs here, so there is nothing to stop
    return this.asyncControls.abort(sessionId, this.pendingAbortOperations, () => this.performAbort(sessionId));
  }

  /** Stops only the model turn. Background async tasks keep running and deliver their results later. `input`: Picky stops it to deliver a message (auto delivery), with the queue already dealt with. */
  async abortResponse(sessionId: string, reason?: TurnStopReason): Promise<PickyAgentSession> {
    if (this.childSessionIds.has(sessionId)) return this.mustGet(sessionId);
    const existing = this.pendingAbortOperations.get(sessionId);
    if (existing) return existing;
    const operation = this.performAbort(sessionId, reason);
    if (reason === "input") this.inputAbortOperations.add(operation);
    this.pendingAbortOperations.set(sessionId, operation);
    try { return await operation; }
    finally { if (this.pendingAbortOperations.get(sessionId) === operation) this.pendingAbortOperations.delete(sessionId); }
  }

  private async performAbort(sessionId: string, reason?: TurnStopReason): Promise<PickyAgentSession> {
    const beforeAbort = this.mustGet(sessionId);
    if (beforeAbort.archived === true) throw new Error("Cannot abort an archived session");
    this.emit("sessionTurnInterrupted", sessionId);
    if (this.terminalManualCompactionCoordinator.hasPending(sessionId)) this.runtimeEventHandler.suppressManualTerminalCompaction(sessionId);
    else this.runtimeEventHandler.clearManualTerminalCompaction(sessionId);
    const handle = this.runtimeHandles.get(sessionId);
    const marker = stoppedTurnMarker(reason);
    const markersBefore = marker ? countSystemMessages(beforeAbort, marker.text) : 0;
    logAgentd("abort requested", { sessionId, hasHandle: Boolean(handle) });
    if (handle) {
      // Match Pi TUI full-abort semantics by clearing queued input before terminal events; it is held for the user first (`HeldInputCoordinator`).
      if (reason !== "input") await this.queueCommands.discardQueueForStop(sessionId); // For a message: its steers were taken out already, and the follow-ups wait for the turn it starts.
      await handle.abort(reason);
      await this.waitForRuntimeEvents(sessionId);
    }
    if (marker && beforeAbort.status !== "cancelled" && countSystemMessages(this.mustGet(sessionId), marker.text) === markersBefore)
      await this.messageBuilder.recordSystemMessage(sessionId, marker.text, { presentation: marker.presentation });
    // Pending follow-up/steer prompts that were waiting for Pi to dequeue them will never be
    // processed after an abort, so drop their journal placeholders too.
    if (reason !== "input") this.clearPendingQueueDeliveries(sessionId);
    this.pickleVisualDslCoordinator.deactivate(sessionId, "session aborted");
    if (reason !== "input") this.materializedQueueDeliveries.delete(sessionId);
    const current = this.mustGet(sessionId);
    if (current.pendingExtensionUiRequest) await this.messageBuilder.cancelExtensionQuestion(sessionId, current.pendingExtensionUiRequest.id);
    await this.patch(sessionId, { status: "cancelled", lastSummary: "Cancelled", tools: settleActiveTools(current.tools, "Tool stopped because the session was cancelled."), pendingExtensionUiRequest: undefined, thinkingPreview: undefined });
    this.pendingRuntimeAbortControllers.get(sessionId)?.abort(new Error("Session cancelled while runtime was starting"));
    await this.materializeTerminalArtifacts(sessionId);
    return this.mustGet(sessionId);
  }

  async answerExtensionUi(sessionId: string, requestId: string, value: unknown): Promise<PickyAgentSession> { if (this.childSessionIds.has(sessionId)) throw new ExtensionUiQuestionExpired(); /* the question died with its child */ return this.asyncControls.input(sessionId, () => this.performAnswerExtensionUi(sessionId, requestId, value)); }
  private async performAnswerExtensionUi(sessionId: string, requestId: string, value: unknown): Promise<PickyAgentSession> {
    const handle = this.runtimeHandles.get(sessionId);
    if (!handle?.answerExtensionUi) throw new Error("Runtime session cannot answer extension UI requests");
    const pendingBeforeAnswer = this.mustGet(sessionId).pendingExtensionUiRequest;
    await handle.answerExtensionUi(requestId, value);
    const pendingAfterAnswer = this.mustGet(sessionId).pendingExtensionUiRequest;
    const answered = pendingBeforeAnswer?.id === requestId
      ? pendingBeforeAnswer
      : pendingAfterAnswer?.id === requestId ? pendingAfterAnswer : undefined;
    const answerRows = answered ? extensionUiAnswerRows(answered, value) : undefined;
    const answerValues = answered ? extensionUiAnswerValues(answered, value) : undefined;
    const recorded = answerRows ? await this.messageBuilder.recordExtensionAnswer(sessionId, requestId, answerRows, answerValues) : false;
    const summary = answered ? summarizeExtensionUiAnswer(answered, value) : undefined;
    // An answered askUserQuestion stays on screen as its locked form, so a user bubble
    // would repeat it. Other methods collapse to one line and keep the user bubble.
    const shownAsLockedForm = recorded && answerValues !== undefined;
    if (summary) await this.appendLog(sessionId, `${EXTENSION_ANSWER_PREFIX}${summary}`, { recordAnswerBubble: !shownAsLockedForm });
    // The extension may open a follow-up dialog immediately after receiving this
    // answer (e.g. /delay-list picks an entry, then asks what to do with it). That
    // dialog patches pendingExtensionUiRequest concurrently, so the clear below
    // must re-check inside the serialized session write or it would clobber the
    // new dialog and leave its question card permanently unanswerable.
    const commit = await this.commitSession(sessionId, (current) => {
      if (current.pendingExtensionUiRequest?.id !== requestId) return current;
      return {
        ...current,
        pendingExtensionUiRequest: undefined,
        status: "running",
        lastSummary: "Extension UI answered",
        thinkingPreview: undefined,
        updatedAt: new Date().toISOString(),
      };
    });
    if (commit.changed) this.emit("session", commit.after);
    return this.mustGet(sessionId);
  }

  private async detachRuntimeHandle(sessionId: string, abort = false, explicitDeletion = false): Promise<void> {
    if (!explicitDeletion) await this.asyncControls.prepareReplacement(sessionId);
    const handle = this.runtimeHandles.get(sessionId);
    this.followUpLifecycleDiagnostics.clearFollowUpStalls(sessionId);
    // Tracked observers remain attached until the fenced runtime actually disposes.
    const tracked = isAsyncTracked(this.mustGet(sessionId));
    if (tracked && !explicitDeletion) await this.runtimeTeardownRecovery.guardTeardown(sessionId, () => this.asyncControls.dispose(sessionId, () => this.runtimeDisposalGate.dispose(sessionId, handle, "tracked-runtime")));
    if (explicitDeletion) await this.runtimeDisposalGate.dispose(sessionId, handle, "explicit-archived-delete");
    await this.releaseHandleBindings(sessionId);
    if (!tracked && !explicitDeletion) await this.runtimeTeardownRecovery.guardTeardown(sessionId, () => this.runtimeDisposalGate.dispose(sessionId, handle, abort ? "detached-terminal-runtime" : "detached-runtime"));
  }
  private async releaseHandleBindings(sessionId: string): Promise<void> {
    this.runtimeHandleUnsubscribes.get(sessionId)?.(); this.runtimeHandleUnsubscribes.delete(sessionId); this.runtimeHandles.delete(sessionId); await this.scheduledMessages.untrack(sessionId);
  }
  /**
   * Returns the runtime that owns the session afterwards. A session has at most one live runtime:
   * replacing the map entry used to leave the previous runtime running and subscribed, so its
   * events kept reaching the session. A late second runtime is disposed instead.
   */
  private async attachRuntimeHandle(sessionId: string, handle: RuntimeSessionHandle): Promise<RuntimeSessionHandle> {
    await this.runtimeDisposalGate.waitOrDispose(sessionId, handle);
    const existing = this.runtimeHandles.get(sessionId);
    if (existing && existing !== handle) {
      logAgentd("duplicate runtime discarded", { sessionId });
      await disposeRuntimeHandle(handle, "duplicate-runtime-attach");
      return existing;
    }
    this.runtimeHandles.set(sessionId, handle);
    this.runtimeHandleUnsubscribes.set(sessionId, subscribeThinningToolProgress(handle, (event) => this.options.onRuntimeEvent?.(sessionId, event), (event) => {
      // Same guard as the main agent: a failed save here must not become a daemon-killing unhandled rejection.
      this.applyRuntimeEvent(sessionId, event).catch((error) => logAgentd("runtime event failed", { sessionId, eventType: event.type, error: error instanceof Error ? error.message : String(error) }));
    }));
    // Teach the runtime adapter what the host currently surfaces, so it can
    // skip a runtime-only "pending extension UI" signal that the supervisor
    // never accepted (e.g. Pi resume revived a stale request before the
    // supervisor subscribed). Without this, an unanswered askUserQuestion that
    // survives an agentd restart parks the next turn on waiting_for_input with
    // no question bubble for the user to answer.
    handle.setHostPendingExtensionUiPresent?.(() => Boolean(this.sessions.get(sessionId)?.pendingExtensionUiRequest));
    handle.setResourceReloadHost?.({ runInput: (effect) => this.asyncControls.input(sessionId, effect) });
    // The session field owns the fast mode choice; a fresh handle starts off.
    handle.setFastMode?.(this.sessions.get(sessionId)?.fastMode === true);
    await this.scheduledMessages.track(sessionId, handle.getPiSessionId?.());
    const todoResolution = handle.getTodoStateResolution?.();
    if (todoResolution?.resolved) await this.updateTodoState(sessionId, todoResolution.todoState);
    const currentAssistantRun = handle.getAssistantRunMetadata?.();
    if (currentAssistantRun) await this.patch(sessionId, { currentAssistantRun });
    await this.applyQueueUpdate(sessionId, handle.getSteeringMessages(), handle.getFollowUpMessages());
    return handle;
  }

  private async applyRuntimeEvent(sessionId: string, event: RuntimeEvent): Promise<void> {
    const queueModes = event.type === "queue_update"
      ? { steeringMode: this.runtimeHandles.get(sessionId)?.steeringMode ?? "one-at-a-time", followUpMode: this.runtimeHandles.get(sessionId)?.followUpMode ?? "one-at-a-time" }
      : undefined;
    const queueReadsBefore = this.queueReads.get(sessionId);
    const previous = this.runtimeEventChains.get(sessionId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      if (event.type === "session_replaced") {
        await this.applyRuntimeSessionReplacement(sessionId, event);
        return;
      }
      if (event.type === "queue_update") {
        if (!this.sessions.has(sessionId) || (isTerminalStatus(this.mustGet(sessionId).status) && !this.mustGet(sessionId).asyncWorkSummary)) return;
        // It waited behind other events while an edit applied a newer queue; applied now, it would bring deleted rows back.
        if (this.queueReads.get(sessionId) !== queueReadsBefore) return;
        await this.applyQueueUpdateWithModes(sessionId, event.steering, event.followUp, queueModes!.steeringMode, queueModes!.followUpMode);
        return;
      }
      if (event.type === "input_delivery") {
        await this.handleRuntimeInputDelivery(sessionId, event);
        return;
      }
      if (event.type === "resources_reloaded") { this.emit("resourcesReloaded", sessionId); return; }
      // Plugin reload closed admission; extension-injected prompts never pass through input().
      if (event.type === "resource_reload_fence_released") { void this.asyncControls.reopenIdleAdmission(sessionId, "plugin reload"); return; }
      await this.runtimeEventHandler.handle(sessionId, event);
      if (event.type === "status") await this.applyRuntimeStatusSideEffects(sessionId, event);
    });
    const tracked = next.catch(() => undefined);
    this.runtimeEventChains.set(sessionId, tracked);
    await next;
    if (this.runtimeEventChains.get(sessionId) === tracked) this.runtimeEventChains.delete(sessionId);
  }

  private async applyRuntimeStatusSideEffects(sessionId: string, event: Extract<RuntimeEvent, { type: "status" }>): Promise<void> {
    if (["failed", "cancelled"].includes(event.status)) this.followUpLifecycleDiagnostics.clearFollowUpStalls(sessionId); if (isTerminalStatus(event.status)) this.queueDeliveryEchoes.clear(sessionId);
    // `agent_start` normalizes to this status event; once Pi starts a new agent cycle the
    // queued follow-up is no longer the stalled state this detector tracks.
    if (event.status === "running" && event.summary === "Agent started") this.followUpLifecycleDiagnostics.clearFollowUpStalls(sessionId);
    // The turn ended or stopped to wait for the user: no further device control step is coming for now (design 8.12).
    if (["completed", "failed", "cancelled", "waiting_for_input", "blocked"].includes(event.status)) this.emit("sessionTurnEnded", sessionId);
    if (event.noTurnRan && ["completed", "failed", "cancelled"].includes(event.status)) {
      const wasPendingReload = this.pendingResourceReloadSessionIDs.delete(sessionId);
      if (wasPendingReload && event.status === "completed" && !event.preserveSessionState) this.emit("resourcesReloaded", sessionId);
    }
  }

  private async awaitAsyncResponsePersistence(sessionId: string): Promise<void> { await this.waitForRuntimeEvents(sessionId); this.runtimeEventHandler.assertTerminalPersistenceReady(sessionId); }
  async retryAsyncWorkPersistence(sessionId: string): Promise<void> {
    await retryAsyncWorkPersistence(this.runtimeHandles.get(sessionId), () => this.waitForRuntimeEvents(sessionId), () => this.runtimeEventHandler.retryTerminalPersistence(sessionId, (event) => this.applyRuntimeEvent(sessionId, event)), () => this.commitSession(sessionId, (session) => session));
  }
  private async waitForRuntimeEvents(sessionId: string): Promise<void> {
    await (this.runtimeEventChains.get(sessionId) ?? Promise.resolve());
  }

  private async applyRuntimeSessionReplacement(sessionId: string, event: Extract<RuntimeEvent, { type: "session_replaced" }>): Promise<void> {
    const current = this.mustGet(sessionId);
    const cwd = normalizeOptionalString(event.cwd) ?? current.cwd;
    const context = this.sessionContexts.get(sessionId);
    const nextContext = context ? { ...context, cwd, transcript: undefined, screenshots: [] } : undefined;
    if (nextContext) this.sessionContexts.set(sessionId, nextContext);
    this.clearPendingQueueDeliveries(sessionId);
    this.pickleVisualDslCoordinator.deactivate(sessionId, "runtime session replaced");
    this.materializedQueueDeliveries.delete(sessionId);
    this.queueUpdateChains.delete(sessionId);
    this.turnActivity.delete(sessionId);
    this.noTurnRestores.forget(sessionId);
    this.pendingResourceReloadSessionIDs.delete(sessionId);
    this.runtimeEventHandler.resetAssistantDraft(sessionId);
    this.messageBuilder.onSessionRemoved(sessionId);
    if (this.isPickleSession(sessionId)) this.mainAgent.clearLocalPickleTracking(sessionId);
    // A new conversation drops the custom name with the rest of the old state; a session that keeps its title keeps its origin.
    await this.patch(sessionId, buildRuntimeSessionReplacementPatch({ cwd, title: (this.isPickleSession(sessionId) || current.titleOrigin === "user") ? titleForEmptyPickleSession({ ...(nextContext ?? {}), cwd } as PickyContextPacket) : current.title, titleOrigin: undefined, sessionFilePath: event.sessionFilePath }), { emitFullSession: true, forceCollectionReplacements: true });
    logAgentd("runtime session replaced", { sessionId, reason: event.reason, cwd, sessionFilePath: event.sessionFilePath });
  }

  private async chainEmit(sessionId: string, fn: () => Promise<void>): Promise<void> {
    const previous = this.emitChains.get(sessionId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(fn);
    this.emitChains.set(sessionId, next);
    await next;
    if (this.emitChains.get(sessionId) === next) this.emitChains.delete(sessionId);
  }

  private async appendLog(sessionId: string, line: string, options: { recordAnswerBubble?: boolean } = {}): Promise<void> {
    const piSessionFilePath = piSessionFilePathFromLogLine(line);
    await this.commitSession(sessionId, (current) => sessionWithAppendedLog(current, line));
    this.emit("log", sessionId, line);
    // STEER_PREFIX and FOLLOWUP_PREFIX user_text writes are intentionally NOT recorded here. The
    // supervisor decides per-call whether to recordUserText immediately (Pi will execute inline)
    // or defer until the prompt is actually dequeued by Pi (so queued items render as pending
    // bubbles in the HUD instead of being hidden behind a duplicate user bubble).
    if (line.startsWith(EXTENSION_ANSWER_PREFIX)) {
      if (options.recordAnswerBubble !== false) await this.messageBuilder.recordUserText(sessionId, line.slice(EXTENSION_ANSWER_PREFIX.length), "user");
    } else if (line.startsWith(HANDOFF_PREFIX)) {
      await this.messageBuilder.recordUserText(sessionId, line.slice(HANDOFF_PREFIX.length), "main_agent");
    }
    if (piSessionFilePath) {
      void this.pickleSessionTitleRefresher.refresh(sessionId);
    }
  }

  private async materializeTerminalArtifacts(sessionId: string): Promise<void> { const materialized = await this.artifactMaterializer.materializeTerminalArtifacts(this.mustGet(sessionId)); if (!materialized) return; await this.patch(sessionId, { artifacts: materialized.artifacts }, { emitSession: false }); for (const artifact of materialized.emittedArtifacts) this.emit("artifact", sessionId, artifact); }
  private terminalDurableCommitDependencies(): TerminalDurableCommitDependencies {
    return {
      runExclusiveMessageOperation: this.messageBuilder.runExclusiveTerminalOperation.bind(this.messageBuilder), runSessionWrite: this.runSessionWrite.bind(this), getSession: this.mustGet.bind(this),
      messageSnapshot: this.messageBuilder.terminalSnapshot.bind(this.messageBuilder), runtimeSnapshot: this.runtimeEventHandler.terminalSnapshot.bind(this.runtimeEventHandler), turnActivity: this.turnActivity.get.bind(this.turnActivity),
      materialize: this.artifactMaterializer.materializeTerminalArtifacts.bind(this.artifactMaterializer), save: this.store.save.bind(this.store), setSession: this.sessions.set.bind(this.sessions),
      aggregateSession: (before, proposed, event) => this.aggregateSession(before, finalizeAsyncCycle(before, proposed, event)),
      rehydrateMessageSession: this.messageBuilder.commitTerminalSession.bind(this.messageBuilder), resetTerminalAssistantDraft: this.runtimeEventHandler.resetTerminalAssistantDraft.bind(this.runtimeEventHandler), resetTerminalThinkingDraft: this.runtimeEventHandler.resetTerminalThinkingDraft.bind(this.runtimeEventHandler), resetTerminalThinkingActive: this.runtimeEventHandler.resetTerminalThinkingActive.bind(this.runtimeEventHandler), clearTerminalPendingThinkingFlush: this.runtimeEventHandler.clearTerminalPendingThinkingFlush.bind(this.runtimeEventHandler), markTerminalRunProcessed: this.runtimeEventHandler.markTerminalRunProcessed.bind(this.runtimeEventHandler), clearTurnActivity: this.turnActivity.delete.bind(this.turnActivity),
      publish: async (id, publication, activity, artifacts) => { if (publication.mutations.length > 0) this.emit("sessionProjectionTransaction", id, publication.before, publication.after, publication.mutations, this.sessionProjectionEpoch); await emitTerminalV1Compatibility({ nextSeq: this.nextSeq.bind(this), chainEmit: this.chainEmit.bind(this), emitMessageAppended: (session, message, seq) => this.emit("messageAppended", session, message, seq), emitMessageRemoved: (session, messageId, seq) => this.emit("messageRemoved", session, messageId, seq), emitMessageReplaced: (session, messageId, message, seq) => this.emit("messageReplaced", session, messageId, message, seq), emitActivityUpdated: (session, value, seq) => this.emit("activityUpdated", session, value, seq), emitSessionMeta: (value) => this.emit("sessionMeta", value), emitArtifact: (session, artifact) => this.emit("artifact", session, artifact) }, id, publication.before, publication.after, activity, artifacts); },
      isPickleSession: this.isPickleSession.bind(this), notifyPickleCompletion: (sessionId, committedSession) => this.mainAgent.notifyLocalPickleCompletion(sessionId, committedSession),
      logNotificationFailure: (id, error) => { logAgentd("Pickle completion notification failed after terminal commit", { sessionId: id, error: error instanceof Error ? error.message : String(error) }); },
    };
  }
  private async finalizeTerminal(sessionId: string, event: Extract<RuntimeEvent, { type: "status" }>): Promise<void> { await finalizeTerminalOperation(this.terminalDurableCommitDependencies(), sessionId, event); }
  private async patch(sessionId: string, patch: Partial<PickyAgentSession>, options: { emitSession?: boolean; emitFullSession?: boolean; forceCollectionReplacements?: boolean; stampUpdatedAt?: boolean } = {}): Promise<void> {
    const commit = await this.commitSession(sessionId, (current) => isSemanticNoOpPatch(current, patch) ? current : { ...current, ...patch, ...(options.stampUpdatedAt === false ? {} : { updatedAt: new Date().toISOString() }) }, options);
    if (commit.changed && (options.emitSession ?? true)) this.emit(options.emitFullSession ? "session" : "sessionMeta", commit.after);
  }
  private async updateTodoState(sessionId: string, todoState: PickyAgentSession["todoState"]): Promise<void> {
    if (sameTodoState(this.mustGet(sessionId).todoState, todoState)) return;
    await this.patch(sessionId, { todoState }, { emitSession: false });
    const seq = this.nextSeq(sessionId); await this.chainEmit(sessionId, async () => { this.emit("todoStateUpdated", sessionId, todoState, seq); });
  }
  private async syncSessionMessages(sessionId: string, messages: readonly PickySessionMessage[], patch?: SessionMessageSyncPatch): Promise<void> {
    await this.commitSession(sessionId, (current) => ({ ...current, ...patch, messages: [...messages], updatedAt: new Date().toISOString() }));
  }
  private async commitSession(session: PickyAgentSession, build?: undefined, options?: { restored?: boolean }): Promise<SessionCommit>;
  private async commitSession(sessionId: string, build: (current: PickyAgentSession) => PickyAgentSession, options?: { forceCollectionReplacements?: boolean }): Promise<SessionCommit>;
  private async commitSession(sessionOrId: PickyAgentSession | string, build?: (current: PickyAgentSession) => PickyAgentSession, options: { forceCollectionReplacements?: boolean; restored?: boolean } = {}): Promise<SessionCommit> {
    const sessionId = typeof sessionOrId === "string" ? sessionOrId : sessionOrId.id;
    const emitter = this.lease.reloading.has(sessionId) ? SILENT_PROJECTION_EMITTER : this; // a reload for `returnSessionLease` publishes one snapshot at its end
    // `restored`: the first commit of a session loaded from its file settled in an earlier run, which announced its completion.
    return commitSessionProjection({ ...this.sessionCommitDependencies(options.restored), emitter, runWrite: this.runSessionWrite.bind(this) }, sessionOrId, build, options);
  }
  private sessionCommitDependencies(restored = false) {
    return { read: (id: string) => this.sessions.get(id), save: (session: PickyAgentSession) => this.store.save(session), set: (id: string, session: PickyAgentSession) => this.sessions.set(id, session),
      emitter: this, epoch: this.sessionProjectionEpoch, aggregate: this.aggregateSession.bind(this),
      afterCommit: (commit: SessionCommit) => publishAsyncWorkCompletion(commit, { isPickle: this.isPickleSession.bind(this), clear: this.mainAgent.clearLocalPickleTracking.bind(this.mainAgent),
        notify: restored ? async () => {} : this.mainAgent.notifyLocalPickleCompletion.bind(this.mainAgent), emit: (session) => this.emit("sessionMeta", session) }),
    };
  }
  private aggregateSession(before: PickyAgentSession, proposed: PickyAgentSession): PickyAgentSession {
    const pendingInput = (this.pendingQueueDeliveries.get(proposed.id)?.length ?? 0) > 0 || this.userOperations.isActive(proposed.id);
    const handle = this.runtimeHandles.get(proposed.id);
    const aggregated = aggregateAsyncSession(before, proposed, this.options.enableAsyncTasksForSession?.(proposed.id) === true,
      handle, pendingInput);
    // Every commit after a model change (picker, cycle, Pi /model, reattach) or a status change
    // passes here, so fast-mode support and the unread mark follow without per-path hooks.
    // Without a live handle the last known fast-mode support is kept.
    const fastModeSupported = handle?.getFastModeState?.().supported;
    return withUnreadAfterCommit(before, fastModeSupported === undefined || fastModeSupported === aggregated.fastModeSupported
      ? aggregated
      : { ...aggregated, fastModeSupported });
  }

  private async runSessionWrite(sessionId: string, work: () => Promise<void>): Promise<void> {
    await this.patchChains.run(sessionId, work);
  }
  private nextSeq(sessionId: string): number {
    const next = (this.sessionSeq.get(sessionId) ?? 0) + 1;
    this.sessionSeq.set(sessionId, next);
    return next;
  }
  private async upsert(session: PickyAgentSession, options: { emitSession?: boolean } = {}): Promise<void> {
    const commit = await this.commitSession(session);
    if (options.emitSession ?? true) this.emit("session", commit.after);
  }
  private mustGet(sessionId: string): PickyAgentSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown session: ${sessionId}`);
    return session;
  }
}
