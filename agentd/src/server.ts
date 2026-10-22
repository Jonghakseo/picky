import { ControlFailure, RuntimeReleaseCommitFailure } from "./application/async-control-coordinator.js";
import { SessionQueueCommandError } from "./domain/session-queue-commands.js";
import { ChildSessionRuntimeRefused, ExtensionUiQuestionExpired, NothingToStopError, SessionInputUnavailableError } from "./domain/session-input-errors.js";
import { SessionLeaseLentError } from "./session-store.js";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import { isAuthorized } from "./auth.js";
import { validatePickyCliContext } from "./runtime/picky-cli-context.js";
import { FOLLOWUP_PREFIX, HANDOFF_PREFIX, STEER_PREFIX } from "./domain/log-prefixes.js";
import { PROTOCOL_VERSION, PickyAgentSessionSchema, parseCommand, type DaemonInstance, type DockGroup, type EventEnvelope, type PickyAgentSession, type PickyAgentSessionParsed, type PickyContextPacket, type PickyPushToTalkControlAction } from "./protocol.js";
import { deliverPickleCompletion, PickleBridgeRequestCoordinator, type AppPickleBridgeRequest, type AppPickleBridgeResult, type AppPickleHandoffRequest, type AppPickleHandoffResult, type PickleCreationRequest, type PickleCreationResult } from "./application/pickle-completion-bridge.js";
export type { AppPickleBridgeRequest, AppPickleBridgeResult, AppPickleHandoffRequest, AppPickleHandoffResult, PickleCreationRequest, PickleCreationResult } from "./application/pickle-completion-bridge.js";
import { ProjectionRecoveryRequestGate } from "./application/session-projection-recovery.js";
import { SessionProjectionV2Broadcaster } from "./application/session-projection-v2-broadcaster.js";
import { assertProtocolVersion } from "./application/protocol-version-guard.js";
import { isSessionProjectionEventType } from "./application/session-projection-v2-broadcaster.js";
import type { SessionSupervisor } from "./session-supervisor.js";
import { canDeliverEventToProfile, DEFAULT_CLIENT_PROFILE, resolveClientProfile, type PickyClientProfile } from "./domain/client-profile.js";
import { commandLogFields, eventLogFields } from "./server-log-fields.js";
import { sanitizeForJson } from "./domain/sanitize-for-json.js";
import { logAgentd } from "./local-log.js";
import { awaitPickleSessionTerminal } from "./application/pickle-terminal-waiter.js";
import { EdgeTTSServiceError } from "./edge-tts-service.js";
import { workingDirectoryProblem } from "./application/working-directory.js";
import type { EdgeTTSService } from "./edge-tts-service.js";
import { McpServerAdmin } from "./runtime/mcp-server-admin.js";
import { McpConfigWatcher } from "./application/mcp-config-watcher.js";
import { PackageOperations, type CronPackageLifecycleLike, type PackageManager, type PackageManagerFactoryOptions } from "./runtime/package-operations.js";
export { createDefaultPackageManager, type DefaultPackageManagerDependencies } from "./runtime/package-operations.js";
import type { PiOAuthHandling } from "./runtime/pi-oauth-service.js";
import type { RuntimeAutoRetry } from "./runtime/types.js";
import { SettingsControlBroker, SettingsControlError } from "./features/settings/settings-control-broker.js";
import { settingsCommandHandlers } from "./features/settings/handlers.js";
import { coreSettingsCommandHandlers } from "./features/core-settings/handlers.js";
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
import { HubStatisticsBroker } from "./features/hub/hub-statistics-broker.js";
import { usageLimitsCommandHandlers, type UsageLimitsPort } from "./features/usage-limits/handlers.js";
import { memoryCommandHandlers, type MemoryPort } from "./features/memory/handlers.js";
import { MemoryFileStore } from "./features/memory/memory-store.js";
import { mainTasksCommandHandlers, type MainTaskModelsPort, type MainTasksPort } from "./features/main-tasks/handlers.js";
import type { CommandHandlerMap, EventPayload, ParsedCommand } from "./features/slice-contract.js";
import type { HubStatisticsServiceLike } from "./application/hub-statistics-service.js";
import type { PickleClassifier } from "./application/pickle-classifier.js";
import { PiModelScopeConflictError } from "./runtime/model-scope-errors.js";
import { normalizeMainAgentName } from "./domain/main-agent-name.js";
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
  /** Memory Layer files. Defaults to the store the extension itself reads. */
  memory?: MemoryPort;
  /** Primary daemon only: the settings the daemon owns (docs/multi-platform-plan.md 5.3). */
  coreSettings?: CoreSettingsStore;
  /** What the core settings drive; defaults to the supervisor's main agent alone. */
  coreSettingsTargets?: CoreSettingsTargets;
  /** The folder a Pickle created through the Host starts in when its request names none. */
  defaultCwd?: () => string;
  /** Primary-only main-agent Tasks and Pickle delegation decisions; absent with the mock runtime. */
  mainTasks?: MainTasksPort;
  /** Primary daemon with Tasks only: the per-tier model settings and what automatic means. */
  mainTaskModels?: MainTaskModelsPort;
}
export const APP_PICKLE_HANDOFF_UNAVAILABLE = "Picky app handoff unavailable";
export const PICKLE_CREATION_UNAVAILABLE = "The Host that creates new Pickles is not connected";
const PICKLE_CREATION_TIMEOUT = "Creating the Pickle timed out";
/**
 * One bound for every creation the primary asks the Host for: the Host's start of the child (30 s, which includes waiting for a
 * primary that is still loading), the child's own creation (20 s), and the wait for clients to see the session (5 s), with margin.
 * The main agent waited 20 s for the app to do the same work; the Pi handoff extension waits this long too.
 */
