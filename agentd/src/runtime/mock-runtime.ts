import type { TurnStopReason } from "../domain/turn-stop-marker.js";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { buildRewindTargets } from "../domain/rewind-targets.js";
import { AsyncTaskHostBridge } from "./async-task-host-bridge.js";
import type { BuiltPrompt } from "../prompt-builder.js";
import type { CronSessionDelegateInfo } from "../domain/cron-session-delegate.js";
import { STEER_PREFIX } from "../domain/log-prefixes.js";
import { RuntimeWorkingDirectoryMissingError } from "../domain/working-directory.js";
import type { ModelCycleDirection, PickyQueueMode } from "../protocol.js";
import type { AgentRuntime, AnswerExtensionUiOptions, RuntimeCreateOptions, RewindBranchMessage, RewindResult, RewindTarget, RewindUndoRef, RuntimeAssistantRunMetadata, RuntimeEvent, RuntimeFastModeState, RuntimeGlobalModelScopeChange, RuntimeModelOption, RuntimeSessionHandle, RuntimeSessionOptions, RuntimeSlashCommand, RuntimeSteerResult, RuntimeTextCompleter, ThinkingLevel } from "./types.js";
import { modelScopeRevision, validateExactModelScope } from "./pi-model-resolution.js";
import { PiModelScopeConflictError } from "./model-scope-errors.js";

export interface MockRuntimeOptions {
  /** Hand every runtime an async-task owner with no providers: coverage is ready and nothing ever runs. */
  trackAsyncWork?: boolean;
  /** Every follow-up (and a created Pickle's first prompt) ends its turn with a `completed` status shortly after it, so a process test sees a Pickle finish. */
  completeTurns?: boolean;
  /**
   * Where each Pickle's runtime keeps a stand-in for the Pi session file. Pi writes one for every session and logs `pi session: <path>`, which
   * is how a Pickle becomes one that can be resumed (an idle child only releases itself then). The mock writes an empty file and logs the same line.
   */
  piSessionFileDir?: string;
  /**
   * The runtime can resume a saved session, which the mock otherwise cannot. Like Pi, it refuses a session whose working folder
   * is gone (`RuntimeWorkingDirectoryMissingError`) or whose Pi session file is gone, and otherwise hands back a fresh handle. Off by default, so a child the Host
   * starts again for a saved session still answers input with `runtimeUnavailable` unless a test turns this on.
   */
  resumeSessions?: boolean;
  /**
   * Stands in for the cron extension in a Pickle's runtime (`PICKY_AGENTD_MOCK_CRON_DELEGATE_MODULE`): each runtime with a Pi session
   * file reports this module as its session's cron delegate, under `cronAgentDir`, so a process test can follow the Host's lease.
   */
  cronSessionDelegate?: { modulePath: string; agentDir: string };
}

export class MockRuntime implements AgentRuntime, RuntimeTextCompleter {
  private sequence = 0;
  private globalModelPatterns: string[] | undefined;

  resume?: (sessionFilePath: string, options: RuntimeCreateOptions) => Promise<RuntimeSessionHandle>;

  constructor(private readonly options: MockRuntimeOptions = {}) {
    if (options.resumeSessions) this.resume = (sessionFilePath, createOptions) => this.resumeSession(sessionFilePath, createOptions);
  }

  private async resumeSession(sessionFilePath: string, options: RuntimeCreateOptions): Promise<RuntimeSessionHandle> {
    if (options.cwd && !statSync(options.cwd, { throwIfNoEntry: false })?.isDirectory()) throw new RuntimeWorkingDirectoryMissingError(resolve(options.cwd));
    // Pi opens the saved session file, so a file that is gone fails the resume too.
    if (!statSync(sessionFilePath, { throwIfNoEntry: false })?.isFile()) throw new Error(`Pi session file not found: ${sessionFilePath}`);
    const handle = new MockRuntimeSession(`mock-${++this.sequence}`, () => this.globalModelPatterns, this.options.completeTurns === true);
    handle.pickySessionId = options.sessionId;
    queueMicrotask(() => handle.emit({ type: "log", line: "mock runtime resumed" }));
    this.reportCronSessionDelegate(handle, options, sessionFilePath);
    return this.withAsyncTracking(handle, options);
  }

