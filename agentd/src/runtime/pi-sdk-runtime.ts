import { AsyncTaskHostBridge } from "./async-task-host-bridge.js";
import { AsyncTaskModelFence } from "./async-task-model-fence.js";
import { ASYNC_PROVIDER_IDS } from "./async-provider-ids.js";
import { asyncProviderLoaderOptions, composeAsyncProviderLoader, noInstallProviderSettings, ordinaryExtensionBus } from "./qualified-async-providers.js";
import {
type AgentSessionServices,
type CreateAgentSessionRuntimeFactory,
type CreateAgentSessionServicesOptions,
DefaultResourceLoader,
type InlineExtension,
type ToolDefinition,
createAgentSessionFromServices,
createAgentSessionRuntime,
createAgentSessionServices,
createEventBus,
getAgentDir,
SessionManager,
SettingsManager
} from "@earendil-works/pi-coding-agent";
import type { BuiltPrompt } from "../prompt-builder.js";
import { type DialogMethod } from "../runtime/extension-ui-bridge.js";
import type { AgentRuntime,RuntimeCreateOptions,RuntimeEvent,RuntimeGlobalModelScopeChange,RuntimeModelOption,RuntimeSessionHandle,ThinkingLevel } from "./types.js";
import { PiInputRewriteObserver } from "./pi-input-rewrite-observer.js";
import { instrumentProviderStreamTiming } from "./provider-stream-timing.js";
import { instrumentPromptCacheDiagnostics } from "./prompt-cache-diagnostics.js";
import { waitOutOfflineModelRequests } from "./offline-model-wait.js";
import { applyMainAgentNetworkPolicy } from "./main-agent-network-policy.js";
import { applyMainAgentPromptCacheRetention } from "./main-agent-prompt-cache.js";
import { trackPromptCacheLifetime, type PromptCacheWrite } from "./prompt-cache-lifetime.js";
import { promptCacheEvent } from "./vcc-ko-free-compaction.js";
import { logAgentd } from "../local-log.js";
import { openPiSessionForResume } from "./pi-session-resume.js";
import { RuntimeWorkingDirectoryMissingError } from "../domain/working-directory.js";
import {
availableModelsFromServices,modelFromServices,
normalizeModelPattern,
runtimeModelOptionFromModel,scopedModelsFromServices,
synchronizeScopedModelsForCycling,
validateExactModelScope
} from "./pi-model-resolution.js";
import { refreshModelCatalog } from "./pi-model-catalog-refresh.js";
import { PiGlobalSettingsCASStorage } from "./pi-global-settings-cas-storage.js";
import {
branchTranscriptFromEntries
} from "./pi-sdk-runtime-helpers.js";
import { writeFilePathFromRawArgs } from "./write-file-path.js";
import { PiSdkRuntimeSession } from "./pi-sdk-runtime-session.js";
import { keepPickyImageInputEnabled } from "./picky-image-input-policy.js";
import { createPickyCliCallerBinding, createPickyCliContextExtension } from "./picky-cli-context.js";
import { pickyMcpExtensions, type PickyMcpRuntimeTarget } from "./picky-mcp.js";
import { createPickyConnectorsExtension } from "./picky-connectors-extension.js";
import { createPickyInboxExtension } from "./picky-inbox-extension.js";
import { createPickyAutoNameExtension } from "./picky-auto-name-extension.js";
import { createPickyMemoryExtension, type PickyMemoryAccess } from "./picky-memory-extension.js";
import { withoutReplacedExtensions } from "./replaced-extensions.js";
import type { PickleTitleSource } from "../domain/pickle-title.js";
import { createPickyGithubExtension } from "./picky-github-extension.js";
import type { GithubFollowAccess } from "../domain/github-follow.js";
import type { InboxAccess } from "../domain/inbox.js";
import type { VaultAccess } from "../domain/vault.js";
import { createPickyVaultExtension } from "./picky-vault-extension.js";
import type { ConnectorsAccess } from "../features/connectors/access.js";
import { PickyFastModeSwitch } from "./picky-fast-mode-extension.js";
import { createPickySystemPromptExtension } from "./picky-system-prompt-extension.js";
import { cronExtensions } from "./picky-cron-extension.js";
import { queryCronSessionDelegate } from "../domain/cron-session-delegate.js";

