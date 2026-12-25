import { InboxRequestHolder } from "./application/inbox-access.js";
import { VaultRequestHolder } from "./application/vault-access.js";
import { GithubRequestHolder } from "./application/github-access.js";
import { ControlFailure, RuntimeReleaseCommitFailure } from "./application/async-control-coordinator.js";
import { SessionQueueCommandError } from "./domain/session-queue-commands.js";
import { PickleNotCreatedError } from "./domain/pickle-creation-outcome.js";
import { ChildSessionRuntimeRefused, ExtensionUiQuestionExpired, NothingToStopError, SessionInputUnavailableError, StaleAutocompleteGenerationError } from "./domain/session-input-errors.js";
import { SessionLeaseLentError } from "./session-store.js";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { isAuthorized } from "./auth.js";
import { pickyCliCallerTurn, validatePickyCliContext } from "./runtime/picky-cli-context.js";
import { isAsyncTracked } from "./domain/async-work-aggregate.js";
import { archivePickleForCli } from "./application/cli-pickle-archive.js";
import { chosenCompletionNotifications, externalEntryContext, externalPickleContent, type ExternalEntryPayload, type ExternalEntryPending } from "./application/external-entry.js";
import { compareByRecentActivity, pickleListSummary, pickleSummaryWithConversation } from "./domain/pickle-list-summary.js";
import { PROTOCOL_VERSION, PickyAgentSessionSchema, parseCommand, type DaemonInstance, type EventEnvelope, type PickyAgentSession, type PickyAgentSessionParsed, type PickyContextPacket } from "./protocol.js";
import { deliverPickleCompletion, type PickleCreationRequest, type PickleCreationResult } from "./application/pickle-completion-bridge.js";
import { HolderRequestBroker } from "./application/holder-request-broker.js";
import type { ChildIdleReleasePort } from "./application/child-idle-release.js";
import type { PickleCompletionForwardRequest } from "./application/pickle-completion-coordinator.js";
export type { PickleCreationRequest, PickleCreationResult } from "./application/pickle-completion-bridge.js";
import { ProjectionRecoveryRequestGate } from "./application/session-projection-recovery.js";
import { isSessionProjectionEventType, SessionProjectionV2Broadcaster } from "./application/session-projection-v2-broadcaster.js";
import { assertProtocolVersion } from "./application/protocol-version-guard.js";
import type { SessionSupervisor } from "./session-supervisor.js";
import { canDeliverEventToProfile, DEFAULT_CLIENT_PROFILE, resolveClientProfile, type PickyClientProfile } from "./domain/client-profile.js";
import { commandLogFields, eventLogFields } from "./server-log-fields.js";
import { sanitizeForJson } from "./domain/sanitize-for-json.js";
import { logAgentd } from "./local-log.js";
import { awaitPickleSessionTerminal } from "./application/pickle-terminal-waiter.js";
import { EdgeTTSServiceError, type EdgeTTSService } from "./edge-tts-service.js";
import { workingDirectoryProblem } from "./application/working-directory.js";
import { McpServerAdmin } from "./runtime/mcp-server-admin.js";
import { PackageOperations, type CronPackageLifecycleLike, type PackageManager, type PackageManagerFactoryOptions } from "./runtime/package-operations.js";
export { createDefaultPackageManager, type DefaultPackageManagerDependencies } from "./runtime/package-operations.js";
import type { PiOAuthHandling } from "./runtime/pi-oauth-service.js";
import type { RuntimeAutoRetry } from "./runtime/types.js";
import { SettingsControlBroker, SettingsControlError } from "./features/settings/settings-control-broker.js";
import { settingsCommandHandlers } from "./features/settings/handlers.js";
import { DeviceControlBroker } from "./features/device-control/device-control-broker.js";
import { FeedbackBroker, FeedbackSubmissionError } from "./features/feedback/feedback-broker.js";
import { feedbackCommandHandlers } from "./features/feedback/handlers.js";
import { AppControlError, createAppControlRequests } from "./features/app-control/app-requests.js";
import { appControlCommandHandlers } from "./features/app-control/handlers.js";
import { mainStatusCommandHandlers } from "./features/main-status/handlers.js";
import { deviceControlCommandHandlers } from "./features/device-control/handlers.js";
import { mainQuestionCommandHandlers } from "./features/device-control/main-question-handlers.js";
import { coreSettingsCommandHandlers } from "./features/core-settings/handlers.js";
import { cronJobsCommandHandlers } from "./features/cron-jobs/handlers.js";
import type { CoreSettingsStore } from "./features/core-settings/core-settings-store.js";
import { CoreSettingsService } from "./features/core-settings/core-settings-service.js";
import { isCliCoreSettingKey } from "./features/core-settings/cli-exposure.js";
import { applyCoreSettings, type CoreSettingsTargets } from "./features/core-settings/apply-core-settings.js";
import { DebugControlBroker, DebugControlError } from "./features/debug/debug-control-broker.js";
import { debugCommandHandlers } from "./features/debug/handlers.js";
import { debugInputModality, recordDaemonTrace, sharedDebugTraceRing } from "./domain/debug-trace-ring.js";
import { packageCommandHandlers } from "./features/package/handlers.js";
import { piOAuthCommandHandlers } from "./features/pi-oauth/handlers.js";
import { hubCommandHandlers } from "./features/hub/handlers.js";
import { McpServerHub, type McpServerHubProposals } from "./features/hub/mcp-server-hub.js";
import { HubStatisticsBroker } from "./features/hub/hub-statistics-broker.js";
import { connectorsCommandHandlers, type ConnectorsPort } from "./features/connectors/handlers.js";
import { taskVaultCommandHandlers, type TaskVaultPort } from "./features/task-vault/handlers.js";
import { taskInboxCommandHandlers, type TaskInboxPort } from "./features/inbox-requests/handlers.js";
import type { ConnectorsHooks } from "./features/connectors/connectors-service.js";
import { usageLimitsCommandHandlers, type UsageLimitsPort } from "./features/usage-limits/handlers.js";
import { memoryCommandHandlers, type MemoryPort } from "./features/memory/handlers.js";
import { MemoryFileStore } from "./features/memory/memory-store.js";
import { memoryDreamingCommandHandlers, type MemoryDreamingPort } from "./features/memory-dreaming/handlers.js";
import { meetingNotesCommandHandlers, type MeetingNotesPort } from "./features/meeting-notes/handlers.js";
import { virtualMeetingCommandHandlers, type VirtualMeetingPort } from "./features/virtual-meeting/handlers.js";
import { pickleTitlesCommandHandlers } from "./features/pickle-titles/handlers.js";
import { pickleInputRoutesCommandHandlers } from "./features/pickle-input-routes/handlers.js";
import type { PickleInputRouteSource } from "./domain/pickle-input-route.js";
import { PickleInputStoppedError, type PickleInputRouter } from "./application/pickle-input-router.js";
import { scheduledRunsCommandHandlers, type ScheduledRunsPort } from "./features/scheduled-runs/handlers.js";
import { subagentsCommandHandlers, type SubagentsPort } from "./features/subagents/handlers.js";
import type { PickleTitleSource } from "./domain/pickle-title.js";
import type { MemoryDreamingState } from "./features/memory-dreaming/schema.js";
import { mainTasksCommandHandlers, type MainTaskModelsPort, type MainTasksPort } from "./features/main-tasks/handlers.js";
import { alarmsCommandHandlers, type AlarmsPort } from "./features/alarms/handlers.js";
import type { Alarm } from "./features/alarms/schema.js";
import type { CommandHandlerMap, EventPayload, ParsedCommand } from "./features/slice-contract.js";
import type { HubStatisticsServiceLike } from "./application/hub-statistics-service.js";
import type { PickleClassifier } from "./application/pickle-classifier.js";
import { PiModelScopeConflictError } from "./runtime/model-scope-errors.js";
import { normalizeMainAgentName } from "./domain/main-agent-name.js";
import { firstAccountModelBundle, MODEL_BUNDLES, modelBundleForProvider, modelBundlePatterns } from "./domain/model-bundles.js";
import type { CronSessionDelegateInfo } from "./domain/cron-session-delegate.js";
export { APP_SETTINGS_CONTROL_UNAVAILABLE } from "./features/settings/settings-control-broker.js";
export interface AgentdServerOptions {
  port: number;
  token: string;
  /** Reported in `hello` so a Host can verify this process before adopting it. */
  instance?: DaemonInstance;
  supervisor: SessionSupervisor;
  /**
   * Child daemons: called once the reply to `commitRuntimeRelease` has been written to the socket (`committed`
   * true for the ack, false for the error of a release that failed after its fence). The daemon exits then.
   */
  onRuntimeReleaseReplied?: (committed: boolean) => void;
  /** Creates a fresh user-scope Pi package manager for each package operation. */
  createPackageManager?: (options: PackageManagerFactoryOptions) => PackageManager;
  /** Overrides Pi's agent directory for package-manager isolation in tests. */
  getAgentDir?: () => string;
  mcpServerAdmin?: McpServerAdmin;
  /** Primary-only: MCP server changes the main agent proposed, broadcast as `mcpServerProposalsChanged`. */
  mcpServerProposals?: McpServerHubProposals;
  /**
   * Primary-only: watch Pi's global `mcp.json` and broadcast `mcpServersChanged` when its content
   * changes. Children skip it so one change is announced once.
   */
  watchMcpConfig?: boolean;
  /** Provides a hermetic Cron lifecycle seam for package-operation tests. */
  createCronLifecycle?: (packageManager: PackageManager) => CronPackageLifecycleLike;
  /** Bounds client-visible package operations; the queue remains held until underlying mutation exits. */
  packageOperationTimeoutMs?: number;
  setDefaultCwd?: (cwd: string) => void;
  /** Primary-only. Child daemons intentionally omit the local Edge TTS routes. */
  edgeTTS?: EdgeTTSService;
  /** Primary-only provider authentication coordinator. */
  piOAuth?: PiOAuthHandling;
  /** Primary-only local Pickle history aggregation. */
  hubStatistics?: HubStatisticsServiceLike;
  /** Primary-only classifier lifecycle, stopped with the daemon. */
  pickleClassifier?: PickleClassifier;
  /** Primary-only subscription limit checks; absent with the mock runtime. */
  usageLimits?: UsageLimitsPort;
  /** Primary-only service connections (Notion, Google). */
  connectors?: ConnectorsPort & {
    attach(hooks: ConnectorsHooks): void;
    cancelOwnedBy(owner: object): number;
  };
  /** Primary-only: runs the Vault tools of the main agent's Task workers (docs/vault-implementation.md 15). */
  taskVault?: TaskVaultPort;
  /** Primary-only: runs the inbox tools of scheduled jobs' Task workers (docs/inbox-plan.md 4.5). */
  taskInbox?: TaskInboxPort;
  /** Memory Layer files. Defaults to the store the extension itself reads. */
  memory?: MemoryPort;
  /** Primary daemon only: the settings the daemon owns (docs/multi-platform-plan.md 5.3). */
  coreSettings?: CoreSettingsStore;
  /** What the core settings drive; defaults to the supervisor's main agent alone. */
  coreSettingsTargets?: CoreSettingsTargets;
  /** The folder a Pickle created through the Host starts in when its request names none. */
  defaultCwd?: () => string;
  /** Child daemon only: the completion notification flags a creation command that names none gets (the user's new-Pickle defaults, from the Host). */
  newPickleNotificationDefaults?: { main: boolean; macOS: boolean } | undefined;
  /** Primary-only main-agent Tasks and Pickle delegation decisions; absent with the mock runtime. */
  mainTasks?: MainTasksPort;
  /** Runs of the scheduled-job and meeting Task stores in flight (`getMainAgentStatus`). */
  otherTaskRuns?: () => number;
  /** Primary daemon with Tasks only: the per-tier model settings and what automatic means. */
  mainTaskModels?: MainTaskModelsPort;
  /** Primary daemon only: alarms that ring on the daemon's clock. */
  alarms?: AlarmsPort & { onChange(listener: (alarms: Alarm[]) => void): () => void };
  meetingNotes?: MeetingNotesPort; // Primary daemon only: summarizes a meeting transcript for the Host (meeting mode, unit T3).
  virtualMeetings?: VirtualMeetingPort; // Primary daemon only: writes a virtual meeting's spoken replies for the Host (docs/virtual-meeting-implementation.md, unit T2).
  /** Primary daemon only: names a Pickle from its first message for the Pickle's daemon (`generatePickleTitle`). */
  pickleTitles?: PickleTitleSource; subagents?: SubagentsPort; scheduledTasks?: ScheduledRunsPort;
  /** Primary daemon only: decides how a message sent to a working Pickle is delivered, for the Pickle's daemon (`classifyPickleInput`). */
  pickleInputRoutes?: PickleInputRouteSource;
  /** Auto delivery of plain sends to this daemon's Pickles (Hub > Plugins). Absent: every plain send is a steer. */
  inputRouter?: PickleInputRouter;
  /** Primary daemon only: memory cleanup (docs/memory-dreaming.md). */
  memoryDreaming?: MemoryDreamingPort & { onChange(listener: (state: MemoryDreamingState) => void): () => void };
  /** Child daemon only: the idle clock. It sees every command, and commits a release the Host approved. */
  childIdle?: ChildIdleReleasePort;
}
export const PICKLE_CREATION_UNAVAILABLE = "The Host that creates new Pickles is not connected";
const PICKLE_CREATION_TIMEOUT = "Creating the Pickle timed out";
/**
 * One bound for every creation the primary asks the Host for: the Host's start of the child (30 s, which includes waiting for a
 * primary that is still loading), the child's own creation (20 s), and the wait for clients to see the session (5 s), with margin.
 * The main agent waited 20 s for the app to do the same work; the Pi handoff extension waits this long too.
 */
