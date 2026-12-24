import { DaemonInboxAccess, INBOX_UNAVAILABLE, InboxRequestError, ScheduledJobInboxAccess } from "./application/inbox-access.js";
import { DaemonVaultAccess } from "./application/vault-access.js";
import type { CredentialWriteSettler } from "./application/credential-write-settle.js";
import type { VaultAccess } from "./domain/vault.js";
import { DaemonGithubAccess, GITHUB_UNAVAILABLE, GithubRequestError } from "./application/github-access.js";
import type { GithubAgentOperation, GithubAgentResult, GithubFollowAccess } from "./domain/github-follow.js";
import { MAIN_AGENT_SESSION_ID, type InboxAccess, type InboxAgentOperation, type InboxAgentResult } from "./domain/inbox.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { LoadExtensionsResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { AgentdServer, PICKLE_COMPLETION_UNAVAILABLE, PICKLE_CREATION_UNAVAILABLE, type PickleCreationRequest, type PickleCreationResult } from "./server.js";
import type { PickleCompletionForwardRequest } from "./application/pickle-completion-coordinator.js";
import { defaultPickyAppSupportDir } from "./platform/app-support-dir.js";
import type { CoreSettingsTargets } from "./features/core-settings/apply-core-settings.js";
import { CoreSettingsStore } from "./features/core-settings/core-settings-store.js";
import { defaultCoreSettings } from "./features/core-settings/defaults.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";
import { summarizeArchivedSession } from "./runtime/vcc/archive-summary.js";
import { MockRuntime } from "./runtime/mock-runtime.js";
import { PiSdkRuntime, type PiSdkRuntimeOptions } from "./runtime/pi-sdk-runtime.js";
import type { PickyMemoryAccess } from "./runtime/picky-memory-extension.js";
import { qualifyAsyncProviders } from "./runtime/qualified-async-providers.js";
import { ConservativeMockTaskRouter } from "./task-router.js";
import { createPickyAskUserQuestionTool } from "./runtime/ask-user-question-tool.js";
import { createReportArtifactTool } from "./runtime/report-artifact-tool.js";
import { createReadPickyUserGuideTool, readPickyUserGuide } from "./runtime/user-guide-tool.js";
import { createMainConversationHistoryTool } from "./runtime/main-conversation-history-tool.js";
import { createPickyMainCompactionExtension, summarizeMainSessionFile } from "./runtime/vcc/main-compaction.js";
import { enterFolderAfterResume, moveProcessCwd, stabilizeChildProcessCwd, type ProcessCwdStabilizerResult } from "./process-cwd.js";
import { ThinkingLevelSchema, type ThinkingLevel } from "./protocol.js";
import type { AgentRuntime, RuntimeTextCompleter } from "./runtime/types.js";
import { logAgentd } from "./local-log.js";
import { buildPickyRuntimeContract } from "./domain/picky-runtime-contract.js";
import { PickleNotCreatedError } from "./domain/pickle-creation-outcome.js";
import { DEFAULT_MAIN_AGENT_DISPLAY_NAME, mainAgentDisplayName } from "./domain/main-agent-name.js";
import { createPickyRuntimeContractExtension } from "./runtime/picky-runtime-contract-extension.js";
import { EdgeTTSService } from "./edge-tts-service.js";
import { PiOAuthService } from "./runtime/pi-oauth-service.js";
import { McpServerAdmin } from "./runtime/mcp-server-admin.js";
import { createMcpServerConfigTool, type McpServerConfigToolPort } from "./runtime/mcp-server-config-tool.js";
import { McpServerProposalStore } from "./application/mcp-server-proposals.js";
import { createConnectorsService } from "./features/connectors/compose.js";
import { InProcessConnectorsAccess, RemoteConnectorsAccess, type ConnectorsAccess } from "./features/connectors/access.js";
import { LazyPickleTitles, RemotePickleTitles } from "./features/pickle-titles/access.js";
import { pickleTitleModel } from "./features/pickle-titles/model.js";
import { PickleTitleService } from "./features/pickle-titles/service.js";
import { GatedPickleInputRoutes, LazyPickleInputRoutes, pickleAutoRouteEnabled, RemotePickleInputRoutes } from "./features/pickle-input-routes/access.js";
import { PickleInputRouteService } from "./features/pickle-input-routes/service.js";
import { pickleInputRouteModel } from "./features/pickle-input-routes/model.js";
import { PickleInputRouter, pickleInputRouterPort } from "./application/pickle-input-router.js";
import { PICKLE_INPUT_ROUTE_MAX_TOKENS, type PickleInputRouteSource } from "./domain/pickle-input-route.js";
import { loadBuiltinSubagentRoles } from "./features/subagents/builtin-roles.js";
import { subagentAgentsDir, subagentDisabledFile, subagentRolesFile } from "./features/subagents/paths.js";
import { SubagentRolesService } from "./features/subagents/service.js";
import { SubagentRolesStore } from "./features/subagents/store.js";
import { PICKLE_TITLE_MAX_TOKENS, type PickleTitleSource } from "./domain/pickle-title.js";
import type { ConnectorsService } from "./features/connectors/connectors-service.js";
import { PiSubscriptionCredentials } from "./runtime/pi-subscription-credentials.js";
import { UsageLimitsService } from "./application/usage-limits-service.js";
import { createAccountIdentifier } from "./application/provider-account-identity.js";
import { createProviderAccountStore } from "./runtime/provider-account-store.js";
import { PiTextCompleter, type TextCompletionModelChoice } from "./runtime/pi-text-completer.js";
import { MeetingNotesService } from "./features/meeting-notes/summary-service.js";
import { CANDIDATE_MAX_TOKENS } from "./features/meeting-notes/candidates-prompt.js";
import { createMeetingCalendarReader } from "./features/connectors/google-calendar-events.js";
import { mockMeetingNotesCompleter } from "./features/meeting-notes/mock-completer.js";
import { meetingNotesModel } from "./features/meeting-notes/model.js";
import { PiTextStreamer } from "./runtime/pi-text-streamer.js";
import { VirtualMeetingReplyService } from "./features/virtual-meeting/reply-service.js";
import { mockVirtualMeetingStreamer } from "./features/virtual-meeting/mock-streamer.js";
import { virtualMeetingModel } from "./features/virtual-meeting/model.js";
import { HubStatisticsService } from "./application/hub-statistics-service.js";
import { memoryCleanupUsageJournalPath, memoryCleanupUsageRecorder } from "./application/memory-cleanup-usage-journal.js";
import { estimateUsageCostUsd } from "./runtime/usage-cost-estimator.js";
import { PickleClassifier } from "./application/pickle-classifier.js";
import { MemoryFileStore } from "./features/memory/memory-store.js";
import { MemoryDreamingService } from "./features/memory-dreaming/dreaming-service.js";
import { MemoryDreamingStore } from "./features/memory-dreaming/dreaming-store.js";
import { fileArchiveSources } from "./features/memory-dreaming/archive-sources.js";
import { fileCompactionSources } from "./features/memory-dreaming/compaction-sources.js";
import { memoryProjectIdOfCwd } from "./features/memory-dreaming/project-of-cwd.js";
import { MainTaskService } from "./application/main-task-service.js";
import { MeetingTaskRunner } from "./application/meeting-tasks.js";
import { ScheduledTaskRunner } from "./application/scheduled-tasks.js";
import { MEETING_TASKS_DIRECTORY, SCHEDULED_TASKS_DIRECTORY } from "./domain/task-record.js";
import { MAIN_TASK_MAX_CONCURRENCY } from "./domain/main-task-policy.js";
import { createPickyTaskWorkerFactory, MainTaskEvaluationContext, taskWorkerCommandEnvironment } from "./runtime/task/picky-task-runtime.js";
import { TaskVaultCalls } from "./runtime/task/vault-calls.js";
import { TaskInboxCalls } from "./runtime/task/inbox-calls.js";
import { MainQuestionQueue } from "./application/main-question-queue.js";
import { createMainTaskTool, createPickleDelegationTool, MAIN_TASK_TOOL } from "./runtime/main-task-tools.js";
import { createMainDirectWorkExtension } from "./runtime/main-direct-work-extension.js";
import type { DaemonInstance, PickyContextPacket } from "./protocol.js";
import { hostTextLanguage } from "./host/app-language.js";
import { CHILD_RESUME_ENV, HOST_URL_ENV, LIVE_CHILD_SESSION_IDS_ENV, NEW_PICKLE_NOTIFY_MACOS_ENV, NEW_PICKLE_NOTIFY_MAIN_ENV } from "./host/environment.js";
import { CHILD_IDLE_RELEASE_ENV, CHILD_IDLE_RELEASE_MS, CHILD_VIEW_IDLE_RELEASE_ENV, CHILD_VIEW_IDLE_RELEASE_MS, ChildIdleRelease, parseIdleReleaseMs } from "./application/child-idle-release.js";
import { idleReleaseBlocker, orphanExitBlocker, piSessionFileExists } from "./application/child-idle-eligibility.js";
import { primaryOrphanBlocker } from "./application/orphan-exit.js";
import { isUnfinishedMainTaskStatus } from "./features/main-tasks/schema.js";
import { RequiredPackageScheduler, shouldEnsureRequiredPackages } from "./application/required-package-scheduler.js";

/**
 * Provider sign-in and plan limits, both over the stored accounts. Primary-only. With the mock runtime
 * there are no provider credentials to check: sign-in keeps one account per provider and limits are off.
 */