function connectorExtensions(access: ConnectorsAccess | undefined): InlineExtension[] {
  return access ? [createPickyConnectorsExtension(access)] : [];
}

function inboxExtensions(access: InboxAccess | undefined, sessionId: string): InlineExtension[] {
  return access ? [createPickyInboxExtension(access, sessionId)] : [];
}

function vaultExtensions(access: VaultAccess | undefined, sessionId: string): InlineExtension[] {
  return access ? [createPickyVaultExtension(access, sessionId)] : [];
}

function githubExtensions(access: GithubFollowAccess | undefined, sessionId: string): InlineExtension[] {
  return access ? [createPickyGithubExtension(access, sessionId)] : [];
}

function autoNameExtensions(source: PickleTitleSource | undefined, sessionId: string): InlineExtension[] {
  return source ? [createPickyAutoNameExtension(source, sessionId)] : [];
}

function memoryExtensions(access: PickyMemoryAccess | undefined, sessionId: string): InlineExtension[] {
  return access ? [createPickyMemoryExtension(access, sessionId)] : [];
}

// Re-exported so existing importers keep working.
export { branchTranscriptFromEntries, writeFilePathFromRawArgs };

// This is a deliberately narrow host-extension contract. Each PiSdkRuntime handle
// owns a separate EventBus, so a PTT pause can never affect another Pickle.
export const PICKY_EXTERNAL_DELIVERY_PAUSE_STATE_CHANNEL = "picky.external-delivery.pause-state";
export const PICKY_EXTERNAL_DELIVERY_PAUSE_QUERY_CHANNEL = "picky.external-delivery.pause-query";

export interface PiSdkRuntimeOptions {
  agentDir?: string;
  asyncProviderPaths?: string[];
  asyncAdmissionDrain?: boolean | (() => boolean);
  asyncProvidersQualified?: boolean;
  createRuntime?: typeof createAgentSessionRuntime;
  createServices?: typeof createAgentSessionServices;
  createSessionFromServices?: typeof createAgentSessionFromServices;
  getAgentDir?: typeof getAgentDir;
  resourceLoaderOptions?: CreateAgentSessionServicesOptions["resourceLoaderOptions"];
  customTools?: ToolDefinition[];
  thinkingLevel?: ThinkingLevel;
  modelPattern?: string;
  disableBlockingDialogs?: boolean;
  allowedBlockingDialogMethods?: readonly DialogMethod[];
  /** Connects the MCP servers from Pi's `mcp.json` that this runtime is in scope for. */
  mcpTarget?: PickyMcpRuntimeTarget;
  /** Google tools for the services the user connected. Absent: no connector tools. */
  connectors?: ConnectorsAccess;
  /** The mailbox tools (`inbox_post`, `inbox`), bound to each handle's session. Absent: no mailbox tools. */
  inbox?: InboxAccess;
  /** The Vault tools (`vault_list`, `vault_http_request`), bound to each handle's session. The main agent and Pickles only, never a Task's worker. Absent: no Vault tools. */
  vault?: VaultAccess;
  /** The pull request tools (`pr_follow`, `pr_unfollow`), bound to each handle's session. Pickles only. Absent: no pull request tools. */
  github?: GithubFollowAccess;
  /** Names an unnamed Pickle from its first message (Settings > Pickle names). Pickles only. Absent: no naming. */
  pickleTitles?: PickleTitleSource;
  /** The memory tools and the memory index of every turn (`picky-memory-extension.ts`). Absent: no memory. */
  memory?: PickyMemoryAccess;
  /** Shortens the stream idle timeout and retry backoff for a conversation the user is watching. */
  mainAgentNetworkPolicy?: boolean;
  /** Asks providers for their long prompt-cache lifetime so a pause between turns does not rewrite the prefix. */
  longPromptCacheRetention?: boolean;
}