export const PICKLE_CREATION_TIMEOUT_MS = 60_000;
export const MAIN_CLI_PICKLE_CREATE_REDIRECT = "The Picky main agent creates Pickles with the pickle_delegation tool (action create), not the picky CLI, so the request stays in the conversation.";
const APP_PICKLE_HANDOFF_TIMEOUT = "Picky app handoff timed out";
export const APP_EXTERNAL_ENTRY_UNAVAILABLE = "Picky app external entry unavailable";
const APP_EXTERNAL_ENTRY_TIMEOUT = "Picky app external entry timed out";
const EXTERNAL_ENTRY_TIMEOUT_MS = 10_000;
export const APP_PUSH_TO_TALK_CONTROL_UNAVAILABLE = "Picky app push-to-talk control unavailable";
const APP_PUSH_TO_TALK_CONTROL_TIMEOUT = "Picky app push-to-talk control timed out";
const PUSH_TO_TALK_CONTROL_TIMEOUT_MS = 2_000;
export const APP_DOCK_GROUPS_UNAVAILABLE = "Picky app dock groups unavailable";
const APP_DOCK_GROUPS_TIMEOUT = "Picky app dock groups request timed out";
const DOCK_GROUPS_TIMEOUT_MS = 4_000;
/** The error code a failed command reaches the client with: the error's own for the typed failures, `bad_message` for anything else. */
function protocolErrorCode(error: unknown): string {
  const coded = error instanceof RuntimeReleaseCommitFailure || error instanceof SettingsControlError || error instanceof DebugControlError || error instanceof PiModelScopeConflictError
    || error instanceof ControlFailure || error instanceof SessionQueueCommandError || error instanceof SessionInputUnavailableError
    || error instanceof ChildSessionRuntimeRefused || error instanceof ExtensionUiQuestionExpired || error instanceof NothingToStopError || error instanceof SessionLeaseLentError;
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
  private pendingPickleHandoffs = new Map<string, { resolve: (result: AppPickleHandoffResult) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  /** Creations asked of the Host, by request id: the socket that holds `pickleCreation` answers them, and its loss fails them. */
  private readonly pendingPickleCreations = new Map<string, { resolve: (result: PickleCreationResult) => void; reject: (error: Error) => void; timer: NodeJS.Timeout; holder: WebSocket }>();
  /** Requests that arrived before any socket registered `pickleCreation` (startup, a reconnect of the Host's link). */
  private readonly pickleCreationHolderWaiters = new Set<{ resolve: (holder: WebSocket) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private readonly pickleBridgeRequests: PickleBridgeRequestCoordinator<WebSocket>;
  /** Work to do once the reply to this command id is on the wire, registered by the command's handler. */
  private readonly afterReply = new Map<string, () => void>();
  private pendingExternalEntries = new Map<string, ExternalEntryPending>();
  private pendingPushToTalkControls = new Map<string, PushToTalkControlPending>();
  private pendingDockGroupsRequests = new Map<string, DockGroupsPending>();
  private readonly settingsControl: SettingsControlBroker;
  private readonly coreSettings?: CoreSettingsService;
  private readonly debugControl: DebugControlBroker;
  /** Process-wide so instrumentation deep in the main-agent path can record without a socket. */
  private readonly debugTraceRing = sharedDebugTraceRing();
  private readonly hubStatistics: HubStatisticsBroker;
  private readonly packageOperations: PackageOperations;
  private readonly mcpServers: McpServerAdmin;
  private readonly mcpConfigWatcher?: McpConfigWatcher;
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
    this.mcpServers = options.mcpServerAdmin ?? new McpServerAdmin({ getAgentDir: options.getAgentDir });
    if (options.watchMcpConfig) {
      this.mcpConfigWatcher = new McpConfigWatcher({
        configPath: () => this.mcpServers.configPath,
        onChange: () => { this.broadcast({ type: "mcpServersChanged" }); },
      });
    }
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
    this.pickleBridgeRequests = new PickleBridgeRequestCoordinator({
      firstApp: () => this.firstClientWithCapability("pickleBridge"),
      send: (app, requestId, request) => { this.send(app, { type: "pickleBridgeRequested", requestId, ...request }); },
    });
  }

  async start(): Promise<number> {
    this.packageOperations.start();
    this.mcpConfigWatcher?.start();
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
    this.options.supervisor.on("sessionRewound", (sessionId: string, editorText: string | undefined, removedIds: string[]) => this.broadcast({ type: "sessionRewound", sessionId, ...(editorText !== undefined ? { editorText } : {}), removedIds }));
    this.options.supervisor.on("quickReply", (contextId, text, metadata = {}) => this.broadcast({ type: "quickReply", contextId, text, ...metadata }));
    this.options.supervisor.on("mainTurnSettled", (contextId, isFinal) => this.broadcast({ type: "mainTurnSettled", contextId, isFinal }));
    this.options.supervisor.on("mainNarrationChunk", (chunk) => this.broadcast({ type: "mainNarrationChunk", ...chunk }));
    this.options.supervisor.on("mainVisualNarrationSegmentPrepared", (segment) => this.broadcast({ type: "mainVisualNarrationSegmentPrepared", ...segment }));
    this.options.supervisor.on("mainVisualNarrationSegmentSentence", (sentence) => this.broadcast({ type: "mainVisualNarrationSegmentSentence", ...sentence }));
    this.options.supervisor.on("mainVisualNarrationSegmentCommitted", (segment) => this.broadcast({ type: "mainVisualNarrationSegmentCommitted", ...segment }));
    this.options.supervisor.on("mainMessage", (message) => this.broadcast({ type: "mainMessageAppended", message }));
    this.options.supervisor.on("mainActivity", (activity) => this.broadcast({ type: "mainActivityUpdated", ...(activity ? { activity } : {}) }));
    this.options.supervisor.on("mainExtensionUiRequest", (request) => this.broadcast({ type: "mainExtensionUiRequested", request }));
    this.options.supervisor.on("mainExtensionUiCancelled", (requestId) => this.broadcast({ type: "mainExtensionUiCancelled", requestId }));
    this.options.mainTasks?.onChange((snapshot) => this.broadcast({ type: "mainTasksUpdated", ...snapshot }));
    this.options.supervisor.on("mainAgentSessionInfo", (info: { sessionFilePath?: string; cwd?: string }) => this.broadcast({
      type: "mainAgentSessionInfoUpdated",
      ...(info.sessionFilePath ? { sessionFilePath: info.sessionFilePath } : {}),
      ...(info.cwd ? { cwd: info.cwd } : {}),
    }));

    this.options.supervisor.on("pointerOverlayRequested", (request) => this.broadcast({ type: "pointerOverlayRequested", request }));
    this.options.supervisor.on("annotationOverlayRequested", (request) => this.broadcast({ type: "annotationOverlayRequested", request }));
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

  async requestPickleHandoffFromApp(request: AppPickleHandoffRequest, timeoutMs = 5_000): Promise<AppPickleHandoffResult> {
    const client = this.firstClientWithCapability("pickleHandoff");
    if (!client) throw new Error(APP_PICKLE_HANDOFF_UNAVAILABLE);
    const requestId = `handoff-${randomUUID()}`;
    return await new Promise<AppPickleHandoffResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingPickleHandoffs.delete(requestId);
        reject(new Error(APP_PICKLE_HANDOFF_TIMEOUT));
      }, timeoutMs);
      this.pendingPickleHandoffs.set(requestId, { resolve, reject, timer });
      this.send(client, { type: "pickleHandoffRequested", requestId, ...request });
    });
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
    const holder = await this.waitForPickleCreationHolder(deadline);
    const requestId = `creation-${randomUUID()}`;
    return await new Promise<PickleCreationResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingPickleCreations.delete(requestId);
        reject(new Error(PICKLE_CREATION_TIMEOUT));
      }, Math.max(0, deadline - Date.now()));
      this.pendingPickleCreations.set(requestId, { resolve, reject, timer, holder });
      this.send(holder, {
        type: "pickleCreationRequested",
        requestId,
        context: request.context,
        ...(request.title ? { title: request.title } : {}),
        ...(request.instructions ? { instructions: request.instructions } : {}),
        ...(request.empty ? { empty: true } : {}),
        ...(request.cwd ? { cwd: request.cwd } : {}),
        notifyMainOnCompletion,
        notifyMacOSOnCompletion,
      });
    });
  }

  private waitForPickleCreationHolder(deadline: number): Promise<WebSocket> {
    const existing = this.firstClientWithCapability("pickleCreation");
    if (existing) return Promise.resolve(existing);
    return new Promise<WebSocket>((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.pickleCreationHolderWaiters.delete(waiter);
          reject(new Error(PICKLE_CREATION_UNAVAILABLE));
        }, Math.max(0, deadline - Date.now())),
      };
      this.pickleCreationHolderWaiters.add(waiter);
    });
  }

  private completePendingPickleCreation(ws: WebSocket, command: Extract<ReturnType<typeof parseCommand>, { type: "completePickleCreation" }>): void {
    const pending = this.pendingPickleCreations.get(command.requestId);
    // Only the socket that was asked can answer.
    if (!pending || pending.holder !== ws) throw new Error(`Unknown Pickle creation request: ${command.requestId}`);
    this.pendingPickleCreations.delete(command.requestId);
    clearTimeout(pending.timer);
    if (command.errorMessage) {
      pending.reject(new Error(command.errorMessage));
      return;
    }
    if (!command.createdSessionId) {
      pending.reject(new Error(`Missing session id for Pickle creation request: ${command.requestId}`));
      return;
    }
    pending.resolve({
      sessionId: command.createdSessionId,
      title: command.title ?? command.session?.title ?? command.createdSessionId,
      ...(command.cwd ? { cwd: command.cwd } : {}),
      ...(command.session ? { session: command.session } : {}),
    });
  }

  /**
   * A Pickle a client asked the primary to create (`createPickleFromExternal`, an unnamed `createEmptyPickleSession` or
   * `createPickleFromHandoff`): the Host creates it in a child.
   */
  private async createPickleThroughHost(context: PickyContextPacket, fields: { title?: string; instructions?: string; empty?: true; cwd?: string; notifyMainOnCompletion?: boolean; notifyMacOSOnCompletion?: boolean }): Promise<PickleCreationResult> {
    const { cwd: requestedCwd, ...rest } = fields;
    const cwd = requestedCwd ?? context.cwd ?? this.options.defaultCwd?.();
    return this.requestPickleCreation({ context, ...rest, ...(cwd ? { cwd } : {}) });
  }

  async requestPickleBridgeFromApp(request: AppPickleBridgeRequest, timeoutMs = 5_000): Promise<AppPickleBridgeResult> {
    return this.pickleBridgeRequests.request(request, APP_PICKLE_HANDOFF_UNAVAILABLE, APP_PICKLE_HANDOFF_TIMEOUT, timeoutMs);
  }

  async stop(): Promise<void> {
    for (const pending of this.pendingPickleHandoffs.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(APP_PICKLE_HANDOFF_UNAVAILABLE));
    }
    this.pendingPickleHandoffs.clear();
    this.pickleBridgeRequests.rejectAll(APP_PICKLE_HANDOFF_UNAVAILABLE);
    for (const pending of this.pendingPickleCreations.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(PICKLE_CREATION_UNAVAILABLE));
    }
    this.pendingPickleCreations.clear();
    for (const waiter of this.pickleCreationHolderWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(PICKLE_CREATION_UNAVAILABLE));
    }
    this.pickleCreationHolderWaiters.clear();
    this.externalEntryStopping = true;
    for (const pending of this.pendingExternalEntries.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(APP_EXTERNAL_ENTRY_UNAVAILABLE));
    }
    this.pendingExternalEntries.clear();
    for (const pending of this.pendingPushToTalkControls.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(APP_PUSH_TO_TALK_CONTROL_UNAVAILABLE));
    }
    this.pendingPushToTalkControls.clear();
    for (const pending of this.pendingDockGroupsRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(APP_DOCK_GROUPS_UNAVAILABLE));
    }
    this.pendingDockGroupsRequests.clear();
    this.settingsControl.rejectAll();
    this.debugControl.rejectAll();
    for (const client of this.clients) client.close();
    this.mcpConfigWatcher?.stop();
    await this.packageOperations.stop();
    this.hubStatistics.abandonPendingConfiguration();
    this.options.pickleClassifier?.stop();
    this.options.edgeTTS?.dispose();
    await new Promise<void>((resolve) => this.wsServer?.close(() => resolve()) ?? resolve());
    await new Promise<void>((resolve) => this.httpServer?.close(() => resolve()) ?? resolve());
  }

  private async handleHttpRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const isEdgeRoute = url.pathname === "/v1/edge-tts/voices" || url.pathname === "/v1/edge-tts/speech";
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
      // Pickle handoffs are intentionally NOT rejected on socket close: the app
      // may be mid-creation across a transient ws drop, and its completion send
      // waits for reconnect and arrives on the new socket (matched by requestId).
      // The per-request timeout timer still bounds a recipient that never returns.
      this.pickleBridgeRequests.rejectForApp(ws, APP_PICKLE_HANDOFF_UNAVAILABLE);
      // A creation the lost holder was asked for cannot be answered: the Host's link starts over, and it does not know this request.
      for (const [requestId, pending] of this.pendingPickleCreations) {
        if (pending.holder !== ws) continue;
        clearTimeout(pending.timer);
        pending.reject(new Error(PICKLE_CREATION_UNAVAILABLE));
        this.pendingPickleCreations.delete(requestId);
      }
      if (lostCapabilities?.has("externalEntry")) {
        for (const [requestId, pending] of this.pendingExternalEntries) {
          clearTimeout(pending.timer);
          pending.reject(new Error(APP_EXTERNAL_ENTRY_UNAVAILABLE));
          this.pendingExternalEntries.delete(requestId);
        }
      }
      if (lostCapabilities?.has("pushToTalkControl")) {
        for (const [requestId, pending] of this.pendingPushToTalkControls) {
          clearTimeout(pending.timer);
          pending.reject(new Error(APP_PUSH_TO_TALK_CONTROL_UNAVAILABLE));
          this.pendingPushToTalkControls.delete(requestId);
        }
      }
      if (lostCapabilities?.has("externalEntry")) {
        for (const [requestId, pending] of this.pendingDockGroupsRequests) {
          if (pending.app !== ws) continue;
          clearTimeout(pending.timer);
          pending.reject(new Error(APP_DOCK_GROUPS_UNAVAILABLE));
          this.pendingDockGroupsRequests.delete(requestId);
        }
      }
      this.settingsControl.rejectForApp(ws);
      this.debugControl.rejectForApp(ws);
      const cancelledOAuthLogins = this.options.piOAuth?.cancelOwnedBy(ws) ?? 0;
      logAgentd("ws disconnected", { clients: this.clients.size, cancelledOAuthLogins });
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
  }

  private async handleMessage(ws: WebSocket, raw: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
      assertProtocolVersion(parsed, PROTOCOL_VERSION);
      const command = parseCommand(parsed);
      logAgentd("command received", commandLogFields(command));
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

  private takeAfterReply(commandId: string): (() => void) | undefined {
    const work = this.afterReply.get(commandId);
    this.afterReply.delete(commandId);
    return work;
  }

  // eslint-disable-next-line max-lines-per-function -- The exhaustive typed command registry stays centralized so protocol commands cannot be registered without dispatch behavior.
  private async dispatchCommand(ws: WebSocket, command: ParsedCommand): Promise<void> {
    const handlers: CommandHandlerMap = {
      getAsyncControlContext: async (cmd) => {
        await this.options.supervisor.asyncControls.attachDetachedOwner(cmd.sessionId);
        this.send(ws, { type: "asyncControlContext", requestId: cmd.id, releasesRuntime: this.options.supervisor.releasesRuntime(cmd.sessionId), ...this.options.supervisor.asyncControls.context(cmd.sessionId) });
      },
      // Host-only: the Host moves a child session's write lease. Anything but the Host's own connection is rejected by its session endpoint.
      lendSessionLease: (cmd) => this.options.supervisor.lendSessionLease(cmd.sessionId),
      returnSessionLease: (cmd) => this.options.supervisor.returnSessionLease(cmd.sessionId),
      listLentSessionLeases: (cmd) => this.send(ws, { type: "lentSessionLeases", requestId: cmd.id, sessionIds: this.options.supervisor.lentSessionLeases() }),
      commitRuntimeRelease: async (cmd) => {
        try {
          await this.options.supervisor.commitRuntimeRelease(cmd);
        } catch (error) {
          // A release that failed after its fence left a half torn-down process: it exits once the error is written.
          if (error instanceof RuntimeReleaseCommitFailure) this.afterReply.set(cmd.id, () => this.options.onRuntimeReleaseReplied?.(false));
          throw error;
        }
        // The process exits once this ack is written, not before: the Host forwards the ack only after the exit.
        this.afterReply.set(cmd.id, () => this.options.onRuntimeReleaseReplied?.(true));
      },
      asyncTaskCommand: async (cmd) => this.send(ws, { type: "asyncTaskCommandResult", result: await this.options.supervisor.executeAsyncTaskCommand(cmd.command) }),
      listMainMessages: (cmd) => this.send(ws, { type: "mainMessagesSnapshot", messages: this.options.supervisor.listMainMessages() }),
      listMainAgentModels: async (cmd) => this.send(ws, { type: "mainAgentModelsSnapshot", models: await this.options.supervisor.listMainAgentModels() }),
      ...piOAuthCommandHandlers({
        socket: ws,
        requirePiOAuth: () => this.requirePiOAuth(),
        reloadAuthentication: () => this.options.supervisor.reloadPiAuthentication(),
        send: (socket, event) => { this.send(socket, event); },
      }),
      setDefaultCwd: (cmd) => this.options.setDefaultCwd?.(cmd.defaultCwd.trim()),
      setMainAgentModel: (cmd) => this.options.supervisor.setMainAgentModel(cmd.mainAgentModelPattern),
      setDisabledBuiltinTools: (cmd) => this.options.supervisor.setDisabledBuiltinTools(cmd.disabledBuiltinTools),
      setMainAgentTTSEnabled: (cmd) => this.options.supervisor.setTTSEnabled(cmd.enabled),
      resetMainAgent: async (cmd) => {
        await this.options.supervisor.resetMainAgent();
        this.broadcast({ type: "mainMessagesSnapshot", messages: this.options.supervisor.listMainMessages() });
      },
      abortMainAgent: (cmd) => this.options.supervisor.abortMainAgent(),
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
        const targets = await this.options.supervisor.listRewindTargets(cmd.sessionId);
        this.send(ws, { type: "rewindTargetsSnapshot", sessionId: cmd.sessionId, requestId: cmd.id, targets });
      },
      getToolHistoryDetail: async (cmd) => {
        const result = await this.options.supervisor.getToolHistoryDetail(cmd);
        this.send(ws, { type: "toolHistoryDetailResult", sessionId: cmd.sessionId, requestId: cmd.id, toolCallId: cmd.toolCallId, expectedSessionFile: cmd.expectedSessionFile, part: cmd.part, ...result });
      },
      getSessionDiff: async (cmd) => {
        const result = await this.options.supervisor.getSessionDiff(cmd.sessionId, cmd.view);
        this.send(ws, { type: "sessionDiffResult", sessionId: cmd.sessionId, view: cmd.view, requestId: cmd.requestId, ...result });
      },
      getSessionGitSummary: async (cmd) => {
        const result = await this.options.supervisor.getSessionGitSummary(cmd.sessionId);
        this.send(ws, { type: "sessionGitSummaryResult", sessionId: cmd.sessionId, requestId: cmd.requestId, ...result });
      },
      rewindSession: async (cmd) => {
        await this.options.supervisor.rewindToEntry(cmd.sessionId, cmd.entryId);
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
          cmd.notifyMainOnCompletion ?? false,
          cmd.notifyMacOSOnCompletion ?? false,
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
      completePickleHandoff: (cmd) => this.completePendingPickleHandoff(cmd),
      completePickleCreation: (cmd) => this.completePendingPickleCreation(ws, cmd),
      registerAppCapabilities: (cmd) => this.registerAppCapabilities(ws, cmd.capabilities, cmd.id, cmd.profile),
      ...settingsCommandHandlers({ socket: ws, settingsControl: this.settingsControl, coreSettings: this.coreSettings, send: (socket, event) => { this.send(socket, event); } }),
      ...coreSettingsCommandHandlers({
        socket: ws,
        service: this.coreSettings,
        isAppOwner: () => this.appCapabilities.get(ws)?.has("settingsControl") === true,
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...debugCommandHandlers({
        socket: ws,
        debugControl: this.debugControl,
        traceRing: this.debugTraceRing,
        hasCapability: (socket, capability) => this.appCapabilities.get(socket)?.has(capability) === true,
        send: (socket, event) => { this.send(socket, event); },
      }),
      completePickleBridgeRequest: (cmd) => this.completePendingPickleBridgeRequest(cmd),
      submitMainFromExternal: (cmd) => this.enqueueExternalEntry(ws, cmd.id, "submitMain", { text: cmd.text, captureContext: cmd.captureContext, cwd: cmd.cwd }),
      createPickleFromExternal: (cmd) => this.enqueueExternalEntry(ws, cmd.id, "createPickle", { title: cmd.title, instructions: cmd.instructions, captureContext: cmd.captureContext, cwd: cmd.cwd, group: cmd.group }),
      createPickleFromMain: (cmd) => this.createPickleFromMainCli(ws, cmd),
      whoami: async (cmd) => {
        const result = await this.requestPickleBridgeFromApp({ operation: "resolveCaller", callerContext: cmd.callerContext }, 8_000);
        const isMain = cmd.callerContext.sessionId === "picky";
        const session = result.session;
        if (!isMain && !session) throw new Error("Caller Pickle is no longer available");
        const groups = result.groups ?? [];
        const memberships = isMain ? [] : groups.filter((group) => group.memberSessionIds.includes(cmd.callerContext.sessionId));
        if (memberships.length > 1) throw new Error("Pickle group membership is ambiguous");
        const group = memberships[0];
        this.send(ws, { type: "cliIdentity", commandId: cmd.id, identity: {
          schemaVersion: 1, kind: isMain ? "picky" : "pickle", id: cmd.callerContext.sessionId,
          name: isMain ? this.options.supervisor.mainAgentDisplayName() : session!.title,
          status: isMain ? (this.options.supervisor.mainActiveActivity() ? "running" : "idle") : session!.status,
          cwd: (isMain ? this.options.supervisor.mainAgentSessionInfo().cwd : session!.cwd) ?? null,
          createdAt: isMain ? null : session!.createdAt,
          group: group ? { id: group.id, name: group.name } : null,
        } });
      },
      validateCliCaller: (cmd) => {
        this.requirePickleBridgeClient(ws);
        validatePickyCliContext(cmd.callerContext);
      },
      renamePickle: async (cmd) => {
        if (cmd.sessionId === "picky") throw new Error("Only Pickle names can be changed");
        if (cmd.callerContext && cmd.callerContext.sessionId !== cmd.sessionId) throw new Error("Caller does not match the target Pickle");
        const result = await this.requestPickleBridgeFromApp({ operation: "rename", sessionId: cmd.sessionId, title: cmd.title.trim(), callerContext: cmd.callerContext }, 15_000);
        if (!result.session) throw new Error("No saved Pickle name returned");
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(result.session) });
      },
      renameSession: async (cmd) => {
        this.requirePickleBridgeClient(ws);
        const validateCaller = cmd.callerContext ? () => {
          if (cmd.callerContext!.sessionId !== cmd.sessionId) throw new Error("Caller does not match the target Pickle");
          validatePickyCliContext(cmd.callerContext!);
        } : undefined;
        const session = await this.options.supervisor.renamePickleSession(cmd.sessionId, cmd.title, validateCaller);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(session) });
      },
      listPickles: async (cmd) => {
        const result = await this.requestPickleBridgeFromApp({ operation: "listSessions" });
        this.send(ws, { type: "pickleSessionsSnapshot", commandId: cmd.id, sessions: (result.sessions ?? []).map(protocolSession) });
      },
      getPickle: async (cmd) => {
        const result = await this.requestPickleBridgeFromApp({ operation: "listSessions" });
        const session = result.sessions?.find((candidate) => candidate.id === cmd.sessionId);
        if (!session) throw new Error(`Pickle session not found: ${cmd.sessionId}`);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(session) });
      },
      controlPickle: async (cmd) => {
        if ((cmd.pickleAction === "steer" || cmd.pickleAction === "followUp") && !cmd.text) {
          throw new Error(`${cmd.pickleAction} requires text`);
        }
        const result = await this.requestPickleBridgeFromApp(cmd.pickleAction === "abort"
          ? { operation: "abort", sessionId: cmd.sessionId }
          : { operation: cmd.pickleAction, sessionId: cmd.sessionId, text: cmd.text! });
        if (!result.session) throw new Error(`No Pickle session returned for ${cmd.pickleAction}: ${cmd.sessionId}`);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(result.session) });
      },
      setPickleArchived: async (cmd) => {
        const result = await this.requestPickleBridgeFromApp({ operation: "setArchived", sessionId: cmd.sessionId, archived: cmd.archived, archiveMode: cmd.archiveMode });
        if (!result.session) throw new Error(`No Pickle session returned for setArchived: ${cmd.sessionId}`);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(result.session) });
      },
      setPickleNotifications: async (cmd) => {
        if (cmd.notifyMainOnCompletion === undefined && cmd.notifyMacOSOnCompletion === undefined) {
          throw new Error("setPickleNotifications requires notifyMainOnCompletion or notifyMacOSOnCompletion");
        }
        // The app routes each channel to the session's owning daemon, which may
        // need to restart a retired child, so allow more than the default budget.
        const result = await this.requestPickleBridgeFromApp({
          operation: "setNotifications",
          sessionId: cmd.sessionId,
          ...(cmd.notifyMainOnCompletion === undefined ? {} : { notifyMainOnCompletion: cmd.notifyMainOnCompletion }),
          ...(cmd.notifyMacOSOnCompletion === undefined ? {} : { notifyMacOSOnCompletion: cmd.notifyMacOSOnCompletion }),
        }, 15_000);
        if (!result.session) throw new Error(`No Pickle session returned for setNotifications: ${cmd.sessionId}`);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(result.session) });
      },
      deletePickle: async (cmd) => {
        const result = await this.requestPickleBridgeFromApp({ operation: "delete", sessionId: cmd.sessionId });
        this.send(ws, { type: "pickleSessionsSnapshot", commandId: cmd.id, sessions: (result.sessions ?? []).map(protocolSession) });
      },
      awaitPickleSessionTerminal: (cmd) => awaitPickleSessionTerminal(this.options.supervisor, ws, cmd.sessionId, (session) => { this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(session) }); }, cmd.id),
      listDockGroups: async () => {
        const groups = await this.requestDockGroups();
        this.send(ws, { type: "dockGroupsSnapshot", groups });
      },
      manageDockGroups: async (cmd) => {
        const result = await this.requestPickleBridgeFromApp({
          operation: "manageGroups",
          groupAction: cmd.groupAction,
          archiveMode: cmd.archiveMode,
          ...(cmd.groupId ? { groupId: cmd.groupId } : {}),
          ...(cmd.name ? { name: cmd.name } : {}),
          ...(cmd.sessionIds ? { sessionIds: cmd.sessionIds } : {}),
        });
        this.send(ws, { type: "dockGroupsSnapshot", groups: result.groups ?? [] });
      },
      completeDockGroupsRequest: (cmd) => this.completePendingDockGroupsRequest(cmd),
      controlPushToTalkFromExternal: async (cmd) => {
        await this.requestPushToTalkControl(cmd.action);
        this.send(ws, { type: "pushToTalkControlAck", commandId: cmd.id, action: cmd.action });
      },
      completePushToTalkControlRequest: (cmd) => this.completePendingPushToTalkControl(cmd),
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
      markSessionRead: (cmd) => this.options.supervisor.markSessionRead(cmd.sessionId),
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
        return this.options.supervisor.followUp(cmd.sessionId, cmd.text, cmd.context, cmd.visualDslEnabled === true);
      },
      steer: (cmd) => {
        return this.options.supervisor.steer(cmd.sessionId, cmd.text, cmd.context, cmd.visualDslEnabled === true);
      },
      abort: async (cmd) => {
        // A Pickle that runs in its child daemon has nothing running here: with no child, there is nothing to stop. The app
        // stops a tracked Pickle by waiting for an owner result (`PickyAsyncControlTransport`), which this daemon has no owner to
        // give, so that stop is answered with an error at once; a plain abort and a response-only abort are just acknowledged.
        if (this.options.supervisor.runsInChild(cmd.sessionId)) {
          if (cmd.scope !== "response" && this.options.supervisor.get(cmd.sessionId)?.asyncControl) throw new NothingToStopError(cmd.sessionId);
          return;
        }
        if (cmd.scope === "response") await this.options.supervisor.abortResponse(cmd.sessionId);
        else if (this.options.supervisor.get(cmd.sessionId)?.asyncControl) {
          this.send(ws, { type: "asyncTaskCommandResult", result: await this.options.supervisor.asyncControls.stop(cmd.sessionId, cmd.id) });
        } else await this.options.supervisor.abort(cmd.sessionId);
      },
      answerExtensionUi: (cmd) => this.options.supervisor.answerExtensionUi(cmd.sessionId, cmd.requestId, cmd.value),
      answerMainExtensionUi: (cmd) => this.options.supervisor.answerMainExtensionUi(cmd.requestId, cmd.value),
      ...packageCommandHandlers({ socket: ws, operations: this.packageOperations }),
      reloadPlugins: async (cmd) => {
        const summary = await this.options.supervisor.reloadPlugins();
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
        mcpServers: this.mcpServers,
        statistics: this.hubStatistics,
        send: (socket, event) => { this.send(socket, event); },
        mcpConfigWritten: () => { this.mcpConfigWatcher?.check(); },
      }),
      ...usageLimitsCommandHandlers({
        socket: ws,
        usageLimits: this.options.usageLimits,
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...memoryCommandHandlers({
        socket: ws,
        memory: this.memory,
        send: (socket, event) => { this.send(socket, event); },
      }),
      ...mainTasksCommandHandlers({
        socket: ws,
        mainTasks: this.options.mainTasks,
        mainTaskModels: this.options.mainTaskModels,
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
    if (capabilities.includes("pickleCreation")) for (const waiter of [...this.pickleCreationHolderWaiters]) {
      clearTimeout(waiter.timer);
      this.pickleCreationHolderWaiters.delete(waiter);
      waiter.resolve(ws);
    }
    if (!subscribes || wasSubscribed) return;
    this.projectionSubscribers.add(ws);
    await this.v2ProjectionBroadcaster.register(ws, this.options.supervisor, bootstrapId);
  }
  private firstClientWithCapability(capability: string): WebSocket | undefined {
    for (const client of this.clients) {
      if (this.appCapabilities.get(client)?.has(capability)) return client;
    }
    return undefined;
  }

  private completePendingPickleHandoff(command: Extract<ReturnType<typeof parseCommand>, { type: "completePickleHandoff" }>): void {
    const pending = this.pendingPickleHandoffs.get(command.requestId);
    if (!pending) throw new Error(`Unknown Pickle handoff request: ${command.requestId}`);
    this.pendingPickleHandoffs.delete(command.requestId);
    clearTimeout(pending.timer);
    if (command.errorMessage) {
      pending.reject(new Error(command.errorMessage));
      return;
    }
    if (!command.sessionId) {
      pending.reject(new Error(`Missing sessionId for Pickle handoff request: ${command.requestId}`));
      return;
    }
    pending.resolve({ sessionId: command.sessionId, title: command.title ?? command.sessionId, cwd: command.cwd });
  }

  private requirePickleBridgeClient(ws: WebSocket): void {
    if (!this.appCapabilities.get(ws)?.has("pickleBridge")) throw new Error("This operation requires the Picky app owner connection");
  }

  private completePendingPickleBridgeRequest(command: Extract<ReturnType<typeof parseCommand>, { type: "completePickleBridgeRequest" }>): void {
    this.pickleBridgeRequests.complete(command);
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
   * Tells the app a Pickle the daemon created for the main agent belongs in a dock group. The app
   * already places externally created Pickles this way; a missing app only leaves it ungrouped.
   */
  announceMainPickleGroup(sessionId: string, contextId: string, group: string): void {
    this.broadcastToCapability("externalEntry", {
      type: "externalEntryAccepted",
      commandId: `main-pickle-${randomUUID()}`,
      kind: "createPickle",
      sessionId,
      contextId,
      group,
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
    payload: { text?: string; title?: string; instructions?: string; captureContext: boolean; cwd?: string; group?: string },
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
    payload: { text?: string; title?: string; instructions?: string; captureContext: boolean; cwd?: string; group?: string },
  ): Promise<void> {
    // Reject a bad explicit cwd before context capture or session creation, so the
    // CLI gets a clear error and no failed Pickle is left in the dock.
    const cwdProblem = payload.cwd ? await workingDirectoryProblem(payload.cwd) : undefined;
    if (cwdProblem) {
      this.send(ws, { type: "externalEntryAck", commandId, kind, errorMessage: cwdProblem });
      return;
    }
    let context: PickyContextPacket;
    if (payload.captureContext) {
      try {
        context = await this.requestExternalEntryContext(kind, payload);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.send(ws, { type: "externalEntryAck", commandId, kind, errorMessage: message });
        return;
      }
    } else {
      context = buildNeutralCliContext({ cwd: payload.cwd, transcript: kind === "submitMain" ? payload.text : undefined });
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
        });
      } else {
        // The Host creates the Pickle in a child daemon, with the notification defaults the primary reads from its core settings and the
        // model and thinking level the Host reads from the same settings for the child.
        const session = await this.createPickleThroughHost(finalContext, { title: payload.title!, instructions: payload.instructions!, ...(payload.cwd ? { cwd: payload.cwd } : {}) });
        this.broadcastToCapability("externalEntry", {
          type: "externalEntryAccepted",
          commandId,
          kind,
          sessionId: session.sessionId,
          contextId: finalContext.id,
          ...(payload.group ? { group: payload.group } : {}),
        });
        this.send(ws, {
          type: "externalEntryAck",
          commandId,
          kind,
          sessionId: session.sessionId,
          contextId: finalContext.id,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.send(ws, { type: "externalEntryAck", commandId, kind, errorMessage: message });
    }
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

  private requestPushToTalkControl(action: PickyPushToTalkControlAction, timeoutMs = PUSH_TO_TALK_CONTROL_TIMEOUT_MS): Promise<void> {
    const app = this.firstClientWithCapability("pushToTalkControl");
    if (!app) return Promise.reject(new Error(APP_PUSH_TO_TALK_CONTROL_UNAVAILABLE));
    const requestId = `ptt-control-${randomUUID()}`;
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pendingPushToTalkControls.get(requestId);
        if (!pending) return;
        this.pendingPushToTalkControls.delete(requestId);
        pending.reject(new Error(APP_PUSH_TO_TALK_CONTROL_TIMEOUT));
      }, timeoutMs);
      this.pendingPushToTalkControls.set(requestId, { resolve, reject, timer });
      this.send(app, { type: "pushToTalkControlRequested", requestId, action });
    });
  }

  private requestDockGroups(timeoutMs = DOCK_GROUPS_TIMEOUT_MS): Promise<DockGroup[]> {
    const app = this.firstClientWithCapability("externalEntry");
    if (!app) return Promise.reject(new Error(APP_DOCK_GROUPS_UNAVAILABLE));
    const requestId = `dock-groups-${randomUUID()}`;
    return new Promise<DockGroup[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pendingDockGroupsRequests.get(requestId);
        if (!pending) return;
        this.pendingDockGroupsRequests.delete(requestId);
        pending.reject(new Error(APP_DOCK_GROUPS_TIMEOUT));
      }, timeoutMs);
      this.pendingDockGroupsRequests.set(requestId, { resolve, reject, timer, app });
      this.send(app, { type: "dockGroupsRequested", requestId });
    });
  }

  private completePendingDockGroupsRequest(command: Extract<ReturnType<typeof parseCommand>, { type: "completeDockGroupsRequest" }>): void {
    const pending = this.pendingDockGroupsRequests.get(command.requestId);
    if (!pending) throw new Error(`Unknown dock groups request: ${command.requestId}`);
    this.pendingDockGroupsRequests.delete(command.requestId);
    clearTimeout(pending.timer);
    if (command.errorMessage) {
      pending.reject(new Error(command.errorMessage));
      return;
    }
    pending.resolve(command.groups ?? []);
  }

  private completePendingPushToTalkControl(command: Extract<ReturnType<typeof parseCommand>, { type: "completePushToTalkControlRequest" }>): void {
    const pending = this.pendingPushToTalkControls.get(command.requestId);
    if (!pending) throw new Error(`Unknown push-to-talk control request: ${command.requestId}`);
    this.pendingPushToTalkControls.delete(command.requestId);
    clearTimeout(pending.timer);
    if (command.errorMessage) {
      pending.reject(new Error(command.errorMessage));
      return;
    }
    pending.resolve();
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

async function readEdgeTTSRequest(request: IncomingMessage): Promise<{ input: string; voice: string }> {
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
  if (typeof input !== "string" || typeof voice !== "string") {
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

interface ExternalEntryPending {
  resolve: (context: PickyContextPacket) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface PushToTalkControlPending {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface DockGroupsPending {
  resolve: (groups: DockGroup[]) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  app: WebSocket;
}

function buildNeutralCliContext(payload: { cwd?: string; transcript?: string }): PickyContextPacket {
  return {
    id: `context-cli-${randomUUID()}`,
    source: "cli",
    capturedAt: new Date().toISOString(),
    screenshots: [],
    inkMarks: [],
    warnings: [],
    ...(payload.transcript !== undefined ? { transcript: payload.transcript } : {}),
    ...(payload.cwd !== undefined ? { cwd: payload.cwd } : {}),
  };
}

function protocolSession(session: PickyAgentSession): PickyAgentSessionParsed {
  return PickyAgentSessionSchema.parse(session);
}