function createProviderAccountServices(config: Pick<AgentdConfig, "mode" | "useMockRuntime" | "appSupportDir">): {
  serverOptions: { piOAuth?: PiOAuthService; usageLimits?: UsageLimitsService };
  /** What keeps a Pi model runtime for the life of the daemon; shutdown settles their token writes. */
  credentialWriters: CredentialWriteSettler[];
} {
  if (config.mode !== "primary") return { serverOptions: {}, credentialWriters: [] };
  if (config.useMockRuntime) {
    const piOAuth = new PiOAuthService();
    return { serverOptions: { piOAuth }, credentialWriters: [piOAuth] };
  }
  const store = createProviderAccountStore(config.appSupportDir);
  const credentials = new PiSubscriptionCredentials({ accounts: { store } });
  const usageLimits = new UsageLimitsService({ credentials });
  const piOAuth = new PiOAuthService({
    accounts: { store, identify: createAccountIdentifier(), onChanged: () => usageLimits.invalidate() },
  });
  return { serverOptions: { piOAuth, usageLimits }, credentialWriters: [credentials, piOAuth] };
}

export type AgentdMode = "primary" | "child";

export interface AgentdConfig {
  mode: AgentdMode;
  port: number;
  token: string;
  appSupportDir: string;
  defaultCwd: string;
  mainAgentCwd: string;
  mainAgentThinkingLevel: ThinkingLevel;
  mainAgentModelPattern?: string;
  /** Launch-time main-agent display name (`PICKY_MAIN_AGENT_DISPLAY_NAME`); the app re-sends it on connect and on every rename. */
  mainAgentDisplayName?: string;
  pickleThinkingLevel?: ThinkingLevel;
  pickleModelPattern?: string;
  useMockRuntime: boolean;
  /**
   * Mock runtime only (`PICKY_AGENTD_MOCK_ASYNC_TRACKING=1`): a Pickle's runtime reports async tracking with no
   * providers, so archive, release approval, and `commitRuntimeRelease` run for real in a process test.
   */
  mockAsyncTracking?: boolean;
  /** Mock runtime only (`PICKY_AGENTD_MOCK_COMPLETE_TURNS=1`): every turn of every runtime, the main agent's too, ends `completed` shortly after it starts. */
  mockCompleteTurns?: boolean;
  /** Mock runtime only (`PICKY_AGENTD_MOCK_PI_SESSION_FILES=1`): every Pickle's runtime keeps a stand-in Pi session file under the support folder, as Pi does. */
  mockPiSessionFiles?: boolean;
  /** Mock runtime only (`PICKY_AGENTD_MOCK_RESUME=1`): a Pickle's runtime can resume a saved session, refusing a missing folder the way Pi does. */
  mockResume?: boolean;
  /** Mock runtime only (`PICKY_AGENTD_MOCK_CRON_DELEGATE_MODULE`): the module every Pickle's runtime reports as its cron session delegate. */
  mockCronDelegateModule?: string;
  asyncTaskRollout?: "on" | "drain";
  /** Auto-delete archived Pickles past the retention window on load. Off only when the app sends "0". */
  purgeStaleArchivedSessions?: boolean;
  sessionId?: string;
  sessionCwd?: string;
  /** Child only (`PICKY_AGENTD_RESUME`, see host/environment.ts): the session already exists. Such a child never creates its working folder. */
  resumesSession?: boolean;
  /** Child only (`PICKY_NEW_PICKLE_NOTIFY_*`, see host/environment.ts): the notification flags a creation command that names none gets. */
  newPickleNotificationDefaults?: { main: boolean; macOS: boolean } | undefined;
  primaryUrl?: string;
  /** Primary only (`PICKY_AGENTD_HOST_URL`, see host/environment.ts): the Host's session URL, published in the connection file. */
  hostUrl?: string;
  /** Primary only (`PICKY_AGENTD_LIVE_CHILD_SESSION_IDS`, see host/environment.ts): sessions a live child owns, left alone at load. */
  liveChildSessionIds?: ReadonlySet<string>;
  /** Child only (`PICKY_CHILD_IDLE_RELEASE_MS`): quiet time before a child that ran a turn, or was started to create its Pickle, asks to release itself. `0` is off. */
  childIdleReleaseMs?: number;
  /** Child only (`PICKY_CHILD_VIEW_IDLE_RELEASE_MS`): the same for a child only a view or a hint woke. `0` is off. */
  childViewIdleReleaseMs?: number;
}

interface ComposeOverrides {
  runtimeFactory?: (config: AgentdConfig) => AgentRuntime;
  mainRuntimeFactory?: (config: AgentdConfig, supervisorRef: { current?: SessionSupervisor }, currentDefaultCwd: { value: string }) => AgentRuntime | undefined;
  stabilizeCwd?: (targetDir: string) => ProcessCwdStabilizerResult;
  asyncProviderCapsule?: { root: string; lockPath: string };
  /** Builds every Pi SDK runtime (Pickle and main). Tests wrap it to observe the composed options. */
  createPiSdkRuntime?: (options: PiSdkRuntimeOptions) => PiSdkRuntime;
}

interface ComposeResult {
  config: AgentdConfig;
  supervisor: SessionSupervisor;
  server: AgentdServer;
  runtime: AgentRuntime;
  mainRuntime?: AgentRuntime;
  cwdStabilization?: ProcessCwdStabilizerResult;
  currentDefaultCwd: { value: string };
  // Child mode only: exposed so the caller (index.ts) can consume the single-use issuance
  // after `supervisor.load()` rehydrates the scoped session, preventing a replayed `createTask`
  // from minting the same id again and silently overwriting persisted state.
  sessionIdFactory?: () => string;
  pickleClassifier?: PickleClassifier;
  /** Primary daemon with a real main runtime only. Closed on shutdown so workers stop with the daemon. */
  mainTasks?: MainTaskService;
  /** Primary daemon with a real main runtime only: the Tasks that work for meetings. Closed on shutdown like `mainTasks`. */
  meetingTasks?: MeetingTaskRunner | undefined;
  scheduledTasks?: ScheduledTaskRunner | undefined;
  /** Primary daemon only: the settings it owns. */
  coreSettings?: CoreSettingsStore;
  /** Primary daemon with a real runtime only: memory cleanup. `main.ts` starts it once the daemon serves and stops it at shutdown. */
  memoryDreaming?: MemoryDreamingService;
  /** Primary daemon with the real runtime on macOS only: keeps the required Cron package in place. `main.ts` starts it once the daemon serves and stops it at shutdown. */
  requiredPackages?: RequiredPackageScheduler;
  /** What the core settings drive, for startup and for every change. */
  coreSettingsTargets: CoreSettingsTargets;
  /** Called after the reply to `commitRuntimeRelease` is written (`committed`), or its error when the release failed after its fence. The child exits then. */
  onRuntimeReleaseReplied: (listener: (committed: boolean) => void) => void;
  /** Called after the default folder for new Pickles changes. */
  onDefaultCwdChange: (listener: (cwd: string) => void) => void;
  /** Child only: the idle clock. The caller starts it once the daemon serves and stops it at shutdown. */
  childIdle?: ChildIdleRelease;
  /** The first reason this daemon must stay up when no Host owns it (`application/orphan-exit.ts`), or undefined. */
  orphanBlocker: () => string | undefined;
  /** Primary only: what may be writing a refreshed sign-in token. `main.ts` settles them at shutdown. */
  credentialWriters: CredentialWriteSettler[];
}

export function parseAgentdConfig(env: NodeJS.ProcessEnv): AgentdConfig {
  const token = env.PICKY_AGENTD_TOKEN;
  if (!token) throw new Error("PICKY_AGENTD_TOKEN is required");

  const mode = parseAgentdMode(env.PICKY_AGENTD_MODE);
  const sessionId = env.PICKY_AGENTD_SESSION_ID?.trim() || undefined;
  const sessionCwd = env.PICKY_AGENTD_SESSION_CWD?.trim() || undefined;
  assertChildAgentdConfig(mode, sessionId, sessionCwd);

  const initialDefaultCwd = mode === "child"
    ? sessionCwd!
    : (env.PICKY_DEFAULT_CWD ?? process.cwd());

  return {
    mode,
    port: parseAgentdPort(mode, env.PICKY_AGENTD_PORT),
    token,
    appSupportDir: env.PICKY_APP_SUPPORT_DIR ?? defaultPickyAppSupportDir({ env }),
    defaultCwd: initialDefaultCwd,
    mainAgentCwd: env.PICKY_MAIN_AGENT_CWD ?? initialDefaultCwd,
    mainAgentThinkingLevel: parseThinkingLevel(env.PICKY_MAIN_AGENT_THINKING_LEVEL, { fallback: "medium", label: "main" }) ?? "medium",
    mainAgentModelPattern: env.PICKY_MAIN_AGENT_MODEL?.trim() || undefined,
    // An unusable value falls back to the default instead of failing startup; the app's sync repairs it.
    mainAgentDisplayName: mainAgentDisplayName(env.PICKY_MAIN_AGENT_DISPLAY_NAME),
    pickleThinkingLevel: parseThinkingLevel(env.PICKY_PICKLE_THINKING_LEVEL, { label: "pickle" }),
    pickleModelPattern: env.PICKY_PICKLE_MODEL?.trim() || undefined,
    useMockRuntime: env.PICKY_AGENTD_RUNTIME === "mock",
    mockAsyncTracking: env.PICKY_AGENTD_MOCK_ASYNC_TRACKING === "1",
    mockCompleteTurns: env.PICKY_AGENTD_MOCK_COMPLETE_TURNS === "1",
    mockPiSessionFiles: env.PICKY_AGENTD_MOCK_PI_SESSION_FILES === "1",
    mockResume: env.PICKY_AGENTD_MOCK_RESUME === "1",
    ...mockCronDelegateModule(env),
    asyncTaskRollout: parseAsyncTaskRollout(env.PICKY_ASYNC_TASK_ROLLOUT),
    purgeStaleArchivedSessions: env.PICKY_ARCHIVED_PICKLE_AUTO_DELETE !== "0",
    sessionId,
    sessionCwd,
    resumesSession: childResumes(mode, env),
    newPickleNotificationDefaults: childNewPickleNotificationDefaults(mode, env),
    primaryUrl: env.PICKY_AGENTD_PRIMARY_URL?.trim() || undefined,
    hostUrl: primaryOnlyValue(mode, env[HOST_URL_ENV]),
    liveChildSessionIds: mode === "primary" ? parseLiveChildSessionIds(env[LIVE_CHILD_SESSION_IDS_ENV]) : undefined,
    ...childIdleReleaseConfig(mode, env),
  };
}