function requiredAsyncProviders(paths: string[] | undefined): string[] { return paths ? [...ASYNC_PROVIDER_IDS] : []; }

async function prepareAsyncProviderResources(paths: string[] | undefined, base: CreateAgentSessionServicesOptions["resourceLoaderOptions"], cwd: string, agentDir: string) {
  if (!paths) return { settingsManager: undefined, providerOptions: {}, refresh: undefined };
  const { settingsManager, refresh } = await noInstallProviderSettings(cwd, agentDir);
  const providerOptions = await asyncProviderLoaderOptions(paths, cwd, agentDir, settingsManager, base?.additionalExtensionPaths);
  return { settingsManager, providerOptions: {
    ...providerOptions,
    extensionsOverride: (result: Parameters<NonNullable<typeof providerOptions.extensionsOverride>>[0]) =>
      providerOptions.extensionsOverride!(base?.extensionsOverride?.(result) ?? result),
  }, refresh };
}

/** Request-time adjustments Picky makes to each Pi session's services without touching the user's Pi settings. */
function applyPickyServiceOverrides(
  services: AgentSessionServices,
  sessionId: string,
  mainAgentThinkingLevel?: () => ThinkingLevel | undefined,
  longPromptCacheRetention?: boolean,
  onNetworkWait?: (errorMessage: string) => void,
  onPromptCacheWrite?: (write: PromptCacheWrite) => void,
  onModelRequest?: (event: Extract<RuntimeEvent, { type: "model_request" }>) => void,
): void {
  keepPickyImageInputEnabled(services.settingsManager);
  // Innermost of all: the cache lifetime depends on the retention the outer wrappers settle on.
  if (onPromptCacheWrite) trackPromptCacheLifetime(services.modelRuntime, onPromptCacheWrite);
  // Innermost: it sees the retention the wrappers above it chose and each attempt the offline wait repeats.
  instrumentPromptCacheDiagnostics(services.modelRuntime, { sessionId });
  instrumentProviderStreamTiming(services.modelRuntime, { sessionId, ...(onModelRequest ? { onRequestPhase: (phase) => onModelRequest({ type: "model_request", ...phase }) } : {}) });
  // Installed after the timing wrapper so it sits outside it: each attempt is timed, the offline wait is not.
  waitOutOfflineModelRequests(services.modelRuntime, { sessionId, ...(onNetworkWait ? { onWaiting: onNetworkWait } : {}) });
  if (mainAgentThinkingLevel) applyMainAgentNetworkPolicy(services.settingsManager, mainAgentThinkingLevel);
  if (longPromptCacheRetention) applyMainAgentPromptCacheRetention(services.modelRuntime);
}

/** Read per request: the user can change the main agent's reasoning level mid-session. */
function liveThinkingLevelReader(
  enabled: boolean | undefined,
  session: () => { readonly thinkingLevel: ThinkingLevel } | undefined,
  initial: ThinkingLevel | undefined,
): (() => ThinkingLevel | undefined) | undefined {
  return enabled ? () => session()?.thinkingLevel ?? initial : undefined;
}

export class PiSdkRuntime implements AgentRuntime {
  private thinkingLevel?: ThinkingLevel;
  private modelPattern?: string;
  private customTools: ToolDefinition[];
  // One PiSdkRuntime owns the primary Pi settings manager. Queue the complete
  // reload/CAS/write/flush transaction so two popovers cannot both accept the
  // same revision between their independent reloads.
  private globalModelScopeWriteChain: Promise<void> = Promise.resolve();

