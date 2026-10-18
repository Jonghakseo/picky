import { ControlFailure } from "./application/async-control-coordinator.js";
import { SessionQueueCommandError } from "./domain/session-queue-commands.js";
import { SessionInputUnavailableError } from "./domain/session-input-errors.js";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import { isAuthorized } from "./auth.js";
import { validatePickyCliContext } from "./runtime/picky-cli-context.js";
import { FOLLOWUP_PREFIX, HANDOFF_PREFIX, STEER_PREFIX } from "./domain/log-prefixes.js";
import { PROTOCOL_VERSION, PickyAgentSessionSchema, parseCommand, type DockGroup, type EventEnvelope, type PickyAgentSession, type PickyAgentSessionParsed, type PickyContextPacket, type PickyPushToTalkControlAction } from "./protocol.js";
import { deliverPickleCompletion, PickleBridgeRequestCoordinator, type AppPickleBridgeRequest, type AppPickleBridgeResult, type AppPickleHandoffRequest, type AppPickleHandoffResult } from "./application/pickle-completion-bridge.js";
export type { AppPickleBridgeRequest, AppPickleBridgeResult, AppPickleHandoffRequest, AppPickleHandoffResult } from "./application/pickle-completion-bridge.js";
import { ProjectionRecoveryRequestGate } from "./application/session-projection-recovery.js";
import { SessionProjectionV2Broadcaster } from "./application/session-projection-v2-broadcaster.js";
import { assertProtocolVersion } from "./application/protocol-version-guard.js";
import { isSessionProjectionEventType } from "./application/session-projection-v2-broadcaster.js";
import type { SessionSupervisor } from "./session-supervisor.js";
import { canDeliverEventToProfile, DEFAULT_CLIENT_PROFILE, resolveClientProfile, type PickyClientProfile } from "./domain/client-profile.js";
import { runtimeControlCommandLogFields } from "./domain/runtime-control-log-fields.js";
import { sanitizeForJson } from "./domain/sanitize-for-json.js";
import { logAgentd } from "./local-log.js";
import { awaitPickleSessionTerminal } from "./application/pickle-terminal-waiter.js";
import { EdgeTTSServiceError } from "./edge-tts-service.js";
import { workingDirectoryProblem } from "./application/working-directory.js";
import type { EdgeTTSService } from "./edge-tts-service.js";
import { McpServerAdmin } from "./runtime/mcp-server-admin.js";
import { PackageOperations, type CronPackageLifecycleLike, type PackageManager, type PackageManagerFactoryOptions } from "./runtime/package-operations.js";
export { createDefaultPackageManager, type DefaultPackageManagerDependencies } from "./runtime/package-operations.js";
import type { PiOAuthHandling } from "./runtime/pi-oauth-service.js";
import type { RuntimeAutoRetry } from "./runtime/types.js";
import { readNewPickleRuntimeDefaults } from "./application/new-pickle-runtime-defaults.js";
import { SettingsControlBroker, SettingsControlError } from "./features/settings/settings-control-broker.js";
import { settingsCommandHandlers } from "./features/settings/handlers.js";
import { DebugControlBroker, DebugControlError } from "./features/debug/debug-control-broker.js";
import { debugCommandHandlers } from "./features/debug/handlers.js";
import { debugInputModality, recordDaemonTrace, sharedDebugTraceRing } from "./domain/debug-trace-ring.js";
import { packageCommandHandlers } from "./features/package/handlers.js";
import { piOAuthCommandHandlers } from "./features/pi-oauth/handlers.js";
import { hubCommandHandlers } from "./features/hub/handlers.js";
import { HubStatisticsBroker } from "./features/hub/hub-statistics-broker.js";
import { usageLimitsCommandHandlers, type UsageLimitsPort } from "./features/usage-limits/handlers.js";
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
  supervisor: SessionSupervisor;
  /** Creates a fresh user-scope Pi package manager for each package operation. */
  createPackageManager?: (options: PackageManagerFactoryOptions) => PackageManager;
  /** Overrides Pi's agent directory for package-manager isolation in tests. */
  getAgentDir?: () => string;
  mcpServerAdmin?: McpServerAdmin;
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
  /** Primary-only main-agent Tasks and Pickle delegation decisions; absent with the mock runtime. */
  mainTasks?: MainTasksPort;
  /** Primary daemon with Tasks only: the per-tier model settings and what automatic means. */
  mainTaskModels?: MainTaskModelsPort;
}
export const APP_PICKLE_HANDOFF_UNAVAILABLE = "Picky app handoff unavailable";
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
  private readonly pickleBridgeRequests: PickleBridgeRequestCoordinator<WebSocket>;
  private pendingExternalEntries = new Map<string, ExternalEntryPending>();
  private pendingPushToTalkControls = new Map<string, PushToTalkControlPending>();
  private pendingDockGroupsRequests = new Map<string, DockGroupsPending>();
  private readonly settingsControl: SettingsControlBroker;
  private readonly debugControl: DebugControlBroker;
  /** Process-wide so instrumentation deep in the main-agent path can record without a socket. */
  private readonly debugTraceRing = sharedDebugTraceRing();
  private readonly hubStatistics: HubStatisticsBroker;
  private readonly packageOperations: PackageOperations;
  private readonly mcpServers: McpServerAdmin;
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
    this.send(ws, { type: "hello", serverName: "picky-agentd", supportedProtocolVersions: [PROTOCOL_VERSION] });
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
      this.send(ws, { type: "ack", commandId: command.id });
    } catch (error) {
      const commandId = typeof parsed === "object" && parsed && "id" in parsed ? String((parsed as { id: unknown }).id) : undefined;
      logAgentd("command failed", { commandId, error: error instanceof Error ? error.message : String(error) });
      this.send(ws, {
        type: "error",
        code: error instanceof SettingsControlError || error instanceof DebugControlError || error instanceof PiModelScopeConflictError || error instanceof ControlFailure || error instanceof SessionQueueCommandError || error instanceof SessionInputUnavailableError ? error.code : "bad_message",
        message: error instanceof Error ? error.message : String(error),
        commandId,
      });
    }
  }

  // eslint-disable-next-line max-lines-per-function -- The exhaustive typed command registry stays centralized so protocol commands cannot be registered without dispatch behavior.
  private async dispatchCommand(ws: WebSocket, command: ParsedCommand): Promise<void> {
    const handlers: CommandHandlerMap = {
      getAsyncControlContext: async (cmd) => {
        await this.options.supervisor.asyncControls.attachDetachedOwner(cmd.sessionId);
        this.send(ws, { type: "asyncControlContext", requestId: cmd.id, ...this.options.supervisor.asyncControls.context(cmd.sessionId) });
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
      createEmptyPickleSession: (cmd) => this.options.supervisor.createEmptyPickleSession(
        cmd.context,
        cmd.notifyMainOnCompletion ?? false,
        cmd.notifyMacOSOnCompletion ?? false,
      ),
      createPickleFromHandoff: async (cmd) => {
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
      registerAppCapabilities: (cmd) => this.registerAppCapabilities(ws, cmd.capabilities, cmd.id, cmd.profile),
      ...settingsCommandHandlers({ socket: ws, settingsControl: this.settingsControl, send: (socket, event) => { this.send(socket, event); } }),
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
      renameStoredPickle: async (cmd) => {
        this.requirePickleBridgeClient(ws);
        const session = await this.options.supervisor.renameStoredPickleSession(cmd.sessionId, cmd.title);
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
      awaitPickleSessionTerminal: (cmd) => awaitPickleSessionTerminal(this.options.supervisor, ws, cmd.sessionId, (session) => { this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(session) }); }),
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
      duplicatePickleSession: (cmd) => this.options.supervisor.duplicatePickleSession(cmd.sessionId),
      pinPickleSession: async (cmd) => {
        const session = await this.options.supervisor.pinPickleSession(cmd.context, cmd.title);
        this.send(ws, { type: "pickleSessionUpdated", commandId: cmd.id, session: protocolSession(session) });
      },
      setNotifyMainOnCompletion: (cmd) => this.options.supervisor.setNotifyMainOnCompletion(cmd.sessionId, cmd.enabled),
      setNotifyMacOSOnCompletion: (cmd) => this.options.supervisor.setNotifyMacOSOnCompletion(cmd.sessionId, cmd.enabled),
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
      }),
      ...usageLimitsCommandHandlers({
        socket: ws,
        usageLimits: this.options.usageLimits,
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
        const [notifyMainOnCompletion, notifyMacOSOnCompletion, runtimeDefaults] = await Promise.all([
          this.newPicklesCompletionDefault(
            "notifications.newPicklesNotifyMainOnCompletion",
            "Main agent",
          ),
          this.newPicklesCompletionDefault(
            "notifications.newPicklesNotifyMacOSOnCompletion",
            "macOS",
          ),
          readNewPickleRuntimeDefaults(this.settingsControl),
        ]);
        const session = await this.options.supervisor.createPickleFromHandoff(finalContext, {
          title: payload.title!,
          runtimeDefaults,
          instructions: payload.instructions!,
          ...(payload.cwd ? { cwd: payload.cwd } : {}),
          notifyMainOnCompletion,
          notifyMacOSOnCompletion,
        });
        this.broadcastToCapability("externalEntry", {
          type: "externalEntryAccepted",
          commandId,
          kind,
          sessionId: session.id,
          contextId: finalContext.id,
          ...(payload.group ? { group: payload.group } : {}),
        });
        this.send(ws, {
          type: "externalEntryAck",
          commandId,
          kind,
          sessionId: session.id,
          contextId: finalContext.id,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.send(ws, { type: "externalEntryAck", commandId, kind, errorMessage: message });
    }
  }

  /**
   * The primary daemon owns external CLI creation, but the preference belongs
   * to Picky.app. A missing, invalid, or timed-out app reply must not block
   * creation, because older app versions do not expose this key.
   */
  private async newPicklesCompletionDefault(key: string, channel: string): Promise<boolean> {
    try {
      const result = await this.settingsControl.request({ action: "get", key });
      if (typeof result.value === "boolean") return result.value;
      logAgentd("new Pickle completion default unavailable or invalid; using false", {
        channel,
        valueType: typeof result.value,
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

  private send(ws: WebSocket, payload: EventPayload): { bytes: number; type: string } {
    if (isSessionProjectionEventType(payload.type) && !this.projectionSubscribers.has(ws)) return { bytes: 0, type: payload.type };
    const event: EventEnvelope = sanitizeForJson({ id: `event-${randomUUID()}`, protocolVersion: PROTOCOL_VERSION, timestamp: new Date().toISOString(), ...payload } as EventEnvelope);
    const json = JSON.stringify(event);
    logAgentd("event sent", eventLogFields(event));
    ws.send(json);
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

// eslint-disable-next-line complexity, max-lines-per-function -- This exhaustive protocol projection intentionally mirrors every command variant without executing behavior.
export function commandLogFields(command: ReturnType<typeof parseCommand>): Record<string, string | number | undefined> {
  switch (command.type) {
    case "getAsyncControlContext": return { commandId: command.id, type: command.type, sessionId: command.sessionId };
    case "asyncTaskCommand": return { commandId: command.id, type: command.type, sessionId: command.command.sessionId, requestId: command.command.requestId };
    case "routeTask":
    case "createTask":
    case "createEmptyPickleSession":
    case "pinPickleSession":
      return { commandId: command.id, type: command.type, contextId: command.context.id, source: command.context.source, transcriptChars: command.context.transcript?.length, screenshots: command.context.screenshots.length };
    case "createPickleFromHandoff":
      return { commandId: command.id, type: command.type, contextId: command.context.id, source: command.context.source, titleChars: command.title.length, instructionChars: command.instructions.length, cwd: command.cwd };
    case "completePickleHandoff":
      return { commandId: command.id, type: command.type, requestId: command.requestId, sessionId: command.sessionId, errorChars: command.errorMessage?.length };
    case "registerAppCapabilities": return { commandId: command.id, type: command.type, capabilities: command.capabilities.join(",") };
    case "listPickySettings": return { commandId: command.id, type: command.type, caller: command.caller };
    case "getPickySettings":
      return { commandId: command.id, type: command.type, key: command.key, caller: command.caller };
    case "setPickySettings":
      return { commandId: command.id, type: command.type, key: command.key, toggle: command.toggle ? 1 : 0, displayId: command.displayId, caller: command.caller };
    case "completePickySettingsRequest":
      return { commandId: command.id, type: command.type, requestId: command.requestId, errorCode: command.errorCode, errorChars: command.errorMessage?.length };
    // Debug commands log shape only: the injected text itself never reaches the log.
    case "debugApp":
      return { commandId: command.id, type: command.type, action: command.action, textChars: command.text?.length };
    case "completeDebugApp":
      return { commandId: command.id, type: command.type, requestId: command.requestId, errorCode: command.errorCode, errorChars: command.errorMessage?.length };
    case "publishDebugTrace":
      return { commandId: command.id, type: command.type, records: command.records.length };
    case "readDebugTrace":
      return { commandId: command.id, type: command.type, afterSequence: command.afterSequence, limit: command.limit };
    case "whoami": case "validateCliCaller":
      return { commandId: command.id, type: command.type, sessionId: command.callerContext.sessionId };
    case "renamePickle": case "renameSession": case "renameStoredPickle":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, titleChars: command.title.length };
    case "completePickleBridgeRequest":
      return { commandId: command.id, type: command.type, requestId: command.requestId, sessions: command.sessions?.length, sessionId: command.session?.id, delivered: command.delivered === undefined ? undefined : command.delivered ? 1 : 0, errorChars: command.errorMessage?.length };
    case "submitMainFromExternal":
      return { commandId: command.id, type: command.type, textChars: command.text.length, captureContext: command.captureContext ? 1 : 0, cwd: command.cwd };
    case "createPickleFromExternal":
      return { commandId: command.id, type: command.type, titleChars: command.title.length, instructionChars: command.instructions.length, captureContext: command.captureContext ? 1 : 0, cwd: command.cwd };
    case "createPickleFromMain":
      return { commandId: command.id, type: command.type, titleChars: command.title.length, instructionChars: command.instructions.length, cwd: command.cwd, caller: command.caller };
    case "controlPushToTalkFromExternal":
      return { commandId: command.id, type: command.type, action: command.action };
    case "completePushToTalkControlRequest":
      return { commandId: command.id, type: command.type, requestId: command.requestId, errorChars: command.errorMessage?.length };
    case "completeExternalEntryRequest":
      return { commandId: command.id, type: command.type, requestId: command.requestId, hasContext: command.context ? 1 : 0, errorChars: command.errorMessage?.length };
    case "completeDockGroupsRequest":
      return { commandId: command.id, type: command.type, requestId: command.requestId, groups: command.groups?.length, errorChars: command.errorMessage?.length };
    case "manageDockGroups":
      return { commandId: command.id, type: command.type, action: command.groupAction, groupId: command.groupId, sessions: command.sessionIds?.length, caller: command.caller };
    case "notifyMainOfPickleCompletion":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, completionId: command.completionId, promptChars: command.prompt.length, cwd: command.cwd };
    case "followUp":
    case "steer":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, textChars: command.text.length, contextId: command.context?.id, screenshots: command.context?.screenshots.length };
    case "setNotifyMainOnCompletion": case "setNotifyMacOSOnCompletion":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, enabled: command.enabled ? 1 : 0 };
    case "setSessionArchived":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, archived: command.archived ? 1 : 0 };
    case "setGlobalModelScope":
      return { commandId: command.id, type: command.type, mode: command.mode, patterns: command.patterns?.length, expectedRevision: command.expectedRevision };
    case "deleteSession": case "deletePickle": case "getPickle": case "awaitPickleSessionTerminal":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, caller: command.caller };
    case "controlPickle":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, action: command.pickleAction, textChars: command.text?.length, caller: command.caller };
    case "setPickleArchived":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, archived: command.archived ? 1 : 0, caller: command.caller };
    case "setPickleNotifications":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, notifyMain: command.notifyMainOnCompletion === undefined ? undefined : command.notifyMainOnCompletion ? 1 : 0, notifyMacOS: command.notifyMacOSOnCompletion === undefined ? undefined : command.notifyMacOSOnCompletion ? 1 : 0, caller: command.caller };
    case "cycleSessionThinkingLevel": case "listSessionRuntimeOptions": case "setSessionModel": case "setSessionThinkingLevel": case "setSessionFastMode": case "cycleSessionModel":
      return runtimeControlCommandLogFields(command);
    case "clearQueue":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, kind: command.kind };
    case "removeQueuedInput": case "sendQueuedFollowUpNow":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, itemId: command.itemId };
    case "editQueuedFollowUp":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, itemId: command.itemId, textChars: command.text.length };
    case "scheduleMessage":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, textChars: command.text.length, delayMs: command.delayMs };
    case "cancelScheduledMessage": case "sendScheduledMessageNow":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, scheduledId: command.scheduledId };
    case "editScheduledMessage":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, scheduledId: command.scheduledId, textChars: command.text.length };
    case "syncTerminalSession":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, baselinePiMessageId: command.baselinePiMessageId };
    case "setTerminalSessionTailEnabled":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, enabled: command.enabled ? 1 : 0 };
    case "abort":
    case "getSessionProjectionSnapshot":
    case "listSlashCommands":
    case "getAutocompleteCapabilities":
    case "listRewindTargets":
    case "getToolHistoryDetail":
    case "getSessionDiff":
    case "getSessionGitSummary":
    case "duplicatePickleSession":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId };
    case "autocompleteQuery":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, generation: command.generation, lines: command.lines.length, draftRevision: command.draftRevision };
    case "autocompleteApply":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, generation: command.generation, lines: command.lines.length, draftRevision: command.draftRevision, itemChars: command.item.value.length };
    case "rewindSession":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, entryId: command.entryId };
    case "answerExtensionUi":
      return { commandId: command.id, type: command.type, sessionId: command.sessionId, requestId: command.requestId };
    case "answerMainExtensionUi":
      return { commandId: command.id, type: command.type, requestId: command.requestId };
    case "getPiOAuthStatus": case "signInPiOAuth": case "signOutPiOAuth":
      return { commandId: command.id, type: command.type, providerId: command.providerId };
    case "answerPiOAuthPrompt":
      return { commandId: command.id, type: command.type, requestId: command.requestId, promptId: command.promptId, cancelled: command.cancelled ? 1 : 0, valueChars: command.value?.length };
    case "cancelPiOAuth":
      return { commandId: command.id, type: command.type, requestId: command.requestId };
    case "installPackage": case "setupPackage":
    case "removePackage":
    case "updatePackage":
      return { commandId: command.id, type: command.type, sourceChars: command.source.length };
    case "checkPackageUpdates": return { commandId: command.id, type: command.type };
    case "listMcpServers": return { commandId: command.id, type: command.type };
    case "addMcpServer": return { commandId: command.id, type: command.type, name: command.name, pickyScope: command.pickyScope, configChars: command.configJson.length };
    case "updateMcpServer":
      return { commandId: command.id, type: command.type, name: command.name, enabled: command.enabled === undefined ? undefined : (command.enabled ? 1 : 0), pickyScope: command.pickyScope };
    case "removeMcpServer": case "signInMcpServer": case "signOutMcpServer":
      return { commandId: command.id, type: command.type, name: command.name };
    case "inspectPackageConflicts": return { commandId: command.id, type: command.type, sources: command.sources.length };
    case "listPluginResources": return { commandId: command.id, type: command.type, hasFolder: command.cwd ? 1 : 0 };
    case "setPluginResourceEnabled":
      return { commandId: command.id, type: command.type, kind: command.resourceKind, enabled: command.enabled ? 1 : 0, idChars: command.resourceId.length };
    case "setDefaultCwd":
      return { commandId: command.id, type: command.type, cwdChars: command.defaultCwd.length };
    case "setMainAgentModel":
      return { commandId: command.id, type: command.type, modelPatternChars: command.mainAgentModelPattern.length };
    case "setDisabledBuiltinTools":
      return { commandId: command.id, type: command.type, count: command.disabledBuiltinTools.length };
    case "setMainAgentTTSEnabled":
      return { commandId: command.id, type: command.type, enabled: command.enabled ? 1 : 0 };
    case "getUsageLimits":
      return { commandId: command.id, type: command.type, force: command.force ? 1 : 0 };
    case "controlMainTask":
      return { commandId: command.id, type: command.type, taskId: command.taskId, action: command.action };
    case "resolveMainDelegation":
      return { commandId: command.id, type: command.type, decisionId: command.decisionId, choice: command.choice };
    case "setMainTaskModelPresets":
      return { commandId: command.id, type: command.type, tiers: Object.keys(command.taskModelPresets).length };
    case "getMainTaskModelPresets":
      return { commandId: command.id, type: command.type };
    case "getHubStatistics":
    case "resetHubStatistics":
    case "configureHubStatistics":
      return { commandId: command.id, type: command.type, classificationEnabled: command.type === "configureHubStatistics" ? (command.classificationEnabled ? 1 : 0) : undefined };
    case "listPickles":
    case "listDockGroups":
    case "listMainMessages":
    case "listMainAgentModels":
    case "resetMainAgent":
    case "abortMainAgent":
    case "reloadPlugins":
    case "reloadPiAuthentication":
      return { commandId: command.id, type: command.type };
    case "setMainAgentThinkingLevel":
      return { commandId: command.id, type: command.type, mainAgentThinkingLevel: command.mainAgentThinkingLevel };
    case "setMainAgentFastMode":
      return { commandId: command.id, type: command.type, enabled: command.enabled ? 1 : 0 };
    // The name is user-chosen text, so the log carries its size only.
    case "setMainAgentDisplayName":
      return { commandId: command.id, type: command.type, nameChars: command.mainAgentDisplayName.length };
  }
}