/** The Host's resume flag, read by a child only. */
function childResumes(mode: AgentdMode, env: NodeJS.ProcessEnv): boolean {
  return mode === "child" && env[CHILD_RESUME_ENV] === "1";
}

/**
 * The user's new-Pickle completion notification defaults the Host handed this child, read by a child only. Absent when the Host
 * told it neither (a resumed session, or a Host that has not heard the settings): a creation command then keeps `false`.
 */
function childNewPickleNotificationDefaults(mode: AgentdMode, env: NodeJS.ProcessEnv): AgentdConfig["newPickleNotificationDefaults"] {
  if (mode !== "child") return undefined;
  const main = env[NEW_PICKLE_NOTIFY_MAIN_ENV];
  const macOS = env[NEW_PICKLE_NOTIFY_MACOS_ENV];
  if (main === undefined && macOS === undefined) return undefined;
  return { main: main === "1", macOS: macOS === "1" };
}

/** The idle release thresholds, read by a child only. */
function childIdleReleaseConfig(mode: AgentdMode, env: NodeJS.ProcessEnv): Pick<AgentdConfig, "childIdleReleaseMs" | "childViewIdleReleaseMs"> {
  if (mode !== "child") return {};
  return {
    childIdleReleaseMs: parseIdleReleaseMs(env[CHILD_IDLE_RELEASE_ENV], CHILD_IDLE_RELEASE_MS),
    childViewIdleReleaseMs: parseIdleReleaseMs(env[CHILD_VIEW_IDLE_RELEASE_ENV], CHILD_VIEW_IDLE_RELEASE_MS),
  };
}

/** A value only the primary reads (a child ignores it, as it ignores a list of live children). Blank is unset. */
function primaryOnlyValue(mode: AgentdMode, value: string | undefined): string | undefined {
  return mode === "primary" ? value?.trim() || undefined : undefined;
}

function parseLiveChildSessionIds(value: string | undefined): ReadonlySet<string> | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = undefined;
  }
  // Starting without the list would let this primary overwrite a live child's files, so a bad value stops startup.
  if (!Array.isArray(parsed) || !parsed.every((id) => typeof id === "string")) {
    throw new Error(`Invalid ${LIVE_CHILD_SESSION_IDS_ENV}: expected a JSON array of session ids`);
  }
  return new Set(parsed);
}

function parseAsyncTaskRollout(value: string | undefined): "on" | "drain" {
  if (!value || value === "on") return "on";
  if (value === "drain") return value;
  throw new Error(`Invalid PICKY_ASYNC_TASK_ROLLOUT: ${JSON.stringify(value)}`);
}

function parseAgentdMode(value: string | undefined): AgentdMode {
  const mode = value?.trim();
  if (mode === undefined || mode === "" || mode === "primary") return "primary";
  if (mode === "child") return "child";
  throw new Error(`Unknown PICKY_AGENTD_MODE: ${JSON.stringify(mode)} (expected "primary" | "child")`);
}

function assertChildAgentdConfig(mode: AgentdMode, sessionId: string | undefined, sessionCwd: string | undefined): void {
  if (mode !== "child") return;
  if (!sessionId) throw new Error("PICKY_AGENTD_SESSION_ID is required in child mode");
  if (!sessionCwd) throw new Error("PICKY_AGENTD_SESSION_CWD is required in child mode");
}

function parseAgentdPort(mode: AgentdMode, value: string | undefined): number {
  // Child daemons bind to an OS-assigned port; the parent reads the bound port from the
  // `picky-agentd listening on …` stdout line. Ignore inherited primary ports in child mode.
  if (mode === "child") return 0;
  const port = value?.trim();
  if (port === undefined || port === "") return 17631;
  if (!/^[0-9]+$/.test(port) || Number(port) > 65535) {
    throw new Error(`Invalid PICKY_AGENTD_PORT: ${JSON.stringify(port)}`);
  }
  return Number(port);
}

function describeStabilizationError(error: unknown): string {
  if (!error) return "unknown error";
  if (error instanceof Error) return error.message;
  return String(error);
}

// Child daemons host exactly one session whose id is set by the parent through
// PICKY_AGENTD_SESSION_ID. The first call returns that id; the second call throws so the daemon
// fails loudly if anything tries to create more than one session inside a single child process
// (e.g. an attempt to fan a primary's main-agent tools out from inside a child).
export function createSingleUseSessionIdFactory(sessionId: string): () => string {
  let issued = false;
  return () => {
    if (issued) throw new Error(`Child daemon already issued its single session id ${sessionId}`);
    issued = true;
    return sessionId;
  };
}

function parseThinkingLevel(value: string | undefined, options: { label: string; fallback?: ThinkingLevel }): ThinkingLevel | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return options.fallback;
  const parsed = ThinkingLevelSchema.safeParse(trimmed);
  if (parsed.success) return parsed.data;
  logAgentd(`invalid ${options.label} thinking level`, { value: trimmed, fallback: options.fallback ?? "global" });
  return options.fallback;
}

function stabilizeChildCwd(config: AgentdConfig, override?: (targetDir: string) => ProcessCwdStabilizerResult): ProcessCwdStabilizerResult | undefined {
  if (config.mode !== "child" || !config.sessionCwd) return undefined;
  const resume = config.resumesSession === true;
  const cwdStabilization = (override ?? ((targetDir: string) => stabilizeChildProcessCwd(targetDir, { resume })))(config.sessionCwd);
  logAgentd("child cwd stabilized", { sessionId: config.sessionId, cwd: cwdStabilization.cwd, ok: cwdStabilization.ok ? 1 : 0, resume: resume ? 1 : 0, missing: cwdStabilization.missing ? 1 : 0 });
  if (!cwdStabilization.ok) {
    throw new Error(`Failed to stabilize child cwd ${config.sessionCwd}: ${describeStabilizationError(cwdStabilization.error)}`);
  }
  return cwdStabilization;
}

/** Child only: after a working folder recovery the process moves into the folder, as it would have started there. */
function childCwdMover(config: AgentdConfig): ((cwd: string) => boolean) | undefined {
  if (config.mode !== "child") return undefined;
  return (cwd) => {
    const moved = moveProcessCwd(cwd, { onError: (error) => logAgentd("child cwd move failed", { sessionId: config.sessionId, cwd, error: describeStabilizationError(error) }) });
    if (moved) logAgentd("child cwd moved", { sessionId: config.sessionId, cwd });
    return moved;
  };
}

/** A child that started in the filesystem root for a missing folder enters the folder once a resume succeeds there (`enterFolderAfterResume`). */
function enterFolderWhenItReturns(config: AgentdConfig, stabilization: ProcessCwdStabilizerResult | undefined, runtime: AgentRuntime): void {
  const mover = stabilization?.missing ? childCwdMover(config) : undefined;
  if (mover) enterFolderAfterResume(runtime, mover);
}

/**
 * Cron runs leave their Pi transcripts under the agent directory of the Pi that ran them: the one this daemon was
 * launched with, the user's own `~/.pi/agent`, or Picky's dedicated Pi directory.
 */
function createHubStatisticsService(config: AgentdConfig): HubStatisticsService {
  return new HubStatisticsService(config.appSupportDir, {
    cronAgentDirs: [getAgentDir(), join(homedir(), ".pi", "agent"), join(config.appSupportDir, "Pi")],
    estimateCostUsd: estimateUsageCostUsd,
  });
}

/** One writer: child daemons share the app support folder but never own core settings. */
function createCoreSettingsStore(config: AgentdConfig): CoreSettingsStore | undefined {
  return config.mode === "primary"
    ? new CoreSettingsStore(join(config.appSupportDir, "Core", "settings.json"), defaultCoreSettings(config.appSupportDir))
    : undefined;
}

/**
 * Primary daemon only, and never with the mock runtime: the memory files are the user's real `~/.pi/memory`, which a
 * mock smoke test must not edit. It reads conversations through the statistics loader the primary already has.
 */