export const PICKLE_CREATION_TIMEOUT_MS = 60_000;
export const PICKLE_COMPLETION_UNAVAILABLE = "The Host that routes Pickle completions is not connected";
const PICKLE_COMPLETION_TIMEOUT = "Routing the Pickle completion timed out";
export const PICKLE_IDLE_RELEASE_UNAVAILABLE = "The Host that decides idle releases is not connected";
const PICKLE_IDLE_RELEASE_TIMEOUT = "The Host did not answer the idle release request in time";
/** How long a child waits for the Host's decision on an idle release. No answer: it stays up and asks again later. */
export const PICKLE_IDLE_RELEASE_TIMEOUT_MS = 10_000;
/**
 * How long a completion waits for the Host's link (startup, a reconnect, a Host restart around a daemon that stayed up) and for the
 * Host's answer, which includes the primary accepting the completion for the main agent. After it the loss is logged.
 */
export const PICKLE_COMPLETION_TIMEOUT_MS = 60_000;
export const MAIN_CLI_PICKLE_CREATE_REDIRECT = "The Picky main agent creates Pickles with the pickle_delegation tool (action create), not the picky CLI, so the request stays in the conversation.";
export const APP_EXTERNAL_ENTRY_UNAVAILABLE = "Picky app external entry unavailable";
const APP_EXTERNAL_ENTRY_TIMEOUT = "Picky app external entry timed out";
const EXTERNAL_ENTRY_TIMEOUT_MS = 10_000;
/** The error code a failed command reaches the client with: the error's own for the typed failures, `bad_message` for anything else. */
function protocolErrorCode(error: unknown): string {
  const coded = error instanceof RuntimeReleaseCommitFailure || error instanceof SettingsControlError || error instanceof DebugControlError || error instanceof FeedbackSubmissionError || error instanceof AppControlError || error instanceof PiModelScopeConflictError
    || error instanceof ControlFailure || error instanceof SessionQueueCommandError || error instanceof SessionInputUnavailableError
    || error instanceof PickleInputStoppedError || error instanceof ChildSessionRuntimeRefused || error instanceof ExtensionUiQuestionExpired || error instanceof NothingToStopError || error instanceof SessionLeaseLentError
    || error instanceof StaleAutocompleteGenerationError;
  return coded ? error.code : "bad_message";
}

export class AgentdServer {
  private httpServer?: HttpServer;
  private wsServer?: WebSocketServer;
  private clients = new Set<WebSocket>();
  private appCapabilities = new WeakMap<WebSocket, Set<string>>();
  /** Rendering profile per socket; drives which broadcast events a client is eligible for. */
  private clientProfiles = new WeakMap<WebSocket, PickyClientProfile>();
  /** Sockets that registered `sessionProjectionV2`; only they receive session projection frames. */
  private readonly projectionSubscribers = new Set<WebSocket>();
  private readonly projectionRecoveryRequestGate = new ProjectionRecoveryRequestGate();
  private readonly v2ProjectionBroadcaster = new SessionProjectionV2Broadcaster<WebSocket>({ sockets: () => this.clients, isSubscribed: (socket) => this.projectionSubscribers.has(socket), send: (socket, payload) => { this.send(socket, payload); }, close: (socket) => socket.close(1011, "Session projection bootstrap failed") });
  /** Creations asked of the Host: the socket that holds `pickleCreation` answers them, and a request that arrives before it waits (startup, a reconnect of the Host's link). */
  private readonly pickleCreations = new HolderRequestBroker<WebSocket, PickleCreationResult>({ findHolder: () => this.firstClientWithCapability("pickleCreation"), idPrefix: "creation", label: "Pickle creation", unavailable: PICKLE_CREATION_UNAVAILABLE, timeout: PICKLE_CREATION_TIMEOUT });
  /** Completions the Host routes: the socket that holds `pickleCompletion` answers them. */
  private readonly pickleCompletions = new HolderRequestBroker<WebSocket, void>({ findHolder: () => this.firstClientWithCapability("pickleCompletion"), idPrefix: "completion", label: "Pickle completion", unavailable: PICKLE_COMPLETION_UNAVAILABLE, timeout: PICKLE_COMPLETION_TIMEOUT });
  /** Agents' mailbox tools: the Host's link holds `inboxRequests` and answers with the mailbox's result. */
  readonly inboxRequests = new InboxRequestHolder<WebSocket>(() => this.firstClientWithCapability("inboxRequests"), (holder, event) => this.send(holder, event));
  /** Agents' Vault tools: the Host's link holds `vaultRequests` and answers with the Vault's result. One result carries a credential: a command's token (docs/vault-implementation.md 14), which goes to the tool and into no log. */
  readonly vaultRequests = new VaultRequestHolder<WebSocket>(() => this.firstClientWithCapability("vaultRequests"), (holder, event) => this.send(holder, event));
  readonly githubRequests = new GithubRequestHolder<WebSocket>(() => this.firstClientWithCapability("githubRequests"), (holder, event) => this.send(holder, event));
  /** Idle releases the Host decides: the socket that holds `pickleIdleRelease` answers them. */
  private readonly pickleIdleReleases = new HolderRequestBroker<WebSocket, boolean>({ findHolder: () => this.firstClientWithCapability("pickleIdleRelease"), idPrefix: "idle-release", label: "idle release", unavailable: PICKLE_IDLE_RELEASE_UNAVAILABLE, timeout: PICKLE_IDLE_RELEASE_TIMEOUT });
  /** Plugin and Pi authentication reloads that are running in this daemon: a child does not release itself meanwhile. */
  private reloadsInFlight = 0;
  /** Work to do once the reply to this command id is on the wire, registered by the command's handler. */
  private readonly afterReply = new Map<string, () => void>();
  private pendingExternalEntries = new Map<string, ExternalEntryPending>();
  /** `picky ptt` and `picky open | stop | main-new`: asked of the desktop app that registered the capability (features/app-control). */
  private readonly appRequests = createAppControlRequests((capability) => this.firstClientWithCapability(capability));
  private readonly settingsControl: SettingsControlBroker;
  private readonly coreSettings?: CoreSettingsService;
  private readonly debugControl: DebugControlBroker;
  private readonly deviceControl: DeviceControlBroker;
  private readonly feedback: FeedbackBroker;
  /** Process-wide so instrumentation deep in the main-agent path can record without a socket. */
  private readonly debugTraceRing = sharedDebugTraceRing();
  private readonly hubStatistics: HubStatisticsBroker;
  readonly packageOperations: PackageOperations;
  private readonly mcpHub: McpServerHub;
  private readonly memory: MemoryPort;
  /**
   * FIFO queue of external CLI submissions. Per the agreed Q3 policy, only one
   * `submitMainFromExternal` / `createPickleFromExternal` is processed at a time;
   * the next entry waits until the current one's context capture + supervisor call
   * + ack have all completed. Implemented as a promise chain so each enqueue is a
   * single `then`, and a thrown error in one entry never blocks the next one
   * (the catch handler still tries to send the failing ack so --wait doesn't hang).
   */
  private externalEntryChain: Promise<void> = Promise.resolve();
  /** Diagnostics-only counter for entries that have not yet finished processing. */
  private externalEntryPendingCount = 0;
  /** Set when stop() begins so freshly-dequeued entries can short-circuit. */
  private externalEntryStopping = false;

  constructor(private readonly options: AgentdServerOptions) {
    this.mcpHub = new McpServerHub({
      admin: options.mcpServerAdmin ?? new McpServerAdmin({ getAgentDir: options.getAgentDir }),
      ...(options.mcpServerProposals ? { proposals: options.mcpServerProposals } : {}),
      watchConfig: options.watchMcpConfig === true,
      announceNotion: options.connectors !== undefined,
      broadcast: (event) => { this.broadcast(event); },
    });
    options.connectors?.attach({
      changed: (connectorId) => { this.broadcast({ type: "connectorsChanged", ...(connectorId ? { connectorId } : {}) }); },
      mcpConfigWritten: () => { this.mcpHub.written(); },
    });
    // The extension runs in this process, so it resolves the same directory from the same environment.
    this.memory = options.memory ?? new MemoryFileStore();
    this.packageOperations = new PackageOperations({
      createPackageManager: options.createPackageManager,
      createCronLifecycle: options.createCronLifecycle,
      getAgentDir: options.getAgentDir,
      packageOperationTimeoutMs: options.packageOperationTimeoutMs,
      // Test supervisors may be partial; the installed list then omits live load results.
      describeLoadedResources: () => (typeof options.supervisor.mainLoadedResources === "function"
        ? options.supervisor.mainLoadedResources()
        : undefined),
      send: (ws, event) => { this.send(ws, event); },
    });
    this.hubStatistics = new HubStatisticsBroker({
      statistics: options.hubStatistics,
      classifier: options.pickleClassifier,
      send: (ws, event) => { this.send(ws, event); },
    });
    this.coreSettings = options.coreSettings ? new CoreSettingsService(options.coreSettings, {
      apply: (next, previous) => applyCoreSettings(this.options.coreSettingsTargets ?? { mainAgent: this.options.supervisor }, next, previous),
      broadcast: (event) => { this.broadcast(event); },
    }) : undefined;
    this.settingsControl = new SettingsControlBroker({
      firstSettingsControlApp: () => this.firstClientWithCapability("settingsControl"),
      send: (ws, event) => { this.send(ws, event); },
    });
    this.debugControl = new DebugControlBroker({
      firstDebugControlApp: () => this.firstClientWithCapability("debugControl"),
      send: (ws, event) => { this.send(ws, event); },
    });
    this.deviceControl = new DeviceControlBroker({
      firstDeviceControlApp: () => this.firstClientWithCapability("deviceControl"),
      send: (ws, event) => { this.send(ws, event); },
    });
    this.feedback = new FeedbackBroker({
      firstFeedbackApp: () => this.firstClientWithCapability("feedback"),
      send: (ws, event) => { this.send(ws, event); },
    });
  }

