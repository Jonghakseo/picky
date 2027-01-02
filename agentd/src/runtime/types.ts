import type { AsyncCompletionDelivery } from "../domain/async-task-contract.js";
import type { TurnStopReason } from "../domain/turn-stop-marker.js";
import type { FailedAccount } from "../domain/failed-turn-presentation.js";
import type { CronSessionDelegateInfo } from "../domain/cron-session-delegate.js";
import type { RuntimeAsyncTaskControl, RuntimeAsyncTaskEvent, RuntimeAsyncTaskOwner } from "./async-task-types.js";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { PickyAutocompleteItem } from "../protocol.js";

/**
 * Opaque handle for a tool registered into the Pi runtime. Only `runtime/`
 * builds these (with Pi's `defineTool`); application code passes them through.
 */
export type RuntimeCustomTool = ToolDefinition;
import type { BuiltPrompt } from "../prompt-builder.js";
import type { ModelCycleDirection, PickyQueueMode, PickySubagentInvocation, PickySubagentRun, PickySubagentToolSummary, PickyTodoState } from "../protocol.js";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type RuntimeSlashCommandSource = "extension" | "prompt" | "skill" | "builtin";
/** Pi compaction outcome; `tokensAfter` is Pi's estimate of the kept context. */
export interface RuntimeCompactionResult {
  tokensBefore: number;
  tokensAfter?: number;
  summary?: string;
}

export interface RuntimeSlashCommand {
  name: string;
  description?: string;
  source: RuntimeSlashCommandSource;
}
export interface RuntimeAutocompleteCapabilities {
  generation: number;
  triggerCharacters: string[];
}
export interface RuntimeAutocompleteQuery {
  generation: number;
  lines: string[];
  cursorLine: number;
  cursorCol: number;
  force?: boolean;
}
export interface RuntimeAutocompleteSuggestions {
  generation: number;
  prefix?: string;
  items: PickyAutocompleteItem[];
}
export interface RuntimeAutocompleteApplyRequest extends RuntimeAutocompleteQuery {
  item: PickyAutocompleteItem;
  prefix: string;
}
export interface RuntimeAutocompleteCompletion {
  generation: number;
  lines: string[];
  cursorLine: number;
  cursorCol: number;
}
import type { RewindTarget } from "../domain/rewind-targets.js";
export type { RewindTarget, RewindTargetStatus } from "../domain/rewind-targets.js";
export interface RewindBranchMessage {
  role: "user" | "assistant";
  text: string;
}
/** Where a rewind left its marker in the Pi session file, and where the conversation stood before it. */
export interface RewindUndoRef {
  /** The `picky-rewind` entry the rewind appended; it is the file's last line and the live leaf. */
  markerEntryId: string;
  /** The leaf before the rewind. Undo moves the leaf back to exactly this entry. */
  previousLeafId: string;
}
export interface RewindResult {
  editorText?: string;
  cancelled: boolean;
  /** Present when the rewind moved the leaf and recorded it, so it can be undone. */
  undo?: RewindUndoRef;
}
export type RuntimeSessionStatus = "running" | "waiting_for_input" | "blocked" | "completed" | "failed" | "cancelled";
export interface RuntimeAssistantRunMetadata {
  model?: string;
  thinkingLevel?: ThinkingLevel;
}

/** Provider fast mode for one session: the user's choice and whether the current model honours it. */
export interface RuntimeFastModeState {
  enabled: boolean;
  supported: boolean;
}

export interface RuntimeTodoStateResolution {
  resolved: boolean;
  todoState?: PickyTodoState;
}

export interface RuntimeBashExecutionResult {
  output: string;
  exitCode: number | undefined;
  cancelled: boolean;
  truncated: boolean;
  fullOutputPath?: string;
}

export interface RuntimeModelOption {
  provider: string;
  modelId: string;
  displayName: string;
  pattern: string;
  /** Whether provider fast mode applies to this model (see domain/fast-mode-policy.ts). */
  fastModeSupported?: boolean;
}

/**
 * The one tool a completion may call. Its parameters are a plain JSON Schema (all properties required, no extra
 * properties) so providers can enforce it as a strict tool.
 */
export interface RuntimeCompletionTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** A read-only tool the model may call before it answers. `execute` returns the text the model sees; a throw reads as an error result. */
export interface RuntimeHelperTool extends RuntimeCompletionTool {
  execute(args: Record<string, unknown>, signal: AbortSignal | undefined): Promise<string>;
}