function createMemoryDreaming(
  config: AgentdConfig,
  memory: MemoryFileStore,
  hubStatistics: HubStatisticsService | undefined,
  coreSettings: CoreSettingsStore | undefined,
  mainTasks: MainTaskBundle | undefined,
): MemoryDreamingService | undefined {
  if (config.mode !== "primary" || config.useMockRuntime || !hubStatistics) return undefined;
  return new MemoryDreamingService({
    memory,
    store: new MemoryDreamingStore(join(config.appSupportDir, "MemoryDreaming")),
    completer: new PiTextCompleter({
      cwd: config.mainAgentCwd,
      modelSelection: () => memoryCleanupModel(coreSettings, mainTasks),
      maxTokensCap: "model",
      // Cleanup runs in memory and leaves no transcript, so its tokens go to the Hub's usage journal.
      onUsage: memoryCleanupUsageRecorder(memoryCleanupUsageJournalPath(config.appSupportDir)),
    }),
    compactions: fileCompactionSources(config.appSupportDir, () => hubStatistics.loadSessions()),
    archives: fileArchiveSources(() => hubStatistics.loadSessions(), summarizeArchivedSession),
    projectIdOf: (cwd) => memoryProjectIdOfCwd(cwd),
    globalDocFolders: [getAgentDir()],
  });
}

/**
 * Primary daemon only: the Host asks it to summarize meeting transcripts. The mock runtime answers deterministically without a model.
 * Like memory cleanup, it runs in memory and leaves no transcript, so its tokens go to the Hub's usage journal.
 */
function createMeetingNotes(
  config: AgentdConfig,
  coreSettings: CoreSettingsStore | undefined,
  mainTasks: MainTaskBundle | undefined,
  connectors: ConnectorsAccess | undefined,
  memory: MemoryFileStore,
): MeetingNotesService | undefined {
  if (config.mode !== "primary") return undefined;
  const log = (event: string, fields?: Record<string, string | number | boolean>): void => logAgentd(event, fields);
  if (config.useMockRuntime) return new MeetingNotesService({ completer: mockMeetingNotesCompleter, log });
  const completer = (maxTokensCap: number | "model") => new PiTextCompleter({
    cwd: config.mainAgentCwd,
    modelSelection: () => meetingNotesModel(coreSettings, mainTasks),
    maxTokensCap,
    onUsage: memoryCleanupUsageRecorder(memoryCleanupUsageJournalPath(config.appSupportDir)),
  });
  return new MeetingNotesService({
    completer: completer("model"),
    // The live candidate finder runs every minute or so during a meeting, so it keeps its replies short.
    candidateCompleter: completer(CANDIDATE_MAX_TOKENS),
    ...(connectors ? { calendar: createMeetingCalendarReader(connectors) } : {}),
    memory,
    ...(mainTasks ? { tasks: mainTasks.meetings } : {}),
    log,
  });
}

/**
 * Primary daemon only: the Host asks it for a virtual meeting's spoken replies (docs/virtual-meeting-implementation.md, unit T2). The
 * mock runtime answers without a model. Like meeting notes, it leaves no transcript, so its tokens go to the Hub's usage journal.
 */
function createVirtualMeetings(
  config: AgentdConfig,
  coreSettings: CoreSettingsStore | undefined,
  mainTasks: MainTaskBundle | undefined,
  memory: MemoryFileStore,
): VirtualMeetingReplyService | undefined {
  if (config.mode !== "primary") return undefined;
  const log = (event: string, fields?: Record<string, string | number | boolean>): void => logAgentd(event, fields);
  if (config.useMockRuntime) return new VirtualMeetingReplyService({ streamer: mockVirtualMeetingStreamer, log });
  return new VirtualMeetingReplyService({
    streamer: new PiTextStreamer({
      cwd: config.mainAgentCwd,
      modelSelection: () => virtualMeetingModel(coreSettings, mainTasks),
      onUsage: memoryCleanupUsageRecorder(memoryCleanupUsageJournalPath(config.appSupportDir)),
    }),
    memory,
    log,
  });
}

/**
 * Where a Pickle asks for its name. A child asks the primary over the Host's session endpoint; the primary asks its own service,
 * which it composes after the core settings and Tasks it reads (`attach`).
 */
function pickleTitleSources(config: AgentdConfig): { source: PickleTitleSource; attach: (service: PickleTitleService | undefined) => PickleTitleService | undefined } {
  if (config.mode === "child") return { source: new RemotePickleTitles({ appSupportDir: config.appSupportDir }), attach: (service) => service };
  let attached: PickleTitleService | undefined;
  return {
    source: new LazyPickleTitles(() => attached),
    attach: (service) => { attached = service; return service; },
  };
}

/**
 * Primary daemon only, and never with the mock runtime: names Pickles for every Pickle's daemon (`generatePickleTitle`). Like
 * meeting notes it runs in memory and leaves no transcript, so its tokens go to the Hub's usage journal.
 */
function createPickleTitles(config: AgentdConfig, coreSettings: CoreSettingsStore | undefined, mainTasks: MainTaskBundle | undefined): PickleTitleService | undefined {
  if (config.mode !== "primary" || config.useMockRuntime) return undefined;
  return new PickleTitleService({
    completer: new PiTextCompleter({
      cwd: config.mainAgentCwd,
      modelSelection: () => pickleTitleModel(coreSettings, mainTasks),
      maxTokensCap: PICKLE_TITLE_MAX_TOKENS,
      onUsage: memoryCleanupUsageRecorder(memoryCleanupUsageJournalPath(config.appSupportDir)),
    }),
    enabled: () => coreSettings?.snapshot().settings["pickleAgent.autoName"] ?? true,
    language: () => hostTextLanguage(config.appSupportDir),
  });
}

/**
 * Primary daemon only, and never with the mock runtime: decides how a message sent to a working Pickle is delivered, for every
 * Pickle's daemon (`classifyPickleInput`), with its own model (`pickleAgent.autoRouteModel`, else the Task fast tier) and the
 * least reasoning: one word needs none.
 */
function createPickleInputRoutes(config: AgentdConfig, coreSettings: CoreSettingsStore | undefined, mainTasks: MainTaskBundle | undefined): PickleInputRouteService | undefined {
  if (config.mode !== "primary" || config.useMockRuntime) return undefined;
  return new PickleInputRouteService({
    completer: new PiTextCompleter({
      cwd: config.mainAgentCwd,
      modelSelection: () => pickleInputRouteModel(coreSettings, mainTasks),
      maxTokensCap: PICKLE_INPUT_ROUTE_MAX_TOKENS,
      onUsage: memoryCleanupUsageRecorder(memoryCleanupUsageJournalPath(config.appSupportDir)),
    }),
    enabled: () => coreSettings?.snapshot().settings["pickleAgent.autoRoute"] ?? false,
  });
}

/**
 * Auto delivery for the Pickles this daemon runs. A child asks the primary, and only while the plugin is on (it reads the
 * primary's settings file, so a send never waits for the primary with the plugin off); the primary asks its own service.
 * No router with the mock runtime's primary: nothing could decide, so a plain send stays a steer.
 */
function createPickleInputRouter(config: AgentdConfig, supervisor: SessionSupervisor, service: PickleInputRouteService | undefined): PickleInputRouter | undefined {
  let source: PickleInputRouteSource | undefined;
  if (config.mode === "child") source = new GatedPickleInputRoutes(() => pickleAutoRouteEnabled(config.appSupportDir), new RemotePickleInputRoutes({ appSupportDir: config.appSupportDir }));
  else if (service) source = new LazyPickleInputRoutes(() => service);
  if (!source) return undefined;
  return new PickleInputRouter(pickleInputRouterPort(supervisor), source);
}

/**
 * Primary daemon only: the subagent roles and switch of Hub > Plugins. It writes the role files every daemon's subagent
 * provider reads (`usePickySubagentRoles`), and writes them again when the Task tier models change, because a role names
 * a tier and its file names that tier's model.
 */
function createSubagentRoles(config: AgentdConfig, mainTasks: MainTaskBundle | undefined): SubagentRolesService | undefined {
  if (config.mode !== "primary") return undefined;
  const service = new SubagentRolesService({
    store: new SubagentRolesStore(subagentRolesFile(config.appSupportDir)),
    builtins: loadBuiltinSubagentRoles(),
    agentsDir: subagentAgentsDir(config.appSupportDir),
    disabledFile: subagentDisabledFile(config.appSupportDir),
    tierModels: () => mainTasks?.evaluation.tierSelections(),
  });
  if (mainTasks) mainTasks.evaluation.onTiersMayHaveChanged = () => { void service.refreshTierModels(); };
  return service;
}

/**
 * The model cleanup runs with: the one chosen in Picky's settings, or else the Task balanced tier's model and thinking
 * level. Never Pi's default model, which follows Pi's own settings rather than Picky's.
 */
export function memoryCleanupModel(
  coreSettings: Pick<CoreSettingsStore, "snapshot"> | undefined,
  mainTasks: { evaluation: Pick<MainTaskEvaluationContext, "tierSelections"> } | undefined,
): TextCompletionModelChoice {
  const chosen = coreSettings?.snapshot().settings["memory.cleanupModel"].trim();
  if (chosen) return { pattern: chosen };
  const balanced = mainTasks?.evaluation.tierSelections()?.balanced;
  if (!balanced) throw new Error("Picky's main model is not ready yet, so the Task balanced model for memory cleanup is unknown. Try again after the main agent starts.");
  return { pattern: `${balanced.provider}/${balanced.model}`, thinking: balanced.thinking };
}


/**
 * Only the primary purges, at its own startup. A child's launch values come from the latest spawn request, so a
 * respawned child could still carry "on" after the app turned auto-delete off; it never deletes anything itself.
 */
function purgesArchivedSessionsAtStartup(config: AgentdConfig): boolean | undefined {
  return config.mode === "primary" ? config.purgeStaleArchivedSessions : false;
}

/**
 * Service connections. The primary owns the tokens and answers the app's commands; its own sessions (the main agent
 * and the Pickles it hosts) read them in process. A child daemon reaches the primary through the Host, per call.
 */