function pluginResourceEventLogFields(
  event: Extract<EventEnvelope, { type: "pluginResourceList" | "pluginResourceOperationCompleted" }>,
): Record<string, string | number | undefined> {
  if (event.type === "pluginResourceOperationCompleted") {
    return { eventId: event.id, type: event.type, requestId: event.requestId, ok: event.ok ? 1 : 0, errorCode: event.errorCode };
  }
  return {
    eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, live: event.live ? 1 : 0,
    resources: event.resources.length, folderResources: event.folder?.resources.length,
  };
}

// eslint-disable-next-line complexity -- This exhaustive protocol projection intentionally mirrors every event variant without executing behavior.
function eventLogFields(event: EventEnvelope): Record<string, string | number | undefined> {
  switch (event.type) {
    case "asyncControlContext": return { eventId: event.id, type: event.type, requestId: event.requestId, sessionId: event.sessionId };
    case "asyncTaskCommandResult": return { eventId: event.id, type: event.type, requestId: event.result.requestId, sessionId: event.result.sessionId };
    case "hello": return { eventId: event.id, type: event.type };
    case "quickReply": return { eventId: event.id, type: event.type, contextId: event.contextId, textChars: event.text.length, originSource: event.originSource, replyKind: event.replyKind, sessionId: event.sessionId };
    case "mainTurnSettled": return { eventId: event.id, type: event.type, contextId: event.contextId };
    case "mainNarrationChunk": return { eventId: event.id, type: event.type, contextId: event.contextId, textChars: event.text.length, originSource: event.originSource, replyKind: event.replyKind, sessionId: event.sessionId };
    case "mainVisualNarrationSegmentPrepared":
      return { eventId: event.id, type: event.type, contextId: event.identity.contextId, turnToken: event.identity.turnToken, ordinal: event.identity.ordinal, visualKind: event.visual.kind };
    case "mainVisualNarrationSegmentSentence":
      return { eventId: event.id, type: event.type, contextId: event.identity.contextId, turnToken: event.identity.turnToken, ordinal: event.identity.ordinal, sentenceIndex: event.index, textChars: event.text.length };
    case "mainVisualNarrationSegmentCommitted":
      return { eventId: event.id, type: event.type, contextId: event.identity.contextId, turnToken: event.identity.turnToken, ordinal: event.identity.ordinal, sentenceCount: event.sentenceCount, textChars: event.text?.length ?? 0 };
    case "mainMessagesSnapshot": return { eventId: event.id, type: event.type, messages: event.messages.length };
    case "mainMessageAppended":
      return { eventId: event.id, type: event.type, role: event.message.role, textChars: event.message.text.length };
    case "mainAgentModelsSnapshot": return { eventId: event.id, type: event.type, models: event.models.length };
    case "sessionRuntimeOptionsSnapshot": return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, models: event.models.length, thinkingLevels: event.thinkingLevels.length };
    case "mainActivityUpdated":
      return { eventId: event.id, type: event.type, kind: event.activity?.kind, tool: event.activity?.toolName, status: event.activity?.status };
    case "mainExtensionUiCancelled":
      return { eventId: event.id, type: event.type, requestId: event.requestId };
    case "piOAuthStatus":
      return { eventId: event.id, type: event.type, requestId: event.requestId, providerId: event.providerId, configured: event.configured ? 1 : 0 };
    case "piOAuthUrlRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, providerId: event.providerId, hasUserCode: event.userCode ? 1 : 0 };
    case "piOAuthPromptRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, providerId: event.providerId, promptId: event.promptId, promptType: event.promptType, options: event.options?.length };
    case "piAuthenticationReloaded":
      return { eventId: event.id, type: event.type, requestId: event.requestId, reloadedHandles: event.reloadedHandleCount };
    case "mainAgentSessionInfoUpdated":
      return { eventId: event.id, type: event.type, hasSessionFile: event.sessionFilePath ? 1 : 0, hasCwd: event.cwd ? 1 : 0 };
    case "pickleSessionsSnapshot": return { eventId: event.id, type: event.type, commandId: event.commandId, sessions: event.sessions.length };
    case "pickleSessionUpdated": return { eventId: event.id, type: event.type, commandId: event.commandId, sessionId: event.session.id, status: event.session.status };
    case "sessionProjectionTransaction": case "sessionProjectionSnapshot":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, revision: event.revision };
    case "sessionProjectionBootstrapComplete": return { eventId: event.id, type: event.type, epoch: event.epoch, bootstrapId: event.bootstrapId, sessionCount: event.sessionIds.length };
    case "sessionResourcesReloaded":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId };
    case "pluginsReloaded":
      return { eventId: event.id, type: event.type, requestId: event.requestId, pickyReloaded: event.pickyReloaded ? 1 : 0, pickleReloadedCount: event.pickleReloadedCount, pickleAbortedCount: event.pickleAbortedCount, pickleDeferredCount: event.pickleDeferredCount, failedCount: event.failedCount ?? 0 };
    case "hubStatisticsResult":
      return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, records: event.snapshot?.records.length, samples: event.snapshot?.usageSamples.length, errorChars: event.errorMessage?.length };
    case "usageLimitsResult":
      return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, providers: event.snapshot?.providers.length, errorChars: event.errorMessage?.length ?? undefined };
    case "mainTasksUpdated":
      return { eventId: event.id, type: event.type, tasks: event.tasks.length, decisions: event.decisions.length };
    case "mainTaskModelPresets":
      return { eventId: event.id, type: event.type, commandId: event.commandId, automatic: event.automatic ? 1 : 0 };
    case "mcpServerList": return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, servers: event.servers.length, configErrors: event.configErrors.length };
    case "mcpServerOperationCompleted":
      return { eventId: event.id, type: event.type, requestId: event.requestId, operation: event.operation, name: event.name, ok: event.ok ? 1 : 0, errorCode: event.errorCode };
    case "packageUpdatesAvailable": return { eventId: event.id, type: event.type, commandId: event.commandId, sources: event.sources.length };
    case "packageConflicts": return { eventId: event.id, type: event.type, commandId: event.commandId, conflicts: event.conflicts.length, failed: event.failed ? 1 : 0 };
    case "packageOperationProgress":
      return { eventId: event.id, type: event.type, requestId: event.requestId, operation: event.operation, sourceChars: event.source.length, messageChars: event.message.length };
    case "packageOperationCompleted":
      return { eventId: event.id, type: event.type, requestId: event.requestId, operation: event.operation, sourceChars: event.source.length, ok: event.ok ? 1 : 0, errorChars: event.errorMessage?.length };
    case "pluginResourceList": case "pluginResourceOperationCompleted": return pluginResourceEventLogFields(event);
    case "toolHistoryDetailResult": return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, status: event.status, textChars: event.text?.length };
    case "mainExtensionUiRequested": case "extensionUiRequest":
      return { eventId: event.id, type: event.type, sessionId: event.request.sessionId, requestId: event.request.id, method: event.request.method };
    case "pointerOverlayRequested":
      return { eventId: event.id, type: event.type, requestId: event.request.id, screenId: event.request.screenId };
    case "annotationOverlayRequested":
      return { eventId: event.id, type: event.type, requestId: event.request.id, screenId: event.request.screenId, mode: event.request.mode, annotations: event.request.annotations.length };
    case "pickleHandoffRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, contextId: event.context.id, titleChars: event.title?.length ?? 0, instructionChars: event.instructions?.length ?? 0, empty: event.empty === true ? 1 : 0, cwd: event.cwd };
    case "pickleBridgeRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, operation: event.operation, sessionId: event.sessionId, textChars: event.text?.length, promptChars: event.prompt?.length, cwd: event.cwd };
    case "externalEntryRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, kind: event.kind, textChars: event.text?.length, titleChars: event.title?.length, instructionChars: event.instructions?.length, cwd: event.cwd };
    case "externalEntryAck":
      return { eventId: event.id, type: event.type, commandId: event.commandId, kind: event.kind, sessionId: event.sessionId, contextId: event.contextId, errorChars: event.errorMessage?.length };
    case "externalEntryAccepted":
      return { eventId: event.id, type: event.type, commandId: event.commandId, kind: event.kind, sessionId: event.sessionId, contextId: event.contextId, group: event.group };
    case "dockGroupsRequested": return { eventId: event.id, type: event.type, requestId: event.requestId };
    case "dockGroupsSnapshot":
      return { eventId: event.id, type: event.type, groups: event.groups.length };
    case "pickySettingsRequested": return { eventId: event.id, type: event.type, requestId: event.requestId, action: event.action, key: event.key, caller: event.caller };
    case "debugAppRequested": return { eventId: event.id, type: event.type, requestId: event.requestId, commandId: event.commandId, action: event.action, textChars: event.text?.length };
    case "debugAppResult": return { eventId: event.id, type: event.type, commandId: event.commandId, requestId: event.requestId, resultKeys: Object.keys(event.result).length };
    case "debugTrace": return { eventId: event.id, type: event.type, commandId: event.commandId, instanceId: event.instanceId, records: event.records.length, nextSequence: event.nextSequence, truncated: event.truncated ? 1 : 0 };
    case "pushToTalkControlRequested":
      return { eventId: event.id, type: event.type, requestId: event.requestId, action: event.action };
    case "pushToTalkControlAck":
      return { eventId: event.id, type: event.type, commandId: event.commandId, action: event.action };
    case "slashCommandsSnapshot":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, commands: event.commands.length };
    case "autocompleteCapabilitiesSnapshot":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, generation: event.generation, triggers: event.triggerCharacters.length };
    case "autocompleteSuggestionsSnapshot":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, generation: event.generation, draftRevision: event.draftRevision, suggestions: event.items.length };
    case "autocompleteCompletionApplied":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, generation: event.generation, draftRevision: event.draftRevision, lines: event.lines.length };
    case "rewindTargetsSnapshot":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, targets: event.targets.length };
    case "sessionDiffResult":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, view: event.view, isGitRepo: event.isGitRepo ? 1 : 0, files: event.files.length, errorChars: event.errorMessage?.length };
    case "sessionGitSummaryResult":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, requestId: event.requestId, isGitRepo: event.isGitRepo ? 1 : 0, ahead: event.aheadCount, behind: event.behindCount };
    case "sessionRewound":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, editorTextChars: event.editorText?.length, removedIds: event.removedIds.length };
    case "sessionReplyWritingUpdated":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, writing: event.writing ? 1 : 0 };
    case "sessionToolCallPreparingUpdated":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, preparing: event.preparing ? 1 : 0 };
    case "sessionAutoRetryUpdated":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, attempt: event.retry?.attempt, maxAttempts: event.retry?.maxAttempts, errorCode: event.retry?.errorCode, errorChars: event.retry?.errorMessage.length };
    case "terminalSessionSyncOutcome":
      return { eventId: event.id, type: event.type, sessionId: event.sessionId, baselineFound: event.baselineFound ? 1 : 0, importedMessageCount: event.importedMessageCount };
    case "error":
      return { eventId: event.id, type: event.type, commandId: event.commandId, code: event.code };
    case "cliIdentity":
      return { eventId: event.id, type: event.type, commandId: event.commandId, kind: event.identity.kind };
    case "pickySettingsAck": case "ack":
      return { eventId: event.id, type: event.type, commandId: event.commandId };
  }
}

function protocolSession(session: PickyAgentSession): PickyAgentSessionParsed {
  return PickyAgentSessionSchema.parse(session);
}