  constructor(private readonly options: PiSdkRuntimeOptions = {}) {
    this.thinkingLevel = options.thinkingLevel;
    this.modelPattern = normalizeModelPattern(options.modelPattern);
    this.customTools = options.customTools ?? [];
  }

  setThinkingLevel(level: ThinkingLevel): void {
    this.thinkingLevel = level;
  }

  /// Replace the customTools list used at the next session creation. Existing
  /// sessions keep their original tools until the supervisor aborts and resets
  /// the main handle.
  setCustomTools(tools: ToolDefinition[]): void {
    this.customTools = tools;
  }

  setModelPattern(pattern?: string): boolean {
    const next = normalizeModelPattern(pattern);
    const changed = this.modelPattern !== next;
    this.modelPattern = next;
    return changed;
  }

  async listAvailableModels(options: { cwd?: string } = {}): Promise<RuntimeModelOption[]> {
    const services = await this.createServices(options.cwd);
    const available = await availableModelsFromServices(services);
    return available.map(runtimeModelOptionFromModel);
  }

  async setGlobalModelScope(change: RuntimeGlobalModelScopeChange): Promise<void> {
    const write = this.globalModelScopeWriteChain.then(() => this.persistGlobalModelScope(change));
    // A rejected mutation must not poison the queue for the next user action.
    this.globalModelScopeWriteChain = write.catch(() => {});
    return await write;
  }

  private async persistGlobalModelScope(change: RuntimeGlobalModelScopeChange): Promise<void> {
    const agentDir = this.options.agentDir ?? (this.options.getAgentDir ?? getAgentDir)();
    const patterns = change.mode === "all" ? undefined : validateExactModelScope(change.patterns ?? []);
    await new PiGlobalSettingsCASStorage(agentDir).setEnabledModels(change.expectedRevision, patterns);
  }

  private async createServices(cwd?: string): Promise<AgentSessionServices> {
    const createServices = this.options.createServices ?? createAgentSessionServices;
    const agentDir = this.options.agentDir ?? (this.options.getAgentDir ?? getAgentDir)();
    const services = await createServices({ cwd: cwd ?? process.cwd(), agentDir, resourceLoaderOptions: this.options.resourceLoaderOptions });
    await refreshModelCatalog(services);
    return services;
  }

  async create(prompt: BuiltPrompt, options: RuntimeCreateOptions): Promise<RuntimeSessionHandle> {
    logAgentd("pi runtime create", { sessionId: options.sessionId, cwd: options.cwd, promptChars: prompt.text.length, images: prompt.imagePaths?.length ?? 0 });
    const handle = await this.createHandle(options);
    const sessionName = options.sessionName?.trim();
    if (sessionName) handle.setInitialSessionName(sessionName);
    handle.scheduleInitialPrompt(prompt);
    return handle;
  }

  async prewarm(options: RuntimeCreateOptions): Promise<RuntimeSessionHandle> {
    logAgentd("pi runtime prewarm", { sessionId: options.sessionId, cwd: options.cwd });
    const handle = await this.createHandle(options);
    setTimeout(() => handle.reportDiagnostics(), 0);
    return handle;
  }

  async resume(sessionFilePath: string, options: RuntimeCreateOptions): Promise<RuntimeSessionHandle> {
    logAgentd("pi runtime resume", { sessionId: options.sessionId, cwd: options.cwd, sessionFilePath });
    const handle = await this.createHandle({ ...options, sessionFilePath }).catch((error: unknown) => {
      throw workingDirectoryMissing(error) ?? error;
    });
    setTimeout(() => handle.reportDiagnostics(), 0);
    return handle;
  }

  /** Read when a model-less session reloads its credentials: the main agent's pattern can change after creation. */
  private configuredModelPattern(options: RuntimeCreateOptions): string | undefined {
    return options.modelPattern === undefined ? this.modelPattern : options.modelPattern ?? undefined;
  }