/** Hub > Integrations: the service connections and the MCP servers in Pi's `mcp.json`, sharing one admin. */
function createIntegrations(config: AgentdConfig) {
  const admin = new McpServerAdmin();
  // The main agent proposes MCP server changes; the primary keeps them until the user applies one in the Hub.
  const proposals = config.mode === "primary" ? new McpServerProposalStore(admin) : undefined;
  const serverOptions = { mcpServerAdmin: admin, watchMcpConfig: config.mode === "primary", ...(proposals ? { mcpServerProposals: proposals } : {}) };
  // Pickles reach the primary for their names the way Google tools reach it for a token.
  return { connectors: createConnectors(config, admin), mcp: { proposals, serverOptions }, pickleTitles: pickleTitleSources(config) };
}

function createConnectors(config: AgentdConfig, notion: McpServerAdmin): { service?: ConnectorsService; access?: ConnectorsAccess } {
  if (config.useMockRuntime) return {};
  if (config.mode === "child") return { access: new RemoteConnectorsAccess({ appSupportDir: config.appSupportDir }) };
  const service = createConnectorsService({ appSupportDir: config.appSupportDir, notion });
  return { service, access: new InProcessConnectorsAccess(service) };
}

type InboxRequestRef = { current?: (sessionId: string, operation: InboxAgentOperation) => Promise<InboxAgentResult> };

/** Agents' mailbox tools reach the Host over its link to this daemon, once the server exists (`inboxRequestRef`). */
function createDaemonInboxAccess(
  config: AgentdConfig,
  supervisorRef: { current?: SessionSupervisor },
  mainTaskBundleRef: { current?: MainTaskBundle },
  inboxRequestRef: InboxRequestRef,
): DaemonInboxAccess {
  return new DaemonInboxAccess({
    request: (sessionId, operation) => {
      if (!inboxRequestRef.current) throw new InboxRequestError("inboxUnavailable", INBOX_UNAVAILABLE);
      return inboxRequestRef.current(sessionId, operation);
    },
    sessionLabel: (sessionId) => sessionId === MAIN_AGENT_SESSION_ID
      ? supervisorRef.current?.mainAgentDisplayName() ?? config.mainAgentDisplayName ?? DEFAULT_MAIN_AGENT_DISPLAY_NAME
      : supervisorRef.current?.get(sessionId)?.title,
    taskLabel: (taskId) => {
      const tasks = mainTaskBundleRef.current;
      if (!tasks) throw new Error("No Tasks in this daemon");
      return tasks.service.getTask(taskId).title;
    },
  });
}

/**
 * Agents' Vault tools reach the Host over its link to this daemon; the server is read lazily because it is built after the runtimes.
 * The turn's origin is this daemon's to know: only the main agent's turns can begin from outside text. A Task's worker has stand-ins
 * the primary answers (`createTaskVaultCalls`).
 */
function createDaemonVaultAccess(config: AgentdConfig, supervisorRef: { current?: SessionSupervisor }, server: () => AgentdServer): VaultAccess {
  return new DaemonVaultAccess({
    request: (sessionId, operation, timeoutMs) => (timeoutMs === undefined ? server().vaultRequests.request(sessionId, operation) : server().vaultRequests.request(sessionId, operation, timeoutMs)),
    sessionLabel: (sessionId) => sessionId === MAIN_AGENT_SESSION_ID
      ? supervisorRef.current?.mainAgentDisplayName() ?? config.mainAgentDisplayName ?? DEFAULT_MAIN_AGENT_DISPLAY_NAME
      : supervisorRef.current?.get(sessionId)?.title,
    isExternalTurn: (sessionId) => sessionId === MAIN_AGENT_SESSION_ID && supervisorRef.current?.isMainTurnExternal() === true,
  });
}

/**
 * The inbox for scheduled jobs' Task workers (docs/inbox-plan.md 4.5): the primary runs a worker's inbox tool as the job whose run
 * the worker is, over the same link to the Host as every agent's inbox tool.
 */
function createTaskInboxCalls(mainTaskBundleRef: { current?: MainTaskBundle }, inboxRequestRef: InboxRequestRef): TaskInboxCalls {
  return new TaskInboxCalls({
    scheduledJob: (taskId) => mainTaskBundleRef.current?.scheduled.jobOfRun(taskId),
    access: (jobId) => new ScheduledJobInboxAccess(jobId, (sessionId, operation) => {
      if (!inboxRequestRef.current) throw new InboxRequestError("inboxUnavailable", INBOX_UNAVAILABLE);
      return inboxRequestRef.current(sessionId, operation);
    }),
  });
}

/**
 * The Vault for the main agent's Task workers (docs/vault-implementation.md 15): the primary runs a worker's Vault tool as the main
 * agent, with the Task's title on the request, and asks the user in the main conversation. A Task that took an instruction in a turn
 * begun from outside text is asked every time, as the main agent is in such a turn.
 */
function createTaskVaultCalls(
  config: AgentdConfig,
  supervisorRef: { current?: SessionSupervisor },
  mainTaskBundleRef: { current?: MainTaskBundle },
  server: () => AgentdServer,
): TaskVaultCalls {
  // The supervisor is built after this; a call can only arrive once it exists. Without it nobody could answer, which reads as no answer.
  const main = () => supervisorRef.current?.mainQuestions();
  const questions = new MainQuestionQueue({
    postMainQuestion: (request) => main()?.postMainQuestion(request) ?? Promise.resolve({ answered: { cancelled: true } }),
    whenNoMainQuestion: () => main()?.whenNoMainQuestion() ?? Promise.resolve(),
    withdrawMainQuestion: (requestId) => { main()?.withdrawMainQuestion(requestId); },
  });
  return new TaskVaultCalls({
    task: (taskId) => {
      const tasks = mainTaskBundleRef.current?.service;
      if (tasks?.hasTask(taskId)) {
        const record = tasks.getTask(taskId);
        return { title: record.title, cwd: record.cwd, external: record.external === true };
      }
      // A scheduled job's run in flight, titled with the job. It follows each item's own approval setting, guard output or not:
      // the user set the job up (decision of 2026-12-05, docs/vault-implementation.md 15.6).
      const run = mainTaskBundleRef.current?.scheduled.runOf(taskId);
      return run ? { title: run.title, cwd: run.cwd, external: false } : undefined;
    },
    access: (task) => new DaemonVaultAccess({
      request: (sessionId, operation, timeoutMs) => (timeoutMs === undefined ? server().vaultRequests.request(sessionId, operation) : server().vaultRequests.request(sessionId, operation, timeoutMs)),
      sessionLabel: () => supervisorRef.current?.mainAgentDisplayName() ?? config.mainAgentDisplayName ?? DEFAULT_MAIN_AGENT_DISPLAY_NAME,
      isExternalTurn: () => task.external,
      task: () => task.title,
    }),
    ask: (build, signal) => questions.ask(build, signal),
    commandEnvironment: () => taskWorkerCommandEnvironment(process.env, join(config.appSupportDir, "bin")),
    questionSessionId: MAIN_AGENT_SESSION_ID,
  });
}

