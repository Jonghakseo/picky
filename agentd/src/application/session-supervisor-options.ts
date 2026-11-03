import type { LogField } from "../local-log.js";
import type { AgentRuntime, RuntimeCustomTool, RuntimeEvent } from "../runtime/types.js";
import type { ScheduledMessageProjectorOptions } from "./scheduled-message-projector.js";
import type { TaskRouter } from "../task-router.js";
import type { MainAgentTaskHost } from "./main-task-service.js";
import type { MainTaskCompletionSource } from "./main-task-completion-delivery.js";

/** The main agent's Task service as the coordinator sees it (primary daemon with a real main runtime only). */
export interface MainTaskCoordinatorPort extends MainTaskCompletionSource {
  attachMainAgent(host: MainAgentTaskHost): void;
  onCompletionAvailable(listener: () => void): () => void;
}

export interface ReloadPluginsSummary {
  pickyReloaded: boolean;
  pickleReloadedCount: number;
  pickleAbortedCount: number;
  pickleDeferredCount: number;
  /** Sessions (main or Pickle) whose reload failed; they keep running with the previous plugins. */
  failedCount: number;
}

/** Configuration seams for SessionSupervisor runtime orchestration. */
export interface SessionSupervisorOptions {
  /**
   * Child daemons only: a working folder recovery made `cwd` available. Called before the session's runtime attaches, so the
   * process stands where a child that started there would. The primary never sets it: its process folder backs package
   * operations and slash-command discovery for every session.
   */
  onWorkingFolderRecovered?: (cwd: string) => void;
  /** Staged hosted-task integration only. Bootstrap intentionally never supplies it. */
  enableAsyncTasksForSession?: (sessionId: string) => boolean;
  taskRouter?: TaskRouter;
  mainRuntime?: AgentRuntime;
  /** Initial main-agent display name from the launcher env. Defaults to Picky; the app re-sends it on connect. */
  mainAgentDisplayName?: string;
  /** Background Tasks of the main agent; their results are delivered into the main conversation. */
  mainTasks?: MainTaskCoordinatorPort;
  // Optional factory used to mint new session ids. Defaults to a random UUID generator. Child
  // daemons (per-Pickle agentd plan §3.2) override this with a single-use factory that returns
  // the env-supplied PICKY_AGENTD_SESSION_ID so the scoped SessionStore accepts the first save.
  sessionIdFactory?: () => string;
  /**
   * Child daemons only: the one session this process owns. It is the only session whose runtime
   * release this process may commit (`commitRuntimeRelease`); the primary never commits one.
   */
  childSessionId?: string;
  /** Sees every event of a Pickle's runtime before the supervisor applies it. The child's idle clock counts them as activity. */
  onRuntimeEvent?: (sessionId: string, event: RuntimeEvent) => void;
  // Deletes every Pickle archived more than ARCHIVED_SESSION_RETENTION_DAYS ago during load,
  // whatever its status or background work, through the explicit delete path.
  // Defaults to true; the app passes false when the user turns the setting off.
  purgeStaleArchivedSessions?: boolean;
  /**
   * Primary only: sessions whose Pickle child was alive when the Host started this primary. They belong to that
   * child, so `load()` neither consolidates, loads, nor writes them, and the primary does not know them.
   */
  liveChildSessionIds?: ReadonlySet<string>;
  // Defaults to 1s; tests may lower it to avoid waiting on real-time intervals.
  userBashLiveUpdateIntervalMs?: number;
  // Idle window before a threshold-triggered in-place main compaction runs. Defaults to
  // MAIN_AGENT_COMPACT_IDLE_MS; tests lower it to avoid waiting on real-time timers.
  mainCompactionIdleMs?: number;
  // Child daemons have no `mainRuntime` of their own, so they cannot followUp the main Picky
  // agent directly. When set, `deliverPickleCompletionToMain` forwards one
  // durable completion envelope through the app, which selects macOS/Main
  // channels before optionally delivering to the primary daemon.
  forwardPickleCompletionToPrimary?: (request: {
    sessionId: string;
    prompt: string;
    cwd?: string;
    completionId: string;
    title: string;
    status: "completed";
    summary?: string;
    notifyMainOnCompletion: boolean;
    notifyMacOSOnCompletion: boolean;
  }) => Promise<void>;
  // Builds the customTools array to apply to the main runtime after the user
  // toggles built-in tool availability. Called with the current disabled set;
  // returns the filtered ToolDefinition[] that should be active. bootstrap.ts
  // owns the tool registry; supervisor only stores the disabled set and asks
  // for a refreshed list when it changes.
  mainCustomToolsBuilder?: (disabled: ReadonlySet<string>) => RuntimeCustomTool[];
  // Notifies the composition root that the disabled set changed, so the main runtime's
  // system-prompt contract picks up prompt-gated identifiers on the next turn. Kept separate
  // from mainCustomToolsBuilder: prompt content and the tool registry have different
  // invalidation costs, and only the latter needs a fresh handle.
  onDisabledBuiltinToolsChanged?: (disabled: ReadonlySet<string>) => void;
  // Summarizes a main Pi session file the way main compaction would, for the memo a new main
  // session starts with (restart teardown, built-in tool switch). Lives in runtime/ with the
  // vcc summarizer; without it the memo carries only recent messages.
  summarizeMainSessionFile?: (sessionFile: string) => Promise<string | undefined>;
  /** Test seam for privacy-safe lifecycle evidence; production defaults to logLifecycleEvent. */
  lifecycleEventLogger?: (event: string, fields: Record<string, LogField>) => void;
  /** Injectable timer boundary keeps follow-up stall detection deterministic in tests. */
  followUpStallDelayMs?: number;
  scheduleFollowUpStall?: (callback: () => void, delayMs: number) => unknown;
  clearFollowUpStall?: (timer: unknown) => void;
  /** Test seam for the delayed-action store directory, reader, and watcher. */
  scheduledMessageProjector?: ScheduledMessageProjectorOptions;
}