/** Small, non-session model call used by local background maintenance tasks. */
export interface RuntimeTextCompleter {
  complete(input: { system: string; prompt: string; maxTokens?: number }): Promise<string>;
}

/** One message of a conversation a `RuntimeTextStreamer` continues. */
export interface RuntimeStreamMessage {
  role: "user" | "assistant";
  text: string;
}

/**
 * One model reply, handed over as it is written (`PiTextStreamer`): no session, no tools, no transcript. Used where the first words
 * matter more than the whole, such as a virtual meeting's spoken reply.
 */
export interface RuntimeTextStreamer {
  /**
   * Continues `messages` (which end with a user message) and calls `onText` with each piece of the reply's text, in order. Resolves
   * once the reply is complete, or stopped at its length limit (what was written stands); rejects when the model fails or `signal`
   * aborts (an error named `AbortError`).
   */
  stream(
    input: { system: string; messages: readonly RuntimeStreamMessage[]; maxTokens?: number; signal?: AbortSignal; cacheKey?: string },
    onText: (text: string) => void,
  ): Promise<void>;
}

export interface RuntimeModelIdentity {
  provider: string;
  modelId: string;
}

export type RuntimeModelScopeMode = "all" | "exact";
export type RuntimeModelScopeReason = "advancedPatterns";

/**
 * Explicit scope metadata lets the UI distinguish Pi's global source from a
 * project override and the effective quick-picker set. `revision` is opaque
 * compare-and-swap data, never a user-visible version number.
 */
export interface RuntimeModelScope {
  mode: RuntimeModelScopeMode;
  patterns: string[];
  editable: boolean;
  revision?: string;
  /** Canonical IDs resolved from global raw patterns by Pi's own resolver. */
  resolvedModelIds?: string[];
  /** Stable presentation reason. Swift maps it to the active locale. */
  reason?: RuntimeModelScopeReason;
}

export interface RuntimeSessionOptions {
  /** Effective models available to this session's quick picker. */
  models: RuntimeModelOption[];
  /** Full Pi catalogue, before global or project enabledModels filtering. */
  allModels?: RuntimeModelOption[];
  globalScope?: RuntimeModelScope;
  projectScope?: RuntimeModelScope;
  effectiveScope?: RuntimeModelScope;
  thinkingLevels: ThinkingLevel[];
  /** Exact active identity for selection UI. Labels and model IDs are not unique. */
  currentModel?: RuntimeModelIdentity;
}

export interface RuntimeGlobalModelScopeChange {
  mode: RuntimeModelScopeMode;
  /** Required when mode is exact. Values are canonical provider/modelId IDs. */
  patterns?: string[];
  expectedRevision: string;
  cwd?: string;
}

/** Pi is waiting to re-send a failed model request (rate limit, 5xx, network). */
export interface RuntimeAutoRetry {
  attempt: number;
  maxAttempts: number;
  /** HTTP status code of the failed attempt, when the provider reported one. */
  errorCode?: string;
  /** The provider's message for the failed attempt, without the JSON envelope. */
  errorMessage: string;
  /**
   * When Pi sends the request again (ISO 8601), from the backoff in `auto_retry_start`. A time, not a
   * delay, so a late or replayed event still counts down to the right moment. Absent for a network wait.
   */
  retryAt?: string;
  /**
   * The request waits for the Mac's network to come back instead of counting retries
   * (runtime/offline-model-wait.ts); `attempt` and `maxAttempts` are 0.
   */
  waitingForNetwork?: true;
}