export function composeAgentdServices(config: AgentdConfig, overrides: ComposeOverrides = {}): ComposeResult {
  const cwdStabilization = stabilizeChildCwd(config, overrides.stabilizeCwd);

  const currentDefaultCwd = { value: config.defaultCwd };
  const supervisorRef: { current?: SessionSupervisor } = {};
  const pickleCompletionRef: { current?: (request: PickleCompletionForwardRequest) => Promise<void> } = {};
  const pickleCreationRef: { current?: (request: PickleCreationRequest) => Promise<PickleCreationResult> } = {};
  const childIdleRef: { current?: ChildIdleRelease } = {}; const inputRouterRef: { current?: PickleInputRouter } = {};
  const { connectors, mcp, pickleTitles } = createIntegrations(config);
  const mainTaskBundleRef: { current?: MainTaskBundle } = {};
  const inboxRequestRef: InboxRequestRef = {};
  const inboxAccess = createDaemonInboxAccess(config, supervisorRef, mainTaskBundleRef, inboxRequestRef);
  // Pickles follow pull requests through the Host's link too; the main agent has no tools for it.
  const githubRequestRef: { current?: (sessionId: string, operation: GithubAgentOperation) => Promise<GithubAgentResult> } = {};
  const githubAccess = new DaemonGithubAccess((sessionId, operation) => {
    if (!githubRequestRef.current) throw new GithubRequestError("githubUnavailable", GITHUB_UNAVAILABLE);
    return githubRequestRef.current(sessionId, operation);
  });
  const { runtime, hostedAsync } = createPickleRuntime(config, overrides, connectors.access, inboxAccess, githubAccess, pickleTitles.source, createDaemonVaultAccess(config, supervisorRef, () => server));
  enterFolderWhenItReturns(config, cwdStabilization, runtime);

  // The main agent creates Pickles through pickle_delegation and manages them with the internal CLI.
  // Child daemons run one Pickle session and never receive that primary-only CLI environment.
  const hubStatistics = config.mode === "primary" ? createHubStatisticsService(config) : undefined;
  const mainTaskBundle = createMainTaskBundle(config, overrides, currentDefaultCwd, pickleCreationRef, hubStatistics, createTaskVaultCalls(config, supervisorRef, mainTaskBundleRef, () => server), createTaskInboxCalls(mainTaskBundleRef, inboxRequestRef));
  mainTaskBundleRef.current = mainTaskBundle;
  const mainTaskOptions = mainTaskBundle ? { mainTasks: mainTaskBundle.service } : {};
  const primaryMain = config.mode === "primary"
    ? buildPrimaryMainRuntime(config, supervisorRef, currentDefaultCwd, overrides, mainTaskBundle, connectors.access, inboxAccess, mcp.proposals, createDaemonVaultAccess(config, supervisorRef, () => server))
    : undefined;
  const mainRuntime = primaryMain?.runtime;
  const mainCustomToolsBuilder = primaryMain?.toolsBuilder;
  const onDisabledBuiltinToolsChanged = primaryMain?.onDisabledBuiltinToolsChanged;

  const store = new SessionStore(config.appSupportDir, config.mode === "child" ? { scopeSessionId: config.sessionId } : undefined);

  const sessionIdFactory = config.mode === "child" && config.sessionId
    ? createSingleUseSessionIdFactory(config.sessionId)
    : undefined;
  // Every Pickle completion, from a child daemon or from a Pickle the primary hosts, goes to the Host, which decides its destination
  // (the main agent, a macOS banner) and de-duplicates it. The daemon waits for the Host's link when none is connected yet.
  const forwardPickleCompletionToPrimary = async (request: PickleCompletionForwardRequest): Promise<void> => {
    if (!pickleCompletionRef.current) throw new Error(PICKLE_COMPLETION_UNAVAILABLE);
    const forward = pickleCompletionRef.current;
    await (childIdleRef.current?.trackCompletionForward(() => forward(request)) ?? forward(request));
  };
  const supervisor = new SessionSupervisor(runtime, store, {
    taskRouter: config.useMockRuntime ? new ConservativeMockTaskRouter() : undefined,
    mainRuntime,
    mainAgentDisplayName: config.mainAgentDisplayName,
    sessionIdFactory,
    childSessionId: ownChildSessionId(config),
    onRuntimeEvent: (eventSessionId, event) => { if (eventSessionId === config.sessionId) childIdleRef.current?.noteRuntimeEvent(event); inputRouterRef.current?.noteRuntimeEvent(eventSessionId, event); },
    onWorkingFolderRecovered: childCwdMover(config),
    purgeStaleArchivedSessions: purgesArchivedSessionsAtStartup(config),
    liveChildSessionIds: config.liveChildSessionIds,
    enableAsyncTasksForSession: (id) => canHostAsyncTasks(config, supervisorRef, hostedAsync, id),
    forwardPickleCompletionToPrimary,
    mainCustomToolsBuilder,
    onDisabledBuiltinToolsChanged, summarizeMainSessionFile,
    ...mainTaskOptions,
  });
  supervisorRef.current = supervisor;
  childIdleRef.current = createChildIdleRelease(config, supervisor, () => server);

  const pickleClassifier = hubStatistics
    ? new PickleClassifier({
        statistics: hubStatistics,
        completer: config.useMockRuntime ? (hasTextCompletion(runtime) ? runtime : new MockRuntime()) : new PiTextCompleter({ cwd: config.mainAgentCwd }),
      })
    : undefined;
  void pickleClassifier?.start();

  const coreSettings = createCoreSettingsStore(config);
  const memory = new MemoryFileStore();
  const memoryDreaming = createMemoryDreaming(config, memory, hubStatistics, coreSettings, mainTaskBundle);
  const defaultCwdListeners: Array<(cwd: string) => void> = [];
  const setDefaultCwd = (cwd: string): void => {
    if (cwd === currentDefaultCwd.value) return;
    currentDefaultCwd.value = cwd;
    logAgentd("default cwd updated", { defaultCwd: cwd });
    for (const listener of defaultCwdListeners) listener(cwd);
  };
  const coreSettingsTargets = createCoreSettingsTargets(supervisor, setDefaultCwd, mainTaskBundle); const pickleInputRoutes = createPickleInputRoutes(config, coreSettings, mainTaskBundle);
  const releaseRepliedListeners: Array<(committed: boolean) => void> = []; const providerAccounts = createProviderAccountServices(config);
  const server: AgentdServer = new AgentdServer({
    port: config.port,
    token: config.token,
    instance: daemonInstance(config),
    supervisor,
    onRuntimeReleaseReplied: (committed) => { for (const listener of releaseRepliedListeners) listener(committed); },
    childIdle: childIdleRef.current,
    setDefaultCwd,
    defaultCwd: () => currentDefaultCwd.value,
    newPickleNotificationDefaults: config.newPickleNotificationDefaults,
    coreSettingsTargets,
    // Edge Read Aloud is a primary-only opt-in adapter. A child daemon must
    // never expose this route because it is not the app-owned daemon whose
    // connection token is published to the Settings client.
    edgeTTS: config.mode === "primary" ? new EdgeTTSService(undefined, undefined, undefined, { log: logAgentd }) : undefined,
    ...providerAccounts.serverOptions,
    ...mcp.serverOptions,
    hubStatistics,
    pickleClassifier,
    connectors: connectors.service,
    coreSettings,
    memory,
    memoryDreaming, meetingNotes: createMeetingNotes(config, coreSettings, mainTaskBundle, connectors.access, memory), virtualMeetings: createVirtualMeetings(config, coreSettings, mainTaskBundle, memory),
    pickleTitles: pickleTitles.attach(createPickleTitles(config, coreSettings, mainTaskBundle)), pickleInputRoutes, inputRouter: (inputRouterRef.current = createPickleInputRouter(config, supervisor, pickleInputRoutes)), subagents: createSubagentRoles(config, mainTaskBundle),
    ...mainTaskServerOptions(mainTaskBundle),
  });
  pickleCompletionRef.current = (request) => server.requestPickleCompletion(request);
  inboxRequestRef.current = (sessionId, operation) => server.inboxRequests.request(sessionId, operation);
  githubRequestRef.current = (sessionId, operation) => server.githubRequests.request(sessionId, operation);
  // The Host creates the Pickle in a child daemon of its own and answers once that child has the session.
  pickleCreationRef.current = (request) => server.requestPickleCreation(request);

  return {
    config,
    supervisor,
    server,
    coreSettings,
    memoryDreaming, requiredPackages: createRequiredPackages(config, overrides, server),
    coreSettingsTargets,
    onDefaultCwdChange: (listener) => { defaultCwdListeners.push(listener); },
    onRuntimeReleaseReplied: (listener) => { releaseRepliedListeners.push(listener); },
    childIdle: childIdleRef.current, orphanBlocker: createOrphanBlocker(config, supervisor, server, mainTaskBundle, childIdleRef.current),
    runtime,
    mainRuntime,
    cwdStabilization,
    currentDefaultCwd,
    sessionIdFactory,
    pickleClassifier, credentialWriters: providerAccounts.credentialWriters,
    ...mainTaskOptions, ...otherTaskRunsOption(mainTaskBundle), ...detachedTaskRunners(mainTaskBundle),
  };
}

/** The Host counts these as work (`hostStatus.work.runningTasks`), so a retiring Host does not cut a scheduled job's or a meeting's run. */
function otherTaskRunsOption(mainTasks: MainTaskBundle | undefined): { otherTaskRuns?: () => number } {
  return mainTasks ? { otherTaskRuns: () => mainTasks.scheduled.activeRunCount() + mainTasks.meetings.activeRunCount() } : {};
}

/** A composed daemon with an injected main runtime is a test; it never installs packages on the machine. */
function createRequiredPackages(config: AgentdConfig, overrides: ComposeOverrides, server: AgentdServer): RequiredPackageScheduler | undefined {
  if (overrides.mainRuntimeFactory) return undefined;
  if (!shouldEnsureRequiredPackages({ mode: config.mode, useMockRuntime: config.useMockRuntime, platform: process.platform, env: process.env })) return undefined;
  return new RequiredPackageScheduler({ run: () => server.packageOperations.ensureRequiredCron() });
}

/**
 * Child only: the idle clock of the one Pickle this process owns. The server is read lazily, it is built after the supervisor. The clock
 * itself is only created here; `main.ts` starts it once the daemon serves, so no test that composes a daemon runs a timer.
 */
function mockCronDelegateModule(env: NodeJS.ProcessEnv): { mockCronDelegateModule?: string } {
  const modulePath = env.PICKY_AGENTD_MOCK_CRON_DELEGATE_MODULE?.trim();
  return modulePath ? { mockCronDelegateModule: modulePath } : {};
}

function createChildIdleRelease(config: AgentdConfig, supervisor: SessionSupervisor, server: () => AgentdServer): ChildIdleRelease | undefined {
  const sessionId = config.mode === "child" ? config.sessionId : undefined;
  if (!sessionId) return undefined;
  const idle: ChildIdleRelease = new ChildIdleRelease({
    sessionId,
    interactedMs: config.childIdleReleaseMs ?? CHILD_IDLE_RELEASE_MS,
    viewOnlyMs: config.childViewIdleReleaseMs ?? CHILD_VIEW_IDLE_RELEASE_MS,
    blocker: () => idleReleaseBlocker({
      session: () => supervisor.get(sessionId),
      asyncBlocker: () => supervisor.asyncControls.idleReleaseBlocker(sessionId),
      inputInFlight: () => supervisor.hasInputInFlight(sessionId),
      terminalTailEnabled: () => supervisor.hasTerminalTail(sessionId),
      completionForwardInFlight: () => idle.completionForwardInFlight(),
      reloadInFlight: () => server().reloadInFlight(),
      piSessionFileExists: () => piSessionFileExists(supervisor.get(sessionId)),
    }),
    // Read while the runtime still runs: the Host holds the session's cron lease with it once this child is gone.
    requestRelease: (request) => {
      const cronSessionDelegate = supervisor.asyncControls.idleReleaseCronDelegate(sessionId);
      return server().requestPickleIdleRelease({ ...request, ...(cronSessionDelegate ? { cronSessionDelegate } : {}) });
    },
    commitRelease: () => supervisor.commitIdleRuntimeRelease(sessionId),
  });
  return idle;
}