  private async withAsyncTracking(handle: MockRuntimeSession, options: RuntimeCreateOptions | undefined): Promise<RuntimeSessionHandle> {
    if (!this.options.trackAsyncWork || !options?.asyncTaskHost || !options.sessionId) return handle;
    // The bridge listens on a bus of its own, so no provider can ever register: zero providers means ready.
    const bridge = new AsyncTaskHostBridge(createEventBus(), options.sessionId, options.asyncTaskHost, () => {});
    await bridge.bind(randomUUID(), []);
    return Object.assign(handle, { asyncTasks: bridge });
  }

  /** Writes the stand-in file and reports it the way the Pi runtime does: once the supervisor has subscribed, not before. */
  private reportPiSessionFile(handle: MockRuntimeSession, options: RuntimeCreateOptions | undefined): void {
    const dir = this.options.piSessionFileDir;
    if (!dir || !options?.sessionId) return;
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${options.sessionId}.jsonl`);
    writeFileSync(path, "", { flag: "a" });
    handle.piSessionFile = path;
    handle.reportOnFirstSubscription({ type: "log", line: `pi session: ${path}` });
    this.reportCronSessionDelegate(handle, options, path);
  }

  private reportCronSessionDelegate(handle: MockRuntimeSession, options: RuntimeCreateOptions | undefined, piSessionFile: string): void {
    const delegate = this.options.cronSessionDelegate;
    if (!delegate || !options?.sessionId) return;
    const info = { ...delegate, piSessionId: options.sessionId, piSessionFile };
    handle.cronSessionDelegate = () => info;
  }

  async complete(input: { system: string; prompt: string; maxTokens?: number }): Promise<string> {
    const candidates = JSON.parse(input.prompt) as Array<{ id?: unknown; input?: unknown }>;
    if (!Array.isArray(candidates)) throw new Error("Mock classifier prompt must be a JSON array");
    return JSON.stringify(candidates.flatMap((candidate) => {
      if (typeof candidate.id !== "string" || typeof candidate.input !== "string") return [];
      return [{ id: candidate.id, category: mockCategory(candidate.input) }];
    }));
  }

  async setGlobalModelScope(change: RuntimeGlobalModelScopeChange): Promise<void> {
    if (modelScopeRevision(this.globalModelPatterns) !== change.expectedRevision) {
      throw new PiModelScopeConflictError();
    }
    this.globalModelPatterns = change.mode === "all" ? undefined : validateExactModelScope(change.patterns ?? []);
  }
  async create(prompt: BuiltPrompt, options?: RuntimeCreateOptions): Promise<RuntimeSessionHandle> {
    const handle = new MockRuntimeSession(`mock-${++this.sequence}`, () => this.globalModelPatterns, this.options.completeTurns === true);
    handle.pickySessionId = options?.sessionId;
    handle.appendMockTurn(prompt.text, `Mock response to: ${prompt.text}`);
    this.reportPiSessionFile(handle, options);
    queueMicrotask(() => {
      handle.emit({ type: "log", line: `mock runtime accepted prompt (${prompt.text.length} chars)` });
      handle.emit({ type: "status", status: "running", summary: "Mock session running" });
    });
    if (!handle.askIfScripted(prompt.text)) handle.completeTurnSoon();
    return this.withAsyncTracking(handle, options);
  }

  async prewarm(options?: RuntimeCreateOptions): Promise<RuntimeSessionHandle> {
    const handle = new MockRuntimeSession(`mock-${++this.sequence}`, () => this.globalModelPatterns, this.options.completeTurns === true);
    handle.pickySessionId = options?.sessionId;
    this.reportPiSessionFile(handle, options);
    queueMicrotask(() => {
      handle.emit({ type: "log", line: "mock runtime prewarmed" });
    });
    return this.withAsyncTracking(handle, options);
  }
}

function mockCategory(input: string): "fix" | "research" | "create" | "review" {
  if (/fix|bug|repair|\uC218\uC815|\uAC1C\uC120/i.test(input)) return "fix";
  if (/research|investigat|analy[sz]|\uC870\uC0AC|\uBD84\uC11D/i.test(input)) return "research";
  if (/review|verif|audit|critic|\uAC80\uD1A0/i.test(input)) return "review";
  return "create";
}

/** An input that contains this asks the user one question (a `confirm`), as an extension does, and its turn waits for the answer. */
export const MOCK_ASK_MARKER = "[mock:ask]";

/**
 * An input that contains this runs one `bash` call, `MOCK_TOOL_COMMAND`, whose output is `MOCK_TOOL_OUTPUT`, and ends its turn:
 * the call is reported as Pi reports it and, with a stand-in Pi session file, saved there as Pi saves it, so the tool history
 * reads it back (`PiToolHistoryReader`).
 */
export const MOCK_TOOL_MARKER = "[mock:tool]";
export const MOCK_TOOL_COMMAND = "printf '<script>alert(1)</script>'";
export const MOCK_TOOL_OUTPUT = "<script>alert(1)</script>\n<b>not bold</b>";

interface MockTreeEntry {
  entryId: string;
  role: "user" | "assistant";
  text: string;
  parentId?: string;
  createdAt: string;
}

export class MockRuntimeSession implements RuntimeSessionHandle {
  cronSessionDelegate?: () => CronSessionDelegateInfo | undefined;
  /** The stand-in Pi session file, when the runtime keeps one (`piSessionFileDir`). */
  piSessionFile?: string;
  private toolSequence = 0;
  /** The Picky session this runtime belongs to, named by the question it asks. */
  pickySessionId?: string;
  private pendingQuestionId?: string;
  private questionSequence = 0;
  /** Bumped by `abort`, so a question or an answer of the stopped turn does nothing when its timer fires. */
  private abortCount = 0;
  private listeners = new Set<(event: RuntimeEvent) => void>();
  private treeEntries: MockTreeEntry[] = [];
  private leafId?: string;
  private rewindSequence = 0;
  private undoable?: RewindUndoRef & { leafId: string | undefined };
  private steering: string[] = [];
  private followUpQueue: string[] = [];
  private modelIndex = 0;
  private thinkingIndex = 3;
  private fastModeEnabled = false;
  private readonly models: RuntimeModelOption[] = [
    // Simulates a fast-mode-capable model so the toggle path is exercisable without a provider.
    { provider: "mock", modelId: "gpt-5.5", displayName: "mock/gpt-5.5", pattern: "mock/gpt-5.5", fastModeSupported: true },
    { provider: "mock", modelId: "opus-4-7", displayName: "mock/opus-4-7", pattern: "mock/opus-4-7" },
  ];
  private readonly thinkingLevels: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  steeringMode: PickyQueueMode = "one-at-a-time";
  followUpMode: PickyQueueMode = "one-at-a-time";
  isStreaming = false;
  isCompacting = false;
  private disposed = false;
  private eventForFirstSubscription: RuntimeEvent | undefined;

  constructor(
    readonly id: string,
    private readonly globalModelPatterns: () => string[] | undefined = () => undefined,
    private readonly completesTurns = false,
  ) {}

  /**
   * Ends the turn that was just started, when this runtime was built to finish its turns. A follow-up turn also
   * reports its input as delivered and streams the mock answer first, as Pi does, so the HUD journal records both.
   */
  completeTurnSoon(followUp?: { userText: string; assistantText: string }): void {
    if (!this.completesTurns) return;
    const timer = setTimeout(() => {
      if (this.disposed) return;
      if (followUp) {
        this.followUpQueue = this.followUpQueue.filter((text) => text !== followUp.userText);
        this.emitQueueUpdate();
        this.emit({ type: "input_delivery", role: "user", text: followUp.userText, originatedBy: "user", queueKind: "followUp" });
        this.emit({ type: "assistant_turn_start" });
        this.emit({ type: "assistant_delta", delta: followUp.assistantText });
      }
      this.emit({ type: "status", status: "completed", summary: "Mock turn complete" });
    }, 50);
    timer.unref?.();
  }

  async followUp(prompt: BuiltPrompt): Promise<void> {
    this.assertNotDisposed();
    this.followUpQueue.push(prompt.text);
    const assistantText = `Mock response to: ${prompt.text}`;
    this.appendMockTurn(prompt.text, assistantText);
    this.emitQueueUpdate();
    this.emit({ type: "log", line: `follow-up queued (${prompt.text.length} chars)` });
    this.emit({ type: "status", status: "running", summary: "Follow-up queued" });
    if (this.runToolIfScripted(prompt.text)) return;
    if (!this.askIfScripted(prompt.text, true)) this.completeTurnSoon({ userText: prompt.text, assistantText });
  }

  /** `MOCK_TOOL_MARKER`: the follow-up is delivered, runs one `bash` call, and its turn ends. Returns whether it ran. */
  runToolIfScripted(text: string): boolean {
    if (!text.includes(MOCK_TOOL_MARKER)) return false;
    const toolCallId = `mock-tool-${++this.toolSequence}`;
    const args = { command: MOCK_TOOL_COMMAND };
    const aborts = this.abortCount;
    const timer = setTimeout(() => {
      if (this.disposed || aborts !== this.abortCount) return;
      this.followUpQueue = this.followUpQueue.filter((queued) => queued !== text);
      this.emitQueueUpdate();
      this.emit({ type: "input_delivery", role: "user", text, originatedBy: "user", queueKind: "followUp" });
      this.emit({ type: "assistant_turn_start" });
      const argsPreview = JSON.stringify(args);
      this.emit({ type: "tool", toolCallId, name: "bash", status: "running", preview: argsPreview, argsPreview });
      if (this.piSessionFile) {
        const at = new Date().toISOString();
        appendFileSync(this.piSessionFile, [
          { type: "message", timestamp: at, message: { role: "assistant", content: [{ type: "toolCall", id: toolCallId, name: "bash", arguments: args }] } },
          { type: "message", timestamp: at, message: { role: "toolResult", toolCallId, toolName: "bash", content: [{ type: "text", text: MOCK_TOOL_OUTPUT }], isError: false } },
        ].map((record) => `${JSON.stringify(record)}\n`).join(""));
      }
      this.emit({ type: "tool", toolCallId, name: "bash", status: "succeeded", preview: MOCK_TOOL_OUTPUT, resultPreview: MOCK_TOOL_OUTPUT, durationMs: 12 });
      this.emit({ type: "assistant_delta", delta: "Mock ran a command." });
      this.emit({ type: "status", status: "completed", summary: "Mock turn complete" });
    }, 50);
    timer.unref?.();
    return true;
  }

  /**
   * An input with `MOCK_ASK_MARKER` takes its turn whether or not this runtime finishes turns by itself: it is delivered (a
   * follow-up leaves the queue), then asks a `confirm` and waits. `answerExtensionUi` ends the turn with an answer that names the
   * value it was given. Returns whether it asked.
   */
  askIfScripted(text: string, followUp = false): boolean {
    if (!text.includes(MOCK_ASK_MARKER)) return false;
    const requestId = `mock-question-${++this.questionSequence}`;
    this.pendingQuestionId = requestId;
    const aborts = this.abortCount;
    const timer = setTimeout(() => {
      if (this.disposed || aborts !== this.abortCount || this.pendingQuestionId !== requestId) return;
      if (followUp) {
        this.followUpQueue = this.followUpQueue.filter((queued) => queued !== text);
        this.emitQueueUpdate();
        this.emit({ type: "input_delivery", role: "user", text, originatedBy: "user", queueKind: "followUp" });
      }
      this.emit({ type: "assistant_turn_start" });
      this.emit({
        type: "extension_ui",
        waitsForInput: true,
        request: { id: requestId, sessionId: this.pickySessionId ?? this.id, method: "confirm", title: "Mock question", prompt: "Go ahead?", createdAt: new Date().toISOString() },
      });
    }, 50);
    timer.unref?.();
    return true;
  }

  async answerExtensionUi(requestId: string, value: unknown, options?: AnswerExtensionUiOptions): Promise<void> {
    if (this.pendingQuestionId !== requestId) {
      if (options?.ignoreUnknown) return;
      throw new Error(`Unknown extension UI request: ${requestId}`);
    }
    this.pendingQuestionId = undefined;
    const aborts = this.abortCount;
    // After the supervisor has recorded the answer, as a real turn goes on after its dialog closes.
    const timer = setTimeout(() => {
      if (this.disposed || aborts !== this.abortCount) return;
      this.emit({ type: "assistant_delta", delta: `Mock answer: ${JSON.stringify(value)}` });
      this.emit({ type: "status", status: "completed", summary: "Mock turn complete" });
    }, 50);
    timer.unref?.();
  }

  async steer(prompt: BuiltPrompt): Promise<RuntimeSteerResult> {
    this.assertNotDisposed();
    this.steering.push(prompt.text);
    this.emitQueueUpdate();
    this.emit({ type: "log", line: `${STEER_PREFIX}${prompt.text}` });
    return { handledSynchronously: false, deliveredToModel: true };
  }

  async abort(reason?: TurnStopReason): Promise<void> {
    if (this.disposed) return;
    this.abortCount += 1;
    this.pendingQuestionId = undefined;
    this.emit({ type: "status", status: "cancelled", summary: "Cancelled by app", ...(reason ? { stoppedFor: reason } : {}) });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.steering = [];
    this.followUpQueue = [];
    this.listeners.clear();
  }

  async compact(_customInstructions?: string): Promise<void> {
    this.assertNotDisposed();
    // Match AgentSession.compact(): an active turn is stopped before manual compaction starts.
    this.isStreaming = false;
    this.isCompacting = true;
    this.emit({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "manual" });
    this.isCompacting = false;
    this.emit({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "manual" });
  }

  getAssistantRunMetadata(): RuntimeAssistantRunMetadata {
    return this.currentAssistantRunMetadata();
  }

  setThinkingLevel(level: ThinkingLevel): void {
    this.thinkingIndex = this.thinkingLevels.indexOf(level);
  }

  setFastMode(enabled: boolean): void {
    this.fastModeEnabled = enabled;
  }

  getFastModeState(): RuntimeFastModeState {
    return { enabled: this.fastModeEnabled, supported: this.models[this.modelIndex]!.fastModeSupported === true };
  }

  cycleThinkingLevel(): RuntimeAssistantRunMetadata {
    this.thinkingIndex = (this.thinkingIndex + 1) % this.thinkingLevels.length;
    return this.currentAssistantRunMetadata();
  }

  async setExactModel(provider: string, modelId: string): Promise<RuntimeAssistantRunMetadata> {
    const selected = this.availableInGlobalScope().find((model) => model.provider === provider && model.modelId === modelId);
    if (!selected) throw new Error(`Model is not available in this session: ${provider}/${modelId}`);
    this.modelIndex = this.models.findIndex((model) => model.provider === selected.provider && model.modelId === selected.modelId);
    return this.currentAssistantRunMetadata();
  }

  async listRuntimeOptions(): Promise<RuntimeSessionOptions> {
    const patterns = this.globalModelPatterns();
    const current = this.models[this.modelIndex]!;
    const scopedModels = this.availableInGlobalScope();
    const scope = patterns?.length
      ? { mode: "exact" as const, patterns: [...patterns], editable: true, revision: modelScopeRevision(patterns), resolvedModelIds: scopedModels.map((model) => model.pattern) }
      : { mode: "all" as const, patterns: [], editable: true, revision: modelScopeRevision(undefined), resolvedModelIds: [] };
    return {
      models: scopedModels.map((model) => ({ ...model })),
      allModels: this.models.map((model) => ({ ...model })),
      globalScope: scope,
      effectiveScope: { ...scope, revision: undefined },
      thinkingLevels: [...this.thinkingLevels],
      currentModel: { provider: current.provider, modelId: current.modelId },
    };
  }

  async cycleModel(direction: ModelCycleDirection): Promise<RuntimeAssistantRunMetadata | undefined> {
    const scopedModels = this.availableInGlobalScope();
    if (scopedModels.length === 0) return this.currentAssistantRunMetadata();
    const current = this.models[this.modelIndex]!;
    const currentInScopeIndex = scopedModels.findIndex((model) => model.provider === current.provider && model.modelId === current.modelId);
    const nextIndex = currentInScopeIndex < 0
      ? direction === "backward" ? scopedModels.length - 1 : 0
      : (currentInScopeIndex + (direction === "backward" ? -1 : 1) + scopedModels.length) % scopedModels.length;
    const target = scopedModels[nextIndex]!;
    this.modelIndex = this.models.findIndex((model) => model.provider === target.provider && model.modelId === target.modelId);
    return this.currentAssistantRunMetadata();
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new Error(`Mock runtime session ${this.id} has been disposed`);
  }

  private availableInGlobalScope(): RuntimeModelOption[] {
    const patterns = this.globalModelPatterns();
    if (!patterns?.length) return this.models;
    const allowed = new Set(patterns.map((pattern) => pattern.toLowerCase()));
    return this.models.filter((model) => allowed.has(model.pattern.toLowerCase()));
  }

  private currentAssistantRunMetadata(): RuntimeAssistantRunMetadata {
    return { model: this.models[this.modelIndex]!.pattern, thinkingLevel: this.thinkingLevels[this.thinkingIndex] };
  }

  clearQueue(): { steering: string[]; followUp: string[] } {
    const result = { steering: [...this.steering], followUp: [...this.followUpQueue] };
    this.steering = [];
    this.followUpQueue = [];
    this.emitQueueUpdate();
    return result;
  }

  getSteeringMessages(): readonly string[] {
    return this.steering;
  }

  getFollowUpMessages(): readonly string[] {
    return this.followUpQueue;
  }

  getPiSessionId(): string | undefined {
    return this.id;
  }

  removeQueuedMessage(kind: "steering" | "followUp", index: number): boolean {
    const queue = kind === "steering" ? this.steering : this.followUpQueue;
    if (index < 0 || index >= queue.length) return false;
    queue.splice(index, 1);
    this.emitQueueUpdate();
    return true;
  }

  replaceQueuedFollowUpText(index: number, text: string): boolean {
    if (index < 0 || index >= this.followUpQueue.length) return false;
    this.followUpQueue[index] = text;
    this.emitQueueUpdate();
    return true;
  }

  moveFollowUpToSteering(index: number): boolean {
    if (index < 0 || index >= this.followUpQueue.length) return false;
    const [text] = this.followUpQueue.splice(index, 1);
    this.steering.push(text!);
    this.emitQueueUpdate();
    return true;
  }

  /** The mock has no extensions, so Picky reports scheduling as unavailable against it. */
  hasExtensionCommand(_name: string): boolean {
    return false;
  }

  listSlashCommands(): RuntimeSlashCommand[] {
    return [
      { name: "mock", description: "Mock runtime command", source: "extension" },
      { name: "skill:mock-skill", description: "Mock skill command", source: "skill" },
    ];
  }

  appendMockTurn(userText: string, assistantText: string): { userEntryId: string; assistantEntryId: string } {
    const userEntryId = `mock-rewind-user-${++this.rewindSequence}`;
    const assistantEntryId = `mock-rewind-assistant-${++this.rewindSequence}`;
    const now = new Date().toISOString();
    this.treeEntries.push({ entryId: userEntryId, role: "user", text: userText, parentId: this.leafId, createdAt: now });
    this.treeEntries.push({ entryId: assistantEntryId, role: "assistant", text: assistantText, parentId: userEntryId, createdAt: now });
    this.leafId = assistantEntryId;
    return { userEntryId, assistantEntryId };
  }

  listRewindTargets(): RewindTarget[] {
    return buildRewindTargets(this.activeBranchEntries().map((entry) => ({
      type: "message",
      id: entry.entryId,
      timestamp: entry.createdAt,
      message: { role: entry.role, content: entry.text, ...(entry.role === "assistant" ? { stopReason: "stop" } : {}) },
    })));
  }

  async rewindToEntry(entryId: string): Promise<RewindResult> {
    if (this.isStreaming) throw new Error("Cannot rewind while mock session is streaming");
    const entry = this.activeBranchEntries().find((candidate) => candidate.entryId === entryId);
    if (!entry) throw new Error(`Unknown rewind target: ${entryId}`);
    const previousLeafId = this.leafId;
    // A user message goes back to the input box and leaves the branch; an answer stays as the new end.
    this.leafId = entry.role === "user" ? entry.parentId : entry.entryId;
    const result: RewindResult = { ...(entry.role === "user" ? { editorText: entry.text } : {}), cancelled: false };
    if (previousLeafId === undefined || previousLeafId === this.leafId) return result;
    const undo = { markerEntryId: `mock-rewind-marker-${++this.rewindSequence}`, previousLeafId };
    this.undoable = { ...undo, leafId: this.leafId };
    return { ...result, undo };
  }

  async undoRewind(undo: RewindUndoRef): Promise<RewindResult> {
    if (this.isStreaming) throw new Error("Cannot undo a rewind while mock session is streaming");
    const current = this.undoable;
    if (!current || current.markerEntryId !== undo.markerEntryId || current.leafId !== this.leafId) throw new Error("This rewind can no longer be undone");
    this.leafId = undo.previousLeafId;
    this.undoable = undefined;
    return { cancelled: false };
  }

  getActiveBranchTranscript(): RewindBranchMessage[] {
    return this.activeBranchEntries().map((entry) => ({ role: entry.role, text: entry.text }));
  }

  private activeBranchEntries(): MockTreeEntry[] {
    const byId = new Map(this.treeEntries.map((entry) => [entry.entryId, entry]));
    const branch: MockTreeEntry[] = [];
    let cursor = this.leafId;
    while (cursor) {
      const entry = byId.get(cursor);
      if (!entry) break;
      branch.push(entry);
      cursor = entry.parentId;
    }
    return branch.reverse();
  }

  /** An event for the listener that subscribes first, which a runtime that creates its handle before anyone listens cannot deliver at creation. */
  reportOnFirstSubscription(event: RuntimeEvent): void {
    this.eventForFirstSubscription = event;
  }

  subscribe(listener: (event: RuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    const first = this.eventForFirstSubscription;
    this.eventForFirstSubscription = undefined;
    if (first) queueMicrotask(() => this.emit(first));
    return () => this.listeners.delete(listener);
  }

  emit(event: RuntimeEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private emitQueueUpdate(): void {
    this.emit({ type: "queue_update", steering: [...this.steering], followUp: [...this.followUpQueue] });
  }
}