export type RuntimeEvent =
  | RuntimeAsyncTaskEvent
  | { type: "log"; line: string }
  | { type: "assistant_delta"; delta: string; inputId?: string }
  | { type: "thinking_delta"; delta: string }
  /** The model began streaming a tool call's arguments; the tool has not started executing yet. */
  | { type: "tool_call_preparing" }
  // Adapter-only proof that Pi is streaming a new assistant response, not an idle transcript replay.
  | { type: "assistant_turn_start" }
  | { type: "queue_update"; steering: readonly string[]; followUp: readonly string[] }
  | { type: "input_delivery"; role: "user" | "custom"; text: string; originatedBy: "user" | "main_agent" | "pi_extension" | "internal"; queueKind?: "steering" | "followUp" }
  /**
   * `turnActive` is adapter-only metadata rather than app-agentd wire protocol. Pi custom
   * messages are displayable context by default; only a true value means the message arrived
   * while Pi was running a turn and may safely revive a completed Pickle.
   */
  | { type: "input_message"; role: "user" | "custom"; text: string; originatedBy: "user" | "main_agent" | "pi_extension" | "internal"; display?: boolean; customType?: string; turnActive?: boolean; asyncTasks?: AsyncCompletionDelivery }
  | { type: "session_replaced"; reason: "new"; cwd?: string; sessionFilePath?: string }
  | { type: "status"; status: RuntimeSessionStatus; /** With `cancelled`: Picky stopped the turn, not the user. */ stoppedFor?: TurnStopReason; cycleId?: string; inputId?: string; summary?: string; /** With `failed`: Pi provider id of the model whose request failed. */ failedProvider?: string; /** With `failed`: the stored sign-in that provider used. */ failedAccount?: FailedAccount; finalAnswer?: string; noTurnRan?: boolean; preserveSessionState?: boolean; assistantRun?: RuntimeAssistantRunMetadata; compactionStarted?: boolean; compactionCompleted?: boolean; compactionFailed?: boolean; compactionReason?: string; compaction?: RuntimeCompactionResult; autoRetry?: RuntimeAutoRetry }
  /**
   * Per-turn assistant text flush. Emitted when a turn ends with both assistant
   * text and tool calls so the supervisor can speak the text-so-far through TTS
   * before the tool runs, instead of waiting until agent_end and concatenating
   * every text block of the agent run into one playback.
   */
  | { type: "turn_text_complete"; text: string; inputId?: string; assistantRun?: RuntimeAssistantRunMetadata }
  | { type: "tool"; toolCallId: string; name: string; status: "running" | "succeeded" | "failed"; preview?: string; argsPreview?: string; resultPreview?: string; resultJSONPreview?: string; resultPreviewTruncated?: boolean; resultPreviewRepaired?: boolean; subagentSummary?: PickySubagentToolSummary; durationMs?: number; filePath?: string; fileExistedBefore?: boolean; imagePath?: string; imageMimeType?: string }
  | { type: "todo_state"; todoState?: PickyTodoState }
  | { type: "subagent_invocation"; invocation: PickySubagentInvocation }
  | { type: "subagent_run_update"; update: PickySubagentRun }
  | { type: "extension_ui"; request: Record<string, unknown>; waitsForInput: boolean }
  | { type: "extension_ui_cancelled"; requestId: string }
  | { type: "session_info"; name: string }
  /** Adapter-only: a requested plugin resource reload finished without a visible turn. */
  | { type: "resources_reloaded" }
  /** Adapter-only: a plugin reload's async replacement fence ended; idle admission may reopen. */
  | { type: "resource_reload_fence_released" }
  | { type: "context_usage"; usage: { tokens: number | null; contextWindow: number; percent: number | null } | undefined }
  /** A model request finished and wrote a prompt cache entry that lapses at `expiresAt` (epoch ms). */
  | { type: "prompt_cache"; usedAt: number; expiresAt: number; freeCompaction: boolean }
  /**
   * Adapter-only latency evidence: one model request (not a cache warm) started, got its first
   * provider event, or settled. Emitted when it happens, so a listener's own clock is accurate;
   * `elapsedMs` is measured from the request's start. Diagnostics only, never turn output.
   */
  | { type: "model_request"; requestId: string; phase: ModelRequestPhase; elapsedMs?: number; stopReason?: string };

export type ModelRequestPhase = "started" | "firstEvent" | "settled";

export interface RuntimeExtensionToolResult {
  isError: boolean;
  text: string;
  details?: Record<string, unknown>;
}

export interface RuntimeExtensionCommandResult {
  /** `ctx.ui.notify` text the command produced while Picky suppressed it, in order. */
  notifications: string[];
}

export interface RuntimeSteerResult {
  /**
   * True when Pi handled the prompt synchronously inside `session.prompt()` without starting an
   * agent turn (e.g. a `/slash` extension command or an `input` handler returning `handled`).
   * The runtime synthesizes a terminal `completed` status for those, and callers should NOT
   * resurrect the session into `running` afterwards.
   */
  handledSynchronously: boolean;
  /**
   * True when Pi queued the prompt into the running turn or started a turn with it, so the model
   * reads it as the next user message. Absent when a command or an `input` handler consumed it,
   * or when Picky held it for later.
   */
  deliveredToModel?: boolean;
}