function createOrphanBlocker(config: AgentdConfig, supervisor: SessionSupervisor, server: AgentdServer, mainTasks: MainTaskBundle | undefined, childIdle: ChildIdleRelease | undefined): () => string | undefined {
  const sessionId = config.mode === "child" ? config.sessionId : undefined;
  if (sessionId) {
    return () => orphanExitBlocker({
      session: () => supervisor.get(sessionId),
      asyncBlocker: () => supervisor.asyncControls.idleReleaseBlocker(sessionId),
      inputInFlight: () => supervisor.hasInputInFlight(sessionId),
      terminalTailEnabled: () => supervisor.hasTerminalTail(sessionId),
      completionForwardInFlight: () => childIdle?.completionForwardInFlight() ?? false,
      reloadInFlight: () => server.reloadInFlight(),
      piSessionFileExists: () => true,
    });
  }
  return () => primaryOrphanBlocker({
    mainTurnRunning: () => supervisor.mainActiveActivity() !== undefined,
    tasksRunning: () => (mainTasks?.service.snapshot().tasks.some((task) => isUnfinishedMainTaskStatus(task.status)) ?? false)
      || (mainTasks?.scheduled.hasActiveRuns() ?? false)
      || (mainTasks?.meetings.hasActiveRuns() ?? false),
  });
}

function createCoreSettingsTargets(supervisor: SessionSupervisor, setDefaultCwd: (cwd: string) => void, mainTasks: MainTaskBundle | undefined): CoreSettingsTargets {
  const targets: CoreSettingsTargets = { mainAgent: supervisor, setDefaultCwd };
  if (!mainTasks) return targets;
  // Logs which tiers the user chose, as `setMainTaskModelPresets` does.
  targets.taskModels = {
    setPresetOverrides: (presets) => {
      mainTasks.evaluation.setPresetOverrides(presets);
      logAgentd("main task model presets configured", { custom: Object.keys(presets).join(",") || "none" });
    },
  };
  return targets;
}

interface MainTaskBundle {
  service: MainTaskService;
  evaluation: MainTaskEvaluationContext;
  /** Answers the Vault tools of this service's and scheduled jobs' workers (docs/vault-implementation.md 15). A meeting's Task has none. */
  taskVault: TaskVaultCalls;
  /** Answers the inbox tools of scheduled jobs' workers (docs/inbox-plan.md 4.5). */
  taskInbox: TaskInboxCalls;
  /**
   * The Tasks that work for meetings (a briefing's gathering, a material's link): the same worker setup and fast model as the main
   * agent's Tasks, with a store of their own so they stay out of the main conversation.
   */
  meetings: MeetingTaskRunner;
  /**
   * The Tasks that run scheduled jobs for the Cron daemon instead of a separate headless Pi: the same workers and model settings,
   * with a store of their own. Their workers have the main agent's Tasks' Vault tools (an item set to ask is asked in the main
   * conversation), and also the inbox tools and Gmail's reading tools, which the main agent's Tasks do not.
   */
  scheduled: ScheduledTaskRunner;
}

/** The Task runners that work apart from the main conversation, which shutdown closes. */
function detachedTaskRunners(bundle: MainTaskBundle | undefined): { meetingTasks?: MeetingTaskRunner; scheduledTasks?: ScheduledTaskRunner } {
  return bundle ? { meetingTasks: bundle.meetings, scheduledTasks: bundle.scheduled } : {};
}

/** What the wire needs from the Task bundle: the service, and the per-level model settings. */
function mainTaskServerOptions(bundle: MainTaskBundle | undefined): { mainTasks?: MainTaskService; mainTaskModels?: MainTaskEvaluationContext; taskVault?: TaskVaultCalls; taskInbox?: TaskInboxCalls; scheduledTasks?: ScheduledTaskRunner } {
  // The Vault for Task workers exists only with Tasks to answer for: the mock runtime and a test's main runtime start no worker.
  return bundle ? { mainTasks: bundle.service, mainTaskModels: bundle.evaluation, taskVault: bundle.taskVault, taskInbox: bundle.taskInbox, scheduledTasks: bundle.scheduled } : {};
}

/**
 * The main agent's Task service: Picky-owned workers, decisions, and the Pickle handoff route.
 * Primary daemon with the real main runtime only; the mock runtime has no Pi to run workers with.
 */
function createMainTaskBundle(
  config: AgentdConfig,
  overrides: ComposeOverrides,
  currentDefaultCwd: { value: string },
  pickleCreationRef: { current?: (request: PickleCreationRequest) => Promise<PickleCreationResult> },
  hubStatistics: Pick<HubStatisticsService, "preserveTaskUsage"> | undefined,
  taskVault: TaskVaultCalls,
  taskInbox: TaskInboxCalls,
): MainTaskBundle | undefined {
  if (config.mode !== "primary" || config.useMockRuntime || overrides.mainRuntimeFactory) return undefined;
  const evaluation = new MainTaskEvaluationContext();
  const service = new MainTaskService({
    directory: join(config.appSupportDir, "main-tasks"),
    maxConcurrency: MAIN_TASK_MAX_CONCURRENCY,
    purgeSettledTasks: config.purgeStaleArchivedSessions !== false,
    // The Hub counts Task usage; a purged Task's transcript must reach its history before the folder goes.
    ...(hubStatistics ? { preservePurgedUsage: (sessionFiles: readonly string[]) => hubStatistics.preserveTaskUsage(sessionFiles) } : {}),
    createWorker: createPickyTaskWorkerFactory({ internalBinDir: join(config.appSupportDir, "bin"), appSupportDir: config.appSupportDir, vault: taskVault }),
    evaluate: (record, snapshot, signal) => evaluation.evaluate(record, snapshot, signal),
    createPickle: async (request) => {
      if (!pickleCreationRef.current) throw new PickleNotCreatedError(PICKLE_CREATION_UNAVAILABLE);
      const cwd = request.cwd ?? currentDefaultCwd.value;
      const result = await pickleCreationRef.current({
        // Without a request context nothing from the desktop reaches the Pickle.
        context: request.context ?? neutralHandoffContext(cwd),
        ...(request.title ? { title: request.title } : {}),
        ...(request.instructions ? { instructions: request.instructions } : {}),
        ...(request.empty ? { empty: true as const } : {}),
        ...(request.group ? { group: request.group } : {}),
        cwd,
      });
      return { sessionId: result.sessionId };
    },
    // The configured Pickle folder is often a product repository; an everyday Task must not load
    // its project rules. The main agent's workspace would load Picky's own persona instead.
    defaultCwd: () => homedir(),
    log: (message, fields) => logAgentd(message, fields ?? {}),
  });
  const meetings = new MeetingTaskRunner({
    directory: join(config.appSupportDir, MEETING_TASKS_DIRECTORY),
    createWorker: createPickyTaskWorkerFactory({ internalBinDir: join(config.appSupportDir, "bin"), appSupportDir: config.appSupportDir }),
    evaluate: (record, snapshot, signal) => evaluation.evaluate(record, snapshot, signal),
    ...(hubStatistics ? { preservePurgedUsage: (sessionFiles: readonly string[]) => hubStatistics.preserveTaskUsage(sessionFiles) } : {}),
    log: (message, fields) => logAgentd(message, fields ?? {}),
  });
  const scheduled = new ScheduledTaskRunner({
    directory: join(config.appSupportDir, SCHEDULED_TASKS_DIRECTORY),
    createWorker: createPickyTaskWorkerFactory({ internalBinDir: join(config.appSupportDir, "bin"), appSupportDir: config.appSupportDir, vault: taskVault, scheduled: { inbox: taskInbox } }),
    evaluate: (record, snapshot, signal) => evaluation.evaluate(record, snapshot, signal),
    // A job that names its own model (Cron's `--model`) runs on that model or fails with the reason.
    resolveModel: (model) => evaluation.selectionForModel(model),
    // Until the main agent has reported its model no tier resolves; the runner falls back instead of failing the job.
    ready: () => evaluation.tierSelections() !== undefined,
    ...(hubStatistics ? { preservePurgedUsage: (sessionFiles: readonly string[]) => hubStatistics.preserveTaskUsage(sessionFiles) } : {}),
    log: (message, fields) => logAgentd(message, fields ?? {}),
  });
  return { service, evaluation, meetings, scheduled, taskVault, taskInbox };
}

function neutralHandoffContext(cwd: string): PickyContextPacket {
  return { id: `context-task-${randomUUID()}`, source: "system", capturedAt: new Date().toISOString(), cwd, screenshots: [], inkMarks: [], warnings: [] };
}

/** A separately installed Task extension must not shadow Picky's built-in `Task` tool. */
function withoutExtensionTaskTools(base: LoadExtensionsResult): LoadExtensionsResult {
  return {
    ...base,
    extensions: base.extensions.map((extension) => {
      if (!extension.tools.has("Task")) return extension;
      return { ...extension, tools: new Map([...extension.tools].filter(([name]) => name !== "Task")) };
    }),
  };
}

function hasTextCompletion(runtime: AgentRuntime): runtime is AgentRuntime & RuntimeTextCompleter {
  return "complete" in runtime && typeof runtime.complete === "function";
}