  private async createHandle(options: RuntimeCreateOptions & { sessionFilePath?: string }): Promise<PiSdkRuntimeSession> {
    const modelPattern = options.modelPattern === undefined ? this.modelPattern : options.modelPattern ?? undefined;
    const thinkingLevel = options.thinkingLevel === undefined ? this.thinkingLevel : options.thinkingLevel ?? undefined;
    const cwd = options.cwd ?? process.cwd();
    const sessionId = options.sessionId ?? "picky-pi-session";
    // Identity for `picky` CLI calls this session makes. Scoped to the handle, never to the
    // process: one primary daemon hosts the main agent and in-process Pickles side by side.
    const cliCallerBinding = createPickyCliCallerBinding(sessionId);
    let sessionHandle: PiSdkRuntimeSession | undefined;
    const externalDeliveryEventBus = createEventBus();
    const asyncTasks = options.asyncTaskHost ? new AsyncTaskHostBridge(externalDeliveryEventBus, sessionId, options.asyncTaskHost, (event) => sessionHandle?.emitAsyncTaskEvent(event), 5_000, this.options.asyncAdmissionDrain, this.options.asyncProvidersQualified, requiredAsyncProviders(this.options.asyncProviderPaths)) : undefined;
    const asyncFence = asyncTasks ? new AsyncTaskModelFence(asyncTasks, (event) => sessionHandle?.emitAsyncTaskEvent(event), (data) => externalDeliveryEventBus.emit("pi.async-tasks.v1", data)) : undefined;
    let externalDeliveryPaused = false;
    externalDeliveryEventBus.on(PICKY_EXTERNAL_DELIVERY_PAUSE_QUERY_CHANNEL, () => { externalDeliveryEventBus.emit(PICKY_EXTERNAL_DELIVERY_PAUSE_STATE_CHANNEL, { paused: externalDeliveryPaused }); });
    const setExternalDeliveryPaused = (paused: boolean): void => { externalDeliveryPaused = paused; externalDeliveryEventBus.emit(PICKY_EXTERNAL_DELIVERY_PAUSE_STATE_CHANNEL, { paused }); };
    const inputRewriteObserver = new PiInputRewriteObserver((deliveryID, finalText) => {
      sessionHandle?.recordExpectedInputAlias(deliveryID, finalText);
    });
    // Owned by this handle only; the host restores a persisted choice after attach.
    const fastMode = new PickyFastModeSwitch();
    const createServices = this.options.createServices ?? createAgentSessionServices;
    const createSessionFromServices = this.options.createSessionFromServices ?? createAgentSessionFromServices;
    const createRuntimeImpl = this.options.createRuntime ?? createAgentSessionRuntime;
    const agentDir = this.options.agentDir ?? (this.options.getAgentDir ?? getAgentDir)();
    const customTools = this.customTools;

    let liveSession: { readonly thinkingLevel: ThinkingLevel; readonly extensionRunner: { getRegisteredCommands(): Array<{ name: string }> } } | undefined;
    const mainAgentThinkingLevel = liveThinkingLevelReader(this.options.mainAgentNetworkPolicy, () => liveSession, thinkingLevel);
    const createRuntime: CreateAgentSessionRuntimeFactory = async ({ cwd: runtimeCwd, sessionManager, sessionStartEvent }) => {
      // Pi re-enters this factory for the initial session and for every replacement (/new,
      // resume, fork, import), so it is the one place that always sees the Pi session a caller
      // context must name. An extension reload does not come through here, which is exactly why
      // a reload keeps the identity a running command was already given.
      cliCallerBinding.bindPiSession(sessionManager.getSessionId());
      // Packages Picky replaced with its own features stay out of Picky's sessions (`replaced-extensions.ts`).
      const resourceLoaderOptions = withoutReplacedExtensions(this.options.resourceLoaderOptions);
      const { settingsManager, providerOptions, refresh } = await prepareAsyncProviderResources(this.options.asyncProviderPaths, resourceLoaderOptions, runtimeCwd, agentDir);
      const ordinaryBus = this.options.asyncProviderPaths ? ordinaryExtensionBus(externalDeliveryEventBus) : externalDeliveryEventBus;
      const mcpFactories = this.options.mcpTarget ? await pickyMcpExtensions(this.options.mcpTarget, agentDir) : [];
      // The rewrite observer must be the last `input` handler to see every transform. The composed
      // loader runs owned providers after ordinary extensions, so it ends whichever loader runs last.
      const loadsOwnedProviders = refresh !== undefined && settingsManager !== undefined;
      const ordinaryFactories = [createPickySystemPromptExtension(), ...(resourceLoaderOptions?.extensionFactories ?? []), ...mcpFactories, ...connectorExtensions(this.options.connectors), ...inboxExtensions(this.options.inbox, sessionId), ...vaultExtensions(this.options.vault, sessionId), ...githubExtensions(this.options.github, sessionId), ...autoNameExtensions(this.options.pickleTitles, sessionId), ...memoryExtensions(this.options.memory, sessionId), ...cronExtensions(agentDir), fastMode.extension, createPickyCliContextExtension(cliCallerBinding), ...(loadsOwnedProviders ? [] : [inputRewriteObserver.inlineExtension])];
      const normalOptions = {
        ...resourceLoaderOptions, ...providerOptions,
        eventBus: ordinaryBus,
        extensionFactories: this.options.asyncProviderPaths ? ordinaryFactories : [...ordinaryFactories, ...(asyncFence ? [asyncFence.inlineExtension] : [])],
      };
      const services = await createServices({
        ...(settingsManager ? { settingsManager } : {}),
        cwd: runtimeCwd, agentDir, resourceLoaderOptions: normalOptions,
      });
      if (loadsOwnedProviders) {
        // SDK factories capture their loader's runtime. Load the owned extensions
        // separately with the real bus, then bind both runtimes through one public
        // ResourceLoader. Ordinary resources continue to come from the normal loader.
        const ownedOptions = {
          noExtensions: true, additionalExtensionPaths: this.options.asyncProviderPaths ?? [],
          noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
          eventBus: externalDeliveryEventBus,
          extensionFactories: [...(asyncFence ? [asyncFence.inlineExtension] : []), inputRewriteObserver.inlineExtension],
        };
        const ownedServices = await createServices({ cwd: runtimeCwd, agentDir, settingsManager,
          modelRuntime: services.modelRuntime, resourceLoaderOptions: ownedOptions });
        const makeLoaders = async (): Promise<[DefaultResourceLoader, DefaultResourceLoader]> => {
          await refresh();
          const current = await asyncProviderLoaderOptions(this.options.asyncProviderPaths ?? [], runtimeCwd, agentDir, settingsManager, resourceLoaderOptions?.additionalExtensionPaths);
          const ordinary = new DefaultResourceLoader({ cwd: runtimeCwd, agentDir, settingsManager,
            ...resourceLoaderOptions, ...current,
            extensionsOverride: base => current.extensionsOverride!(resourceLoaderOptions?.extensionsOverride?.(base) ?? base),
            eventBus: ordinaryBus, extensionFactories: ordinaryFactories });
          const owned = new DefaultResourceLoader({ cwd: runtimeCwd, agentDir, settingsManager, ...ownedOptions });
          await ordinary.reload();
          await owned.reload();
          return [ordinary, owned];
        };
        services.resourceLoader = composeAsyncProviderLoader(services.resourceLoader, ownedServices.resourceLoader, makeLoaders);
        // Keep Pi's model/preference writes on the ordinary file-backed manager.
        services.settingsManager = SettingsManager.create(runtimeCwd, agentDir);
        services.diagnostics.push(...ownedServices.diagnostics);
      }
      applyPickyServiceOverrides(services, sessionId, mainAgentThinkingLevel, this.options.longPromptCacheRetention, (errorMessage) => sessionHandle?.reportNetworkWait(errorMessage), (write) => sessionHandle?.reportPromptCache(promptCacheEvent(write, liveSession)), (event) => sessionHandle?.reportModelRequest(event));
      await refreshModelCatalog(services);
      // Picky defaults establish only a brand-new Pickle. Pi transcript restoration
      // is authoritative when resuming, including its model and thinking level.
      const appliesNewPickleDefaults = options.sessionFilePath === undefined;
      const fixedModel = appliesNewPickleDefaults
        ? await modelFromServices(services, modelPattern)
        : undefined;
      // Resolve Pi's effective scope independently of Picky's fresh-session
      // default. A fixed initial model must not shrink later model cycling.
      const scopedModels = await scopedModelsFromServices(services);
      const sessionResult = await createSessionFromServices({
        services,
        sessionManager,
        sessionStartEvent,
        customTools,
        ...(appliesNewPickleDefaults && thinkingLevel ? { thinkingLevel } : {}),
        // Explicitly pass [] for Pi's all-model semantics. This prevents a
        // fresh Picky default from becoming an accidental one-model scope.
        ...(appliesNewPickleDefaults ? { scopedModels } : {}),
        ...(fixedModel ? { model: fixedModel } : {}),
      });
      liveSession = sessionResult.session;
      synchronizeScopedModelsForCycling(sessionResult.session, scopedModels);
      return { ...sessionResult, services, diagnostics: services.diagnostics };
    };

    const runtime = await createRuntimeImpl(createRuntime, {
      cwd,
      agentDir,
      sessionManager: options.sessionFilePath ? openPiSessionForResume(options.sessionFilePath, cwd) : SessionManager.create(cwd),
      // A host-created handle for an existing JSONL is a documented Pi resume,
      // not a new startup. Extensions such as cron use this event to transfer a
      // same-process draining lease to the successor without opening a second
      // writer for the transcript.
      ...(options.sessionFilePath ? {
        sessionStartEvent: {
          type: "session_start" as const,
          reason: "resume" as const,
          previousSessionFile: options.sessionFilePath,
        },
      } : {}),
    }).catch((error: unknown) => {
      // A session that never came up emits no `session_shutdown`, so retire the caller binding here.
      cliCallerBinding.dispose();
      throw error;
    });

    const handle = Object.assign(new PiSdkRuntimeSession(
      sessionId,
      runtime,
      options.sessionFilePath === undefined ? thinkingLevel : undefined,
      {
        disableBlockingDialogs: this.options.disableBlockingDialogs ?? false,
        allowedBlockingDialogMethods: this.options.allowedBlockingDialogMethods,
      },
      inputRewriteObserver,
      setExternalDeliveryPaused,
      asyncTasks,
      asyncFence,
      fastMode, () => this.configuredModelPattern(options),
    ), { cronSessionDelegate: () => queryCronSessionDelegate(externalDeliveryEventBus) }); // the Host holds a sleeping child's cron lease with it
    sessionHandle = handle;
    await handle.bindCurrentSession().catch(async (error) => { await handle.dispose(); throw error; });
    return handle;
  }
}

/**
 * Pi refuses to open a session whose folder is gone with `MissingSessionCwdError`, which its
 * package does not export. Name the cause so Picky can offer recovery instead of a generic failure.
 */
function workingDirectoryMissing(error: unknown): RuntimeWorkingDirectoryMissingError | undefined {
  if (!(error instanceof Error) || error.name !== "MissingSessionCwdError") return undefined;
  const cwd = (error as Error & { issue?: { sessionCwd?: unknown } }).issue?.sessionCwd;
  return typeof cwd === "string" ? new RuntimeWorkingDirectoryMissingError(cwd) : undefined;
}