export interface AnswerExtensionUiOptions {
  ignoreUnknown?: boolean;
}

/**
 * `reloaded`: resources were reloaded now. `deferred`: the session is busy (responding,
 * compacting, async work) and reloads itself at the next safe point. `unchanged`: nothing pending.
 * `failed`: Pi could not reload (error, unsupported, or timed out); current plugins stay active.
 */
export type RuntimeResourceReloadOutcome = "reloaded" | "deferred" | "unchanged" | "failed";

export interface RuntimeResourceReloadHost {
  /** Runs held user input through the host's normal input admission (async admission reopen). */
  runInput(effect: () => Promise<void>): Promise<void>;
}

/**
 * What a live session actually loaded, keyed by file path. The Hub joins this with Pi's static
 * resource resolution to show load errors and what each extension registered. Inline extensions
 * that Picky composes itself have no file path on disk and never match a listed resource.
 */
export interface RuntimeLoadedResources {
  extensions: Array<{ path: string; resolvedPath: string; tools: string[]; commands: string[]; events: string[] }>;
  extensionErrors: Array<{ path: string; error: string }>;
  /** Skills Pi skipped because another skill with the same name loaded first. */
  skillCollisions: Array<{ name: string; winnerPath: string; loserPath: string }>;
}

export interface RuntimeSessionHandle {
  readonly asyncTasks?: RuntimeAsyncTaskControl;
  /**
   * Ask the runtime to pick up changed plugins (extensions, skills, MCP servers) without
   * interrupting the user. Idle sessions reload immediately; busy sessions hold new follow-ups
   * and reload before delivering them, so they see the new resources.
   */
  requestResourceReload?(): Promise<RuntimeResourceReloadOutcome>;
  /** Completes a pending or in-flight resource reload before new input. Never requests one. */
  settleResourceReload?(): Promise<RuntimeResourceReloadOutcome>;
  readonly hasPendingResourceReload?: boolean;
  /** An extension's blocking dialog (a question, a confirmation) waits for the user, before or after it reached the session's stored state. */
  readonly hasPendingExtensionUi?: boolean;
  setResourceReloadHost?(host: RuntimeResourceReloadHost): void;
  /** Extensions, load errors, and skill collisions from the session's current resource loader. */
  describeLoadedResources?(): RuntimeLoadedResources;
  id: string;
  /** Resolves when the follow-up is accepted/queued, not when the agent finishes the turn. */
  followUp(prompt: BuiltPrompt): Promise<void>;
  /** Resolves when replacement input is accepted/queued after interruption, not when the agent finishes the turn. */
  interrupt?(prompt: BuiltPrompt): Promise<void>;
  steer(prompt: BuiltPrompt): Promise<RuntimeSteerResult>;
  /** `reason` travels on the `cancelled` status the stop reports, so the conversation says who stopped the turn. */
  abort(reason?: TurnStopReason): Promise<void>;
  /**
   * Permanently release a discarded runtime. Implementations must make this
   * idempotent and emit Pi's session-shutdown lifecycle before invalidation.
   * Ordinary user aborts deliberately keep the handle reusable.
   */
  dispose?(): Promise<void>;
  /**
   * Temporarily stop extension-originated input delivery while Picky is replacing
   * a main voice turn. The Pi session stays reusable; supported extensions defer
   * their own external delivery until the host releases this barrier.
   */
  setExternalDeliveryPaused?(paused: boolean): void;
  /**
   * Where the cron extension's session delegate lives, while that extension owns this session's cron bridge. A sleeping Pickle's
   * Host holds the session with it (domain/cron-session-delegate.ts). Undefined without the extension, or after dispose.
   */
  cronSessionDelegate?(): CronSessionDelegateInfo | undefined;
  /** Reload credentials changed by another local Pi/Picky process without replacing the session. */
  reloadAuthentication?(): Promise<void>;
  /** Mirrors Pi TUI `/compact`: aborts an active turn first, then compacts the session. */
  compact?(customInstructions?: string): Promise<void>;
  newSession?(): Promise<{ cancelled: boolean }>;
  executeUserBash?(command: string, options?: { excludeFromContext?: boolean; onOutputChunk?: (chunk: string) => void }): Promise<RuntimeBashExecutionResult>;
  /**
   * Deliver an answer to an extension UI request. Set `options.ignoreUnknown`
   * when the caller is doing idempotent cleanup (e.g. supervisor cancel-on-followUp
   * for a dialog the runtime/bridge may have already discarded) and a stale
   * request id must not become a fatal error that blocks subsequent user input.
   */
  answerExtensionUi?(requestId: string, value: unknown, options?: AnswerExtensionUiOptions): Promise<void>;
  /**
   * Append a synthetic user/assistant pair to the start of a fresh session
   * transcript without invoking the model. No-op when the session already has
   * messages (resumed sessions). Implementations should also persist the pair
   * via their session manager so the messages survive a daemon restart.
   */
  injectInitialBootstrap?(messages: { user: string; assistant: string }): Promise<void>;
  setThinkingLevel?(level: ThinkingLevel): void;
  getAssistantRunMetadata?(): RuntimeAssistantRunMetadata | undefined;
  /** Applies from the next provider request; requests to unsupported models are left unchanged. */
  setFastMode?(enabled: boolean): void;
  getFastModeState?(): RuntimeFastModeState;
  cycleThinkingLevel?(): RuntimeAssistantRunMetadata | undefined;
  setModel?(pattern?: string): Promise<RuntimeAssistantRunMetadata | undefined>;
  /** Direct selection keeps Pi's existing scopedModels unchanged. */
  setExactModel?(provider: string, modelId: string): Promise<RuntimeAssistantRunMetadata | undefined>;
  listRuntimeOptions?(): Promise<RuntimeSessionOptions>;
  cycleModel?(direction: ModelCycleDirection): Promise<RuntimeAssistantRunMetadata | undefined>;
  listSlashCommands?(): RuntimeSlashCommand[] | Promise<RuntimeSlashCommand[]>;
  getAutocompleteCapabilities?(): RuntimeAutocompleteCapabilities;
  queryAutocomplete?(query: RuntimeAutocompleteQuery): Promise<RuntimeAutocompleteSuggestions>;
  applyAutocomplete?(request: RuntimeAutocompleteApplyRequest): RuntimeAutocompleteCompletion;
  listRewindTargets?(): RewindTarget[];
  rewindToEntry?(entryId: string): Promise<RewindResult>;
  /** Moves the leaf back to where `rewindToEntry` found it. Throws when something was added since. */
  undoRewind?(undo: RewindUndoRef): Promise<RewindResult>;
  getActiveBranchTranscript?(): RewindBranchMessage[];
  getTodoStateResolution?(): RuntimeTodoStateResolution;
  /**
   * Lets the host (supervisor) tell the runtime whether it currently surfaces
   * a pending extension UI request to the user. The runtime uses the callback
   * at end-of-turn normalization to disambiguate a legitimate waiting_for_input
   * (runtime tracks a pending request AND host has the matching question
   * bubble) from a ghost waiting_for_input (runtime resurrected a stale
   * pending request via Pi resume but the host has no question to answer).
   * No-op runtimes (mock, tests without supervisor) may leave this unset.
   */
  setHostPendingExtensionUiPresent?(present: () => boolean): void;
  clearQueue(): { steering: string[]; followUp: string[] };
  getSteeringMessages(): readonly string[];
  getFollowUpMessages(): readonly string[];
  /**
   * Per-item queue edits, addressed by position in the `getSteeringMessages()` /
   * `getFollowUpMessages()` snapshot the caller just read. Each returns false when that
   * position is gone (the agent already drained it), so callers can report a lost race
   * without side effects. Optional: a runtime whose queue cannot be edited item by item
   * leaves them unset and Picky reports the capability as unavailable.
   */
  removeQueuedMessage?(kind: "steering" | "followUp", index: number): boolean;
  /** Rewrites the text of one queued follow-up. Images of the original submission stay with it. */
  replaceQueuedFollowUpText?(index: number, text: string): boolean;
  /** Promotes one queued follow-up into the steering queue, attachments included. */
  moveFollowUpToSteering?(index: number): boolean;
  /**
   * Set while the runtime gives the entry at this position to the agent. The edits above return false for it until the
   * promise resolves; then the entry is either editable again or gone.
   */
  queuedMessageHandoff?(kind: "steering" | "followUp", index: number): Promise<void> | undefined;
  /** Reports the session as completed when no turn runs and nothing is queued any more: the input it was waiting to send was removed. */
  completeIfNothingLeft?(): void;
  /**
   * After `abort("input")`, once the message the turn was stopped for was sent or failed: follow-ups that waited for the turn
   * it starts are delivered now if it started none.
   */
  releaseYieldingFollowUps?(): void;
  /**
   * Pi's own session identifier. Extensions that persist per-session state key on this,
   * so Picky needs it to read their stores. Undefined for runtimes without Pi sessions.
   */
  getPiSessionId?(): string | undefined;
  /** True when an extension registered this slash command in the live session. */
  hasExtensionCommand?(name: string): boolean;
  /** True when an extension registered this tool in the live session. */
  hasExtensionTool?(name: string): boolean;
  /**
   * Executes a registered extension tool directly with structured parameters, outside any
   * agent turn. Preferred over the slash-command path when the command parses free text,
   * because user text can otherwise be mistaken for arguments.
   */
  runExtensionToolSilently?(name: string, params: Record<string, unknown>): Promise<RuntimeExtensionToolResult>;
  /**
   * Invokes a registered extension command handler directly, without routing it through
   * Pi's prompt path. Nothing is journaled (no user bubble, no command receipt) and the
   * command's `ctx.ui.notify` toasts are suppressed, so Picky-initiated housekeeping stays
   * invisible in the conversation. The suppressed text comes back to the caller, because it
   * is where extensions report outcomes a command handler cannot return.
   */
  runExtensionCommandSilently?(name: string, args: string): Promise<RuntimeExtensionCommandResult>;
  /**
   * Reverse a Pi server-side input rewrite (slash-command / `>subagent` mention expansion) back
   * to the raw text the user submitted, using mappings the runtime learned while pairing echoes.
   * Returns the input unchanged when no mapping is known. Optional: runtimes that never rewrite
   * input (mock) may leave this unset.
   */
  reverseInputExpansion?(text: string): string;
  readonly steeringMode: PickyQueueMode;
  readonly followUpMode: PickyQueueMode;
  /**
   * True when Pi is mid-turn (LLM streaming or awaiting tool result). Callers use this to
   * decide whether a new prompt will be queued by Pi (true) or executed inline (false).
   */
  readonly isStreaming: boolean;
  /**
   * True when the underlying agent session is currently running a compaction.
   * Optional capability: runtimes that cannot answer (mock, transcription-only)
   * leave this undefined and the supervisor treats it as not-compacting.
   */
  readonly isCompacting?: boolean;
  /** SDK run/settled hooks and prompt preflight, separate from streaming. */
  readonly hasPendingAsyncWork?: boolean;
  /**
   * Path to the on-disk Pi JSONL transcript backing this runtime session. Returns undefined
   * for runtimes that do not persist transcripts (e.g. mock). Callers use this to fork an
   * existing session before any diagnostic `pi session: <path>` log line has surfaced.
   */
  getSessionFilePath?(): string | undefined;
  subscribe(listener: (event: RuntimeEvent) => void): () => void;
}