  async start(): Promise<number> {
    this.packageOperations.start();
    this.mcpHub.start();
    this.httpServer = createServer((request, response) => {
      void this.handleHttpRequest(request, response);
    });
    this.wsServer = new WebSocketServer({ noServer: true });

    this.httpServer.on("upgrade", (request, socket, head) => {
      if (!isAuthorized(request, this.options.token)) {
        logAgentd("ws unauthorized", { remoteAddress: request.socket.remoteAddress });
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      this.wsServer?.handleUpgrade(request, socket, head, (ws) => this.accept(ws));
    });

    this.v2ProjectionBroadcaster.bind(this.options.supervisor);
    this.options.supervisor.on("resourcesReloaded", (sessionId) => this.broadcast({ type: "sessionResourcesReloaded", sessionId }));
    // Interactive extension UI reaches the app as projection mutations; the fire-and-forget
    // composer control is the only request that still travels as a standalone event.
    this.options.supervisor.on("extensionUiRequest", (request) => { if (request.method === "set_editor_text") this.broadcast({ type: "extensionUiRequest", request }); });
    this.options.supervisor.on("sessionRewound", (sessionId: string, editorText: string | undefined, removedIds: string[], outcome?: { removedMessageCount: number; undoAvailable: boolean }) => this.broadcast({ type: "sessionRewound", sessionId, ...(editorText !== undefined ? { editorText } : {}), removedIds, ...(outcome ?? {}) }));
    this.options.supervisor.on("sessionRewindUndone", (sessionId: string, restoredIds: string[]) => this.broadcast({ type: "sessionRewindUndone", sessionId, restoredIds }));
    this.options.supervisor.on("quickReply", (contextId, text, metadata = {}) => this.broadcast({ type: "quickReply", contextId, text, ...metadata }));
    this.options.supervisor.on("mainTurnSettled", (contextId, isFinal, remoteChannel) => this.broadcast({ type: "mainTurnSettled", contextId, isFinal, ...(remoteChannel ? { remoteChannel } : {}) }));
    this.options.supervisor.on("mainNarrationChunk", (chunk) => this.broadcast({ type: "mainNarrationChunk", ...chunk }));
    this.options.supervisor.on("mainVisualNarrationSegmentPrepared", (segment) => this.broadcast({ type: "mainVisualNarrationSegmentPrepared", ...segment }));
    this.options.supervisor.on("mainVisualNarrationSegmentSentence", (sentence) => this.broadcast({ type: "mainVisualNarrationSegmentSentence", ...sentence }));
    this.options.supervisor.on("mainVisualNarrationSegmentCommitted", (segment) => this.broadcast({ type: "mainVisualNarrationSegmentCommitted", ...segment }));
    this.options.supervisor.on("mainMessage", (message) => this.broadcast({ type: "mainMessageAppended", message }));
    this.options.supervisor.on("mainActivity", (activity) => this.broadcast({ type: "mainActivityUpdated", ...(activity ? { activity } : {}) }));
    this.options.supervisor.on("mainExtensionUiRequest", (request) => this.broadcast({ type: "mainExtensionUiRequested", request }));
    this.options.supervisor.on("mainExtensionUiCancelled", (requestId) => this.broadcast({ type: "mainExtensionUiCancelled", requestId }));
    // A device run belongs to the turn that started it: when that turn ends early (cancel, interrupt, reset, rewind) the run stops too,
    // including one a killed shell cannot cancel because it runs as a background bash job (`bash_async`, or `bash` moved to the background).
    this.options.supervisor.on("mainTurnInterrupted", () => this.deviceControl.cancelSession("picky"));
    this.options.supervisor.on("sessionTurnInterrupted", (sessionId: string) => this.deviceControl.cancelSession(sessionId));
    // A turn that ends normally sends no further step: the app stops showing the operated window as waiting (design 8.12).
    this.options.supervisor.on("mainTurnEnded", () => this.deviceControl.sessionTurnEnded("picky"));
    this.options.supervisor.on("sessionTurnEnded", (sessionId: string) => this.deviceControl.sessionTurnEnded(sessionId));
    this.options.mainTasks?.onChange((snapshot) => this.broadcast({ type: "mainTasksUpdated", ...snapshot }));
    this.options.alarms?.onChange((alarms) => this.broadcast({ type: "alarmsUpdated", alarms }));
    this.options.memoryDreaming?.onChange((state) => this.broadcast({ type: "memoryDreamingState", commandId: null, ok: true, errorMessage: null, state }));
    this.options.supervisor.on("mainAgentSessionInfo", (info: { sessionFilePath?: string; cwd?: string }) => this.broadcast({
      type: "mainAgentSessionInfoUpdated",
      ...(info.sessionFilePath ? { sessionFilePath: info.sessionFilePath } : {}),
      ...(info.cwd ? { cwd: info.cwd } : {}),
    }));

    this.options.supervisor.on("pointerOverlayRequested", (request, remoteChannel) => this.broadcast({ type: "pointerOverlayRequested", request, ...(remoteChannel ? { remoteChannel } : {}) }));
    this.options.supervisor.on("annotationOverlayRequested", (request, remoteChannel) => this.broadcast({ type: "annotationOverlayRequested", request, ...(remoteChannel ? { remoteChannel } : {}) }));
    this.options.supervisor.on("replyWriting", (sessionId: string, writing: boolean) => this.broadcast({
      type: "sessionReplyWritingUpdated",
      sessionId,
      writing,
    }));
    this.options.supervisor.on("toolCallPreparing", (sessionId: string, preparing: boolean) => this.broadcast({
      type: "sessionToolCallPreparingUpdated",
      sessionId,
      preparing,
    }));
    this.options.supervisor.on("autoRetry", (sessionId: string, retry: RuntimeAutoRetry | null) => this.broadcast({
      type: "sessionAutoRetryUpdated",
      sessionId,
      retry,
    }));
    this.options.supervisor.on("terminalSessionSyncOutcome", (sessionId, outcome) => this.broadcast({
      type: "terminalSessionSyncOutcome",
      sessionId,
      baselineFound: outcome.baselineFound,
      importedMessageCount: outcome.importedMessageCount,
      activeLastMessageId: outcome.activeLastMessageId,
      baselinePiMessageId: outcome.baselinePiMessageId,
    }));

    await new Promise<void>((resolve) => this.httpServer!.listen(this.options.port, "127.0.0.1", resolve));
    const address = this.httpServer.address();
    const boundPort = typeof address === "object" && address ? address.port : this.options.port;
    logAgentd("server listening", { port: boundPort });
    return boundPort;
  }

  /**
   * Asks the Host to create a Pickle in a child daemon of its own and waits for its answer, at most `timeoutMs` in all, also while
   * no Host has connected yet. The primary never creates a Pickle for a client: it resolves the folder and the notification
   * defaults from its own core settings, and the Host makes the session, so every new Pickle lives in a child home.
   */
  async requestPickleCreation(request: PickleCreationRequest, timeoutMs = PICKLE_CREATION_TIMEOUT_MS): Promise<PickleCreationResult> {
    const deadline = Date.now() + timeoutMs;
    const [notifyMainOnCompletion, notifyMacOSOnCompletion] = await Promise.all([
      request.notifyMainOnCompletion ?? this.newPicklesCompletionDefault("notifications.newPicklesNotifyMainOnCompletion", "Main agent"),
      request.notifyMacOSOnCompletion ?? this.newPicklesCompletionDefault("notifications.newPicklesNotifyMacOSOnCompletion", "macOS"),
    ]);
    return await this.pickleCreations.request(deadline, (holder, requestId) => {
      this.send(holder, {
        type: "pickleCreationRequested",
        requestId,
        context: request.context,
        ...(request.title ? { title: request.title } : {}),
        ...(request.instructions ? { instructions: request.instructions } : {}),
        ...(request.empty ? { empty: true } : {}),
        ...(request.cwd ? { cwd: request.cwd } : {}),
        ...(request.group ? { group: request.group } : {}),
        notifyMainOnCompletion,
        notifyMacOSOnCompletion,
      });
    });
  }

  /**
   * Hands a finished Pickle's completion to the Host, which decides where it goes (the main agent, a macOS banner) and answers once it
   * is delivered or refused. It waits for the Host's link, also while none is connected, at most `timeoutMs` in all. The request
   * goes again to the next holder when the Host's link drops with it in flight: the Host and the primary de-duplicate by completion id.
   */
  async requestPickleCompletion(request: PickleCompletionForwardRequest, timeoutMs = PICKLE_COMPLETION_TIMEOUT_MS): Promise<void> {
    await this.pickleCompletions.request(Date.now() + timeoutMs, (holder, requestId) => {
      this.send(holder, { type: "pickleCompletionRequested", requestId, ...request });
    }, { resendWhenHolderLeaves: true });
  }

  /**
   * A child asks the Host whether it may release itself. Resolves with the Host's decision; rejects when the Host's link is not
   * connected or does not answer within `timeoutMs`. Never sent again: the idle clock asks afresh after its next quiet period.
   */
  async requestPickleIdleRelease(request: { sessionId: string; quietMs: number; viewedOnly: boolean; cronSessionDelegate?: CronSessionDelegateInfo }, timeoutMs = PICKLE_IDLE_RELEASE_TIMEOUT_MS): Promise<boolean> {
    return this.pickleIdleReleases.request(Date.now() + timeoutMs, (holder, requestId) => {
      this.send(holder, { type: "pickleIdleReleaseRequested", requestId, ...request });
    });
  }

  /** Whether a plugin or Pi authentication reload is running in this daemon. */
  reloadInFlight(): boolean { return this.reloadsInFlight > 0; }

  /**
   * A new user's first account picks the matching model bundle. The main agent's credentials are
   * reloaded first: it was created before the sign-in and must resolve the bundle's model now. A
   * bundle whose models the account cannot use is not written.
   */
  private async applyFirstAccountModelBundle(providerId: string): Promise<void> {
    const service = this.coreSettings;
    if (!service) return;
    const bundleId = modelBundleForProvider(providerId);
    if (!bundleId) return;
    await this.trackReload(() => this.options.supervisor.reloadPiAuthentication());
    const usable = new Set((await this.options.supervisor.listMainAgentModels()).map((model) => model.pattern));
    const missing = modelBundlePatterns(MODEL_BUNDLES[bundleId]).filter((pattern) => !usable.has(pattern));
    if (missing.length > 0) {
      logAgentd("first account model bundle skipped", { providerId, missing: missing.join(",") });
      return;
    }
    // Read last, right before the write: a model chosen during the waits above is kept.
    const bundle = firstAccountModelBundle({ providerId, hadUsableModels: false, settings: await service.values() });
    if (!bundle) return;
    const result = await service.update(bundle);
    logAgentd("first account model bundle applied", { providerId, changed: result.changed ? 1 : 0, failures: result.failures.length });
  }

  private async trackReload<T>(work: () => Promise<T>): Promise<T> {
    this.reloadsInFlight += 1;
    try { return await work(); } finally { this.reloadsInFlight -= 1; }
  }

  private completePendingPickleCreation(ws: WebSocket, command: Extract<ReturnType<typeof parseCommand>, { type: "completePickleCreation" }>): void {
    if (command.errorMessage) return this.pickleCreations.settle(ws, command.requestId, { error: new PickleNotCreatedError(command.errorMessage) });
    if (!command.createdSessionId) return this.pickleCreations.settle(ws, command.requestId, { error: new Error(`Missing session id for Pickle creation request: ${command.requestId}`) });
    this.pickleCreations.settle(ws, command.requestId, { result: {
      sessionId: command.createdSessionId,
      title: command.title ?? command.session?.title ?? command.createdSessionId,
      ...(command.cwd ? { cwd: command.cwd } : {}),
      ...(command.session ? { session: command.session } : {}),
    } });
  }

  private completePendingPickleCompletion(ws: WebSocket, command: Extract<ReturnType<typeof parseCommand>, { type: "completePickleCompletion" }>): void {
    this.pickleCompletions.settle(ws, command.requestId, command.errorMessage ? { error: new Error(command.errorMessage) } : { result: undefined });
  }

  /**
   * A Pickle a client asked the primary to create (`createPickleFromExternal`, an unnamed `createEmptyPickleSession` or
   * `createPickleFromHandoff`): the Host creates it in a child.
   */
  private async createPickleThroughHost(context: PickyContextPacket, fields: { title?: string; instructions?: string; empty?: true; cwd?: string; group?: string; notifyMainOnCompletion?: boolean; notifyMacOSOnCompletion?: boolean }): Promise<PickleCreationResult> {
    const { cwd: requestedCwd, ...rest } = fields;
    const cwd = requestedCwd ?? context.cwd ?? this.options.defaultCwd?.();
    return this.requestPickleCreation({ context, ...rest, ...(cwd ? { cwd } : {}) });
  }

  async stop(): Promise<void> {
    this.pickleCreations.stop();
    this.pickleCompletions.stop();
    this.inboxRequests.stop(); this.githubRequests.stop(); this.vaultRequests.stop();
    this.pickleIdleReleases.stop();
    this.externalEntryStopping = true;
    for (const pending of this.pendingExternalEntries.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(APP_EXTERNAL_ENTRY_UNAVAILABLE));
    }
    this.pendingExternalEntries.clear();
    this.appRequests.pushToTalk.stop(); this.appRequests.appControl.stop();
    this.settingsControl.rejectAll();
    this.debugControl.rejectAll();
    this.deviceControl.rejectAll();
    this.feedback.rejectAll();
    for (const client of this.clients) client.close();
    this.mcpHub.stop();
    await this.packageOperations.stop();
    this.hubStatistics.abandonPendingConfiguration();
    this.options.pickleClassifier?.stop();
    this.options.edgeTTS?.dispose();
    await new Promise<void>((resolve) => this.wsServer?.close(() => resolve()) ?? resolve());
    await new Promise<void>((resolve) => this.httpServer?.close(() => resolve()) ?? resolve());
  }