/** The one session a child daemon owns, and may commit the runtime release of; a primary owns none. */
function ownChildSessionId(config: AgentdConfig): string | undefined {
  return config.mode === "child" ? config.sessionId : undefined;
}

function canHostAsyncTasks(config: AgentdConfig, supervisorRef: { current?: SessionSupervisor }, hostedAsync: boolean, id: string): boolean {
  if (config.mode === "child" && id !== config.sessionId) return false;
  return hostedAsync || supervisorRef.current?.get(id)?.asyncWorkSummary !== undefined;
}

function asyncAdmissionDraining(config: AgentdConfig): boolean {
  try {
    // This local file is an immediate, reversible gate for already-live handles.
    // Invalid content or I/O failure must never reopen new work by accident.
    return readFileSync(join(config.appSupportDir, "async-task-rollout"), "utf8").trim() !== "on";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true;
    return config.asyncTaskRollout === "drain";
  }
}

/**
 * The memory tools and the memory index of every real Pi session, main agent and Pickles alike. Each daemon writes the
 * files itself under the store's lock. The mock runtime gets none: the files are the user's real `~/.pi/memory`.
 */
function pickyMemoryAccess(): PickyMemoryAccess {
  return { store: new MemoryFileStore(), projectIdOf: (cwd) => memoryProjectIdOfCwd(cwd) };
}

function createPickleRuntime(config: AgentdConfig, overrides: ComposeOverrides, connectorsAccess?: ConnectorsAccess, inbox?: InboxAccess, github?: GithubFollowAccess, pickleTitles?: PickleTitleSource, vault?: VaultAccess): { runtime: AgentRuntime; hostedAsync: boolean } {
  const capsule = config.useMockRuntime ? undefined : qualifyAsyncProviders(overrides.asyncProviderCapsule?.root, overrides.asyncProviderCapsule?.lockPath);
  const hostedAsync = capsule !== undefined;
  logAgentd("async task rollout", { requested: config.asyncTaskRollout ?? "on", capsuleQualified: hostedAsync });
  if (overrides.runtimeFactory) return { runtime: overrides.runtimeFactory(config), hostedAsync };
  if (config.useMockRuntime) {
    const tracked = config.mockAsyncTracking === true;
    return {
      runtime: new MockRuntime({ trackAsyncWork: tracked, completeTurns: config.mockCompleteTurns === true, resumeSessions: config.mockResume === true, ...(config.mockPiSessionFiles ? { piSessionFileDir: join(config.appSupportDir, "mock-pi-sessions") } : {}), ...(config.mockCronDelegateModule ? { cronSessionDelegate: { modulePath: config.mockCronDelegateModule, agentDir: join(config.appSupportDir, "mock-cron-agent") } } : {}) }),
      hostedAsync: tracked,
    };
  }
  const createPiSdkRuntime = overrides.createPiSdkRuntime ?? ((options: PiSdkRuntimeOptions) => new PiSdkRuntime(options));
  return { runtime: createPiSdkRuntime({
    thinkingLevel: config.pickleThinkingLevel,
    modelPattern: config.pickleModelPattern,
    customTools: [createPickyAskUserQuestionTool(), createReportArtifactTool()],
    // Even without a qualified capsule, Pickles must reject legacy async tools.
    // An empty allowlist keeps unrelated global extensions available.
    asyncProviderPaths: capsule?.paths ?? [],
    asyncAdmissionDrain: () => asyncAdmissionDraining(config),
    asyncProvidersQualified: hostedAsync,
    mcpTarget: "pickle",
    ...(connectorsAccess ? { connectors: connectorsAccess } : {}),
    ...(inbox ? { inbox } : {}),
    ...(vault ? { vault } : {}),
    ...(github ? { github } : {}),
    ...(pickleTitles ? { pickleTitles } : {}),
    memory: pickyMemoryAccess(),
  }), hostedAsync };
}

// Called by index.ts after `supervisor.load()` in child mode. If a scoped session for the
// configured PICKY_AGENTD_SESSION_ID is already persisted (i.e. the child is resuming after a
// crash/restart), consume the single-use factory's first issuance so that a stray createTask
// from the client cannot reuse the same id and overwrite the hydrated session.
export function primeSessionIdFactoryForResume(result: ComposeResult): "consumed" | "fresh" | "not-applicable" {
  if (result.config.mode !== "child" || !result.sessionIdFactory || !result.config.sessionId) return "not-applicable";
  if (result.supervisor.get(result.config.sessionId)) {
    result.sessionIdFactory();
    logAgentd("child session resumed; sessionIdFactory pre-consumed", { sessionId: result.config.sessionId });
    return "consumed";
  }
  return "fresh";
}

interface PrimaryMainRuntimeBundle {
  runtime: AgentRuntime;
  toolsBuilder: (disabled: ReadonlySet<string>) => ToolDefinition[];
  /** Lets the supervisor publish toggle changes into the runtime's system-prompt contract. */
  onDisabledBuiltinToolsChanged: (disabled: ReadonlySet<string>) => void;
}

function buildPrimaryMainRuntime(
  config: AgentdConfig,
  supervisorRef: { current?: SessionSupervisor },
  currentDefaultCwd: { value: string },
  overrides: ComposeOverrides,
  mainTasks?: MainTaskBundle,
  connectorsAccess?: ConnectorsAccess,
  inbox?: InboxAccess,
  mcpServerProposals?: McpServerConfigToolPort,
  vault?: VaultAccess,
): PrimaryMainRuntimeBundle | undefined {
  if (config.useMockRuntime) return undefined;
  if (overrides.mainRuntimeFactory) {
    const overridden = overrides.mainRuntimeFactory(config, supervisorRef, currentDefaultCwd);
    if (!overridden) return undefined;
    return { runtime: overridden, toolsBuilder: () => [], onDisabledBuiltinToolsChanged: () => {} };
  }

  // Picky-specific main-agent tools that are not CLI operations. The main agent creates Pickles
  // only through `pickle_delegation` below; the daemon and the CLI both refuse its
  // `picky pickle-create --from-main` (docs/picky-task-routing-plan.md 13.2).
  const allBuiltinTools: ToolDefinition[] = [
    createPickyAskUserQuestionTool(),
    createReadPickyUserGuideTool(readPickyUserGuide),
    ...(mainTasks ? [createMainTaskTool(mainTasks.service, mainTasks.evaluation), createPickleDelegationTool(mainTasks.service)] : []),
    createMainConversationHistoryTool({ currentSessionFile: () => supervisorRef.current?.mainAgentSessionInfo().sessionFilePath }),
    ...(mcpServerProposals ? [createMcpServerConfigTool(mcpServerProposals)] : []),
  ];
  const toolsBuilder = (disabled: ReadonlySet<string>) => allBuiltinTools.filter((tool) => !disabled.has(tool.name));

  // Read at turn time by the contract extension, so a settings toggle reaches the next system
  // prompt without recreating the main handle.
  let disabledMainBuiltinTools: ReadonlySet<string> = new Set();

  const createPiSdkRuntime = overrides.createPiSdkRuntime ?? ((options: PiSdkRuntimeOptions) => new PiSdkRuntime(options));
  const piMainRuntime = createPiSdkRuntime({
    thinkingLevel: config.mainAgentThinkingLevel,
    modelPattern: config.mainAgentModelPattern,
    // The main overlay can answer ask_user_question, but has no surface for other
    // blocking dialogs. Keep those rejected so an unsupported extension call cannot hang.
    disableBlockingDialogs: true,
    allowedBlockingDialogMethods: ["askUserQuestion"],
    customTools: toolsBuilder(new Set()),
    mcpTarget: "main",
    mainAgentNetworkPolicy: true,
    longPromptCacheRetention: true,
    ...(connectorsAccess ? { connectors: connectorsAccess } : {}),
    ...(inbox ? { inbox } : {}),
    ...(vault ? { vault } : {}),
    memory: pickyMemoryAccess(),
    // Standing rules ride the system prompt instead of a transcript message, so compaction,
    // resume, and stale session files cannot drop them. Pi appends inline extensions after
    // discovered user extensions, so this runs as a late `before_agent_start` modifier.
    resourceLoaderOptions: {
      extensionFactories: [
        // The coordinator owns the live name; reading it here at turn time is what lets a rename
        // reach the next run without a second copy of the value or a new handle.
        createPickyRuntimeContractExtension(() => buildPickyRuntimeContract(
          disabledMainBuiltinTools,
          supervisorRef.current?.mainAgentDisplayName() ?? config.mainAgentDisplayName ?? DEFAULT_MAIN_AGENT_DISPLAY_NAME,
        )),
        ...(mainTasks ? [mainTasks.evaluation.extension(), createMainDirectWorkExtension(() => !disabledMainBuiltinTools.has(MAIN_TASK_TOOL))] : []),
        // Main compaction always uses the bundled vcc-ko summarizer, whatever the user installed.
        createPickyMainCompactionExtension(),
      ],
      ...(mainTasks ? { extensionsOverride: withoutExtensionTaskTools } : {}),
    },
  });

  return {
    runtime: piMainRuntime,
    toolsBuilder,
    onDisabledBuiltinToolsChanged: (disabled) => {
      disabledMainBuiltinTools = disabled;
    },
  };
}

/** What `hello` tells a Host about this process, so it can verify the daemon before adopting it. */
function daemonInstance(config: AgentdConfig): DaemonInstance {
  return { pid: process.pid, mode: config.mode, ...(config.sessionId ? { sessionId: config.sessionId } : {}) };
}