export interface RuntimeCreateOptions {
  /** Explicit per-Pickle opt-in. Absent in production and main-agent creation. */
  asyncTaskHost?: RuntimeAsyncTaskOwner;
  cwd?: string;
  sessionId?: string;
  /**
   * Explicit Pi session name for a brand-new session, written before the first prompt so
   * name-generating extensions (e.g. auto-name) see a named session and keep this title.
   */
  sessionName?: string;
  /** Undefined preserves startup defaults; null explicitly uses Pi defaults. */
  modelPattern?: string | null;
  thinkingLevel?: ThinkingLevel | null;
}

export interface AgentRuntime {
  create(prompt: BuiltPrompt, options: RuntimeCreateOptions): Promise<RuntimeSessionHandle>;
  prewarm?(options: RuntimeCreateOptions): Promise<RuntimeSessionHandle>;
  resume?(sessionFilePath: string, options: RuntimeCreateOptions): Promise<RuntimeSessionHandle>;
  setThinkingLevel?(level: ThinkingLevel): void;
  setModelPattern?(pattern?: string): boolean;
  setCustomTools?(tools: RuntimeCustomTool[]): void;
  listAvailableModels?(options?: { cwd?: string }): Promise<RuntimeModelOption[]>;
  /** Writes Pi global enabledModels with an opaque compare-and-swap revision. */
  setGlobalModelScope?(change: RuntimeGlobalModelScopeChange): Promise<void>;
  /**
   * When the host disables TTS, runtimes that produce audio output should
   * switch their output modality to text-only.
   */
  setMainAgentTTSEnabled?(enabled: boolean): void;
}

export type { TurnStopReason };