  private async handleHttpRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const isEdgeRoute = url.pathname === "/v1/edge-tts/voices"
      || url.pathname === "/v1/edge-tts/speech"
      || url.pathname === "/v1/edge-tts/warm";
    if (!isEdgeRoute || !this.options.edgeTTS) {
      writeJSON(response, 404, { error: { code: "not_found", message: "Not found." } });
      return;
    }
    if (!isAuthorized(request, this.options.token)) {
      writeJSON(response, 401, { error: { code: "unauthorized", message: "Unauthorized." } });
      return;
    }

    try {
      if (request.method === "GET" && url.pathname === "/v1/edge-tts/voices") {
        writeJSON(response, 200, { voices: await this.options.edgeTTS.listVoices() });
        return;
      }
      if (request.method === "POST" && url.pathname === "/v1/edge-tts/speech") {
        const body = await readEdgeTTSRequest(request);
        const controller = new AbortController();
        request.once("aborted", () => controller.abort());
        response.once("close", () => controller.abort());
        const audio = await this.options.edgeTTS.synthesize(body.input, body.voice, controller.signal);
        if (!response.writableEnded) {
          response.writeHead(200, {
            "Content-Type": "audio/mpeg",
            "Content-Length": String(audio.length),
            "Cache-Control": "no-store",
          });
          response.end(audio);
        }
        return;
      }
      if (request.method === "POST" && url.pathname === "/v1/edge-tts/warm") {
        const { voice } = await readEdgeTTSRequest(request, { requiresInput: false });
        await this.options.edgeTTS.warm(voice);
        if (!response.writableEnded) {
          response.writeHead(204, { "Cache-Control": "no-store" });
          response.end();
        }
        return;
      }
      writeJSON(response, 405, { error: { code: "method_not_allowed", message: "Method not allowed." } });
    } catch (error) {
      const serviceError = error instanceof EdgeTTSServiceError
        ? error
        : new EdgeTTSServiceError("Invalid Edge TTS request.", 400);
      if (!response.writableEnded) {
        writeJSON(response, serviceError.statusCode, { error: { code: "edge_tts_error", message: serviceError.message } });
      }
    }
  }

  private accept(ws: WebSocket): void {
    this.clients.add(ws);
    logAgentd("ws connected", { clients: this.clients.size });
    // A protocol violation on one socket (for example a frame above ws's
    // maxPayload) must close only that socket. Without a listener, ws re-emits
    // it as an uncaught error and the whole daemon, including the main agent
    // turn, dies. ws closes the socket itself, so the close handler below
    // still runs the per-client cleanup.
    ws.on("error", (error: Error & { code?: string }) => {
      logAgentd("ws client error", { error: error.message, code: error.code });
    });
    ws.on("close", () => {
      this.v2ProjectionBroadcaster.unregister(ws); this.projectionSubscribers.delete(ws); this.clients.delete(ws);
      const lostCapabilities = this.appCapabilities.get(ws);
      this.appCapabilities.delete(ws);
      this.clientProfiles.delete(ws);
      // A request the lost holder was asked for cannot be answered: the Host's link starts over, and it does not know it.
      this.pickleCreations.holderLeft(ws);
      this.pickleCompletions.holderLeft(ws);
      this.inboxRequests.holderLeft(ws); this.githubRequests.holderLeft(ws); this.vaultRequests.holderLeft(ws);
      if (lostCapabilities?.has("externalEntry")) {
        for (const [requestId, pending] of this.pendingExternalEntries) {
          clearTimeout(pending.timer);
          pending.reject(new Error(APP_EXTERNAL_ENTRY_UNAVAILABLE));
          this.pendingExternalEntries.delete(requestId);
        }
      }
      this.appRequests.pushToTalk.appLeft(ws); this.appRequests.appControl.appLeft(ws);
      this.settingsControl.rejectForApp(ws);
      this.debugControl.rejectForApp(ws);
      this.deviceControl.rejectForApp(ws);
      this.feedback.rejectForApp(ws);
      const cancelledOAuthLogins = this.options.piOAuth?.cancelOwnedBy(ws) ?? 0;
      const cancelledConnectorSignIns = this.options.connectors?.cancelOwnedBy(ws) ?? 0;
      logAgentd("ws disconnected", { clients: this.clients.size, cancelledOAuthLogins, cancelledConnectorSignIns });
    });
    ws.on("message", (data) => void this.handleMessage(ws, data.toString()));
    this.send(ws, { type: "hello", serverName: "picky-agentd", supportedProtocolVersions: [PROTOCOL_VERSION], ...(this.options.instance ? { instance: this.options.instance } : {}) });
    const initialMainInfo = this.options.supervisor.mainAgentSessionInfo();
    if (initialMainInfo.sessionFilePath || initialMainInfo.cwd) {
      this.send(ws, {
        type: "mainAgentSessionInfoUpdated",
        ...(initialMainInfo.sessionFilePath ? { sessionFilePath: initialMainInfo.sessionFilePath } : {}),
        ...(initialMainInfo.cwd ? { cwd: initialMainInfo.cwd } : {}),
      });
    }
    const pendingMainExtensionUi = this.options.supervisor.mainPendingExtensionUi();
    if (pendingMainExtensionUi) {
      this.send(ws, { type: "mainExtensionUiRequested", request: pendingMainExtensionUi });
    }
    const activeMainActivity = this.options.supervisor.mainActiveActivity();
    if (activeMainActivity) {
      this.send(ws, { type: "mainActivityUpdated", activity: activeMainActivity });
    }
    if (this.options.mainTasks) this.send(ws, { type: "mainTasksUpdated", ...this.options.mainTasks.snapshot() });
    if (this.options.alarms) this.send(ws, { type: "alarmsUpdated", alarms: this.options.alarms.snapshot() });
  }

  private async handleMessage(ws: WebSocket, raw: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
      assertProtocolVersion(parsed, PROTOCOL_VERSION);
      const command = parseCommand(parsed);
      logAgentd("command received", commandLogFields(command));
      this.options.childIdle?.noteCommand(command);
      if (command.type === "followUp" || command.type === "steer") {
        recordDaemonTrace("pickle.input.received", {
          commandId: command.id, sessionId: command.sessionId, event: command.type, textLength: command.text.length,
          ...(command.context ? { contextId: command.context.id, modality: debugInputModality(command.context.source) } : {}),
        });
      }
      await this.dispatchCommand(ws, command);
      this.send(ws, { type: "ack", commandId: command.id }, this.takeAfterReply(command.id));
    } catch (error) {
      const commandId = typeof parsed === "object" && parsed && "id" in parsed ? String((parsed as { id: unknown }).id) : undefined;
      logAgentd("command failed", { commandId, error: error instanceof Error ? error.message : String(error) });
      this.send(ws, {
        type: "error",
        code: protocolErrorCode(error),
        message: error instanceof Error ? error.message : String(error),
        commandId,
      }, commandId === undefined ? undefined : this.takeAfterReply(commandId));
    }
  }

  /**
   * Runs a release commit. The process exits once the reply is written, not before: the Host forwards the ack only after the exit.
   * A release that failed after its fence left a half torn-down process, which exits once the error is written; one that was
   * refused before it changed nothing, and the process stays.
   */
  private async exitAfterRelease(commandId: string, commit: () => Promise<void>): Promise<void> {
    try {
      await commit();
    } catch (error) {
      if (error instanceof RuntimeReleaseCommitFailure) this.afterReply.set(commandId, () => this.options.onRuntimeReleaseReplied?.(false));
      throw error;
    }
    this.afterReply.set(commandId, () => this.options.onRuntimeReleaseReplied?.(true));
  }

  private takeAfterReply(commandId: string): (() => void) | undefined {
    const work = this.afterReply.get(commandId);
    this.afterReply.delete(commandId);
    return work;
  }

  // eslint-disable-next-line max-lines-per-function -- The exhaustive typed command registry stays centralized so protocol commands cannot be registered without dispatch behavior.
  private async dispatchCommand(ws: WebSocket, command: ParsedCommand): Promise<void> {
    const handlers: CommandHandlerMap = {
      getAsyncControlContext: async (cmd) => {
        await this.options.supervisor.asyncControls.attachSettledOwner(cmd.sessionId);
        this.send(ws, { type: "asyncControlContext", requestId: cmd.id, releasesRuntime: this.options.supervisor.releasesRuntime(cmd.sessionId), ...this.options.supervisor.asyncControls.context(cmd.sessionId) });
      },
      // Host-only: the Host moves a child session's write lease. Anything but the Host's own connection is rejected by its session endpoint.
      lendSessionLease: (cmd) => this.options.supervisor.lendSessionLease(cmd.sessionId),
      returnSessionLease: (cmd) => this.options.supervisor.returnSessionLease(cmd.sessionId),
      listLentSessionLeases: (cmd) => this.send(ws, { type: "lentSessionLeases", requestId: cmd.id, sessionIds: this.options.supervisor.lentSessionLeases() }),
      commitRuntimeRelease: (cmd) => this.exitAfterRelease(cmd.id, () => this.options.supervisor.commitRuntimeRelease(cmd)),
      completePickleIdleRelease: async (cmd) => {
        // Settles the child's own request; a request id this socket was not asked about (a client's copy) throws.
        this.pickleIdleReleases.settle(ws, cmd.requestId, { result: cmd.approved });
        if (!cmd.approved) return;
        const childIdle = this.options.childIdle;
        if (!childIdle) throw new Error("Only a child daemon releases itself when its Pickle is idle");
        await this.exitAfterRelease(cmd.id, () => childIdle.commit());
      },
      asyncTaskCommand: async (cmd) => this.send(ws, { type: "asyncTaskCommandResult", result: await this.options.supervisor.executeAsyncTaskCommand(cmd.command) }),
      listMainMessages: () => this.send(ws, { type: "mainMessagesSnapshot", messages: this.options.supervisor.listMainMessages() }),
      listMainAgentModels: async () => this.send(ws, { type: "mainAgentModelsSnapshot", models: await this.options.supervisor.listMainAgentModels() }),
      ...piOAuthCommandHandlers({
        socket: ws,
        requirePiOAuth: () => this.requirePiOAuth(),
        reloadAuthentication: () => this.trackReload(() => this.options.supervisor.reloadPiAuthentication()),
        ...(this.coreSettings ? {
          firstAccount: {
            // Someone who signed out of their only account has history; they keep automatic.
            isNewUser: async () => this.options.supervisor.listMainMessages().length === 0
              && this.options.supervisor.listPickleSessions().length === 0
              && (await this.options.supervisor.listMainAgentModels()).length === 0,
            applyModelBundle: (providerId) => this.applyFirstAccountModelBundle(providerId),
          },
        } : {}),
        send: (socket, event) => { this.send(socket, event); },
      }),
      setDefaultCwd: (cmd) => this.options.setDefaultCwd?.(cmd.defaultCwd.trim()),
      setMainAgentModel: (cmd) => this.options.supervisor.setMainAgentModel(cmd.mainAgentModelPattern),
      setDisabledBuiltinTools: (cmd) => this.options.supervisor.setDisabledBuiltinTools(cmd.disabledBuiltinTools),
      setMainAgentTTSEnabled: (cmd) => this.options.supervisor.setTTSEnabled(cmd.enabled),
      resetMainAgent: () => this.resetMainAgent(),
      abortMainAgent: () => this.options.supervisor.abortMainAgent(),
      setMainAgentThinkingLevel: (cmd) => this.options.supervisor.setMainAgentThinkingLevel(cmd.mainAgentThinkingLevel),
      setMainAgentFastMode: (cmd) => this.options.supervisor.setMainAgentFastMode(cmd.enabled),
      setMainAgentDisplayName: (cmd) => this.options.supervisor.setMainAgentDisplayName(normalizeMainAgentName(cmd.mainAgentDisplayName)),
      listSlashCommands: async (cmd) => {
        const commands = await this.options.supervisor.listSlashCommands(cmd.sessionId);
        this.send(ws, { type: "slashCommandsSnapshot", sessionId: cmd.sessionId, requestId: cmd.id, commands });
      },
      getAutocompleteCapabilities: async (cmd) => {
        const capabilities = await this.options.supervisor.getAutocompleteCapabilities(cmd.sessionId);
        this.send(ws, {
          type: "autocompleteCapabilitiesSnapshot",
          sessionId: cmd.sessionId,
          requestId: cmd.id,
          generation: capabilities.generation,
          triggerCharacters: capabilities.triggerCharacters,
        });
      },
      autocompleteQuery: async (cmd) => {
        const suggestions = await this.options.supervisor.queryAutocomplete(cmd.sessionId, {
          generation: cmd.generation,
          lines: cmd.lines,
          cursorLine: cmd.cursorLine,
          cursorCol: cmd.cursorCol,
          force: cmd.force,
        });
        this.send(ws, {
          type: "autocompleteSuggestionsSnapshot",
          sessionId: cmd.sessionId,
          requestId: cmd.id,
          generation: suggestions.generation,
          draftRevision: cmd.draftRevision,
          draftFingerprint: cmd.draftFingerprint,
          cursorLine: cmd.cursorLine,
          cursorCol: cmd.cursorCol,
          prefix: suggestions.prefix,
          items: suggestions.items,
        });
      },
      autocompleteApply: async (cmd) => {
        const completion = await this.options.supervisor.applyAutocomplete(cmd.sessionId, {
          generation: cmd.generation,
          lines: cmd.lines,
          cursorLine: cmd.cursorLine,
          cursorCol: cmd.cursorCol,
          force: cmd.force,
          item: cmd.item,
          prefix: cmd.prefix,
        });
        this.send(ws, {
          type: "autocompleteCompletionApplied",
          sessionId: cmd.sessionId,
          requestId: cmd.id,
          generation: completion.generation,
          draftRevision: cmd.draftRevision,
          draftFingerprint: cmd.draftFingerprint,
          lines: completion.lines,
          cursorLine: completion.cursorLine,
          cursorCol: completion.cursorCol,
        });
      },
      listRewindTargets: async (cmd) => {
        const targets = await this.options.supervisor.rewind.listTargets(cmd.sessionId);
        this.send(ws, { type: "rewindTargetsSnapshot", sessionId: cmd.sessionId, requestId: cmd.id, targets });
      },
      getToolHistoryDetail: async (cmd) => {
        const result = await this.options.supervisor.getToolHistoryDetail(cmd);
        this.send(ws, { type: "toolHistoryDetailResult", sessionId: cmd.sessionId, requestId: cmd.id, toolCallId: cmd.toolCallId, expectedSessionFile: cmd.expectedSessionFile, part: cmd.part, ...result });
      },
      rewindSession: async (cmd) => {
        await this.options.supervisor.rewind.rewindToEntry(cmd.sessionId, cmd.entryId);
      },
      undoRewind: async (cmd) => {
        await this.options.supervisor.rewind.undo(cmd.sessionId);
      },
      getSessionProjectionSnapshot: (cmd) => {
        if (!this.projectionSubscribers.has(ws)) throw new Error("Session projection recovery requires a sessionProjectionV2 subscriber socket");
        return this.projectionRecoveryRequestGate.send(ws, { withSessionProjectionBarrier: (sessionId, work) => this.options.supervisor.withSessionProjectionBarrier(sessionId, work), send: (payload) => { this.send(ws, payload); } }, cmd);
      },
      routeTask: (cmd) => this.options.supervisor.route(cmd.context),
      createTask: (cmd) => this.options.supervisor.create(cmd.context),
      createEmptyPickleSession: async (cmd) => {
        this.requireOwnNamedPickleSessionId(cmd.sessionId);
        if (this.createsThroughHost) {
          await this.createPickleThroughHost(cmd.context, { empty: true, ...(cmd.notifyMainOnCompletion !== undefined ? { notifyMainOnCompletion: cmd.notifyMainOnCompletion } : {}), ...(cmd.notifyMacOSOnCompletion !== undefined ? { notifyMacOSOnCompletion: cmd.notifyMacOSOnCompletion } : {}) });
          return;
        }
        await this.options.supervisor.createEmptyPickleSession(
          cmd.context,
          cmd.notifyMainOnCompletion ?? this.options.newPickleNotificationDefaults?.main ?? false,
          cmd.notifyMacOSOnCompletion ?? this.options.newPickleNotificationDefaults?.macOS ?? false,
        );
      },
      createPickleFromHandoff: async (cmd) => {
        this.requireOwnNamedPickleSessionId(cmd.sessionId);
        if (this.createsThroughHost) {
          const created = await this.createPickleThroughHost(cmd.context, { title: cmd.title, instructions: cmd.instructions, ...(cmd.cwd ? { cwd: cmd.cwd } : {}), ...(cmd.notifyMainOnCompletion !== undefined ? { notifyMainOnCompletion: cmd.notifyMainOnCompletion } : {}), ...(cmd.notifyMacOSOnCompletion !== undefined ? { notifyMacOSOnCompletion: cmd.notifyMacOSOnCompletion } : {}) });
          if (!created.session) throw new Error("The Host did not report the Pickle it created");
          this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(created.session) });
          return;
        }
        const session = await this.options.supervisor.createPickleFromHandoff(cmd.context, {
          title: cmd.title,
          instructions: cmd.instructions,
          cwd: cmd.cwd,
          notifyMainOnCompletion: cmd.notifyMainOnCompletion ?? false,
          notifyMacOSOnCompletion: cmd.notifyMacOSOnCompletion ?? false,
        });
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(session) });
      },
      completePickleCreation: (cmd) => this.completePendingPickleCreation(ws, cmd),
      registerAppCapabilities: (cmd) => this.registerAppCapabilities(ws, cmd.capabilities, cmd.id, cmd.profile),
      ...settingsCommandHandlers({ socket: ws, settingsControl: this.settingsControl, coreSettings: this.coreSettings, send: (socket, event) => { this.send(socket, event); } }),
      ...coreSettingsCommandHandlers({
        socket: ws,
        service: this.coreSettings,
        isAppOwner: () => this.appCapabilities.get(ws)?.has("settingsControl") === true,
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...feedbackCommandHandlers({ socket: ws, feedback: this.feedback, send: (socket, event) => { this.send(socket, event); } }),
      ...deviceControlCommandHandlers({
        socket: ws,
        deviceControl: this.deviceControl,
        validateCallerContext: validatePickyCliContext,
        sessionLabel: (sessionId) => this.deviceControlSessionLabel(sessionId),
        callerTurn: pickyCliCallerTurn,
        // Only the main agent's turns can be told apart as the phone's; a Pickle follow-up from the phone looks like the Mac's.
        isRemoteTurn: (sessionId) => sessionId === "picky" && this.options.supervisor.isMainTurnRemote(),
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...mainQuestionCommandHandlers({
        socket: ws,
        askMainQuestion: (request) => this.options.supervisor.askMainQuestion(request),
        withdrawMainQuestion: (requestId) => this.options.supervisor.withdrawMainQuestion(requestId),
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...debugCommandHandlers({
        socket: ws,
        debugControl: this.debugControl,
        traceRing: this.debugTraceRing,
        hasCapability: (socket, capability) => this.appCapabilities.get(socket)?.has(capability) === true,
        send: (socket, event) => { this.send(socket, event); },
      }),
      completePickleCompletion: (cmd) => this.completePendingPickleCompletion(ws, cmd),
      completeInboxRequest: (cmd) => this.inboxRequests.complete(ws, cmd),
      completeGithubRequest: (cmd) => this.githubRequests.complete(ws, cmd),
      completeVaultRequest: (cmd) => this.vaultRequests.complete(ws, cmd),
      recordSystemNote: (cmd) => this.options.supervisor.get(cmd.sessionId) ? this.options.supervisor.messageBuilder.recordSystemMessage(cmd.sessionId, cmd.text, cmd.presentation ? { presentation: cmd.presentation } : {}) : Promise.reject(new Error(`Session not found: ${cmd.sessionId}`)),
      submitMainFromExternal: (cmd) => this.enqueueExternalEntry(ws, cmd.id, "submitMain", { text: cmd.text, captureContext: cmd.captureContext, cwd: cmd.cwd }),
      createPickleFromExternal: (cmd) => this.enqueueExternalEntry(ws, cmd.id, "createPickle", { title: cmd.title, instructions: cmd.instructions, empty: cmd.empty, captureContext: cmd.captureContext, cwd: cmd.cwd, group: cmd.group, notifyMainOnCompletion: cmd.notifyMainOnCompletion, notifyMacOSOnCompletion: cmd.notifyMacOSOnCompletion }),
      createPickleFromMain: (cmd) => this.createPickleFromMainCli(ws, cmd),
      // The daemon that holds the caller's session answers; the Host adds the dock group from its layout (`group` is null here).
      whoami: (cmd) => {
        const callerId = cmd.callerContext.sessionId;
        validatePickyCliContext(cmd.callerContext);
        const supervisor = this.options.supervisor;
        const isMain = callerId === "picky";
        const session = isMain || !supervisor.isPickleSession(callerId) ? undefined : supervisor.get(callerId);
        if (!isMain && !session) throw new Error("Caller Pickle is no longer available");
        this.send(ws, { type: "cliIdentity", commandId: cmd.id, identity: {
          schemaVersion: 1, kind: isMain ? "picky" : "pickle", id: callerId,
          name: isMain ? supervisor.mainAgentDisplayName() : session!.title,
          status: isMain ? (supervisor.mainActiveActivity() ? "running" : "idle") : session!.status,
          cwd: (isMain ? supervisor.mainAgentSessionInfo().cwd : session!.cwd) ?? null,
          createdAt: isMain ? null : session!.createdAt,
          group: null,
          // The main agent's turn came from a paired phone (the app marked its submit); a Pickle's origin is the Host's to add.
          ...(isMain && supervisor.isMainTurnRemote() ? { remote: true as const } : {}),
        } });
      },
      validateCliCaller: (cmd) => { validatePickyCliContext(cmd.callerContext); },
      // `picky pickle-rename`: the daemon that holds the Pickle writes the name (the same rename the app's title editing sends as `renameSession`).
      renamePickle: async (cmd) => {
        if (cmd.sessionId === "picky") throw new Error("Only Pickle names can be changed");
        const caller = cmd.callerContext;
        if (caller && caller.sessionId !== cmd.sessionId) throw new Error("Caller does not match the target Pickle");
        if (!this.options.supervisor.isPickleSession(cmd.sessionId)) throw new Error(`Picky does not have a Pickle for session ${cmd.sessionId} yet.`);
        const session = await this.options.supervisor.renamePickleSession(cmd.sessionId, cmd.title.trim(), caller ? () => { validatePickyCliContext(caller); } : undefined);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(pickleListSummary(session)) });
      },
      renameSession: async (cmd) => {
        const validateCaller = cmd.callerContext ? () => {
          if (cmd.callerContext!.sessionId !== cmd.sessionId) throw new Error("Caller does not match the target Pickle");
          validatePickyCliContext(cmd.callerContext!);
        } : undefined;
        const session = await this.options.supervisor.renamePickleSession(cmd.sessionId, cmd.title, validateCaller);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(session) });
      },
      // Every Pickle, from every daemon, is the Host's to merge (`session-relay.ts`); a primary the Host started answers only for its own.
      listPickles: (cmd) => {
        if (this.options.supervisor.hostStartedPrimary()) throw new Error("The list of every Pickle is answered by the Host's session endpoint, not by one daemon");
        this.sendOwnedSessions(ws, cmd.id);
      },
      listOwnedSessions: (cmd) => { this.sendOwnedSessions(ws, cmd.id); },
      getPickle: (cmd) => {
        const session = this.options.supervisor.isPickleSession(cmd.sessionId) ? this.options.supervisor.get(cmd.sessionId) : undefined;
        if (!session) throw new Error(`Pickle session not found: ${cmd.sessionId}`);
        const summary = cmd.messages === undefined ? pickleListSummary(session) : pickleSummaryWithConversation(session, cmd.messages);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(summary) });
      },
      controlPickle: async (cmd) => {
        if ((cmd.pickleAction === "steer" || cmd.pickleAction === "followUp") && !cmd.text) {
          throw new Error(`${cmd.pickleAction} requires text`);
        }
        const { supervisor } = this.options;
        const session = cmd.pickleAction === "abort" ? await this.abortPickleForCli(cmd.sessionId)
          : cmd.pickleAction === "steer" ? await supervisor.steer(cmd.sessionId, cmd.text!, undefined, false)
          : await supervisor.followUp(cmd.sessionId, cmd.text!, undefined, false);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(pickleListSummary(session)) });
      },
      setPickleArchived: async (cmd) => {
        const session = await archivePickleForCli(this.options.supervisor, cmd.sessionId, cmd.archived, cmd.archiveMode, cmd.id);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(pickleListSummary(session)) });
      },
      setPickleNotifications: async (cmd) => {
        if (cmd.notifyMainOnCompletion === undefined && cmd.notifyMacOSOnCompletion === undefined) {
          throw new Error("setPickleNotifications requires notifyMainOnCompletion or notifyMacOSOnCompletion");
        }
        const { supervisor } = this.options;
        if (!supervisor.isPickleSession(cmd.sessionId)) throw new Error(`Picky does not have a Pickle for session ${cmd.sessionId} yet.`);
        let session: PickyAgentSession | undefined;
        if (cmd.notifyMainOnCompletion !== undefined) session = await supervisor.setNotifyMainOnCompletion(cmd.sessionId, cmd.notifyMainOnCompletion);
        if (cmd.notifyMacOSOnCompletion !== undefined) session = await supervisor.setNotifyMacOSOnCompletion(cmd.sessionId, cmd.notifyMacOSOnCompletion);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(pickleListSummary(session!)) });
      },
      // Deleting is the owner's, and the Host's deletion path (removal frame, child stopped, layout entry dropped) follows its ack, as for `deleteSession`.
      deletePickle: (cmd) => this.options.supervisor.deleteSession(cmd.sessionId),
      awaitPickleSessionTerminal: (cmd) => awaitPickleSessionTerminal(this.options.supervisor, ws, cmd.sessionId, (session) => { this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(session) }); }, cmd.id),
      // The Host answers both from its dock layout (`host/session-relay.ts`). A daemon keeps no dock: with no Host there are no groups to list
      // and none to change.
      listDockGroups: () => { this.send(ws, { type: "dockGroupsSnapshot", groups: [] }); },
      manageDockGroups: () => { throw new Error("Pickle groups are changed through the Host, which keeps the dock"); },
      ...appControlCommandHandlers({
        socket: ws,
        ...this.appRequests,
        mainAgent: { stop: () => this.options.supervisor.abortMainAgent(), startNewConversation: () => this.resetMainAgent() },
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...mainStatusCommandHandlers({ socket: ws, mainAgent: this.options.supervisor, mainTasks: this.options.mainTasks, ...(this.options.otherTaskRuns ? { otherTaskRuns: this.options.otherTaskRuns } : {}), send: (socket, event) => { this.send(socket, event); } }),
      completeExternalEntryRequest: (cmd) => this.completePendingExternalEntry(cmd),
      duplicatePickleSession: (cmd) => {
        this.requireOwnNamedPickleSessionId(cmd.sessionId);
        return this.options.supervisor.duplicatePickleSession(cmd.sourceSessionId);
      },
      recoverWorkingDirectory: (cmd) => this.options.supervisor.recoverWorkingDirectory(cmd.sessionId, cmd.cwd),
      pinPickleSession: async (cmd) => {
        const session = await this.options.supervisor.pinPickleSession(cmd.context, cmd.title);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(session) });
      },
      setNotifyMainOnCompletion: (cmd) => this.options.supervisor.setNotifyMainOnCompletion(cmd.sessionId, cmd.enabled),
      setNotifyMacOSOnCompletion: (cmd) => this.options.supervisor.setNotifyMacOSOnCompletion(cmd.sessionId, cmd.enabled),
      setMuteCompletionUnread: (cmd) => this.options.supervisor.setMuteCompletionUnread(cmd.sessionId, cmd.enabled),
      markSessionRead: (cmd) => this.options.supervisor.markSessionRead(cmd.sessionId),
      // Reaching this daemon is the whole effect: the Host started the child to deliver it.
      warmSession: () => undefined,
      notifyMainOfPickleCompletion: (cmd) => deliverPickleCompletion(this.options.supervisor, cmd),
      setSessionArchived: (cmd) => this.options.supervisor.setSessionArchived(cmd.sessionId, cmd.archived, cmd.archiveMode, cmd.id),
      deleteSession: (cmd) => this.options.supervisor.deleteSession(cmd.sessionId),
      cycleSessionThinkingLevel: (cmd) => this.options.supervisor.runtimeControls.cycleThinkingLevel(cmd.sessionId),
      listSessionRuntimeOptions: async (cmd) => {
        const options = await this.options.supervisor.runtimeControls.listOptions(cmd.sessionId);
        this.send(ws, { type: "sessionRuntimeOptionsSnapshot", sessionId: cmd.sessionId, requestId: cmd.id, ...options });
      },
      setGlobalModelScope: (cmd) => this.options.supervisor.setGlobalModelScope(cmd.mode, cmd.patterns, cmd.expectedRevision),
      setSessionModel: (cmd) => this.options.supervisor.runtimeControls.setModel(cmd.sessionId, cmd.provider, cmd.modelId),
      setSessionThinkingLevel: (cmd) => this.options.supervisor.runtimeControls.setThinkingLevel(cmd.sessionId, cmd.thinkingLevel),
      setSessionFastMode: (cmd) => this.options.supervisor.runtimeControls.setFastMode(cmd.sessionId, cmd.enabled),
      cycleSessionModel: (cmd) => this.options.supervisor.runtimeControls.cycleModel(cmd.sessionId, cmd.direction),
      clearQueue: (cmd) => this.options.supervisor.clearQueue(cmd.sessionId, cmd.kind),
      removeQueuedInput: (cmd) => this.options.supervisor.removeQueuedInput(cmd.sessionId, cmd.itemId),
      editQueuedFollowUp: (cmd) => this.options.supervisor.editQueuedFollowUp(cmd.sessionId, cmd.itemId, cmd.text),
      sendQueuedFollowUpNow: (cmd) => this.options.supervisor.sendQueuedFollowUpNow(cmd.sessionId, cmd.itemId),
      scheduleMessage: (cmd) => this.options.supervisor.scheduleMessage(cmd.sessionId, cmd.text, cmd.delayMs),
      cancelScheduledMessage: (cmd) => this.options.supervisor.cancelScheduledMessage(cmd.sessionId, cmd.scheduledId),
      editScheduledMessage: (cmd) => this.options.supervisor.editScheduledMessage(cmd.sessionId, cmd.scheduledId, cmd.text),
      sendScheduledMessageNow: (cmd) => this.options.supervisor.sendScheduledMessageNow(cmd.sessionId, cmd.scheduledId),
      syncTerminalSession: (cmd) => this.options.supervisor.syncTerminalSession(cmd.sessionId, cmd.baselinePiMessageId),
      setTerminalSessionTailEnabled: (cmd) => this.options.supervisor.setTerminalSessionTailEnabled(cmd.sessionId, cmd.enabled),
      followUp: (cmd) => {
        // Not weighed, but it waits behind earlier messages auto delivery is still deciding, so it is not read before them.
        const router = this.options.supervisor.runsInChild(cmd.sessionId) ? undefined : this.options.inputRouter;
        return router
          ? router.followUp(cmd.sessionId, cmd.text, cmd.context, cmd.visualDslEnabled === true)
          : this.options.supervisor.followUp(cmd.sessionId, cmd.text, cmd.context, cmd.visualDslEnabled === true);
      },
      steer: (cmd) => {
        // A Pickle that runs in its child has nothing to weigh here; the supervisor refuses it as before.
        const router = this.options.supervisor.runsInChild(cmd.sessionId) ? undefined : this.options.inputRouter;
        return router
          ? router.submit(cmd.sessionId, cmd.text, cmd.context, cmd.visualDslEnabled === true)
          : this.options.supervisor.steer(cmd.sessionId, cmd.text, cmd.context, cmd.visualDslEnabled === true);
      },
      abort: async (cmd) => {
        // A Pickle that runs in its child daemon has nothing running here: with no child, there is nothing to stop. The app
        // stops a tracked Pickle by waiting for an owner result (`PickyAsyncControlTransport`), which this daemon has no owner to
        // give, so that stop is answered with an error at once; a plain abort and a response-only abort are just acknowledged.
        if (this.options.supervisor.runsInChild(cmd.sessionId)) {
          if (cmd.scope !== "response" && this.options.supervisor.get(cmd.sessionId)?.asyncControl) throw new NothingToStopError(cmd.sessionId);
          return;
        }
        // Messages auto delivery still holds are cancelled, and a stop-and-deliver under way finishes, before the stop itself.
        await this.options.inputRouter?.beforeStop(cmd.sessionId);
        // A device run the Pickle started stops with its turn, including one a killed shell cannot cancel.
        this.deviceControl.cancelSession(cmd.sessionId);
        if (cmd.scope === "response") await this.options.supervisor.abortResponse(cmd.sessionId);
        else if (this.options.supervisor.get(cmd.sessionId)?.asyncControl) {
          this.send(ws, { type: "asyncTaskCommandResult", result: await this.options.supervisor.asyncControls.stop(cmd.sessionId, cmd.id) });
        } else await this.options.supervisor.abort(cmd.sessionId);
      },
      answerExtensionUi: (cmd) => this.options.supervisor.answerExtensionUi(cmd.sessionId, cmd.requestId, cmd.value),
      answerMainExtensionUi: (cmd) => this.options.supervisor.answerMainExtensionUi(cmd.requestId, cmd.value),
      ...packageCommandHandlers({ socket: ws, operations: this.packageOperations }),
      reloadPlugins: async (cmd) => {
        const summary = await this.trackReload(() => this.options.supervisor.reloadPlugins());
        this.broadcast({
          type: "pluginsReloaded",
          requestId: cmd.id,
          pickyReloaded: summary.pickyReloaded,
          pickleReloadedCount: summary.pickleReloadedCount,
          pickleAbortedCount: summary.pickleAbortedCount,
          pickleDeferredCount: summary.pickleDeferredCount,
          failedCount: summary.failedCount,
        });
      },
      ...hubCommandHandlers({
        socket: ws,
        ...this.mcpHub.handlerContext(),
        statistics: this.hubStatistics,
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...connectorsCommandHandlers({
        socket: ws,
        connectors: this.options.connectors,
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...taskVaultCommandHandlers({ socket: ws, taskVault: this.options.taskVault, send: (socket, event) => { this.send(socket, event); } }),
      ...taskInboxCommandHandlers({ socket: ws, taskInbox: this.options.taskInbox, send: (socket, event) => { this.send(socket, event); } }),
      ...usageLimitsCommandHandlers({ socket: ws, usageLimits: this.options.usageLimits, send: (socket, event) => { this.send(socket, event); } }),
      ...memoryCommandHandlers({
        socket: ws,
        memory: this.memory,
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...memoryDreamingCommandHandlers({
        socket: ws,
        dreaming: this.options.memoryDreaming,
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...meetingNotesCommandHandlers({ socket: ws, meetingNotes: this.options.meetingNotes, send: (socket, event) => { this.send(socket, event); } }),
      ...virtualMeetingCommandHandlers({ socket: ws, virtualMeetings: this.options.virtualMeetings, send: (socket, event) => { this.send(socket, event); } }), ...scheduledRunsCommandHandlers({ socket: ws, scheduledTasks: this.options.scheduledTasks, send: (socket, event) => { this.send(socket, event); } }),
      ...pickleTitlesCommandHandlers({ socket: ws, pickleTitles: this.options.pickleTitles, send: (socket, event) => { this.send(socket, event); } }),
      ...pickleInputRoutesCommandHandlers({ socket: ws, pickleInputRoutes: this.options.pickleInputRoutes, send: (socket, event) => { this.send(socket, event); } }), ...subagentsCommandHandlers({ socket: ws, subagents: this.options.subagents, send: (socket, event) => { this.send(socket, event); } }),
      ...mainTasksCommandHandlers({
        socket: ws,
        mainTasks: this.options.mainTasks,
        mainTaskModels: this.options.mainTaskModels,
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...alarmsCommandHandlers({
        socket: ws,
        alarms: this.options.alarms,
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...cronJobsCommandHandlers({
        socket: ws,
        cronJobs: { remove: (jobId) => this.packageOperations.removeCronJob(jobId) },
        send: (socket, event) => { this.send(socket, event); },
      }),
    };

    const handler = handlers[command.type] as (command: ParsedCommand) => unknown;
    await handler(command);
  }
  /**
   * A client may name the Pickle it asks a child to create, so a Host can route the command there.
   * The child already has its one session id from its configuration; the name must be that id. The
   * primary generates its own ids and never creates a Pickle under one a client chose.
   */
  /** Only a child daemon creates a Pickle itself, and only its own; the primary asks the Host to create every other. */
  private get createsThroughHost(): boolean {
    return this.options.instance?.mode !== "child";
  }

  private requireOwnNamedPickleSessionId(requested: string | undefined): void {
    if (requested === undefined) return;
    const instance = this.options.instance;
    if (instance?.mode !== "child") throw new Error("The primary daemon does not create a Pickle under a client-chosen session id");
    if (instance.sessionId !== requested) throw new Error(`This daemon hosts session ${instance.sessionId ?? "(none)"}, not ${requested}`);
  }
  /**
   * `picky pickle-abort`: stops the Pickle and answers with it. A tracked Pickle with no runtime anywhere has nothing to stop, which is
   * done, not an error; one with a runtime must settle its stop (`stopAsyncTasks`), or the reason is the error.
   */
  private async abortPickleForCli(sessionId: string): Promise<PickyAgentSession> {
    const { supervisor } = this.options;
    const session = supervisor.get(sessionId);
    if (session && isAsyncTracked(session) && !supervisor.runsInChild(sessionId)) {
      await supervisor.asyncControls.attachDetachedOwner(sessionId);
      if (!supervisor.asyncControls.context(sessionId).runtimeInstanceId) return supervisor.get(sessionId) ?? session;
    }
    this.deviceControl.cancelSession(sessionId);
    return supervisor.abort(sessionId);
  }

  /** The Pickles this daemon holds, newest activity first, as a `pickleSessionsSnapshot` that answers `commandId`. */
  private sendOwnedSessions(ws: WebSocket, commandId: string): void {
    const sessions = this.options.supervisor.listOwnedPickleSessions().sort(compareByRecentActivity).map((session) => protocolSession(pickleListSummary(session)));
    this.send(ws, { type: "pickleSessionsSnapshot", commandId, sessions });
  }
  private requirePiOAuth(): PiOAuthHandling {
    if (!this.options.piOAuth) throw new Error("Pi OAuth is available only on the primary daemon");
    return this.options.piOAuth;
  }
  private async registerAppCapabilities(ws: WebSocket, capabilities: string[], bootstrapId: string, declaredProfile?: PickyClientProfile): Promise<void> {
    const subscribes = capabilities.includes("sessionProjectionV2");
    const wasSubscribed = this.projectionSubscribers.has(ws);
    if (wasSubscribed && !subscribes) {
      logAgentd("app capability registration rejected", { reason: "sessionProjectionV2 subscription cannot be dropped by re-registration" });
      throw new Error("Socket already subscribed to sessionProjectionV2; re-registration must keep the capability");
    }
    const profile = resolveClientProfile({ declaredProfile, capabilities });
    this.clientProfiles.set(ws, profile);
    this.appCapabilities.set(ws, new Set(capabilities)); logAgentd("app capabilities registered", { capabilities: capabilities.join(","), profile, projection: subscribes ? 1 : 0 });
    if (capabilities.includes("pickleCreation")) this.pickleCreations.holderRegistered(ws);
    if (capabilities.includes("pickleCompletion")) this.pickleCompletions.holderRegistered(ws);
    if (capabilities.includes("inboxRequests")) this.inboxRequests.holderRegistered(ws);
    if (capabilities.includes("githubRequests")) this.githubRequests.holderRegistered(ws);
    if (capabilities.includes("vaultRequests")) this.vaultRequests.holderRegistered(ws);
    if (!subscribes || wasSubscribed) return;
    this.projectionSubscribers.add(ws);
    await this.v2ProjectionBroadcaster.register(ws, this.options.supervisor, bootstrapId);
  }
  /** A Host holds this daemon's completion link (`pickleCompletion`): the orphan rule's sign that a Host owns it. */
  hostLinked(): boolean {
    return this.firstClientWithCapability("pickleCompletion") !== undefined;
  }

  private firstClientWithCapability(capability: string): WebSocket | undefined {
    for (const client of this.clients) {
      if (this.appCapabilities.get(client)?.has(capability)) return client;
    }
    return undefined;
  }

  /**
   * The main agent creates Pickles with its `pickle_delegation` tool, which records the request in
   * the conversation. The CLI route would create one without that record, so it is closed; other
   * callers keep `createPickleFromExternal`.
   */
  private createPickleFromMainCli(
    ws: WebSocket,
    command: Extract<ParsedCommand, { type: "createPickleFromMain" }>,
  ): void {
    this.send(ws, {
      type: "externalEntryAck",
      commandId: command.id,
      kind: "createPickle",
      errorMessage: MAIN_CLI_PICKLE_CREATE_REDIRECT,
    });
  }

  /**
   * Enqueue an external CLI submission onto the FIFO chain. Returns immediately;
   * the actual processing (context capture round-trip + supervisor call + ack) runs
   * inside `processExternalEntry` whenever the chain reaches this entry.
   */
  private enqueueExternalEntry(
    ws: WebSocket,
    commandId: string,
    kind: "submitMain" | "createPickle",
    payload: ExternalEntryPayload,
  ): void {
    this.externalEntryPendingCount += 1;
    logAgentd("external entry queued", { commandId, kind, pending: this.externalEntryPendingCount });
    this.externalEntryChain = this.externalEntryChain.then(async () => {
      if (this.externalEntryStopping) {
        try { this.send(ws, { type: "externalEntryAck", commandId, kind, errorMessage: APP_EXTERNAL_ENTRY_UNAVAILABLE }); } catch { /* ws already closed */ }
        return;
      }
      try {
        await this.processExternalEntry(ws, commandId, kind, payload);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logAgentd("external entry processing failed", { commandId, kind, error: message });
        try { this.send(ws, { type: "externalEntryAck", commandId, kind, errorMessage: message }); } catch { /* ws already closed */ }
      }
    }).finally(() => {
      this.externalEntryPendingCount -= 1;
    });
  }

  private async processExternalEntry(
    ws: WebSocket,
    commandId: string,
    kind: "submitMain" | "createPickle",
    payload: ExternalEntryPayload,
  ): Promise<void> {
    // Reject a bad explicit cwd before context capture or session creation, so the
    // CLI gets a clear error and no failed Pickle is left in the dock.
    const cwdProblem = payload.cwd ? await workingDirectoryProblem(payload.cwd) : undefined;
    if (cwdProblem) {
      this.send(ws, { type: "externalEntryAck", commandId, kind, errorMessage: cwdProblem });
      return;
    }
    let context: PickyContextPacket;
    let ackFields: { contextOmitted?: true };
    try {
      ({ context, ackFields } = await externalEntryContext({ commandId, kind, payload, hasApp: this.firstClientWithCapability("externalEntry") !== undefined, capture: () => this.requestExternalEntryContext(kind, payload) }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.send(ws, { type: "externalEntryAck", commandId, kind, errorMessage: message });
      return;
    }
    const finalContext: PickyContextPacket = {
      ...context,
      source: "cli",
      ...(payload.cwd ? { cwd: payload.cwd } : context.cwd ? { cwd: context.cwd } : {}),
      ...(kind === "submitMain" && payload.text !== undefined ? { transcript: payload.text } : {}),
    };
    try {
      if (kind === "submitMain") {
        const session = await this.options.supervisor.route(finalContext);
        // Surface both the session id (when route created a Pickle) and the context id
        // (always available, used by the CLI's --wait flag to filter the matching
        // quickReply / main-message broadcast).
        this.broadcastToCapability("externalEntry", {
          type: "externalEntryAccepted",
          commandId,
          kind,
          contextId: finalContext.id,
          ...(session ? { sessionId: session.id } : {}),
        });
        this.send(ws, {
          type: "externalEntryAck",
          commandId,
          kind,
          contextId: finalContext.id,
          ...(session ? { sessionId: session.id } : {}),
          ...ackFields,
        });
      } else {
        // The Host creates the Pickle in a child daemon. A notification channel the caller did not choose takes the default the primary
        // reads from its core settings; the Host reads the model and thinking level from the same settings for the child.
        const session = await this.createPickleThroughHost(finalContext, {
          ...externalPickleContent(payload),
          ...(payload.cwd ? { cwd: payload.cwd } : {}),
          ...(payload.group ? { group: payload.group } : {}),
          ...chosenCompletionNotifications(payload),
        });
        this.broadcastToCapability("externalEntry", {
          type: "externalEntryAccepted",
          commandId,
          kind,
          sessionId: session.sessionId,
          contextId: finalContext.id,
        });
        this.send(ws, {
          type: "externalEntryAck",
          commandId,
          kind,
          sessionId: session.sessionId,
          contextId: finalContext.id,
          ...ackFields,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.send(ws, { type: "externalEntryAck", commandId, kind, errorMessage: message });
    }
  }

  /** The name the approval card gives a CLI caller: the main agent's display name, or the Pickle's title. */
  private deviceControlSessionLabel(sessionId: string): string | undefined {
    const supervisor = this.options.supervisor;
    if (sessionId === "picky") return supervisor.mainAgentDisplayName();
    return supervisor.isPickleSession(sessionId) ? supervisor.get(sessionId)?.title : undefined;
  }

  /** On the primary daemon, core keys come from its own store, which always has a value. Other keys are asked of the app. */
  private async readSettingValue(key: string): Promise<unknown> {
    if (this.coreSettings && isCliCoreSettingKey(key)) return (await this.coreSettings.values())[key];
    return (await this.settingsControl.request({ action: "get", key })).value;
  }

  /**
   * The primary daemon owns external CLI creation, but the preference belongs
   * to Picky.app. A missing, invalid, or timed-out app reply must not block
   * creation, because older app versions do not expose this key.
   */
  private async newPicklesCompletionDefault(key: string, channel: string): Promise<boolean> {
    try {
      const value = await this.readSettingValue(key);
      if (typeof value === "boolean") return value;
      logAgentd("new Pickle completion default unavailable or invalid; using false", {
        channel,
        valueType: typeof value,
      });
    } catch (error) {
      logAgentd("new Pickle completion default lookup failed; using false", {
        channel,
        code: error instanceof SettingsControlError ? error.code : undefined,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return false;
  }

  private requestExternalEntryContext(
    kind: "submitMain" | "createPickle",
    payload: { text?: string; title?: string; instructions?: string; cwd?: string },
  ): Promise<PickyContextPacket> {
    const app = this.firstClientWithCapability("externalEntry");
    if (!app) return Promise.reject(new Error(APP_EXTERNAL_ENTRY_UNAVAILABLE));
    const requestId = `external-entry-${randomUUID()}`;
    return new Promise<PickyContextPacket>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pendingExternalEntries.get(requestId);
        if (!pending) return;
        this.pendingExternalEntries.delete(requestId);
        pending.reject(new Error(APP_EXTERNAL_ENTRY_TIMEOUT));
      }, EXTERNAL_ENTRY_TIMEOUT_MS);
      this.pendingExternalEntries.set(requestId, { resolve, reject, timer });
      this.send(app, {
        type: "externalEntryRequested",
        requestId,
        kind,
        ...(payload.text !== undefined ? { text: payload.text } : {}),
        ...(payload.title !== undefined ? { title: payload.title } : {}),
        ...(payload.instructions !== undefined ? { instructions: payload.instructions } : {}),
        ...(payload.cwd !== undefined ? { cwd: payload.cwd } : {}),
      });
    });
  }

  private completePendingExternalEntry(command: Extract<ReturnType<typeof parseCommand>, { type: "completeExternalEntryRequest" }>): void {
    const pending = this.pendingExternalEntries.get(command.requestId);
    if (!pending) throw new Error(`Unknown external entry request: ${command.requestId}`);
    this.pendingExternalEntries.delete(command.requestId);
    clearTimeout(pending.timer);
    if (command.errorMessage) {
      pending.reject(new Error(command.errorMessage));
      return;
    }
    if (!command.context) {
      pending.reject(new Error(`Missing context for external entry request: ${command.requestId}`));
      return;
    }
    pending.resolve(command.context);
  }

  /** A new main conversation: the daemon resets the main agent and every client replaces its transcript. */
  private async resetMainAgent(): Promise<void> {
    await this.options.supervisor.resetMainAgent();
    this.broadcast({ type: "mainMessagesSnapshot", messages: this.options.supervisor.listMainMessages() });
  }

  private broadcast(event: EventPayload): void {
    if (this.clients.size === 0) return;
    let bytes = 0;
    let clients = 0;
    for (const client of this.clients) {
      // Events that only a macOS surface can render (overlays, narration, the
      // embedded terminal) never reach a core client such as the `picky` CLI.
      if (!canDeliverEventToProfile(event.type, this.clientProfile(client))) continue;
      const sent = this.send(client, event);
      bytes = sent.bytes;
      clients += 1;
    }
    logAgentd("event broadcast", { type: event.type, clients, bytes });
  }

  private clientProfile(ws: WebSocket): PickyClientProfile {
    return this.clientProfiles.get(ws) ?? DEFAULT_CLIENT_PROFILE;
  }

  private broadcastToCapability(capability: string, event: EventPayload): void {
    let bytes = 0;
    let type: string | undefined;
    let clients = 0;
    for (const client of this.clients) {
      if (!this.appCapabilities.get(client)?.has(capability)) continue;
      const sent = this.send(client, event);
      bytes = sent.bytes;
      type = sent.type;
      clients += 1;
    }
    logAgentd("event broadcast", { type, clients, bytes });
  }

  /** `written` runs once the frame has been handed to the socket, or failed to be (the socket was gone). */
  private send(ws: WebSocket, payload: EventPayload, written?: () => void): { bytes: number; type: string } {
    if (isSessionProjectionEventType(payload.type) && !this.projectionSubscribers.has(ws)) {
      // Nothing is sent, and the caller is still told so: a committed release exits on this callback.
      written?.();
      return { bytes: 0, type: payload.type };
    }
    const event: EventEnvelope = sanitizeForJson({ id: `event-${randomUUID()}`, protocolVersion: PROTOCOL_VERSION, timestamp: new Date().toISOString(), ...payload } as EventEnvelope);
    const json = JSON.stringify(event);
    logAgentd("event sent", eventLogFields(event));
    if (written) ws.send(json, () => written());
    else ws.send(json);
    return { bytes: Buffer.byteLength(json, "utf8"), type: event.type };
  }
}
const EDGE_TTS_HTTP_BODY_LIMIT_BYTES = 64 * 1024;

async function readEdgeTTSRequest(
  request: IncomingMessage,
  options: { requiresInput: boolean } = { requiresInput: true },
): Promise<{ input: string; voice: string }> {
  const chunks: Buffer[] = [];
  let byteLength = 0;
  let bodyTooLarge = false;
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk);
    byteLength += bytes.length;
    if (byteLength > EDGE_TTS_HTTP_BODY_LIMIT_BYTES) {
      // Drain without buffering the remainder so the client receives a
      // structured 413 rather than a transport-level socket failure.
      bodyTooLarge = true;
      continue;
    }
    chunks.push(bytes);
  }
  if (bodyTooLarge) throw new EdgeTTSServiceError("Edge TTS request body is too large.", 413);
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new EdgeTTSServiceError("Edge TTS request body must be valid JSON.", 400);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new EdgeTTSServiceError("Edge TTS request body must be an object.", 400);
  }
  const { input, voice } = payload as Record<string, unknown>;
  if (typeof voice !== "string") {
    throw new EdgeTTSServiceError("Edge TTS request requires a string voice field.", 400);
  }
  if (!options.requiresInput) return { input: "", voice };
  if (typeof input !== "string") {
    throw new EdgeTTSServiceError("Edge TTS request requires string input and voice fields.", 400);
  }
  return { input, voice };
}

function writeJSON(response: ServerResponse, statusCode: number, payload: unknown): void {
  if (response.writableEnded) return;
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(body)),
    "Cache-Control": "no-store",
  });
  response.end(body);
}

function protocolSession(session: PickyAgentSession): PickyAgentSessionParsed {
  return PickyAgentSessionSchema.parse(session);
}


