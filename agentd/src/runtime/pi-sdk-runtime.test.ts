import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { AutocompleteItem, AutocompleteProvider } from "@earendil-works/pi-tui";
import { type AgentSessionServices, type PromptOptions, createAgentSessionFromServices, SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { SessionStore } from "../session-store.js";
import { SessionSupervisor } from "../session-supervisor.js";
import type { PickyAgentSession } from "../protocol.js";
import { PickyAgentSessionSchema } from "../protocol.js";
import { SubagentRunUpdater } from "../application/subagent-run-updater.js";
import * as localLog from "../local-log.js";
import { PICKY_EXTERNAL_DELIVERY_PAUSE_QUERY_CHANNEL, PICKY_EXTERNAL_DELIVERY_PAUSE_STATE_CHANNEL, PiSdkRuntime, writeFilePathFromRawArgs } from "./pi-sdk-runtime.js";
import { createPickyRuntimeContractExtension } from "./picky-runtime-contract-extension.js";
import { createReportArtifactTool } from "./report-artifact-tool.js";
import { modelScopeRevision } from "./pi-model-resolution.js";
import { PI_MODEL_SCOPE_CONFLICT_CODE, PI_MODEL_SCOPE_CONFLICT_PREFIX, PiModelScopeConflictError } from "./model-scope-errors.js";
import type { RuntimeEvent } from "./types.js";
import { RuntimeWorkingDirectoryMissingError } from "../domain/working-directory.js";

class FakeSession extends EventEmitter {
  sessionFile = "/tmp/fake-session.jsonl";
  prompts: string[] = [];
  promptOptions: unknown[] = [];
  followUps: string[] = [];
  steers: string[] = [];
  aborts = 0;
  waitForIdleCalls = 0;
  compactionAborts = 0;
  abortOrder: string[] = [];
  newSessions = 0;
  reloads = 0;
  compactCalls: Array<string | undefined> = [];
  thinkingLevels: string[] = [];
  scopedModelUpdates: unknown[][] = [];
  scopedModels: Array<{ model: { provider: string; id: string; name?: string } }> = [];
  availableThinkingLevels: string[] = ["off", "low", "high"];
  modelUpdates: unknown[] = [];
  isStreaming = false;
  isCompacting = false;
  bound = false;
  uiContext?: Record<string, unknown>;
  // Mirrors the real Pi session queue surface so PiSdkRuntimeSession can call
  // getSteeringMessages / getFollowUpMessages / clearQueue without optional-chaining guards.
  steeringQueue: string[] = [];
  followUpQueue: string[] = [];
  steeringMode: "one-at-a-time" | "all" = "one-at-a-time";
  followUpMode: "one-at-a-time" | "all" = "one-at-a-time";
  getSteeringMessages(): readonly string[] { return this.steeringQueue; }
  getFollowUpMessages(): readonly string[] { return this.followUpQueue; }
  clearQueue(): { steering: string[]; followUp: string[] } {
    const cleared = { steering: this.steeringQueue.slice(), followUp: this.followUpQueue.slice() };
    this.steeringQueue = [];
    this.followUpQueue = [];
    return cleared;
  }
  state: {
    messages: Array<Record<string, unknown>>;
    model?: { api: string; provider: string; id: string };
  } = {
    messages: [],
    model: { api: "anthropic-messages", provider: "anthropic", id: "claude-fake" },
  };
  appendedMessages: Array<Record<string, unknown>> = [];
  extensionCommands: Array<{ invocationName: string; description?: string; sourceInfo?: { baseDir?: string; path?: string; source?: string; scope?: string; origin?: string } }> = [];
  promptTemplates: Array<{ name: string; description: string }> = [];
  skills: Array<{ name: string; description: string }> = [];
  activeToolNames = ["read", "bash", "edit", "write"];
  setActiveToolsByNameCalls: string[][] = [];
  bashExecutions: Array<{ command: string; excludeFromContext?: boolean }> = [];
  recordedBashResults: Array<{ command: string; result: unknown; excludeFromContext?: boolean }> = [];
  userBashEvents: Array<{ type?: "user_bash"; command: string; excludeFromContext: boolean; cwd: string }> = [];
  userBashResult?: unknown;
  extensionRunner = {
    getRegisteredCommands: () => this.extensionCommands,
    emitUserBash: async (event: { type?: "user_bash"; command: string; excludeFromContext: boolean; cwd: string }) => {
      this.userBashEvents.push(event);
      return this.userBashResult ? { result: this.userBashResult } : undefined;
    },
  };
  resourceLoader = {
    getSkills: () => ({ skills: this.skills }),
  };
  sessionManager = {
    getBranch: (): unknown[] => [],
    getCwd: () => "/tmp/project",
    appendMessage: (message: Record<string, unknown>): string => {
      this.appendedMessages.push(message);
      return `entry-${this.appendedMessages.length}`;
    },
  };
  projectedAppendedCount = 0;
  // Mirrors the real Pi 0.87+ contract where SessionManager is canonical for provider context:
  // refreshContext() projects sessionManager content into agent.state.messages.
  refreshContext(): void {
    this.state.messages = [...this.state.messages, ...this.appendedMessages.slice(this.projectedAppendedCount)];
    this.projectedAppendedCount = this.appendedMessages.length;
  }

  async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    (options as PromptOptions | undefined)?.preflightResult?.("started");
    this.emit("event", { type: "agent_start" });
    this.emit("event", { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "ok" } });
  }

  async followUp(text: string): Promise<void> {
    this.followUps.push(text);
  }

  async steer(text: string): Promise<void> {
    this.steers.push(text);
  }

  async abort(): Promise<void> {
    this.aborts += 1;
    this.abortOrder.push("session");
    this.isStreaming = false;
  }

  async waitForIdle(): Promise<void> {
    this.waitForIdleCalls += 1;
  }

  abortCompaction(): void {
    this.compactionAborts += 1;
    this.abortOrder.push("compaction");
    this.isCompacting = false;
  }

  async reload(): Promise<void> {
    this.reloads += 1;
  }

  async compact(instructions?: string): Promise<void> {
    this.compactCalls.push(instructions);
    // Pi's AgentSession.compact() aborts an active agent run before compaction. Mirror that public
    // SDK contract so the adapter regression tests exercise the same TUI behavior.
    if (this.isStreaming) await this.abort();
    // Real Pi SDK emits compaction_start *and* compaction_end around `session.compact()`; mirror
    // both here so the runtime-event handler sees the same lifecycle and the recovery handler
    // owns the compactionCompleted emission (no manual duplicate from the /compact slash handler).
    this.emit("event", { type: "compaction_start", reason: "manual" });
    this.emit("event", { type: "compaction_end", reason: "manual", willRetry: false, aborted: false, result: { summary: "요약" } });
  }

  async executeBash(command: string, _onChunk?: (chunk: string) => void, options?: { excludeFromContext?: boolean }): Promise<{ output: string; exitCode: number; cancelled: boolean; truncated: boolean }> {
    this.bashExecutions.push({ command, excludeFromContext: options?.excludeFromContext });
    _onChunk?.("/tmp/project\n");
    const result = { output: "/tmp/project\n", exitCode: 0, cancelled: false, truncated: false };
    this.recordBashResult(command, result, options);
    return result;
  }

  recordBashResult(command: string, result: unknown, options?: { excludeFromContext?: boolean }): void {
    this.recordedBashResults.push({ command, result, excludeFromContext: options?.excludeFromContext });
  }

  getActiveToolNames(): string[] {
    return [...this.activeToolNames];
  }

  setActiveToolsByName(toolNames: string[]): void {
    this.setActiveToolsByNameCalls.push([...toolNames]);
    this.activeToolNames = [...toolNames];
  }

  setThinkingLevel(level: string): void {
    this.thinkingLevels.push(level);
  }

  setScopedModels(scopedModels: unknown[]): void {
    this.scopedModelUpdates.push(scopedModels);
    this.scopedModels = scopedModels as Array<{ model: { provider: string; id: string; name?: string } }>;
  }

  getAvailableThinkingLevels(): string[] {
    return this.availableThinkingLevels;
  }

  async setModel(model: { provider?: string; id?: string; model?: string; api?: string }): Promise<void> {
    this.modelUpdates.push(model);
    this.state.model = {
      api: model.api ?? "fake-api",
      provider: model.provider ?? "fake-provider",
      id: model.id ?? model.model ?? "fake-model",
    };
  }

  async bindExtensions(options?: { uiContext?: Record<string, unknown> }): Promise<void> {
    this.bound = true;
    this.uiContext = options?.uiContext;
  }

  subscribe(listener: (event: unknown) => void): () => void {
    this.on("event", listener);
    return () => this.off("event", listener);
  }
}

class BlockingAbortSession extends FakeSession {
  abortGate?: Promise<unknown>;

  override async abort(): Promise<void> {
    this.aborts += 1;
    await this.abortGate;
    this.isStreaming = false;
  }
}

class SilentSlashCommandSession extends FakeSession {
  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    (options as PromptOptions | undefined)?.preflightResult?.("handled");
    // No events emitted - simulates Pi handling /slash extension commands or input handlers
    // that return action: "handled" without starting an agent turn.
  }
}

// Mirrors the real Pi runtime more closely than `SilentSlashCommandSession`: `session.prompt()`
// suspends at an internal `await` (Pi awaits `_tryExecuteExtensionCommand`) before resuming and
// running `preflightResult("handled")` -> `return` synchronously. That microtask ordering reverses
// the queue-up order of the awaiting-acceptance continuation vs the prompt-resolution `.then`
// handler in PiSdkRuntimeSession.promptUntilAccepted, which used to leak through as a missing
// `Handled without agent turn` synthetic completion (`/diff-review` HUD spinner regression).
class AsyncSilentSlashCommandSession extends FakeSession {
  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    // Yield once before calling preflightResult so the call site has time to register its
    // `promptPromise.then` handler. This reproduces the real Pi flow where `_tryExecuteExtensionCommand`
    // suspends `prompt()` until the slash handler resolves.
    await Promise.resolve();
    (options as PromptOptions | undefined)?.preflightResult?.("handled");
  }
}

// Mirrors Pi's server-side slash command expansion: when a /skill:<name> prompt arrives during
// an active stream, Pi enqueues an expanded form (e.g. the SKILL.md body) into followUpQueue
// instead of the raw text the user typed. The runtime adapter is expected to capture the raw ->
// expansion mapping by diffing this queue right after the prompt is accepted.
class SkillExpansionFakeSession extends FakeSession {
  expansionFor(rawText: string): string {
    const match = rawText.match(/^\/skill:([\w.-]+)/);
    if (!match) return rawText;
    return `<skill name="${match[1]}">SKILL body for ${match[1]}</skill>\n${rawText.slice(match[0].length).trim()}`;
  }

  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    if (this.isStreaming && text.startsWith("/skill:")) {
      this.followUpQueue.push(this.expansionFor(text));
    }
    (options as PromptOptions | undefined)?.preflightResult?.(this.isStreaming ? "queued" : "started");
  }
}

class QueuedPromptStartSession extends FakeSession {
  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    const streamingBehavior = (options as { streamingBehavior?: "steer" | "followUp" } | undefined)?.streamingBehavior;
    if (this.isStreaming && streamingBehavior === "steer") {
      this.steeringQueue.push(text);
      this.emit("event", { type: "queue_update", steering: [...this.steeringQueue], followUp: [...this.followUpQueue] });
    }
    if (this.isStreaming && streamingBehavior === "followUp") {
      this.followUpQueue.push(text);
      this.emit("event", { type: "queue_update", steering: [...this.steeringQueue], followUp: [...this.followUpQueue] });
    }
    (options as PromptOptions | undefined)?.preflightResult?.(this.isStreaming ? "queued" : "started");
    await new Promise<void>(() => undefined);
  }
}

class CompactionFlushSession extends FakeSession {
  private flushResolved?: () => void;
  private readonly flushed = new Promise<void>((resolve) => {
    this.flushResolved = resolve;
  });

  waitForFlush(): Promise<void> {
    return this.flushed;
  }

  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    this.isStreaming = true;
    this.emit("event", { type: "agent_start" });
    (options as PromptOptions | undefined)?.preflightResult?.("started");
  }

  followUpImages: unknown[] = [];

  override async followUp(text: string, images?: unknown): Promise<void> {
    this.followUps.push(text);
    this.followUpImages.push(images);
    this.followUpQueue.push(text);
    this.emit("event", { type: "queue_update", steering: [...this.steeringQueue], followUp: [...this.followUpQueue] });
    this.flushResolved?.();
  }
}

class RetryCompactionFlushSession extends FakeSession {
  private flushResolved?: () => void;
  private readonly flushed = new Promise<void>((resolve) => {
    this.flushResolved = resolve;
  });

  waitForFlush(): Promise<void> {
    return this.flushed;
  }

  override async steer(text: string): Promise<void> {
    this.steers.push(text);
    this.steeringQueue.push(text);
    this.emit("event", { type: "queue_update", steering: [...this.steeringQueue], followUp: [...this.followUpQueue] });
  }

  override async followUp(text: string): Promise<void> {
    this.followUps.push(text);
    this.followUpQueue.push(text);
    this.emit("event", { type: "queue_update", steering: [...this.steeringQueue], followUp: [...this.followUpQueue] });
    this.flushResolved?.();
  }
}

type InputObserverSession = FakeSession & {
  finalInputHandler?: (event: { type: "input"; text: string; source: "rpc" }) => Promise<unknown> | unknown;
};

class SkillRewriteEchoSession extends SkillExpansionFakeSession {
  finalInputHandler?: (event: { type: "input"; text: string; source: "rpc" }) => Promise<unknown> | unknown;

  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    if (text.startsWith("/skill:")) {
      // Mirrors Pi rewriting the prompt server-side (observed via the RPC input
      // event) and persisting the expansion as a role="user" message.
      await this.finalInputHandler?.({ type: "input", text: this.expansionFor(text), source: "rpc" });
      this.emit("event", { type: "message_start", message: { role: "user", content: this.expansionFor(text) } });
    }
    (options as PromptOptions | undefined)?.preflightResult?.("started");
  }
}

class RewriteInterleaveSession extends QueuedPromptStartSession {
  finalInputHandler?: (event: { type: "input"; text: string; source: "rpc" }) => Promise<unknown> | unknown;

  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    await this.finalInputHandler?.({ type: "input", text: "delegate subagent:worker now", source: "rpc" });
    this.emit("event", { type: "message_start", message: { role: "user", content: "extension injected follow-up" } });
    this.emit("event", { type: "message_start", message: { role: "user", content: "delegate subagent:worker now" } });
    (options as PromptOptions | undefined)?.preflightResult?.("started");
    await new Promise<void>(() => undefined);
  }
}

class SameTextRewriteInterleaveSession extends RewriteInterleaveSession {
  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    // Discovered extensions run before Picky's last-loaded observer. A user
    // message they emit here must not consume the delivery even when its text
    // equals the final RPC rewrite observed immediately afterward.
    this.emit("event", { type: "message_start", message: { role: "user", content: "delegate subagent:worker now" } });
    await this.finalInputHandler?.({ type: "input", text: "delegate subagent:worker now", source: "rpc" });
    this.emit("event", { type: "message_start", message: { role: "user", content: "delegate subagent:worker now" } });
    (options as PromptOptions | undefined)?.preflightResult?.("started");
    await new Promise<void>(() => undefined);
  }
}

class RaceSkillExpansionFakeSession extends SkillExpansionFakeSession {
  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    if (this.isStreaming && text.startsWith("/skill:")) {
      const expansion = this.expansionFor(text);
      this.followUpQueue.push(expansion);
      this.emit("event", { type: "queue_update", steering: [...this.steeringQueue], followUp: [...this.followUpQueue] });
    }
    (options as PromptOptions | undefined)?.preflightResult?.(this.isStreaming ? "queued" : "started");
  }
}

class PreflightCompactionSession extends FakeSession {
  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    this.isCompacting = true;
    this.emit("event", { type: "compaction_start", reason: "threshold" });
    this.isCompacting = false;
    this.emit("event", { type: "compaction_end", reason: "threshold", willRetry: false, aborted: false, result: { summary: "요약" } });
    (options as PromptOptions | undefined)?.preflightResult?.("started");
    this.isStreaming = true;
    this.emit("event", { type: "agent_start" });
    this.emit("event", { type: "message_start", message: { role: "user", content: text } });
    this.emit("event", { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "continued" } });
  }
}

class BlockingPromptSession extends FakeSession {
  private promptFinished: Promise<void>;
  private finishPrompt!: () => void;

  constructor() {
    super();
    this.promptFinished = new Promise((resolve) => {
      this.finishPrompt = resolve;
    });
  }

  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    (options as PromptOptions | undefined)?.preflightResult?.("started");
    this.emit("event", { type: "agent_start" });
    await this.promptFinished;
  }

  resolvePrompt(): void {
    this.finishPrompt();
  }
}

class BusyRejectAfterAcceptedSession extends FakeSession {
  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    (options as PromptOptions | undefined)?.preflightResult?.("started");
    throw new Error("Agent is already processing. Wait for completion before continuing.");
  }
}

class BusyRejectBeforeAcceptedSession extends FakeSession {
  override async prompt(text: string, options?: unknown): Promise<void> {
    this.prompts.push(text);
    this.promptOptions.push(options);
    throw new Error("Agent is already processing. Wait for completion before continuing.");
  }
}

function makeRuntime(fakeSession: FakeSession): PiSdkRuntime {
  return new PiSdkRuntime({
    getAgentDir: () => "/tmp/.pi/agent",
    createServices: vi.fn(async () => ({ diagnostics: [] })) as never,
    createSessionFromServices: vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } })) as never,
    createRuntime: vi.fn(async (factory, options) => {
      const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
      return {
        session: result.session,
        services: result.services,
        diagnostics: result.diagnostics,
        setRebindSession: vi.fn(),
        cwd: options.cwd,
        newSession: vi.fn(async () => {
          fakeSession.newSessions += 1;
          return { cancelled: false };
        }),
      };
    }) as never,
  });
}

function makeRuntimeWithInputObserver(fakeSession: InputObserverSession): PiSdkRuntime {
  return new PiSdkRuntime({
    getAgentDir: () => "/tmp/.pi/agent",
    createServices: vi.fn(async (options) => {
      const inline = options.resourceLoaderOptions?.extensionFactories?.at(-1);
      const factory = typeof inline === "function" ? inline : inline?.factory;
      await factory?.({
        on: (event: string, handler: RewriteInterleaveSession["finalInputHandler"]) => {
          if (event === "input") fakeSession.finalInputHandler = handler;
        },
      } as never);
      return { diagnostics: [] };
    }) as never,
    createSessionFromServices: vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } })) as never,
    createRuntime: vi.fn(async (factory, options) => {
      const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
      return {
        session: result.session,
        services: result.services,
        diagnostics: result.diagnostics,
        setRebindSession: vi.fn(),
        cwd: options.cwd,
      };
    }) as never,
  });
}

describe("PiSdkRuntime", () => {
  it("refuses to resume in a deleted working folder with a typed error naming the folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-pi-runtime-missing-cwd-"));
    const missing = join(dir, "deleted-worktree");
    const sessionFilePath = join(dir, "persisted.jsonl");
    await writeFile(sessionFilePath, `${JSON.stringify({ type: "session", version: 3, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", timestamp: "2026-01-01T00:00:00.000Z", cwd: missing })}\n`);
    // Pi's own session runtime performs the folder check; only service loading is faked.
    const runtime = new PiSdkRuntime({
      getAgentDir: () => join(dir, "agent"),
      createServices: vi.fn(async () => ({ diagnostics: [] })) as never,
      createSessionFromServices: vi.fn(async () => ({ session: new FakeSession(), extensionsResult: { extensions: [], errors: [], runtime: {} } })) as never,
    });

    const error = await runtime.resume(sessionFilePath, { cwd: missing, sessionId: "pickle-1" }).catch((caught: unknown) => caught);
    await rm(dir, { recursive: true, force: true });

    expect(error).toBeInstanceOf(RuntimeWorkingDirectoryMissingError);
    expect(error).toMatchObject({ cwd: missing });
  });

  it("keeps the external delivery barrier on a runtime-local extension bus across a state query", async () => {
    const fakeSession = new FakeSession();
    const observedPauseStates: boolean[] = [];
    let eventBus: { emit(channel: string, data: unknown): void } | undefined;
    const runtime = new PiSdkRuntime({
      getAgentDir: () => "/tmp/.pi/agent",
      createServices: vi.fn(async (options) => {
        const bus = options.resourceLoaderOptions?.eventBus as {
          emit(channel: string, data: unknown): void;
          on(channel: string, handler: (data: unknown) => void): () => void;
        };
        eventBus = bus;
        bus.on(PICKY_EXTERNAL_DELIVERY_PAUSE_STATE_CHANNEL, (data) => {
          observedPauseStates.push((data as { paused?: boolean }).paused === true);
        });
        // Mirrors cron initialization after a reload: ask the host for the
        // current state instead of assuming a fresh unpaused session.
        bus.emit(PICKY_EXTERNAL_DELIVERY_PAUSE_QUERY_CHANNEL, undefined);
        return { diagnostics: [] };
      }) as never,
      createSessionFromServices: vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } })) as never,
      createRuntime: vi.fn(async (factory, options) => {
        const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
        return { session: result.session, services: result.services, diagnostics: result.diagnostics, setRebindSession: vi.fn(), cwd: options.cwd };
      }) as never,
    });

    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "delivery-pause" });
    handle.setExternalDeliveryPaused?.(true);
    eventBus!.emit(PICKY_EXTERNAL_DELIVERY_PAUSE_QUERY_CHANNEL, undefined);
    handle.setExternalDeliveryPaused?.(false);

    expect(observedPauseStates).toEqual([false, true, true, false]);
  });

  it("disposes a discarded Pi runtime once after settling and rejects later input", async () => {
    const fakeSession = new FakeSession();
    const disposeRuntime = vi.fn(async () => {});
    const runtime = new PiSdkRuntime({
      getAgentDir: () => "/tmp/.pi/agent",
      createServices: vi.fn(async () => ({ diagnostics: [] })) as never,
      createSessionFromServices: vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } })) as never,
      createRuntime: vi.fn(async (factory, options) => {
        const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
        return {
          session: result.session,
          services: result.services,
          diagnostics: result.diagnostics,
          setRebindSession: vi.fn(),
          cwd: options.cwd,
          dispose: disposeRuntime,
        };
      }) as never,
    });
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "discarded-session" });
    const events: RuntimeEvent[] = [];
    handle.subscribe((event) => events.push(event));

    await Promise.all([handle.dispose!(), handle.dispose!()]);
    fakeSession.emit("event", { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "late" } });

    expect(fakeSession.aborts).toBe(1);
    expect(fakeSession.waitForIdleCalls).toBe(1);
    expect(disposeRuntime).toHaveBeenCalledOnce();
    expect(events).toEqual([]);
    await expect(handle.followUp({ text: "must not reach disposed extensions", imagePaths: [] })).rejects.toThrow(/disposed/);
  });

  it("sends screenshots to the model even when the user's Pi settings block images", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-pi-runtime-block-images-"));
    const agentDir = join(dir, "agent");
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ images: { blockImages: true } }));
    vi.stubEnv("PI_OFFLINE", "1");
    const fakeSession = new FakeSession();
    let sessionServices: AgentSessionServices | undefined;
    const runtime = new PiSdkRuntime({
      agentDir,
      resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true },
      createSessionFromServices: vi.fn(async (options: { services: AgentSessionServices }) => {
        sessionServices = options.services;
        return { session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } };
      }) as never,
      createRuntime: vi.fn(async (factory, options) => {
        const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
        return { session: result.session, services: result.services, diagnostics: result.diagnostics, setRebindSession: vi.fn(), cwd: options.cwd };
      }) as never,
    });

    try {
      await runtime.create({ text: "what is on screen?", imagePaths: [] }, { cwd: dir, sessionId: "session-1" });
      // Build a real Pi session from the services Picky prepared and run Pi's own LLM conversion.
      const { session } = await createAgentSessionFromServices({ services: sessionServices!, sessionManager: SessionManager.inMemory(dir) });
      const converted = await session.agent.convertToLlm([{
        role: "user",
        content: [{ type: "text", text: "screen" }, { type: "image", data: "AAAA", mimeType: "image/jpeg" }],
        timestamp: 0,
      }]);

      expect(converted[0]!.content).toContainEqual({ type: "image", data: "AAAA", mimeType: "image/jpeg" });
      expect(JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8"))).toEqual({ images: { blockImages: true } });
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("marks an initial handle opened from a persisted JSONL as a documented Pi resume", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-pi-runtime-resume-event-"));
    const sessionFilePath = join(dir, "persisted.jsonl");
    await writeFile(sessionFilePath, `${JSON.stringify({
      type: "session",
      version: 3,
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd: "/tmp/project",
    })}\n`);
    const fakeSession = new FakeSession();
    let sessionStartEvent: unknown;
    const runtime = new PiSdkRuntime({
      getAgentDir: () => "/tmp/.pi/agent",
      createServices: vi.fn(async () => ({ diagnostics: [] })) as never,
      createSessionFromServices: vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } })) as never,
      createRuntime: vi.fn(async (factory, options) => {
        sessionStartEvent = options.sessionStartEvent;
        const result = await factory({
          cwd: options.cwd,
          agentDir: options.agentDir,
          sessionManager: options.sessionManager,
          sessionStartEvent: options.sessionStartEvent,
        });
        return {
          session: result.session,
          services: result.services,
          diagnostics: result.diagnostics,
          setRebindSession: vi.fn(),
          cwd: options.cwd,
        };
      }) as never,
    });

    await runtime.resume!(sessionFilePath, { cwd: "/tmp/project", sessionId: "picky" });

    expect(sessionStartEvent).toEqual({
      type: "session_start",
      reason: "resume",
      previousSessionFile: sessionFilePath,
    });
    await rm(dir, { recursive: true, force: true });
  });

  it("suppresses settled aborted-turn events until Pi starts the next turn", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });
    fakeSession.isStreaming = true;
    const events: RuntimeEvent[] = [];
    handle.subscribe((event) => events.push(event));

    await handle.abort();
    fakeSession.emit("event", { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "stale" } });
    fakeSession.emit("event", { type: "tool_execution_start", toolCallId: "old-tool", toolName: "read", args: {} });
    fakeSession.emit("event", { type: "agent_end", messages: [] });
    fakeSession.emit("event", { type: "agent_start" });
    fakeSession.emit("event", { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "fresh" } });

    expect(events).toEqual([
      { type: "status", status: "cancelled", summary: "Cancelled" },
      { type: "status", status: "running", summary: "Agent started" },
      { type: "assistant_delta", delta: "fresh" },
    ]);
  });

  it("creates a Pi session through injected documented factory hooks without live model calls", async () => {
    const fakeSession = new FakeSession();
    const runtime = new PiSdkRuntime({
      getAgentDir: () => "/tmp/.pi/agent",
      createServices: vi.fn(async () => ({ diagnostics: [{ level: "warning", message: "fake diagnostic" }] })) as never,
      createSessionFromServices: vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } })) as never,
      createRuntime: vi.fn(async (factory, options) => {
        const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
        return {
          session: result.session,
          diagnostics: result.diagnostics,
          setRebindSession: vi.fn(),
        };
      }) as never,
    });

    const handle = await runtime.create({ text: "hello", imagePaths: [] }, { cwd: "/tmp/project", sessionId: "session-1" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fakeSession.bound).toBe(true);
    expect(fakeSession.prompts).toEqual(["hello"]);
    expect(events).toContainEqual({ type: "log", line: "pi diagnostic: {\"level\":\"warning\",\"message\":\"fake diagnostic\"}" });
    expect(events).toContainEqual({ type: "log", line: "pi session: /tmp/fake-session.jsonl" });
    expect(events).toContainEqual({ type: "status", status: "running", summary: "Agent started" });
    expect(events).toContainEqual({ type: "assistant_delta", delta: "ok" });
  });

  it("runs extension autocomplete wrappers over Pi slash and path completion", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm!({ cwd: "/tmp/project", sessionId: "session-autocomplete" });
    const ui = fakeSession.uiContext as {
      addAutocompleteProvider(factory: (current: AutocompleteProvider) => AutocompleteProvider): void;
    };
    ui.addAutocompleteProvider((current) => ({
      triggerCharacters: [">"],
      async getSuggestions(lines: string[], line: number, col: number, options: { signal: AbortSignal }) {
        const beforeCursor = (lines[line] ?? "").slice(0, col);
        if (!beforeCursor.startsWith(">")) return current.getSuggestions(lines, line, col, options);
        return { prefix: beforeCursor, items: [{ value: ">worker", label: ">worker", description: "Delegate" }] };
      },
      applyCompletion(lines: string[], line: number, _col: number, item: AutocompleteItem, prefix: string) {
        if (!prefix.startsWith(">")) return current.applyCompletion(lines, line, _col, item, prefix);
        const next = [...lines];
        next[line] = `${item.value} `;
        return { lines: next, cursorLine: line, cursorCol: item.value.length + 1 };
      },
    }));

    const capabilities = handle.getAutocompleteCapabilities!();
    expect(capabilities.triggerCharacters).toEqual([">"]);
    await expect(handle.queryAutocomplete!({
      generation: capabilities.generation,
      lines: [">w"],
      cursorLine: 0,
      cursorCol: 2,
    })).resolves.toEqual({
      generation: capabilities.generation,
      prefix: ">w",
      items: [{ value: ">worker", label: ">worker", description: "Delegate" }],
    });
    expect(handle.applyAutocomplete!({
      generation: capabilities.generation,
      lines: [">w"],
      cursorLine: 0,
      cursorCol: 2,
      item: { value: ">worker", label: ">worker" },
      prefix: ">w",
    })).toEqual({
      generation: capabilities.generation,
      lines: [">worker "],
      cursorLine: 0,
      cursorCol: 8,
    });
  });

  it("rejects autocomplete requests from a replaced bridge generation", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm!({ cwd: "/tmp/project", sessionId: "session-autocomplete-stale" });
    const staleGeneration = handle.getAutocompleteCapabilities!().generation;

    await (handle as unknown as { bindCurrentSession: () => Promise<void> }).bindCurrentSession();
    const currentGeneration = handle.getAutocompleteCapabilities!().generation;

    expect(currentGeneration).toBeGreaterThan(staleGeneration);
    await expect(handle.queryAutocomplete!({
      generation: staleGeneration,
      lines: [">w"],
      cursorLine: 0,
      cursorCol: 2,
    })).rejects.toMatchObject({ code: "stale_autocomplete_generation", message: expect.stringMatching(/Stale autocomplete generation/) });
  });

  it.each([false, true])("projects and persists a completed Pickle resuming after an asynchronous tool result (compacted=%s)", async (compacted) => {
    const dir = await mkdtemp(join(tmpdir(), "picky-async-turn-resume-"));
    const fakeSession = new FakeSession();
    const store = new SessionStore(dir);
    const supervisor = new SessionSupervisor(makeRuntime(fakeSession), store);
    await supervisor.load();
    const session = await supervisor.createPickleFromHandoff({
      id: "async-turn", source: "text", capturedAt: new Date().toISOString(),
      cwd: dir, transcript: "Investigate", screenshots: [], inkMarks: [], warnings: [],
    }, { title: "Async work", instructions: "Investigate" });
    const projected: PickyAgentSession[] = [];
    supervisor.on("sessionProjectionTransaction", (id, _before, after) => {
      if (id === session.id) projected.push(after);
    });
    await vi.waitFor(() => expect(fakeSession.prompts.length).toBe(1));
    const complete = (text: string) => fakeSession.emit("event", {
      type: "agent_end", messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text }] }],
    });
    complete("Waiting for worker");
    await vi.waitFor(async () => expect((await store.loadReadOnly(session.id))?.status).toBe("completed"));

    if (compacted) {
      fakeSession.emit("event", { type: "compaction_start", reason: "manual" });
      fakeSession.emit("event", { type: "compaction_end", reason: "manual", willRetry: false, aborted: false, result: { summary: "Condensed context" } });
      await vi.waitFor(async () => expect(await store.loadReadOnly(session.id)).toMatchObject({ status: "completed", lastSummary: "Session compacted" }));
    }

    // The worker's result is context, not a new user/custom message. Pi can continue
    // inside its existing lifecycle, so no second agent_start is required here.
    fakeSession.isStreaming = true;
    fakeSession.emit("event", { type: "message_start", message: {
      role: "toolResult", toolCallId: "worker", toolName: "subagent", content: [{ type: "text", text: "Worker finished" }],
    } });
    fakeSession.emit("event", { type: "message_start", message: { role: "assistant", content: [] } });
    fakeSession.emit("event", { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Reviewing worker output" } });
    fakeSession.emit("event", { type: "tool_execution_start", toolCallId: "review", toolName: "read", args: { path: "report.md" } });

    await vi.waitFor(async () => {
      const persisted = await store.loadReadOnly(session.id);
      expect(persisted?.status).toBe("running");
      expect(persisted?.finalAnswer).toBeUndefined();
      expect(persisted?.tools).toContainEqual(expect.objectContaining({ toolCallId: "review", status: "running" }));
      expect(persisted?.messages).toContainEqual(expect.objectContaining({ kind: "agent_text", text: "Reviewing worker output" }));
    });
    expect(projected.at(-1)).toMatchObject({ status: "running" });
    expect(projected.at(-1)?.messages).toContainEqual(expect.objectContaining({ kind: "agent_text", text: "Reviewing worker output" }));
    complete("Review complete");
    await vi.waitFor(async () => expect(await store.loadReadOnly(session.id)).toMatchObject({ status: "completed", finalAnswer: "Review complete" }));
  });

  it("persists only the file explicitly reported by a script workflow without counting it as a Pickle edit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-reported-artifact-"));
    const fakeSession = new FakeSession();
    const store = new SessionStore(dir);
    const supervisor = new SessionSupervisor(makeRuntime(fakeSession), store);
    await supervisor.load();
    const session = await supervisor.createPickleFromHandoff({
      id: "report-files", source: "text", capturedAt: new Date().toISOString(),
      cwd: dir, transcript: "Compare quotes", screenshots: [], inkMarks: [], warnings: [],
    }, { title: "Compare quotes", instructions: "Compare quotes" });
    await vi.waitFor(() => expect(fakeSession.prompts).toHaveLength(1));
    const report = createReportArtifactTool();
    const output = join(dir, "견적 비교.md");
    const scratch = join(dir, "scratch.md");
    await writeFile(output, "Verified");
    await writeFile(scratch, "Notes");
    const execute = (path: string) => report.execute("publish", { path }, undefined, undefined, { cwd: dir } as never);
    const end = (toolCallId: string, toolName: string, result: unknown, isError = false) =>
      fakeSession.emit("event", { type: "tool_execution_end", toolCallId, toolName, result, isError });
    const ignored = await execute(scratch);
    end("shell", "bash", ignored);
    end("failed", report.name, ignored, true);
    const stale = await execute(scratch);
    await rm(scratch);
    end("gone", report.name, stale);
    fakeSession.emit("event", { type: "tool_execution_start", toolCallId: "publish", toolName: report.name, args: { path: output } });
    end("publish", report.name, await execute(output));
    fakeSession.emit("event", { type: "agent_end", messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done" }] }] });
    await vi.waitFor(async () => expect(await store.loadReadOnly(session.id)).toMatchObject({
      status: "completed", changedFiles: [],
      artifacts: [{ kind: "file", title: "견적 비교.md", path: output }],
    }));
  });

  it("signals assistant turn start only for a streaming response, not idle replay or a tool result", async () => {
    const fakeSession = new FakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "assistant-start" });
    const events: RuntimeEvent[] = [];
    handle.subscribe((event) => events.push(event));
    fakeSession.emit("event", { type: "message_start", message: { role: "assistant", content: [] } });
    fakeSession.isStreaming = true;
    fakeSession.emit("event", { type: "message_start", message: { role: "toolResult", content: [] } });
    expect(events).not.toContainEqual({ type: "assistant_turn_start" });
    fakeSession.emit("event", { type: "message_start", message: { role: "assistant", content: [] } });
    expect(events).toContainEqual({ type: "assistant_turn_start" });
  });

  it("mirrors Pi extension injected user and custom messages", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);

    const handle = await runtime.prewarm!({ cwd: "/tmp/project", sessionId: "session-1" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", { type: "message_start", message: { role: "user", content: [{ type: "text", text: "extension follow-up" }] } });
    fakeSession.emit("event", { type: "message_start", message: { role: "custom", customType: "subagent", content: "idle custom result", display: true } });
    fakeSession.isStreaming = true;
    fakeSession.emit("event", { type: "message_start", message: { role: "custom", customType: "subagent", content: "active custom result", display: true } });
    fakeSession.emit("event", { type: "message_start", message: { role: "custom", customType: "subagent-tool", content: "[subagent:worker#12] started", display: false, details: { runId: 12, agent: "worker", task: "Inspect", status: "started", startedAt: 1_700_000_000_000 } } });
    fakeSession.isStreaming = false;
    fakeSession.emit("event", { type: "message_start", message: { role: "custom", customType: "hidden", content: "hidden result", display: false } });

    expect(events).toContainEqual({ type: "input_message", role: "user", text: "extension follow-up", originatedBy: "pi_extension" });
    expect(events).toContainEqual({ type: "input_message", role: "custom", text: "idle custom result", originatedBy: "pi_extension", display: true, customType: "subagent", turnActive: false });
    expect(events).toContainEqual({ type: "input_message", role: "custom", text: "active custom result", originatedBy: "pi_extension", display: true, customType: "subagent", turnActive: true });
    expect(events).toContainEqual({ type: "input_message", role: "custom", text: "hidden result", originatedBy: "pi_extension", display: false, customType: "hidden", turnActive: false });
    expect(events).toContainEqual(expect.objectContaining({ type: "subagent_run_update", update: expect.objectContaining({ runId: 12, status: "running" }) }));
  });

  it("emits headless diagnostic run updates with launch tasks matched in spawn order", async () => {
    const fakeSession = new FakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-diagnostics" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", {
      type: "tool_execution_start",
      toolCallId: "subagent-1",
      toolName: "subagent",
      args: { command: 'subagent batch --agent worker --task "Inspect files" --agent worker --task "Implement fix"' },
    });
    fakeSession.emit("event", {
      type: "entry_appended",
      entry: { type: "custom", customType: "subagent-runner-diagnostic", data: { schemaVersion: 1, recordedAt: "2026-08-02T05:26:36.115Z", runId: 3, agent: "worker", event: "spawn" } },
    });
    fakeSession.emit("event", {
      type: "entry_appended",
      entry: { type: "custom", customType: "subagent-runner-diagnostic", data: { schemaVersion: 1, recordedAt: "2026-08-02T05:26:38.115Z", runId: 4, agent: "worker", event: "spawn" } },
    });
    fakeSession.emit("event", {
      type: "entry_appended",
      entry: { type: "custom", customType: "subagent-runner-diagnostic", data: { schemaVersion: 1, recordedAt: "2026-08-02T05:26:41.115Z", runId: 3, agent: "worker", event: "settled", code: 0 } },
    });
    fakeSession.emit("event", {
      type: "entry_appended",
      entry: { type: "custom", customType: "subagent-runner-diagnostic", data: { schemaVersion: 1, recordedAt: "2026-08-02T05:26:42.115Z", runId: 4, agent: "worker", event: "settled", code: 143 } },
    });
    fakeSession.emit("event", {
      type: "entry_appended",
      entry: { type: "custom", customType: "subagent-activity", data: { schemaVersion: 1, recordedAt: "2026-08-02T05:26:43.115Z", runId: 3, agent: "worker", lastToolName: "edit", toolCallCount: 12, lastLine: "updated presentation", contextTokens: 84_000, contextWindow: 200_000, contextPercent: 42 } },
    });

    expect(events).toContainEqual({
      type: "subagent_invocation",
      invocation: {
        invocationId: "subagent-1",
        action: "batch",
        planned: [{ agent: "worker", task: "Inspect files" }, { agent: "worker", task: "Implement fix" }],
      },
    });
    const updates = events.filter((event): event is Extract<RuntimeEvent, { type: "subagent_run_update" }> => (
      typeof event === "object" && event !== null && (event as { type?: string }).type === "subagent_run_update"
    ));
    expect(updates.map((event) => event.update)).toEqual([
      expect.objectContaining({ runId: 3, task: "Inspect files", status: "running", invocationId: "subagent-1" }),
      expect.objectContaining({ runId: 4, task: "Implement fix", status: "running", invocationId: "subagent-1" }),
      expect.objectContaining({ runId: 3, task: "Inspect files", status: "done", elapsedMs: 5_000, invocationId: "subagent-1" }),
      expect.objectContaining({ runId: 4, task: "Implement fix", status: "error", elapsedMs: 4_000, invocationId: "subagent-1" }),
      expect.objectContaining({ runId: 3, lastActivity: { toolName: "edit", toolCallCount: 12, lastLine: "updated presentation", contextUsage: { tokens: 84_000, contextWindow: 200_000, percent: 42 } } }),
    ]);
    expect(updates.every((event) => event.update.resultPreview === undefined)).toBe(true);
  });

  it("starts a reused diagnostic run ID without stale terminal state", async () => {
    const fakeSession = new FakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-reused-run" });
    const events: RuntimeEvent[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", {
      type: "tool_execution_start",
      toolCallId: "subagent-first",
      toolName: "subagent",
      args: { command: "subagent run worker -- old task" },
    });
    fakeSession.emit("event", {
      type: "entry_appended",
      entry: { type: "custom", customType: "subagent-runner-diagnostic", data: { schemaVersion: 1, recordedAt: "2026-08-02T05:26:36.115Z", runId: 3, agent: "worker", event: "spawn" } },
    });
    fakeSession.emit("event", {
      type: "entry_appended",
      entry: { type: "custom", customType: "subagent-runner-diagnostic", data: { schemaVersion: 1, recordedAt: "2026-08-02T05:26:41.115Z", runId: 3, agent: "worker", event: "settled", code: 0 } },
    });
    fakeSession.emit("event", { type: "tool_execution_end", toolCallId: "subagent-first", toolName: "subagent" });
    fakeSession.emit("event", {
      type: "tool_execution_start",
      toolCallId: "subagent-second",
      toolName: "subagent",
      args: { command: "subagent run worker -- new task" },
    });
    fakeSession.emit("event", {
      type: "entry_appended",
      entry: { type: "custom", customType: "subagent-runner-diagnostic", data: { schemaVersion: 1, recordedAt: "2026-08-02T05:27:00.115Z", runId: 3, agent: "worker", event: "spawn" } },
    });

    const updates = events.filter((event): event is Extract<RuntimeEvent, { type: "subagent_run_update" }> => event.type === "subagent_run_update");
    expect(updates.at(-1)?.update).toEqual(expect.objectContaining({
      runId: 3,
      agent: "worker",
      task: "new task",
      status: "running",
      invocationId: "subagent-second",
      startedAt: "2026-08-02T05:27:00.115Z",
    }));
    expect(updates.at(-1)?.update).not.toHaveProperty("elapsedMs");
  });

  it("persists successful run and continuation separately after completion cleanup", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-subagent-continue-"));
    try {
      const store = new SessionStore(dir);
      let session = PickyAgentSessionSchema.parse({
        id: "continued-session", title: "Continue", status: "running",
        createdAt: "2026-09-12T04:00:00.000Z", updatedAt: "2026-09-12T04:00:00.000Z",
      });
      const fakeSession = new FakeSession();
      const handle = await makeRuntime(fakeSession).prewarm({ cwd: dir, sessionId: session.id });
      let pending = Promise.resolve();
      const updates: RuntimeEvent[] = [];
      const updater = new SubagentRunUpdater({
        currentRuns: () => session.subagentRuns,
        patchSession: async (_id, patch) => {
          session = PickyAgentSessionSchema.parse({ ...session, ...patch });
          await store.save(session);
        },
        nextSeq: () => 1,
        emitUpdated: async () => {},
      });
      handle.subscribe((event) => {
        updates.push(event);
        if (event.type === "subagent_run_update") {
          pending = pending.then(() => updater.update(session.id, event.update));
        }
      });
      for (const [invocationId, command, response] of [
        ["first", "subagent run worker -- implement memory", "Implemented memory"],
        ["second", "subagent continue 2 -- fix memory gaps", "Fixed memory gaps"],
      ]) {
        fakeSession.emit("event", { type: "tool_execution_start", toolCallId: invocationId, toolName: "subagent", args: { command } });
        for (const data of [
          { event: "spawn" },
          { event: "kill_result", cause: "session_done_marker_fallback", signal: "SIGTERM", killSent: true },
          { event: "settled", code: 0 },
        ]) {
          fakeSession.emit("event", {
            type: "entry_appended",
            entry: { type: "custom", customType: "subagent-runner-diagnostic", data: {
              schemaVersion: 1, recordedAt: "2026-09-12T04:13:11.549Z", runId: 2, agent: "worker", ...data,
            } },
          });
        }
        fakeSession.emit("event", { type: "tool_execution_end", toolCallId: invocationId, toolName: "subagent", result: {
          content: [{ type: "text", text: `[subagent:worker#2] completed\nPrompt: task\n\n${response}` }],
        } });
      }
      await pending;
      const restored = (await new SessionStore(dir).loadAll())[0]!;
      expect(restored.subagentRuns).toHaveLength(2);
      expect(restored.subagentRuns).toMatchObject([
        { runId: 2, agent: "worker", invocationId: "first", status: "done", task: "implement memory", resultText: "Implemented memory" },
        { runId: 2, agent: "worker", invocationId: "second", status: "done", task: "fix memory gaps", resultText: "Fixed memory gaps" },
      ]);
      expect(restored.subagentRuns?.every((run) => run.errorClass === undefined)).toBe(true);
      const invocations = updates.filter((event) => event.type === "subagent_invocation");
      expect(invocations).toContainEqual(expect.objectContaining({ invocation: expect.objectContaining({
        invocationId: "second", completed: true, planned: [{ agent: "worker", task: "fix memory gaps" }],
      }) }));
      expect(updates.some((event) => event.type === "subagent_run_update" && event.update.status === "error")).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("merges batch completion responses into existing diagnostic run state", async () => {
    const fakeSession = new FakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-batch-response" });
    const events: RuntimeEvent[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", {
      type: "tool_execution_start",
      toolCallId: "subagent-batch",
      toolName: "subagent",
      args: { command: 'subagent batch --agent worker --task "Inspect files" --agent reviewer --task "Review changes"' },
    });
    for (const [runId, agent, recordedAt] of [
      [12, "worker", "2026-08-02T05:26:36.115Z"],
      [13, "reviewer", "2026-08-02T05:26:37.115Z"],
    ] as const) {
      fakeSession.emit("event", {
        type: "entry_appended",
        entry: { type: "custom", customType: "subagent-runner-diagnostic", data: { schemaVersion: 1, recordedAt, runId, agent, batchId: "batch-a", event: "spawn" } },
      });
    }
    fakeSession.emit("event", {
      type: "message_start",
      message: {
        role: "custom",
        customType: "subagent-tool",
        display: true,
        details: {
          batchId: "batch-a",
          runIds: [12, 13],
          status: "done",
          runSummaries: [
            { runId: 12, agent: "worker", status: "done", elapsedMs: 100 },
            { runId: 13, agent: "reviewer", status: "done", elapsedMs: 200 },
          ],
        },
        content: [
          "[subagent-batch#batch-a] completed",
          "Runs: #12 done, #13 done",
          "",
          "#12 worker",
          "- Worker response",
          "",
          "#13 reviewer",
          "- Reviewer response",
        ].join("\n"),
      },
    });

    const updates = events.filter((event): event is Extract<RuntimeEvent, { type: "subagent_run_update" }> => event.type === "subagent_run_update");
    expect(updates.slice(-2).map((event) => event.update)).toEqual([
      expect.objectContaining({
        runId: 12,
        task: "Inspect files",
        status: "done",
        startedAt: "2026-08-02T05:26:36.115Z",
        invocationId: "subagent-batch",
        resultText: "Worker response",
      }),
      expect.objectContaining({
        runId: 13,
        task: "Review changes",
        status: "done",
        startedAt: "2026-08-02T05:26:37.115Z",
        invocationId: "subagent-batch",
        resultText: "Reviewer response",
      }),
    ]);
  });

  it("emits headless tool result responses for single, batch, and chain runs", async () => {
    const fakeSession = new FakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-headless-responses" });
    const events: RuntimeEvent[] = [];
    handle.subscribe((event) => events.push(event));
    const diagnostic = (runId: number, agent: string, event: "spawn" | "settled", data: Record<string, unknown> = {}) => {
      fakeSession.emit("event", {
        type: "entry_appended",
        entry: { type: "custom", customType: "subagent-runner-diagnostic", data: {
          schemaVersion: 1, recordedAt: "2026-08-02T05:26:36.115Z", runId, agent, event, ...data,
        } },
      });
    };

    fakeSession.emit("event", {
      type: "tool_execution_start", toolCallId: "subagent-single", toolName: "subagent", args: { command: "subagent run worker -- Inspect" },
    });
    diagnostic(11, "worker", "spawn");
    diagnostic(11, "worker", "settled", { code: 0 });
    fakeSession.emit("event", {
      type: "tool_execution_end", toolCallId: "subagent-single", toolName: "subagent", result: {
        content: [{ type: "text", text: "Idle warning\n\n[subagent:worker#11] completed\nPrompt: Inspect\n\nSingle response" }],
      },
    });

    fakeSession.emit("event", {
      type: "tool_execution_start", toolCallId: "subagent-batch", toolName: "subagent", args: { command: 'subagent batch --agent worker --task "Inspect" --agent reviewer --task "Review"' },
    });
    diagnostic(12, "worker", "spawn", { batchId: "batch-a" });
    diagnostic(13, "reviewer", "spawn", { batchId: "batch-a" });
    diagnostic(12, "worker", "settled", { batchId: "batch-a", code: 0 });
    diagnostic(13, "reviewer", "settled", { batchId: "batch-a", code: 1 });
    fakeSession.emit("event", {
      type: "tool_execution_end", toolCallId: "subagent-batch", toolName: "subagent", isError: true, result: [
        { type: "text", text: [
          "[subagent-batch#batch-a] error", "Runs: #12 done, #13 error", "", "#12 worker", "- Batch worker response", "", "#13 reviewer", "- Batch reviewer response",
        ].join("\n") },
      ],
    });

    fakeSession.emit("event", {
      type: "tool_execution_start", toolCallId: "subagent-chain", toolName: "subagent", args: { command: 'subagent chain --agent worker --task "Inspect files" --agent reviewer --task "Review"' },
    });
    diagnostic(14, "worker", "spawn", { pipelineId: "chain-a", pipelineStepIndex: 0 });
    diagnostic(15, "reviewer", "spawn", { pipelineId: "chain-a", pipelineStepIndex: 1 });
    diagnostic(14, "worker", "settled", { pipelineId: "chain-a", pipelineStepIndex: 0, code: 0 });
    diagnostic(15, "reviewer", "settled", { pipelineId: "chain-a", pipelineStepIndex: 1, code: 0 });
    fakeSession.emit("event", {
      type: "tool_execution_end", toolCallId: "subagent-chain", toolName: "subagent", result: [
        { type: "text", text: [
          "[subagent-chain#chain-a] completed", "", "Step 1 · #14 worker · done", "Task: Inspect files", "Chain worker response", "", "Step 2 · #15 reviewer · done", "Task: Review", "Chain reviewer response",
        ].join("\n") },
      ],
    });

    const responseUpdates = events.filter((event): event is Extract<RuntimeEvent, { type: "subagent_run_update" }> => (
      event.type === "subagent_run_update" && event.update.resultText !== undefined
    ));
    expect(responseUpdates.map((event) => event.update)).toEqual([
      expect.objectContaining({ runId: 11, status: "done", resultText: "Single response" }),
      expect.objectContaining({ runId: 12, status: "done", resultText: "Batch worker response" }),
      expect.objectContaining({ runId: 13, status: "error", resultText: "Batch reviewer response" }),
      expect.objectContaining({ runId: 14, status: "done", resultText: "Chain worker response" }),
      expect.objectContaining({ runId: 15, status: "done", resultText: "Chain reviewer response" }),
    ]);
  });

  it("discards unspawned launches when a subagent invocation ends", async () => {
    const fakeSession = new FakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-unspawned" });
    const events: RuntimeEvent[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", {
      type: "tool_execution_start",
      toolCallId: "subagent-first",
      toolName: "subagent",
      args: { command: 'subagent batch --agent worker --task "First task"' },
    });
    fakeSession.emit("event", {
      type: "tool_execution_end",
      toolCallId: "subagent-first",
      toolName: "subagent",
      isError: true,
      result: "Failed before spawn",
    });
    fakeSession.emit("event", {
      type: "tool_execution_start",
      toolCallId: "subagent-second",
      toolName: "subagent",
      args: { command: 'subagent batch --agent worker --task "Second task"' },
    });
    fakeSession.emit("event", {
      type: "entry_appended",
      entry: { type: "custom", customType: "subagent-runner-diagnostic", data: { schemaVersion: 1, recordedAt: "2026-08-02T05:26:36.115Z", runId: 3, agent: "worker", event: "spawn" } },
    });

    const invocations = events.filter((event): event is Extract<RuntimeEvent, { type: "subagent_invocation" }> => event.type === "subagent_invocation");
    const updates = events.filter((event): event is Extract<RuntimeEvent, { type: "subagent_run_update" }> => event.type === "subagent_run_update");
    expect(invocations.map((event) => event.invocation.invocationId)).toEqual([
      "subagent-first",
      "subagent-first",
      "subagent-second",
    ]);
    expect(invocations[1]?.invocation.completed).toBe(true);
    expect(updates).toContainEqual(expect.objectContaining({
      update: expect.objectContaining({ task: "Second task", invocationId: "subagent-second" }),
    }));
  });

  it("points a successful image read at the file on disk without forwarding base64", async () => {
    const fakeSession = new FakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/work/project", sessionId: "session-read-image" });
    const events: RuntimeEvent[] = [];
    handle.subscribe((event) => events.push(event));
    const readCall = (toolCallId: string, path: string, content: unknown[], isError = false) => {
      fakeSession.emit("event", { type: "tool_execution_start", toolCallId, toolName: "read", args: { path } });
      fakeSession.emit("event", { type: "tool_execution_end", toolCallId, toolName: "read", isError, result: { content } });
    };

    readCall("read-image", "shots/screen.png", [{ type: "text", text: "Read image file [image/png]" }, { type: "image", data: "QkFTRTY0", mimeType: "image/png" }]);
    readCall("read-text", "notes.md", [{ type: "text", text: "hello" }]);
    readCall("read-failed", "/abs/missing.png", [{ type: "image", data: "QkFTRTY0", mimeType: "image/png" }], true);

    const finished = events.filter((event): event is Extract<RuntimeEvent, { type: "tool" }> => event.type === "tool" && event.status !== "running");
    expect(finished.map((event) => [event.toolCallId, event.imagePath, event.imageMimeType])).toEqual([
      ["read-image", "/work/project/shots/screen.png", "image/png"],
      ["read-text", undefined, undefined],
      ["read-failed", undefined, undefined],
    ]);
    expect(JSON.stringify(finished.map(({ imagePath, imageMimeType }) => ({ imagePath, imageMimeType })))).not.toContain("QkFTRTY0");
  });

  it("captures normalized raw write paths across start and success events without relying on argsPreview", async () => {
    const fakeSession = new FakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: process.cwd(), sessionId: "session-write-artifact" });
    const events: RuntimeEvent[] = [];
    handle.subscribe((event) => events.push(event));
    const longPath = `reports/${"nested/".repeat(90)}요약 파일.md`;

    fakeSession.emit("event", {
      type: "tool_execution_start",
      toolCallId: "write-new",
      toolName: "write",
      args: { contents: "x".repeat(600), path: longPath },
    });
    fakeSession.emit("event", {
      type: "tool_execution_update",
      toolCallId: "write-new",
      toolName: "write",
      partialResult: "writing",
    });
    fakeSession.emit("event", {
      type: "tool_execution_end",
      toolCallId: "write-new",
      toolName: "write",
      result: "written",
    });
    fakeSession.emit("event", {
      type: "tool_execution_start",
      toolCallId: "write-existing",
      toolName: "write",
      args: { path: "package.json" },
    });
    fakeSession.emit("event", {
      type: "tool_execution_end",
      toolCallId: "write-existing",
      toolName: "write",
      result: "written",
    });
    fakeSession.emit("event", {
      type: "tool_execution_start",
      toolCallId: "edit-existing",
      toolName: "edit",
      args: { path: "package.json", edits: [] },
    });
    fakeSession.emit("event", {
      type: "tool_execution_end",
      toolCallId: "edit-existing",
      toolName: "edit",
      result: "edited",
    });

    expect(writeFilePathFromRawArgs("invalid", process.cwd())).toBeUndefined();
    expect(writeFilePathFromRawArgs({ path: "~/Desktop/요약 파일.md" }, process.cwd())).toBe(join(homedir(), "Desktop/요약 파일.md"));

    const writeEvents = events.filter((event): event is Extract<RuntimeEvent, { type: "tool" }> => event.type === "tool" && event.name === "write");
    expect(writeEvents).toEqual([
      expect.objectContaining({ toolCallId: "write-new", status: "running", filePath: join(process.cwd(), longPath), fileExistedBefore: false }),
      expect.objectContaining({ toolCallId: "write-new", status: "running", filePath: join(process.cwd(), longPath), fileExistedBefore: false }),
      expect.objectContaining({ toolCallId: "write-new", status: "succeeded", filePath: join(process.cwd(), longPath), fileExistedBefore: false }),
      expect.objectContaining({ toolCallId: "write-existing", status: "running", filePath: join(process.cwd(), "package.json"), fileExistedBefore: true }),
      expect.objectContaining({ toolCallId: "write-existing", status: "succeeded", filePath: join(process.cwd(), "package.json"), fileExistedBefore: true }),
    ]);
    const editEvents = events.filter((event): event is Extract<RuntimeEvent, { type: "tool" }> => event.type === "tool" && event.name === "edit");
    expect(editEvents.at(-1)).toEqual(expect.objectContaining({ toolCallId: "edit-existing", status: "succeeded", filePath: join(process.cwd(), "package.json"), fileExistedBefore: true }));
  });

  it("executes user bash directly through the Pi session and preserves context inclusion flag", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm!({ cwd: "/tmp/project", sessionId: "session-1" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const result = await handle.executeUserBash!("pwd", { excludeFromContext: true });

    expect(result.output).toBe("/tmp/project\n");
    expect(fakeSession.userBashEvents).toEqual([{ type: "user_bash", command: "pwd", excludeFromContext: true, cwd: "/tmp/project" }]);
    expect(fakeSession.bashExecutions).toEqual([{ command: "pwd", excludeFromContext: true }]);
    expect(fakeSession.recordedBashResults).toHaveLength(1);
    expect(events).toContainEqual(expect.objectContaining({ type: "tool", name: "bash", status: "running", preview: "pwd" }));
    expect(events).toContainEqual(expect.objectContaining({
      type: "tool",
      name: "bash",
      status: "succeeded",
      preview: "pwd",
      resultPreview: "ok: /tmp/project",
    }));
  });

  it("emits direct bash JSON without the plain-text status prefix", async () => {
    const fakeSession = new FakeSession();
    fakeSession.userBashResult = { output: '{"items":[1,2,3]}\n', exitCode: 0, cancelled: false, truncated: false };
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm!({ cwd: "/tmp/project", sessionId: "session-1" });
    const events: RuntimeEvent[] = [];
    handle.subscribe((event) => events.push(event));

    await handle.executeUserBash!("printf json");

    const terminal = events.find((event): event is Extract<RuntimeEvent, { type: "tool" }> => event.type === "tool" && event.status === "succeeded");
    expect(terminal?.resultPreview).toBe('{"items":[1,2,3]}');
    expect(terminal?.resultPreview).not.toMatch(/^ok:/);
    expect(terminal?.resultPreviewTruncated).toBeUndefined();
    expect(terminal?.resultPreviewRepaired).toBeUndefined();
  });

  it("keeps direct bash source preview while exposing repaired JSON separately", async () => {
    const fakeSession = new FakeSession();
    const output = JSON.stringify({ items: Array.from({ length: 50 }, (_, index) => ({ index, value: "result ".repeat(5) })) });
    fakeSession.userBashResult = { output, exitCode: 0, cancelled: false, truncated: false };
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm!({ cwd: "/tmp/project", sessionId: "session-1" });
    const events: RuntimeEvent[] = [];
    handle.subscribe((event) => events.push(event));

    await handle.executeUserBash!("printf long-json");

    const terminal = events.find((event): event is Extract<RuntimeEvent, { type: "tool" }> => event.type === "tool" && event.status === "succeeded");
    expect(terminal?.resultPreview).toHaveLength(500);
    expect(terminal?.resultPreview?.endsWith("...")).toBe(true);
    expect(terminal?.resultJSONPreview).toBeTypeOf("string");
    expect(() => JSON.parse(terminal!.resultJSONPreview!)).not.toThrow();
    expect(terminal?.resultPreviewTruncated).toBe(true);
    expect(terminal?.resultPreviewRepaired).toBe(true);
  });

  it("records extension-provided user bash results without invoking local bash", async () => {
    const fakeSession = new FakeSession();
    fakeSession.userBashResult = { output: "remote\n", exitCode: 0, cancelled: false, truncated: false };
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm!({ cwd: "/tmp/project", sessionId: "session-1" });

    const result = await handle.executeUserBash!("hostname");

    expect(result.output).toBe("remote\n");
    expect(fakeSession.bashExecutions).toEqual([]);
    expect(fakeSession.recordedBashResults).toHaveLength(1);
    expect(fakeSession.recordedBashResults[0]).toMatchObject({ command: "hostname", excludeFromContext: false });
  });


  it("starts an idle Pi turn for follow-up input instead of only queueing it", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);

    const handle = await runtime.create({ text: "initial", imagePaths: [] }, { cwd: "/tmp/project", sessionId: "session-1" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await handle.followUp({ text: "next voice input", imagePaths: [] });

    expect(fakeSession.prompts).toEqual(["initial", "next voice input"]);
    expect(fakeSession.followUps).toEqual([]);
    expect(fakeSession.promptOptions[1]).toMatchObject({ source: "rpc", streamingBehavior: "followUp" });
  });

  it("starts an idle Pi turn for steering input instead of only queueing it", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);

    const handle = await runtime.create({ text: "initial", imagePaths: [] }, { cwd: "/tmp/project", sessionId: "session-1" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await handle.steer({ text: "focus on the previous result", imagePaths: [] });

    expect(fakeSession.prompts).toEqual(["initial", "focus on the previous result"]);
    expect(fakeSession.steers).toEqual([]);
    expect(fakeSession.promptOptions[1]).toMatchObject({ source: "rpc", streamingBehavior: "steer" });
  });

  it("emits input_delivery when a queued steering prompt starts without a trailing queue_update", async () => {
    const fakeSession = new QueuedPromptStartSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-1" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));
    fakeSession.isStreaming = true;

    await handle.steer({ text: "retry stopped session", imagePaths: [] });
    fakeSession.emit("event", { type: "message_start", message: { role: "user", content: "retry stopped session" } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events).toContainEqual({ type: "queue_update", steering: ["retry stopped session"], followUp: [] });
    expect(events).toContainEqual({ type: "input_delivery", role: "user", text: "retry stopped session", originatedBy: "internal", queueKind: "steering" });
    expect(events).not.toContainEqual({ type: "input_message", role: "user", text: "retry stopped session", originatedBy: "internal" });
  });

  it("queues compacting steer and follow-up prompts, then flushes them in submission order with their images", async () => {
    const fakeSession = new CompactionFlushSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-compaction-queue" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));
    const directory = await mkdtemp(join(tmpdir(), "picky-compaction-queue-"));
    const imagePath = join(directory, "context.png");
    await writeFile(imagePath, "queued image");

    try {
      fakeSession.isCompacting = true;
      await handle.steer({ text: "steer after compaction", imagePaths: [imagePath] });
      await handle.followUp({ text: "follow up after compaction", imagePaths: [] });

      expect(fakeSession.prompts).toEqual([]);
      expect(handle.getSteeringMessages()).toEqual(["steer after compaction"]);
      expect(handle.getFollowUpMessages()).toEqual(["follow up after compaction"]);
      expect(events).toContainEqual({
        type: "queue_update",
        steering: ["steer after compaction"],
        followUp: ["follow up after compaction"],
      });

      const flushed = fakeSession.waitForFlush();
      fakeSession.isCompacting = false;
      fakeSession.emit("event", { type: "compaction_end", reason: "threshold", willRetry: false, aborted: false, result: { summary: "요약" } });
      await flushed;

      expect(fakeSession.prompts).toEqual(["steer after compaction"]);
      expect(fakeSession.promptOptions[0]).toMatchObject({
        source: "rpc",
        streamingBehavior: "steer",
        images: [{ type: "image", mimeType: "image/png", data: Buffer.from("queued image").toString("base64") }],
      });
      expect(fakeSession.followUps).toEqual(["follow up after compaction"]);
      expect(handle.getSteeringMessages()).toEqual([]);
      expect(handle.getFollowUpMessages()).toEqual(["follow up after compaction"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("deletes, rewrites, and promotes input held for a compaction, and sends only what is left", async () => {
    const fakeSession = new CompactionFlushSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-compaction-edits" });
    const directory = await mkdtemp(join(tmpdir(), "picky-compaction-edits-"));
    const imagePath = join(directory, "context.png");
    await writeFile(imagePath, "queued image");
    try {
      fakeSession.isCompacting = true;
      await handle.followUp({ text: "delete me", imagePaths: [] });
      await handle.steer({ text: "steer first", imagePaths: [] });
      await handle.followUp({ text: "rewrite me", imagePaths: [imagePath] });
      await handle.followUp({ text: "send me now", imagePaths: [] });

      expect(handle.removeQueuedMessage!("followUp", 0)).toBe(true);
      expect(handle.replaceQueuedFollowUpText!(0, "rewritten")).toBe(true);
      expect(handle.moveFollowUpToSteering!(1)).toBe(true);
      expect(handle.getSteeringMessages()).toEqual(["steer first", "send me now"]);
      expect(handle.getFollowUpMessages()).toEqual(["rewritten"]);
      // Pi cannot take input during a compaction, so "now" waits for its end, ahead of the follow-ups.
      expect(fakeSession.prompts).toEqual([]);

      const flushed = fakeSession.waitForFlush();
      fakeSession.isCompacting = false;
      fakeSession.emit("event", { type: "compaction_end", reason: "threshold", willRetry: false, aborted: false, result: { summary: "요약" } });
      await flushed;

      expect(fakeSession.prompts).toEqual(["steer first"]);
      expect(fakeSession.steers).toEqual(["send me now"]);
      expect(fakeSession.followUps).toEqual(["rewritten"]);
      // An edit changes the words only: the image of the rewritten follow-up still reaches Pi.
      expect(fakeSession.followUpImages).toEqual([[expect.objectContaining({ type: "image" })]]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("queues every compacting input into the active retry turn", async () => {
    const fakeSession = new RetryCompactionFlushSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-compaction-retry-queue" });
    fakeSession.isCompacting = true;

    await handle.steer({ text: "retry steering", imagePaths: [] });
    await handle.followUp({ text: "retry follow-up", imagePaths: [] });

    const flushed = fakeSession.waitForFlush();
    fakeSession.isCompacting = false;
    fakeSession.emit("event", { type: "compaction_end", reason: "overflow", willRetry: true, aborted: false, result: { summary: "요약" } });
    await flushed;

    expect(fakeSession.prompts).toEqual([]);
    expect(fakeSession.steers).toEqual(["retry steering"]);
    expect(fakeSession.followUps).toEqual(["retry follow-up"]);
    expect(handle.getSteeringMessages()).toEqual(["retry steering"]);
    expect(handle.getFollowUpMessages()).toEqual(["retry follow-up"]);
  });

  it("flushes queued prompts after a failed compaction instead of stranding them", async () => {
    const fakeSession = new CompactionFlushSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-compaction-failed-queue" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));
    fakeSession.isCompacting = true;

    await handle.steer({ text: "recover steering", imagePaths: [] });
    await handle.followUp({ text: "recover follow-up", imagePaths: [] });

    const flushed = fakeSession.waitForFlush();
    fakeSession.isCompacting = false;
    fakeSession.emit("event", {
      type: "compaction_end",
      reason: "threshold",
      willRetry: false,
      errorMessage: "Auto-compaction failed: summarizer overloaded",
    });
    await flushed;

    expect(fakeSession.prompts).toEqual(["recover steering"]);
    expect(fakeSession.followUps).toEqual(["recover follow-up"]);
    expect(statusEvents(events)).toContainEqual({
      type: "status",
      status: "running",
      summary: "Auto-compaction failed: summarizer overloaded",
      compactionFailed: true,
      compactionReason: "threshold",
    });
  });

  it("clearQueue returns and removes Pi and compaction queues together", async () => {
    const fakeSession = new FakeSession();
    fakeSession.steeringQueue = ["Pi steering"];
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-compaction-clear" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));
    fakeSession.isCompacting = true;

    await handle.steer({ text: "compaction steering", imagePaths: [] });
    await handle.followUp({ text: "compaction follow-up", imagePaths: [] });

    expect(handle.clearQueue()).toEqual({
      steering: ["Pi steering", "compaction steering"],
      followUp: ["compaction follow-up"],
    });
    expect(handle.getSteeringMessages()).toEqual([]);
    expect(handle.getFollowUpMessages()).toEqual([]);
    expect(events).toContainEqual({ type: "queue_update", steering: [], followUp: [] });
  });

  it("discards compaction input when rebinding so a later compaction end cannot replay it", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-compaction-rebind" });
    fakeSession.isCompacting = true;

    await handle.steer({ text: "old session steering", imagePaths: [] });
    await handle.followUp({ text: "old session follow-up", imagePaths: [] });
    expect(handle.getSteeringMessages()).toEqual(["old session steering"]);
    expect(handle.getFollowUpMessages()).toEqual(["old session follow-up"]);

    await (handle as unknown as { bindCurrentSession: () => Promise<void> }).bindCurrentSession();

    expect(handle.getSteeringMessages()).toEqual([]);
    expect(handle.getFollowUpMessages()).toEqual([]);
    fakeSession.isCompacting = false;
    fakeSession.emit("event", { type: "compaction_end", reason: "threshold", willRetry: false, aborted: true });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fakeSession.prompts).toEqual([]);
    expect(fakeSession.steers).toEqual([]);
    expect(fakeSession.followUps).toEqual([]);
  });

  it("does not consume a pending delivery for an unobserved non-exact user event", async () => {
    const fakeSession = new QueuedPromptStartSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-1" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));
    fakeSession.isStreaming = true;

    await handle.steer({ text: "delegate >worker now", imagePaths: [] });
    // Pi rewrites the `>worker` mention to `subagent:worker` before echoing the user message back.
    fakeSession.emit("event", { type: "message_start", message: { role: "user", content: "delegate subagent:worker now" } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events).toContainEqual({ type: "input_message", role: "user", text: "delegate subagent:worker now", originatedBy: "pi_extension" });
    expect(events).not.toContainEqual({ type: "input_delivery", role: "user", text: "delegate >worker now", originatedBy: "internal", queueKind: "steering" });
    expect(handle.reverseInputExpansion?.("delegate subagent:worker now")).toBe("delegate subagent:worker now");
  });

  it("preserves a genuine extension user event that arrives before the observed rewritten RPC echo", async () => {
    const fakeSession = new RewriteInterleaveSession();
    const runtime = makeRuntimeWithInputObserver(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-1" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));
    fakeSession.isStreaming = true;

    await handle.steer({ text: "delegate >worker now", imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events).toContainEqual({
      type: "input_message",
      role: "user",
      text: "extension injected follow-up",
      originatedBy: "pi_extension",
    });
    expect(events).toContainEqual({
      type: "input_delivery",
      role: "user",
      text: "delegate >worker now",
      originatedBy: "internal",
      queueKind: "steering",
    });
    expect(events).not.toContainEqual({
      type: "input_message",
      role: "user",
      text: "delegate subagent:worker now",
      originatedBy: "pi_extension",
    });
    expect(handle.reverseInputExpansion?.("delegate subagent:worker now")).toBe("delegate >worker now");
  });

  it("does not let an earlier extension event with the same rewritten text consume the RPC delivery", async () => {
    const fakeSession = new SameTextRewriteInterleaveSession();
    const runtime = makeRuntimeWithInputObserver(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-1" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));
    fakeSession.isStreaming = true;

    await handle.steer({ text: "delegate >worker now", imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events.filter((event) => (
      (event as { type?: string }).type === "input_message"
      && (event as { text?: string }).text === "delegate subagent:worker now"
    ))).toEqual([{
      type: "input_message",
      role: "user",
      text: "delegate subagent:worker now",
      originatedBy: "pi_extension",
    }]);
    expect(events).toContainEqual({
      type: "input_delivery",
      role: "user",
      text: "delegate >worker now",
      originatedBy: "internal",
      queueKind: "steering",
    });
  });

  it("still surfaces a genuine pi_extension user injection after our submitted prompt's echo consumed its delivery", async () => {
    const fakeSession = new QueuedPromptStartSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-1" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));
    fakeSession.isStreaming = true;

    await handle.steer({ text: "delegate >worker now", imagePaths: [] });
    // First user echo is our rewritten prompt: it consumes the pending expected delivery.
    fakeSession.emit("event", { type: "message_start", message: { role: "user", content: "delegate subagent:worker now" } });
    // Second user message has no matching expected delivery, so it must stay a pi_extension bubble.
    fakeSession.emit("event", { type: "message_start", message: { role: "user", content: "extension injected follow-up" } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events).toContainEqual({ type: "input_message", role: "user", text: "extension injected follow-up", originatedBy: "pi_extension" });
  });

  it("interrupts an active Pi turn before sending replacement input", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);

    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });
    fakeSession.isStreaming = true;
    await handle.interrupt?.({ text: "replacement voice input", imagePaths: [] });

    expect(fakeSession.aborts).toBe(1);
    expect(fakeSession.prompts).toEqual(["replacement voice input"]);
    expect(fakeSession.promptOptions[0]).toMatchObject({ source: "rpc" });
    expect(fakeSession.promptOptions[0]).not.toMatchObject({ streamingBehavior: "followUp" });
  });

  it("returns from followUp after Pi accepts the prompt instead of waiting for the whole turn", async () => {
    const fakeSession = new BlockingPromptSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-1" });

    const result = await Promise.race([
      handle.followUp({ text: "long Pickle follow-up", imagePaths: [] }).then(() => "returned"),
      delay(20).then(() => "timeout"),
    ]);

    expect(result).toBe("returned");
    expect(fakeSession.prompts).toEqual(["long Pickle follow-up"]);
    expect(fakeSession.promptOptions[0]).toMatchObject({ source: "rpc", streamingBehavior: "followUp" });
    fakeSession.resolvePrompt();
  });

  it("returns from interrupt after Pi accepts replacement input instead of waiting for the whole turn", async () => {
    const fakeSession = new BlockingPromptSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });
    fakeSession.isStreaming = true;

    const result = await Promise.race([
      handle.interrupt!({ text: "replacement voice input", imagePaths: [] }).then(() => "returned"),
      delay(20).then(() => "timeout"),
    ]);

    expect(result).toBe("returned");
    expect(fakeSession.aborts).toBe(1);
    expect(fakeSession.prompts).toEqual(["replacement voice input"]);
    expect(fakeSession.promptOptions[0]).toMatchObject({ source: "rpc" });
    fakeSession.resolvePrompt();
  });

  it("bridges askUserQuestion forms through extension UI requests", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-form" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const askUserQuestion = fakeSession.uiContext?.askUserQuestion as ((request: unknown) => Promise<unknown>) | undefined;
    expect(askUserQuestion).toBeTypeOf("function");
    const answerPromise = askUserQuestion!({ title: "Pick", questions: [{ id: "choice", type: "radio", options: ["A", "B"] }] });
    const event = events.find((candidate) => typeof candidate === "object" && candidate && (candidate as { type?: string }).type === "extension_ui") as { request: { id: string; method: string; questions?: unknown[] }; waitsForInput: boolean } | undefined;

    expect(event).toMatchObject({ type: "extension_ui", waitsForInput: true, request: { method: "askUserQuestion" } });
    expect(event?.request.questions).toHaveLength(1);
    await handle.answerExtensionUi?.(event!.request.id, { choice: "B" });
    await expect(answerPromise).resolves.toEqual({ choice: "B" });
  });

  it("does not synthesize a no-turn completion after the initial prompt ran a full agent turn", async () => {
    // Pi resolves `session.prompt()` only after the run settles, so `isStreaming` is false again by then.
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const events: unknown[] = [];

    const handle = await runtime.create({ text: "initial", imagePaths: [] }, { cwd: "/tmp/project", sessionId: "session-initial-turn" });
    handle.subscribe((event) => events.push(event));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fakeSession.prompts).toEqual(["initial"]);
    expect(statusEvents(events)).toContainEqual({ type: "status", status: "running", summary: "Agent started" });
    expect(statusEvents(events)).not.toContainEqual(expect.objectContaining({ summary: "Handled without agent turn" }));
  });

  it("synthesizes completed status when Pi handles a slash extension command without emitting any events", async () => {
    const fakeSession = new SilentSlashCommandSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-slash" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    await handle.followUp({ text: "/diff-review", imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(statusEvents(events)).toEqual([{ type: "status", status: "completed", summary: "Handled without agent turn", noTurnRan: true }]);
  });

  it("synthesizes completed status and reports handledSynchronously even when Pi suspends prompt() before preflight (real-Pi shape)", async () => {
    const fakeSession = new AsyncSilentSlashCommandSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-slash-async" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const outcome = await handle.steer({ text: "/diff-review", imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(outcome).toEqual({ handledSynchronously: true });
    expect(statusEvents(events)).toEqual([{ type: "status", status: "completed", summary: "Handled without agent turn", noTurnRan: true }]);
  });

  it("does not synthesize completed when the prompt was queued during an active stream", async () => {
    const fakeSession = new SilentSlashCommandSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-queued-slash" });
    fakeSession.isStreaming = true;
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    await handle.followUp({ text: "queued slash command", imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(statusEvents(events)).toEqual([]);
  });

  it("reports a steer as delivered to the model only when Pi queued it into the running turn", async () => {
    const queuedSession = new QueuedPromptStartSession();
    const queuedHandle = await makeRuntime(queuedSession).prewarm({ cwd: "/tmp/project", sessionId: "session-steer-queued" });
    queuedSession.isStreaming = true;
    expect(await queuedHandle.steer({ text: "the second option", imagePaths: [] })).toEqual({ handledSynchronously: false, deliveredToModel: true });

    // An input handler (a subagent `>> task` shortcut, for example) consumed the text mid-turn.
    const consumingSession = new SilentSlashCommandSession();
    const consumingHandle = await makeRuntime(consumingSession).prewarm({ cwd: "/tmp/project", sessionId: "session-steer-consumed" });
    consumingSession.isStreaming = true;
    expect(await consumingHandle.steer({ text: ">> run the tests", imagePaths: [] })).toEqual({ handledSynchronously: false });
  });

  it("translates the first queue_update emitted synchronously before preflightResult (Pi's real ordering)", async () => {
    const fakeSession = new RaceSkillExpansionFakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-skill-race" });
    fakeSession.isStreaming = true;
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const rawText = "/skill:self-healing 으로 검증";
    await handle.followUp({ text: rawText, imagePaths: [] });

    const queueUpdates = events.filter((event): event is { type: "queue_update"; steering: readonly string[]; followUp: readonly string[] } => (event as { type?: string }).type === "queue_update");
    expect(queueUpdates).toEqual([{ type: "queue_update", steering: [], followUp: [rawText] }]);
    expect(handle.getFollowUpMessages()).toEqual([rawText]);
  });

  it("translates Pi-side /skill: expansion back to the raw user text in queue_update events and getFollowUpMessages", async () => {
    const fakeSession = new SkillExpansionFakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-skill-expansion" });
    fakeSession.isStreaming = true;
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const rawText = "/skill:self-healing 으로 검증";
    await handle.followUp({ text: rawText, imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const expansion = fakeSession.expansionFor(rawText);

    // Pi later emits a queue_update reflecting the Pi-side expansion text. The runtime adapter
    // must translate that back to the raw text the user typed before forwarding to subscribers.
    fakeSession.emit("event", { type: "queue_update", steering: [], followUp: [expansion] });

    const queueUpdates = events.filter((event): event is { type: "queue_update"; steering: readonly string[]; followUp: readonly string[] } => (event as { type?: string }).type === "queue_update");
    expect(queueUpdates).toEqual([{ type: "queue_update", steering: [], followUp: [rawText] }]);
    expect(handle.getFollowUpMessages()).toEqual([rawText]);
    expect(handle.getSteeringMessages()).toEqual([]);
  });

  it("suppresses the duplicate role=custom echo Pi emits for an expanded /skill: command", async () => {
    const fakeSession = new SkillExpansionFakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-skill-echo" });
    fakeSession.isStreaming = true;
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const rawText = "/skill:self-healing 으로 검증";
    await handle.followUp({ text: rawText, imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const expansion = fakeSession.expansionFor(rawText);

    // Pi processes the queued follow-up and emits a role=custom message_start carrying the
    // expansion (the SKILL.md body) as a Pi-extension context message. Picky already shows the
    // raw text as the user bubble via supervisor.drainDeliveredQueueItems, so this echo would
    // be a duplicate. The runtime adapter must suppress it.
    fakeSession.emit("event", { type: "message_start", message: { role: "custom", customType: "skill", content: [{ type: "text", text: expansion }] } });

    const inputMessages = events.filter((event) => (event as { type?: string }).type === "input_message");
    expect(inputMessages).toEqual([]);
  });

  it("suppresses the duplicate role=custom echo when a /skill: command is submitted while idle", async () => {
    const fakeSession = new SkillExpansionFakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-skill-idle-echo" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const rawText = "/skill:dynamic-workflow 다이나믹 워크플로우로 구현해줘";
    await handle.followUp({ text: rawText, imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Idle submits never touch Pi's queue, so no expansion mapping is learned from a queue
    // diff. Pi still emits the role=custom expansion echo when the turn starts; the runtime
    // must suppress it via structural matching against the remembered /skill: invocation.
    const expansion = fakeSession.expansionFor(rawText);
    fakeSession.emit("event", { type: "message_start", message: { role: "custom", customType: "skill", content: [{ type: "text", text: expansion }] } });

    const inputMessages = events.filter((event) => (event as { type?: string }).type === "input_message");
    expect(inputMessages).toEqual([]);
  });

  it("suppresses the duplicate role=user echo Pi emits for an expanded /skill: command", async () => {
    const fakeSession = new SkillExpansionFakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-skill-user-echo" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const rawText = "/skill:dynamic-workflow 다이나믹 워크플로우로 구현해줘";
    await handle.followUp({ text: rawText, imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Pi persists skill expansions as role=user messages as well as emitting role=custom
    // messages in other delivery paths. The original raw slash command is already visible,
    // so this structurally matching expansion must not become a pi_extension bubble.
    const expansion = fakeSession.expansionFor(rawText);
    fakeSession.emit("event", { type: "message_start", message: { role: "user", content: [{ type: "text", text: expansion }] } });

    const inputMessages = events.filter((event) => (event as { type?: string }).type === "input_message");
    expect(inputMessages).toEqual([]);
  });

  it("surfaces a role=user skill expansion after its pending echo suppression expires", async () => {
    const fakeSession = new SkillExpansionFakeSession();
    const dateNow = vi.spyOn(Date, "now").mockReturnValue(0);
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-skill-expired-echo" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    try {
      const rawText = "/skill:dynamic-workflow 다이나믹 워크플로우로 구현해줘";
      await handle.followUp({ text: rawText, imagePaths: [] });
      dateNow.mockReturnValue(30_001);
      const expansion = fakeSession.expansionFor(rawText);
      fakeSession.emit("event", { type: "message_start", message: { role: "user", content: expansion } });

      expect(events).toContainEqual({
        type: "input_message",
        role: "user",
        text: expansion,
        originatedBy: "pi_extension",
      });
    } finally {
      dateNow.mockRestore();
    }
  });

  it("clears pending skill echo suppression when /new replaces the Pi session", async () => {
    const fakeSession = new SkillExpansionFakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-skill-new" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const rawText = "/skill:dynamic-workflow 다이나믹 워크플로우로 구현해줘";
    await handle.followUp({ text: rawText, imagePaths: [] });
    await handle.followUp({ text: "/new", imagePaths: [] });
    const expansion = fakeSession.expansionFor(rawText);
    fakeSession.emit("event", { type: "message_start", message: { role: "user", content: expansion } });

    expect(events).toContainEqual({
      type: "input_message",
      role: "user",
      text: expansion,
      originatedBy: "pi_extension",
    });
  });

  it("retires the pending suppression when the role=user expansion matches its expected delivery", async () => {
    const fakeSession = new SkillRewriteEchoSession();
    const runtime = makeRuntimeWithInputObserver(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-skill-alias" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const rawText = "/skill:dynamic-workflow 워크플로우로 진행해줘";
    await handle.followUp({ text: rawText, imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The expansion echo matched its expected delivery via the observed RPC rewrite.
    const deliveries = events.filter((event) => (event as { type?: string }).type === "input_delivery");
    expect(deliveries).toHaveLength(1);

    // A later identical expansion typed genuinely in the Pi terminal must surface —
    // the matched delivery above must have retired the pending suppression.
    const expansion = fakeSession.expansionFor(rawText);
    fakeSession.emit("event", { type: "message_start", message: { role: "user", content: expansion } });

    expect(events).toContainEqual({
      type: "input_message",
      role: "user",
      text: expansion,
      originatedBy: "pi_extension",
    });
  });

  it("preserves a role=user skill message that has no matching Picky submission", async () => {
    const fakeSession = new SkillExpansionFakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-skill-user-external" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const expansion = fakeSession.expansionFor("/skill:dynamic-workflow run this from Pi terminal");
    fakeSession.emit("event", { type: "message_start", message: { role: "user", content: [{ type: "text", text: expansion }] } });

    expect(events).toContainEqual({
      type: "input_message",
      role: "user",
      text: expansion,
      originatedBy: "pi_extension",
    });
  });

  it("preserves the slash expansion mapping across repeated identical /skill: submissions", async () => {
    const fakeSession = new SkillExpansionFakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-skill-repeated" });
    fakeSession.isStreaming = true;
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const rawText = "/skill:self-healing 으로 검증";
    await handle.followUp({ text: rawText, imagePaths: [] });
    await handle.followUp({ text: rawText, imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const expansion = fakeSession.expansionFor(rawText);

    fakeSession.emit("event", { type: "queue_update", steering: [], followUp: [expansion, expansion] });
    fakeSession.emit("event", { type: "message_start", message: { role: "custom", customType: "skill", content: [{ type: "text", text: expansion }] } });
    fakeSession.emit("event", { type: "message_start", message: { role: "custom", customType: "skill", content: [{ type: "text", text: expansion }] } });

    const queueUpdates = events.filter((event): event is { type: "queue_update"; steering: readonly string[]; followUp: readonly string[] } => (event as { type?: string }).type === "queue_update");
    expect(queueUpdates).toEqual([{ type: "queue_update", steering: [], followUp: [rawText, rawText] }]);
    const inputMessages = events.filter((event) => (event as { type?: string }).type === "input_message");
    expect(inputMessages).toEqual([]);
  });

  it("suppresses a role=custom echo whose text has trailing whitespace compared to the queued expansion", async () => {
    const fakeSession = new SkillExpansionFakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-skill-trim" });
    fakeSession.isStreaming = true;
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const rawText = "/skill:self-healing 으로 검증";
    await handle.followUp({ text: rawText, imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const expansion = fakeSession.expansionFor(rawText);

    fakeSession.emit("event", { type: "message_start", message: { role: "custom", customType: "skill", content: [{ type: "text", text: `${expansion}\n  ` }] } });

    const inputMessages = events.filter((event) => (event as { type?: string }).type === "input_message");
    expect(inputMessages).toEqual([]);
  });

  it("does not suppress role=custom messages whose text is unrelated to any submitted /skill: command", async () => {
    const fakeSession = new SkillExpansionFakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-custom-unrelated" });
    fakeSession.isStreaming = true;
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    await handle.followUp({ text: "/skill:self-healing args", imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Unrelated custom message (e.g. a subagent or a different extension) must still be emitted.
    fakeSession.emit("event", { type: "message_start", message: { role: "custom", customType: "subagent", content: [{ type: "text", text: "unrelated custom note" }] } });

    const inputMessages = events.filter((event) => (event as { type?: string }).type === "input_message");
    expect(inputMessages).toEqual([
      { type: "input_message", role: "custom", text: "unrelated custom note", originatedBy: "pi_extension", customType: "subagent", turnActive: true },
    ]);
  });

  it("clearQueue drops cached slash expansion mappings so a later identical custom message is no longer suppressed", async () => {
    const fakeSession = new SkillExpansionFakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-skill-clear" });
    fakeSession.isStreaming = true;
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const rawText = "/skill:self-healing 으로 검증";
    await handle.followUp({ text: rawText, imagePaths: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const expansion = fakeSession.expansionFor(rawText);

    handle.clearQueue();
    fakeSession.emit("event", { type: "message_start", message: { role: "custom", customType: "skill", content: [{ type: "text", text: expansion }] } });

    const inputMessages = events.filter((event) => (event as { type?: string }).type === "input_message");
    expect(inputMessages).toEqual([
      { type: "input_message", role: "custom", text: expansion, originatedBy: "pi_extension", customType: "skill", turnActive: true },
    ]);
  });

  it("emits completed from final turn_end when no queues or pending UI remain", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-turn" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "최종 답변" } });
    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "최종 답변" }] }, toolResults: [] });

    expect(statusEvents(events)).toContainEqual({ type: "status", status: "completed", summary: "Completed", finalAnswer: "최종 답변", assistantRun: { model: "claude-fake" } });
  });

  it("keeps the run open when an extension queued a follow-up from turn_end without a queue_update", async () => {
    const fakeSession = new FakeSession();
    // Pi routes an extension's mid-run sendMessage(followUp) straight to the agent queue.
    (fakeSession as unknown as { agent: { hasQueuedMessages: () => boolean } }).agent = { hasQueuedMessages: () => true };
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-extension-follow-up" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "중간 답변" }] }, toolResults: [] });

    expect(statusEvents(events).map((event) => (event as { status?: string }).status)).not.toContain("completed");
    expect(statusEvents(events)).toContainEqual(expect.objectContaining({ status: "running", summary: "Queued input pending" }));
  });

  it("refreshes context usage at intermediate message boundaries", async () => {
    const fakeSession = new FakeSession();
    (fakeSession as unknown as { getContextUsage: () => { tokens: number; contextWindow: number; percent: number } }).getContextUsage = () => ({ tokens: 88_000, contextWindow: 200_000, percent: 44 });
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-context-boundary" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", { type: "message_end", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "tool-1", name: "read", arguments: {} }] } });
    fakeSession.emit("event", { type: "message_end", message: { role: "toolResult", toolCallId: "tool-1", toolName: "read", content: [{ type: "text", text: "file contents" }] } });

    expect(events).toContainEqual({ type: "context_usage", usage: { tokens: 88_000, contextWindow: 200_000, percent: 44 } });
    expect(events.filter((event) => (event as { type?: string }).type === "context_usage")).toHaveLength(2);
  });

  it("defers agent_end errors long enough for Pi auto-retry to recover", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-retry" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "error", errorMessage: "network error", content: [] }, toolResults: [] });
    fakeSession.emit("event", { type: "agent_end", messages: [{ role: "assistant", stopReason: "error", errorMessage: "network error", content: [] }] });
    const retryStartedAt = Date.now();
    fakeSession.emit("event", { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 4_000, errorMessage: "network error" });
    const retryEmittedAt = Date.now();
    await delay(5);
    fakeSession.emit("event", { type: "auto_retry_end", success: true, attempt: 1 });
    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "복구 완료" }] }, toolResults: [] });

    expect(statusEvents(events).some((event) => event.status === "failed")).toBe(false);
    expect(statusEvents(events)).toContainEqual({ type: "status", status: "running", summary: "Retrying after transient Pi error (1/3)…", autoRetry: { attempt: 1, maxAttempts: 3, errorMessage: "network error", retryAt: expect.any(String) } });
    // The app counts down to when Pi sends the request again: the backoff from the moment it started.
    const retrying = statusEvents(events).find((event) => "autoRetry" in event) as unknown as { autoRetry: { retryAt: string } };
    const retryAt = Date.parse(retrying.autoRetry.retryAt);
    expect(retryAt).toBeGreaterThanOrEqual(retryStartedAt + 4_000);
    expect(retryAt).toBeLessThanOrEqual(retryEmittedAt + 4_000);
    expect(statusEvents(events)).toContainEqual({ type: "status", status: "completed", summary: "Completed", finalAnswer: "복구 완료", assistantRun: { model: "claude-fake" } });
  });

  it("keeps the failed provider when Pi gives up after a retry", async () => {
    const fakeSession = new FakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-retry-gave-up" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));
    const finalError = "401 Request had invalid authentication credentials. Please sign in again.";

    fakeSession.emit("event", { type: "agent_end", messages: [{ role: "assistant", provider: "google-ai-ultra", stopReason: "error", errorMessage: finalError, content: [] }] });
    fakeSession.emit("event", { type: "auto_retry_end", success: false, attempt: 1, finalError });
    await delay(5);

    expect(statusEvents(events).filter((event) => event.status === "failed")).toEqual([
      { type: "status", status: "failed", summary: finalError, failedProvider: "google-ai-ultra" },
    ]);
  });

  it("defers context overflow errors long enough for Pi compaction retry to recover", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-compaction-retry" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "error", errorMessage: "context_length_exceeded", content: [] }, toolResults: [] });
    fakeSession.emit("event", { type: "agent_end", messages: [{ role: "assistant", stopReason: "error", errorMessage: "context_length_exceeded", content: [] }] });
    fakeSession.emit("event", { type: "compaction_start", reason: "overflow" });
    fakeSession.emit("event", { type: "compaction_end", reason: "overflow", willRetry: true, aborted: false, result: { summary: "요약" } });
    await delay(5);
    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "컴팩션 후 완료" }] }, toolResults: [] });

    expect(statusEvents(events).some((event) => event.status === "failed")).toBe(false);
    expect(statusEvents(events)).toContainEqual({ type: "status", status: "running", summary: "Compacting after context overflow…", compactionStarted: true, compactionReason: "overflow" });
    expect(statusEvents(events)).toContainEqual({ type: "status", status: "running", summary: "Compaction completed; retrying…", compactionCompleted: true, compactionReason: "overflow" });
    expect(statusEvents(events)).toContainEqual({ type: "status", status: "completed", summary: "Completed", finalAnswer: "컴팩션 후 완료", assistantRun: { model: "claude-fake" } });
    expect(fakeSession.setActiveToolsByNameCalls).toEqual([["read", "bash", "edit", "write"]]);
  });

  it("does not emit a terminal failure for transient Pi busy prompt rejections", async () => {
    const fakeSession = new BusyRejectAfterAcceptedSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-busy-after-accept" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    await handle.followUp({ text: "continue after compaction", imagePaths: [] });
    await delay(5);

    expect(statusEvents(events).some((event) => event.status === "failed")).toBe(false);
  });

  it("rejects pre-accept Pi busy prompts without emitting a terminal session failure", async () => {
    const fakeSession = new BusyRejectBeforeAcceptedSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-busy-before-accept" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    await expect(handle.followUp({ text: "continue while busy", imagePaths: [] })).rejects.toThrow(/Agent is already processing/);

    expect(statusEvents(events).some((event) => event.status === "failed")).toBe(false);
  });

  it("keeps preflight threshold compaction running until the accepted prompt starts", async () => {
    const fakeSession = new PreflightCompactionSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-preflight-compaction" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    await handle.followUp({ text: "continue after compaction", imagePaths: [] });

    expect(statusEvents(events)).toContainEqual({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "threshold" });
    expect(statusEvents(events)).toContainEqual({ type: "status", status: "running", summary: "Session compacted; continuing…", compactionCompleted: true, compactionReason: "threshold" });
    expect(statusEvents(events)).toContainEqual({ type: "status", status: "running", summary: "Agent started" });
    expect(statusEvents(events).some((event) => event.status === "completed")).toBe(false);
  });

  it("keeps an active turn running across non-retry threshold compaction", async () => {
    const fakeSession = new FakeSession();
    fakeSession.isStreaming = true;
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-active-threshold-compaction" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.isCompacting = true;
    fakeSession.emit("event", { type: "compaction_start", reason: "threshold" });
    fakeSession.isCompacting = false;
    fakeSession.emit("event", { type: "compaction_end", reason: "threshold", willRetry: false, aborted: false, result: { summary: "요약" } });

    expect(statusEvents(events)).toContainEqual({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "threshold" });
    expect(statusEvents(events)).toContainEqual({ type: "status", status: "running", summary: "Session compacted; continuing…", compactionCompleted: true, compactionReason: "threshold" });
    expect(statusEvents(events).some((event) => event.status === "completed")).toBe(false);
  });

  it("completes manual compaction despite a stale expected input delivery", async () => {
    const fakeSession = new BlockingPromptSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-manual-compaction-stale-delivery" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    // This fake intentionally omits Pi's role=user message_start, leaving the prior turn's
    // expected-delivery record stale just like the production session that exposed this bug.
    await handle.followUp({ text: "prior completed turn", imagePaths: [] });
    fakeSession.isStreaming = false;
    events.length = 0;

    await handle.compact?.();

    expect(statusEvents(events)).toContainEqual({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "manual" });
    expect(statusEvents(events)).toContainEqual({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "manual" });
    expect(statusEvents(events).some((event) => event.summary === "Session compacted; continuing…")).toBe(false);
  });

  it("persists Pi's compaction token counts and summary on the compacted system message", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-compaction-result-"));
    const fakeSession = new FakeSession();
    const store = new SessionStore(dir);
    const supervisor = new SessionSupervisor(makeRuntime(fakeSession), store);
    await supervisor.load();
    const session = await supervisor.createPickleFromHandoff({
      id: "compaction-result", source: "text", capturedAt: new Date().toISOString(),
      cwd: dir, transcript: "Investigate", screenshots: [], inkMarks: [], warnings: [],
    }, { title: "Compaction", instructions: "Investigate" });
    await vi.waitFor(() => expect(fakeSession.prompts.length).toBe(1));
    fakeSession.emit("event", { type: "agent_end", messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done" }] }] });
    await vi.waitFor(async () => expect((await store.loadReadOnly(session.id))?.status).toBe("completed"));

    fakeSession.emit("event", { type: "compaction_start", reason: "threshold" });
    fakeSession.emit("event", {
      type: "compaction_end", reason: "threshold", willRetry: false, aborted: false,
      result: { summary: "## Goal\nFix refresh race", firstKeptEntryId: "entry-9", tokensBefore: 128400, estimatedTokensAfter: 20950 },
    });

    await vi.waitFor(async () => {
      const messages = (await store.loadReadOnly(session.id))?.messages ?? [];
      expect(messages).toContainEqual(expect.objectContaining({
        kind: "system",
        text: "Session compacted",
        compaction: { tokensBefore: 128400, tokensAfter: 20950, summary: "## Goal\nFix refresh race" },
      }));
    });
  });

  it("emits completion for non-retry automatic threshold compaction", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-threshold-compaction" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", { type: "compaction_start", reason: "threshold" });
    fakeSession.emit("event", { type: "compaction_end", reason: "threshold", willRetry: false, aborted: false, result: { summary: "요약" } });

    expect(statusEvents(events)).toContainEqual({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "threshold" });
    expect(statusEvents(events)).toContainEqual({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "threshold" });
    expect(fakeSession.setActiveToolsByNameCalls).toEqual([["read", "bash", "edit", "write"]]);
  });

  it("does not refresh tools for no-op compaction_end events", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-noop-compaction" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", { type: "compaction_end", reason: "threshold", willRetry: false, aborted: false });

    expect(statusEvents(events)).toContainEqual({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "threshold" });
    expect(fakeSession.setActiveToolsByNameCalls).toEqual([]);
  });

  it("continues handling compaction_end when tool refresh throws", async () => {
    const fakeSession = new FakeSession();
    fakeSession.setActiveToolsByName = () => {
      throw new Error("refresh failed");
    };
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-refresh-failure" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    expect(() => fakeSession.emit("event", { type: "compaction_end", reason: "threshold", willRetry: false, aborted: false, result: { summary: "요약" } })).not.toThrow();

    expect(statusEvents(events)).toContainEqual({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "threshold" });
  });

  it("reports final failure when an agent_end error has no retry or compaction recovery", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-final-error" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "error", errorMessage: "fatal provider error", content: [] }, toolResults: [] });
    fakeSession.emit("event", { type: "agent_end", messages: [{ role: "assistant", stopReason: "error", errorMessage: "fatal provider error", content: [] }] });
    expect(statusEvents(events).some((event) => event.status === "failed")).toBe(false);

    await delay(5);

    expect(statusEvents(events)).toContainEqual({ type: "status", status: "failed", summary: "fatal provider error", assistantRun: { model: "claude-fake" } });
  });

  it("reports final failure when overflow compaction cannot recover", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-compaction-failed" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", { type: "agent_end", messages: [{ role: "assistant", stopReason: "error", errorMessage: "context_length_exceeded", content: [] }] });
    fakeSession.emit("event", { type: "compaction_start", reason: "overflow" });
    fakeSession.emit("event", { type: "compaction_end", reason: "overflow", willRetry: false, errorMessage: "Context overflow recovery failed" });

    expect(statusEvents(events)).toContainEqual({ type: "status", status: "failed", summary: "Context overflow recovery failed", compactionFailed: true, compactionReason: "overflow" });
  });

  it("marks threshold compaction failures without failing the completed turn", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-threshold-compaction-failed" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", { type: "compaction_end", reason: "threshold", willRetry: false, errorMessage: "Auto-compaction failed: summarizer overloaded" });

    expect(statusEvents(events)).toContainEqual({
      type: "status",
      status: "completed",
      summary: "Auto-compaction failed: summarizer overloaded",
      noTurnRan: true,
      compactionFailed: true,
      compactionReason: "threshold",
    });
  });

  it("keeps final turn_end running while Pi reports queued steering or follow-up", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-queued" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    fakeSession.emit("event", { type: "queue_update", steering: ["revise"], followUp: [] });
    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "중간 답변" }] }, toolResults: [] });
    fakeSession.emit("event", { type: "queue_update", steering: [], followUp: [] });
    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "최종 답변" }] }, toolResults: [] });

    expect(statusEvents(events).map((event) => event.status)).toEqual(["running", "completed"]);
    expect(events).toContainEqual({ type: "queue_update", steering: ["revise"], followUp: [] });
    expect(events).toContainEqual({ type: "queue_update", steering: [], followUp: [] });
  });

  it("keeps final turn_end waiting while bridge extension UI is pending and completes after answer", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-ui" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const confirm = fakeSession.uiContext?.confirm as ((title: string, message: string) => Promise<boolean>) | undefined;
    expect(confirm).toBeTypeOf("function");
    const answerPromise = confirm!("Need confirmation", "Proceed?");
    const request = events.find((event) => typeof event === "object" && event && (event as { type?: string }).type === "extension_ui") as { request: { id: string } } | undefined;
    expect(request?.request.id).toBeTruthy();

    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "입력 대기" }] }, toolResults: [] });
    await handle.answerExtensionUi?.(request!.request.id, { confirmed: true });
    await expect(answerPromise).resolves.toBe(true);
    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "완료" }] }, toolResults: [] });

    expect(statusEvents(events).map((event) => event.status)).toEqual(["waiting_for_input", "completed"]);
  });

  it("clears pending extension UI request ids when a dialog times out", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-ui-timeout" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const confirm = fakeSession.uiContext?.confirm as ((title: string, message: string, opts?: { timeout?: number }) => Promise<boolean>) | undefined;
    expect(confirm).toBeTypeOf("function");
    const answerPromise = confirm!("Need confirmation", "Proceed?", { timeout: 10 });
    const request = events.find((event) => typeof event === "object" && event && (event as { type?: string }).type === "extension_ui") as { request: { id: string } } | undefined;
    expect(request?.request.id).toBeTruthy();

    await expect(answerPromise).resolves.toBe(false);
    await delay(0);
    expect(events).toContainEqual({ type: "extension_ui_cancelled", requestId: request!.request.id });

    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "완료" }] }, toolResults: [] });

    expect(statusEvents(events).map((event) => event.status)).toEqual(["completed"]);
  });

  it("clears pending extension UI request ids when rebinding the current Pi session", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-ui-rebind" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const confirm = fakeSession.uiContext?.confirm as ((title: string, message: string) => Promise<boolean>) | undefined;
    expect(confirm).toBeTypeOf("function");
    const staleConfirmation = confirm!("Stale confirmation", "Proceed?");
    expect(events.some((event) => typeof event === "object" && event && (event as { type?: string }).type === "extension_ui")).toBe(true);

    await (handle as unknown as { bindCurrentSession: () => Promise<void> }).bindCurrentSession();
    await expect(staleConfirmation).resolves.toBe(false);
    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "완료" }] }, toolResults: [] });

    expect(statusEvents(events).at(-1)?.status).toBe("completed");
  });

  it("ignores extension UI requests emitted by a stale bridge after rebinding", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-ui-stale-bridge" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));
    const staleConfirm = fakeSession.uiContext?.confirm as ((title: string, message: string) => Promise<boolean>) | undefined;
    expect(staleConfirm).toBeTypeOf("function");

    await (handle as unknown as { bindCurrentSession: () => Promise<void> }).bindCurrentSession();
    void staleConfirm!("Stale confirmation", "Proceed?");
    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "완료" }] }, toolResults: [] });

    expect(events.filter((event) => typeof event === "object" && event && (event as { type?: string }).type === "extension_ui")).toEqual([]);
    expect(statusEvents(events).at(-1)?.status).toBe("completed");
  });

  it("repairs dangling tool calls from interrupted resumed Pi transcripts", async () => {
    const fakeSession = new FakeSession();
    fakeSession.state.messages = [
      { role: "user", content: [{ type: "text", text: "start" }] },
      {
        role: "assistant",
        stopReason: "toolUse",
        content: [
          { type: "thinking", thinking: "wait for setup" },
          { type: "toolCall", id: "tool-setup", name: "bash", arguments: { command: "sleep 60" } },
        ],
      },
      { role: "user", content: [{ type: "text", text: "continue" }] },
    ];
    const runtime = makeRuntime(fakeSession);

    const handle = await runtime.resume!("/tmp/interrupted.jsonl", { cwd: "/tmp/project", sessionId: "session-resume" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const repairedAssistant = fakeSession.state.messages[1];
    const content = repairedAssistant.content as Array<Record<string, unknown>>;
    expect(content.some((block) => block.type === "toolCall")).toBe(false);
    expect(content.some((block) => typeof block.text === "string" && block.text.includes("local Picky runtime restarted"))).toBe(true);
    expect(repairedAssistant.stopReason).toBe("end_turn");
    expect(events).toContainEqual({ type: "log", line: "pi transcript repaired: skipped 1 interrupted tool call(s) (bash) from a previous runtime" });
  });

  it("prewarms Pi resources without sending an initial prompt", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);

    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(handle.id).toBe("picky");
    expect(fakeSession.bound).toBe(true);
    expect(fakeSession.prompts).toEqual([]);
  });

  it("cancels blocking extension dialogs before awaiting Pi abort", async () => {
    const fakeSession = new BlockingAbortSession();
    fakeSession.isStreaming = true;
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-abort-ui" });
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    const confirm = fakeSession.uiContext?.confirm as ((title: string, message: string) => Promise<boolean>) | undefined;
    expect(confirm).toBeTypeOf("function");
    const first = confirm!("Delete first?", "first");
    const second = confirm!("Delete second?", "second");
    fakeSession.abortGate = Promise.all([first, second]);

    await expect(handle.abort()).resolves.toBeUndefined();
    await expect(Promise.all([first, second])).resolves.toEqual([false, false]);
    expect(fakeSession.aborts).toBe(1);
    expect(statusEvents(events).at(-1)).toMatchObject({ status: "cancelled", summary: "Cancelled" });
  });

  it("cancels Pi compaction before aborting the session", async () => {
    const fakeSession = new FakeSession();
    fakeSession.isCompacting = true;
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "session-abort-compaction" });

    await handle.abort();

    expect(fakeSession.compactionAborts).toBe(1);
    expect(fakeSession.aborts).toBe(1);
    expect(fakeSession.abortOrder).toEqual(["compaction", "session"]);
  });

  it("does not send the delayed initial prompt after abort", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);

    const handle = await runtime.create({ text: "initial task", imagePaths: [] }, { cwd: "/tmp/project", sessionId: "abort-before-initial-prompt" });
    await handle.abort();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fakeSession.aborts).toBe(1);
    expect(fakeSession.prompts).toEqual([]);
  });

  it("does not synthesize a cancellation when an idle runtime is aborted for housekeeping", async () => {
    const fakeSession = new FakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "idle-abort" });
    const events: RuntimeEvent[] = [];
    handle.subscribe(event => events.push(event));
    await handle.abort();
    expect(statusEvents(events).filter(event => event.status === "cancelled")).toEqual([]);
  });

  it("suppresses the aborted agent_end that drains after an explicit abort", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "abort-late-agent-end" });
    fakeSession.isStreaming = true;
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    await handle.abort();
    fakeSession.emit("event", { type: "agent_end", messages: [{ role: "assistant", stopReason: "aborted", content: [] }] });

    expect(statusEvents(events).filter((event) => event.status === "cancelled")).toEqual([
      { type: "status", status: "cancelled", summary: "Cancelled" },
    ]);
  });

  it("absorbs both turn_end and agent_end aborted drains for a single abort", async () => {
    // Pi can emit both `turn_end` and `agent_end` with stopReason="aborted" while draining a
    // single abort. The synthetic `cancelled` from handle.abort() already surfaced the
    // cancellation, so neither natural drain should re-emit `cancelled` and risk stamping a
    // duplicate "Cancelled by user" bubble on top of a steer/follow-up the user sent in between.
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "abort-double-drain" });
    fakeSession.isStreaming = true;
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    await handle.abort();
    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "aborted", content: [] }, toolResults: [] });
    fakeSession.emit("event", { type: "agent_end", messages: [{ role: "assistant", stopReason: "aborted", content: [] }] });

    const cancelledStatuses = statusEvents(events).filter((event) => event.status === "cancelled");
    expect(cancelledStatuses).toEqual([
      { type: "status", status: "cancelled", summary: "Cancelled" },
    ]);
  });

  it("absorbs aborted drains across two genuinely active abort cycles", async () => {
    // Two active abort cycles each emit one cancellation. The old aborted terminal
    // must not create a third while Pi is draining the second cycle.
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "abort-double-cycle" });
    fakeSession.isStreaming = true;
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    await handle.abort();
    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "aborted", content: [] }, toolResults: [] });
    fakeSession.emit("event", { type: "agent_start" });
    fakeSession.isStreaming = true;
    await handle.abort();
    fakeSession.emit("event", { type: "agent_end", messages: [{ role: "assistant", stopReason: "aborted", content: [] }] });

    const cancelledStatuses = statusEvents(events).filter((event) => event.status === "cancelled");
    expect(cancelledStatuses).toHaveLength(2);
    expect(cancelledStatuses[0]).toMatchObject({ type: "status", status: "cancelled", summary: "Cancelled" });
    expect(cancelledStatuses[1]).toMatchObject({ type: "status", status: "cancelled", summary: "Cancelled" });
  });

  it("resumes surfacing aborted terminals after Pi opens a new agent_start cycle", async () => {
    // Once Pi starts a new agent cycle (the steer/follow-up the user sent after abort began
    // running), suppression must end so a genuine cancellation of that new turn still becomes a
    // `cancelled` status event.
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "abort-then-new-cycle" });
    fakeSession.isStreaming = true;
    const events: unknown[] = [];
    handle.subscribe((event) => events.push(event));

    await handle.abort();
    // Late drain from the aborted cycle is absorbed.
    fakeSession.emit("event", { type: "turn_end", message: { role: "assistant", stopReason: "aborted", content: [] }, toolResults: [] });
    // Pi opens a fresh agent cycle for the user's steer/follow-up.
    fakeSession.emit("event", { type: "agent_start" });
    // The new turn is then cancelled (e.g. user aborts again or Pi aborts mid-flight). This
    // aborted terminal belongs to the new cycle and must surface.
    fakeSession.emit("event", { type: "agent_end", messages: [{ role: "assistant", stopReason: "aborted", content: [] }] });

    const cancelledStatuses = statusEvents(events).filter((event) => event.status === "cancelled");
    expect(cancelledStatuses).toHaveLength(2);
    expect(cancelledStatuses[0]).toMatchObject({ type: "status", status: "cancelled", summary: "Cancelled" });
    expect(cancelledStatuses[1]).toMatchObject({ type: "status", status: "cancelled", summary: "Cancelled" });
  });

  it("injects a synthetic user/assistant pair into a fresh session and persists both messages", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });

    await handle.injectInitialBootstrap?.({ user: "답변 규칙", assistant: "OK" });

    expect(fakeSession.state.messages).toHaveLength(2);
    expect(fakeSession.state.messages[0]).toMatchObject({ role: "user", content: "답변 규칙" });
    expect(fakeSession.state.messages[1]).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: "OK" }],
      provider: "anthropic",
      model: "claude-fake",
      stopReason: "stop",
    });
    expect(fakeSession.appendedMessages).toHaveLength(2);
    expect(fakeSession.appendedMessages[0]).toMatchObject({ role: "user" });
    expect(fakeSession.appendedMessages[1]).toMatchObject({ role: "assistant" });
  });

  it("keeps caller-supplied extensions ahead of the input observer", async () => {
    // bootstrap.ts hands the main runtime its system-prompt contract extension this way, and
    // relies on the observer staying last so ordering assumptions elsewhere still hold.
    const captureFactoryNames = async (options: { resourceLoaderOptions?: { extensionFactories: Array<{ name: string; factory: () => void }> } }): Promise<string[]> => {
      const fakeSession = new FakeSession();
      let names: string[] = [];
      const runtime = new PiSdkRuntime({
        ...options,
        getAgentDir: () => "/tmp/.pi/agent",
        createServices: vi.fn(async (serviceOptions) => {
          const factories: Array<{ name?: string }> = serviceOptions.resourceLoaderOptions?.extensionFactories ?? [];
          names = factories.map((entry) => (typeof entry === "function" ? "<anonymous>" : entry.name ?? "<unnamed>"));
          return { diagnostics: [] };
        }) as never,
        createSessionFromServices: vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } })) as never,
        createRuntime: vi.fn(async (factory, createOptions) => {
          const result = await factory({ cwd: createOptions.cwd, agentDir: createOptions.agentDir, sessionManager: createOptions.sessionManager });
          return { session: result.session, services: result.services, diagnostics: result.diagnostics, setRebindSession: vi.fn(), cwd: createOptions.cwd, newSession: vi.fn(async () => ({ cancelled: false })) };
        }) as never,
      });
      await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });
      return names;
    };

    // Hosted sessions always carry caller binding; the input observer still runs last. Picky's
    // prompt section comes first: the runtime contract renders the prompt into a forced one, which
    // ignores section edits made after it.
    expect(await captureFactoryNames({})).toEqual(["picky-system-prompt", "picky-fast-mode", "picky-cli-context", "picky-input-rewrite-observer"]);
    expect(await captureFactoryNames({
      resourceLoaderOptions: { extensionFactories: [createPickyRuntimeContractExtension(() => "contract") as never] },
    })).toEqual(["picky-system-prompt", "picky-runtime-contract", "picky-fast-mode", "picky-cli-context", "picky-input-rewrite-observer"]);
  });

  it("applies fast mode only to requests of the handle that enabled it", async () => {
    // Pickles share one PiSdkRuntime per daemon; each handle must own its switch.
    type ProviderRequestHandler = (event: { payload: unknown }, ctx: { model?: { provider: string; id: string } }) => unknown;
    const handlers: ProviderRequestHandler[] = [];
    const runtime = new PiSdkRuntime({
      getAgentDir: () => "/tmp/.pi/agent",
      createServices: vi.fn(async (serviceOptions) => {
        const factories: Array<{ name?: string; factory?: (pi: unknown) => void }> = serviceOptions.resourceLoaderOptions?.extensionFactories ?? [];
        factories.find((entry) => entry.name === "picky-fast-mode")?.factory?.({
          on: (event: string, handler: ProviderRequestHandler) => { if (event === "before_provider_request") handlers.push(handler); },
        });
        return { diagnostics: [] };
      }) as never,
      createSessionFromServices: vi.fn(async () => ({ session: new FakeSession(), extensionsResult: { extensions: [], errors: [], runtime: {} } })) as never,
      createRuntime: vi.fn(async (factory, createOptions) => {
        const result = await factory({ cwd: createOptions.cwd, agentDir: createOptions.agentDir, sessionManager: createOptions.sessionManager });
        return { session: result.session, services: result.services, diagnostics: result.diagnostics, setRebindSession: vi.fn(), cwd: createOptions.cwd, newSession: vi.fn(async () => ({ cancelled: false })) };
      }) as never,
    });
    const fast = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "pickle-fast" });
    const standard = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "pickle-standard" });
    expect(handlers).toHaveLength(2);

    fast.setFastMode?.(true);
    const codex = { model: { provider: "openai-codex", id: "gpt-5.5" } };
    const payload = { model: "gpt-5.5", input: [] };
    expect(await handlers[0]!({ payload }, codex)).toEqual({ ...payload, service_tier: "priority" });
    expect(await handlers[1]!({ payload }, codex)).toBeUndefined();
    expect(fast.getFastModeState?.()).toEqual({ enabled: true, supported: false });
    expect(standard.getFastModeState?.()).toEqual({ enabled: false, supported: false });

    fast.setFastMode?.(false);
    expect(await handlers[0]!({ payload }, codex)).toBeUndefined();
  });

  it("skips bootstrap injection when the session already has messages", async () => {
    const fakeSession = new FakeSession();
    fakeSession.state.messages = [{ role: "user", content: "prior turn" }];
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });

    await handle.injectInitialBootstrap?.({ user: "답변 규칙", assistant: "OK" });

    expect(fakeSession.state.messages).toHaveLength(1);
    expect(fakeSession.appendedMessages).toHaveLength(0);
  });

  it("skips bootstrap injection when the session has no resolved model", async () => {
    const fakeSession = new FakeSession();
    fakeSession.state.model = undefined;
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });

    await handle.injectInitialBootstrap?.({ user: "답변 규칙", assistant: "OK" });

    expect(fakeSession.state.messages).toHaveLength(0);
    expect(fakeSession.appendedMessages).toHaveLength(0);
  });

  it("lists slash commands from extension, prompt template, and skill resources", async () => {
    const fakeSession = new FakeSession();
    fakeSession.extensionCommands = [{ invocationName: "deploy", description: "Deploy an environment" }];
    fakeSession.promptTemplates = [{ name: "fix-tests", description: "Fix failing tests" }];
    fakeSession.skills = [{ name: "context7-cli", description: "Look up library docs" }];
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-commands" });

    expect(handle.listSlashCommands).toBeDefined();
    expect(await handle.listSlashCommands!()).toEqual([
      { name: "new", description: "Start a fresh Pi session in this Picky card", source: "builtin" },
      { name: "name", description: "Set the Pi session display name (usage: /name <session name>)", source: "builtin" },
      { name: "compact", description: "Manually compact the session context (optional: /compact <focus instructions>)", source: "builtin" },
      { name: "reload", description: "Reload Pi skills, extensions, prompts, and context files", source: "builtin" },
      { name: "deploy", description: "Deploy an environment", source: "extension" },
      { name: "fix-tests", description: "Fix failing tests", source: "prompt" },
      { name: "skill:context7-cli", description: "Look up library docs", source: "skill" },
    ]);
  });

  // We intentionally surface every extension command, including overlay-only ones. Pi SDK
  // gives auto-discovered local extensions a shared baseDir (the agent root), which makes any
  // directory-level `ui.custom` scan a false-positive trap that hides clean siblings. Picky's
  // ExtensionUiBridge no-ops the unsupported overlay surface and the crash guard swallows the
  // remaining throws, so we let users see and try the command instead of pre-filtering.
  it("surfaces every extension command, including ones that depend on overlay UI", async () => {
    const fakeSession = new FakeSession();
    fakeSession.extensionCommands = [
      { invocationName: "diff", description: "Diff overlay", sourceInfo: { baseDir: "/tmp/overlay-ext", path: "/tmp/overlay-ext", source: "local", scope: "user", origin: "top-level" } },
      { invocationName: "settings", description: "Toggle setting", sourceInfo: { baseDir: "/tmp/safe-ext", path: "/tmp/safe-ext", source: "local", scope: "user", origin: "top-level" } },
    ];
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-overlay" });

    const commands = await handle.listSlashCommands!();
    const names = commands.map((command) => command.name);
    expect(names).toContain("settings");
    expect(names).toContain("diff");
  });

  it("intercepts /new as a built-in slash command and replaces the underlying Pi session", async () => {
    const fakeSession = new FakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-new" });
    const events: Array<{ type: string; status?: string; noTurnRan?: boolean; preserveSessionState?: boolean; reason?: string; cwd?: string; sessionFilePath?: string; summary?: string; line?: string }> = [];
    handle.subscribe((event) => events.push(event as { type: string; status?: string; noTurnRan?: boolean; preserveSessionState?: boolean; reason?: string; cwd?: string; sessionFilePath?: string; summary?: string; line?: string }));

    await handle.followUp({ text: "/new", imagePaths: [] });

    expect(fakeSession.newSessions).toBe(1);
    expect(fakeSession.prompts).toEqual([]);
    expect(events).toContainEqual({ type: "session_replaced", reason: "new", cwd: "/tmp/project", sessionFilePath: "/tmp/fake-session.jsonl" });
    expect(events).toContainEqual({ type: "status", status: "completed", summary: "New session started", noTurnRan: true, preserveSessionState: true });
    const replacementIndex = events.findIndex((event) => event.type === "session_replaced");
    const diagnosticIndex = events.findIndex((event) => event.type === "log" && event.line === "pi session: /tmp/fake-session.jsonl");
    expect(replacementIndex).toBeGreaterThanOrEqual(0);
    expect(diagnosticIndex).toBeGreaterThan(replacementIndex);
  });

  it("intercepts /name as a built-in slash command and renames the underlying Pi session", async () => {
    const fakeSession = new FakeSession();
    const setSessionNameCalls: string[] = [];
    (fakeSession as unknown as { setSessionName: (name: string) => void }).setSessionName = (name: string) => {
      setSessionNameCalls.push(name);
    };
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-name" });
    const events: Array<{ type: string; status?: string; noTurnRan?: boolean; preserveSessionState?: boolean }> = [];
    handle.subscribe((event) => events.push(event as { type: string; status?: string; noTurnRan?: boolean; preserveSessionState?: boolean }));

    await handle.followUp({ text: "/name 새 이름", imagePaths: [] });

    expect(setSessionNameCalls).toEqual(["새 이름"]);
    expect(fakeSession.prompts).toEqual([]);
    expect(events.some((event) => event.type === "status" && event.status === "completed" && event.noTurnRan === true && event.preserveSessionState === true)).toBe(true);
  });

  it("names a new session before its first prompt so auto-name extensions see an explicit title", async () => {
    const fakeSession = new FakeSession();
    const order: string[] = [];
    (fakeSession as unknown as { setSessionName: (name: string) => void }).setSessionName = (name: string) => { order.push(`name:${name}`); };
    const originalPrompt = fakeSession.prompt.bind(fakeSession);
    fakeSession.prompt = async (text: string, options?: unknown) => { order.push("prompt"); await originalPrompt(text, options); };

    await makeRuntime(fakeSession).create({ text: "hello", imagePaths: [] }, { cwd: "/tmp/project", sessionId: "session-named", sessionName: "  핫픽스 조사  " });
    await vi.waitFor(() => expect(fakeSession.prompts).toEqual(["hello"]));

    expect(order).toEqual(["name:핫픽스 조사", "prompt"]);
  });

  it("intercepts /compact, forwards optional instructions, and resets context usage", async () => {
    const fakeSession = new FakeSession();
    (fakeSession as unknown as { getContextUsage: () => { tokens: number; contextWindow: number; percent: number } }).getContextUsage = () => ({ tokens: 123_456, contextWindow: 200_000, percent: 62 });
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-compact" });
    const events: Array<{ type: string; status?: string; noTurnRan?: boolean; usage?: unknown; compactionStarted?: boolean; compactionCompleted?: boolean }> = [];
    handle.subscribe((event) => events.push(event as { type: string; status?: string; noTurnRan?: boolean; usage?: unknown; compactionStarted?: boolean; compactionCompleted?: boolean }));

    await handle.followUp({ text: "/compact focus on bug area", imagePaths: [] });

    expect(fakeSession.compactCalls).toEqual(["focus on bug area"]);
    expect(fakeSession.setActiveToolsByNameCalls).toEqual([["read", "bash", "edit", "write"]]);
    expect(fakeSession.prompts).toEqual([]);
    const statuses = events.filter((event) => event.type === "status").map((event) => event.status);
    expect(statuses).toContain("running");
    expect(statuses).toContain("completed");
    // The /compact slash handler must rely on Pi's own compaction_start/end events; emitting a
    // second compactionCompleted from the handler would make `runtime-event-handler` record a
    // duplicate "Session compacted" system message whenever an `agent_activity` snapshot lands
    // between Pi's compaction_end and the manual emit (regression: two HUD compaction bubbles).
    const compactionStarted = events.filter((event) => event.type === "status" && event.compactionStarted === true);
    const compactionCompleted = events.filter((event) => event.type === "status" && event.compactionCompleted === true);
    expect(compactionStarted).toHaveLength(1);
    expect(compactionCompleted).toHaveLength(1);
    expect(events).toContainEqual({ type: "context_usage", usage: { tokens: null, contextWindow: 200_000, percent: null } });
  });

  it("aborts the active agent and compacts when /compact is submitted as a steer", async () => {
    const fakeSession = new FakeSession();
    fakeSession.isStreaming = true;
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-compact-running" });
    const events: Array<{ type: string; status?: string; compactionStarted?: boolean; compactionCompleted?: boolean }> = [];
    handle.subscribe((event) => events.push(event as { type: string; status?: string; compactionStarted?: boolean; compactionCompleted?: boolean }));

    const outcome = await handle.steer({ text: "/compact", imagePaths: [] });

    expect(outcome).toEqual({ handledSynchronously: true });
    expect(fakeSession.aborts).toBe(1);
    expect(fakeSession.compactCalls).toEqual([undefined]);
    expect(fakeSession.prompts).toEqual([]);
    expect(fakeSession.steers).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ type: "status", status: "running", compactionStarted: true }));
    expect(events).toContainEqual(expect.objectContaining({ type: "status", status: "completed", compactionCompleted: true }));
  });

  it("intercepts /reload and reloads Pi resources without an agent turn", async () => {
    const fakeSession = new FakeSession();
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-reload" });
    const events: Array<{ type: string; status?: string; summary?: string; noTurnRan?: boolean; preserveSessionState?: boolean; line?: string }> = [];
    handle.subscribe((event) => events.push(event as { type: string; status?: string; summary?: string; noTurnRan?: boolean; preserveSessionState?: boolean; line?: string }));

    await handle.followUp({ text: "/reload", imagePaths: [] });

    expect(fakeSession.reloads).toBe(1);
    expect(fakeSession.prompts).toEqual([]);
    expect(events).toContainEqual({ type: "status", status: "running", summary: "Reloading Pi resources…" });
    expect(events).toContainEqual({ type: "log", line: "pi resources reloaded" });
    expect(events).toContainEqual({ type: "status", status: "completed", summary: "Pi resources reloaded", noTurnRan: true });
  });

  it("rejects /reload while the active agent is running", async () => {
    const fakeSession = new FakeSession();
    fakeSession.isStreaming = true;
    const handle = await makeRuntime(fakeSession).prewarm({ cwd: "/tmp/project", sessionId: "session-reload-running" });
    const events: Array<{ type: string; status?: string; summary?: string; noTurnRan?: boolean; preserveSessionState?: boolean; line?: string }> = [];
    handle.subscribe((event) => events.push(event as { type: string; status?: string; summary?: string; noTurnRan?: boolean; preserveSessionState?: boolean; line?: string }));

    await handle.followUp({ text: "/reload", imagePaths: [] });

    expect(fakeSession.reloads).toBe(0);
    expect(fakeSession.prompts).toEqual([]);
    expect(events).toContainEqual({ type: "log", line: "/reload rejected: wait for the current response to finish" });
    expect(events).toContainEqual({ type: "status", status: "completed", summary: "/reload is unavailable while the agent is running", noTurnRan: true, preserveSessionState: true });
  });

  it("passes Pi's full effective scope for fresh defaults inside or outside that scope", async () => {
    const scopedFirst = { provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet" };
    const scopedSecond = { provider: "openai-codex", id: "gpt-5.5", name: "GPT-5.5" };
    const outsideScope = { provider: "google", id: "gemini-pro", name: "Gemini Pro" };
    const expectedScope = [{ model: scopedFirst }, { model: scopedSecond }];

    for (const defaultModel of [scopedFirst, outsideScope]) {
      const fakeSession = new FakeSession();
      const createSessionFromServices = vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } }));
      const runtime = new PiSdkRuntime({
        getAgentDir: () => "/tmp/.pi/agent",
        modelPattern: `${defaultModel.provider}/${defaultModel.id}`,
        createServices: vi.fn(async () => ({
          diagnostics: [],
          settingsManager: { getEnabledModels: () => ["anthropic/claude-sonnet", "openai-codex/gpt-5.5"] },
          modelRuntime: { getAvailable: async () => [scopedFirst, scopedSecond, outsideScope], hasConfiguredAuth: () => true },
        })) as never,
        createSessionFromServices: createSessionFromServices as never,
        createRuntime: vi.fn(async (factory, options) => {
          const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
          return { session: result.session, services: result.services, diagnostics: result.diagnostics, setRebindSession: vi.fn() };
        }) as never,
      });

      await runtime.prewarm({ cwd: "/tmp/project", sessionId: `fresh-${defaultModel.id}` });

      expect(createSessionFromServices).toHaveBeenCalledWith(expect.objectContaining({
        model: defaultModel,
        scopedModels: expectedScope,
      }));
      expect(fakeSession.scopedModelUpdates).toEqual([expectedScope]);
    }
  });

  it("passes an explicit empty scope when fresh defaults have no Pi model scope", async () => {
    const fakeSession = new FakeSession();
    const codexModel = { provider: "openai-codex", id: "gpt-5.5", name: "GPT-5.5" };
    const createSessionFromServices = vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } }));
    const runtime = new PiSdkRuntime({
      getAgentDir: () => "/tmp/.pi/agent",
      modelPattern: "openai-codex/gpt-5.5",
      createServices: vi.fn(async () => ({
        diagnostics: [],
        settingsManager: { getEnabledModels: () => [] },
        modelRuntime: { getAvailable: async () => [codexModel], hasConfiguredAuth: () => true },
      })) as never,
      createSessionFromServices: createSessionFromServices as never,
      createRuntime: vi.fn(async (factory, options) => {
        const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
        return { session: result.session, services: result.services, diagnostics: result.diagnostics, setRebindSession: vi.fn() };
      }) as never,
    });

    await runtime.prewarm({ cwd: "/tmp/project", sessionId: "fresh-all-models" });

    expect(createSessionFromServices).toHaveBeenCalledWith(expect.objectContaining({
      model: codexModel,
      scopedModels: [],
    }));
    expect(fakeSession.scopedModelUpdates).toEqual([[]]);
  });

  it("persists global exact scope through Pi SettingsManager storage and rejects stale revisions", async () => {
    const agentDir = await mkdtemp(join(tmpdir(), "picky-runtime-settings-"));
    try {
      const runtime = new PiSdkRuntime({ agentDir });
      await runtime.setGlobalModelScope!({
        mode: "exact",
        patterns: [" openai-codex/gpt-5.5 ", "openai-codex/gpt-5.5"],
        expectedRevision: modelScopeRevision(undefined),
      });

      const persisted = JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8")) as { enabledModels?: string[] };
      expect(persisted.enabledModels).toEqual(["openai-codex/gpt-5.5"]);
      try {
        await runtime.setGlobalModelScope!({
          mode: "all",
          expectedRevision: modelScopeRevision(undefined),
        });
        expect.unreachable("Expected stale global scope revision to conflict");
      } catch (error) {
        expect(error).toBeInstanceOf(PiModelScopeConflictError);
        expect((error as PiModelScopeConflictError).code).toBe(PI_MODEL_SCOPE_CONFLICT_CODE);
        expect((error as Error).message).toContain(PI_MODEL_SCOPE_CONFLICT_PREFIX);
      }
    } finally {
      await rm(agentDir, { recursive: true, force: true });
    }
  });

  it("serializes concurrent global scope writes sharing one revision", async () => {
    const agentDir = await mkdtemp(join(tmpdir(), "picky-runtime-settings-"));
    try {
      const runtime = new PiSdkRuntime({ agentDir });
      const change = {
        mode: "exact" as const,
        patterns: ["openai-codex/gpt-5.5"],
        expectedRevision: modelScopeRevision(undefined),
      };

      const results = await Promise.allSettled([
        runtime.setGlobalModelScope!(change),
        runtime.setGlobalModelScope!(change),
      ]);

      expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
      const persisted = JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8")) as { enabledModels?: string[] };
      expect(persisted.enabledModels).toEqual(["openai-codex/gpt-5.5"]);
    } finally {
      await rm(agentDir, { recursive: true, force: true });
    }
  });

  it("applies Picky defaults to fresh sessions but not resumed transcripts", async () => {
    const fakeSession = new FakeSession();
    const codexModel = { provider: "openai-codex", id: "gpt-5.5", name: "GPT-5.5" };
    const updatedModel = { provider: "openai-codex", id: "gpt-6-astra", name: "GPT-6" };
    const createSessionFromServices = vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } }));
    const runtime = new PiSdkRuntime({
      getAgentDir: () => "/tmp/.pi/agent",
      modelPattern: "openai-codex/gpt-5.5",
      thinkingLevel: "high",
      createServices: vi.fn(async () => ({
        diagnostics: [],
        settingsManager: { getEnabledModels: () => [] },
        modelRuntime: { getAvailable: async () => [codexModel, updatedModel], hasConfiguredAuth: () => true },
      })) as never,
      createSessionFromServices: createSessionFromServices as never,
      createRuntime: vi.fn(async (factory, options) => {
        const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
        return { session: result.session, services: result.services, diagnostics: result.diagnostics, setRebindSession: vi.fn() };
      }) as never,
    });

    await runtime.create({ text: "fresh", imagePaths: [] }, { cwd: "/tmp/project", sessionId: "override", modelPattern: "openai-codex/gpt-6-astra", thinkingLevel: "low" });
    await runtime.create({ text: "automatic", imagePaths: [] }, { cwd: "/tmp/project", sessionId: "automatic", modelPattern: null, thinkingLevel: null });
    await runtime.prewarm({ cwd: "/tmp/project", sessionId: "fresh" });
    await runtime.resume!("/tmp/resumed.jsonl", { cwd: "/tmp/project", sessionId: "resumed" });

    const sessionCreationOptions = createSessionFromServices.mock.calls as unknown as Array<[Record<string, unknown>]>;
    expect(sessionCreationOptions[0]![0]).toMatchObject({ model: updatedModel, thinkingLevel: "low" });
    expect(sessionCreationOptions[1]![0]).not.toHaveProperty("model");
    expect(sessionCreationOptions[1]![0]).not.toHaveProperty("thinkingLevel");
    expect(sessionCreationOptions[2]![0]).toMatchObject({ model: codexModel, scopedModels: [], thinkingLevel: "high" });
    expect(sessionCreationOptions[3]![0]).not.toHaveProperty("model");
    expect(sessionCreationOptions[3]![0]).not.toHaveProperty("scopedModels");
    expect(sessionCreationOptions[3]![0]).not.toHaveProperty("thinkingLevel");
  });

  it("lists scoped models in order and supported thinking levels", async () => {
    const fakeSession = new FakeSession();
    const first = { provider: "anthropic", id: "claude-haiku", name: "Claude Haiku" };
    const second = { provider: "openai-codex", id: "gpt-5.5", name: "GPT-5.5" };
    fakeSession.scopedModels = [{ model: first }, { model: second }];
    fakeSession.state.model = { api: "openai-responses", provider: "openai-codex", id: "gpt-5.5" };
    fakeSession.availableThinkingLevels = ["low", "high"];
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });
    fakeSession.scopedModels = [{ model: first }, { model: second }];

    await expect(handle.listRuntimeOptions?.()).resolves.toEqual({
      models: [
        { provider: "anthropic", modelId: "claude-haiku", displayName: "anthropic/claude-haiku", pattern: "anthropic/claude-haiku", fastModeSupported: false },
        { provider: "openai-codex", modelId: "gpt-5.5", displayName: "openai-codex/gpt-5.5", pattern: "openai-codex/gpt-5.5", fastModeSupported: true },
      ],
      thinkingLevels: ["low", "high"],
      currentModel: { provider: "openai-codex", modelId: "gpt-5.5" },
    });
  });

  it("directly selects an exact scoped model without changing cycle scope", async () => {
    const fakeSession = new FakeSession();
    const codex = { provider: "openai-codex", id: "gpt-5.5", name: "GPT-5.5" };
    const opus = { provider: "anthropic", id: "claude-opus", name: "Claude Opus" };
    fakeSession.scopedModels = [{ model: codex }, { model: opus }];
    const runtime = new PiSdkRuntime({
      getAgentDir: () => "/tmp/.pi/agent",
      createServices: vi.fn(async () => ({ diagnostics: [], settingsManager: { getEnabledModels: () => [] }, modelRuntime: { getAvailable: async () => [codex, opus], hasConfiguredAuth: () => true } })) as never,
      createSessionFromServices: vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } })) as never,
      createRuntime: vi.fn(async (factory, options) => {
        const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
        return { session: result.session, services: result.services, diagnostics: result.diagnostics, setRebindSession: vi.fn() };
      }) as never,
    });
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });
    fakeSession.scopedModels = [{ model: codex }, { model: opus }];

    await handle.setExactModel?.("anthropic", "claude-opus");
    expect(fakeSession.modelUpdates).toEqual([opus]);
    expect(fakeSession.scopedModelUpdates).toEqual([[]]);
    await expect(handle.setExactModel?.("anthropic", "not-in-scope")).rejects.toThrow("not available in this session");
  });

  it("sets an explicit model on the active Pi session without recreating it", async () => {
    const fakeSession = new FakeSession();
    const codexModel = { provider: "openai-codex", id: "gpt-5.5", name: "GPT-5.5" };
    const runtime = new PiSdkRuntime({
      getAgentDir: () => "/tmp/.pi/agent",
      createServices: vi.fn(async () => ({
        diagnostics: [],
        settingsManager: { getEnabledModels: () => [] },
        modelRuntime: { getAvailable: async () => [codexModel], hasConfiguredAuth: () => true },
      })) as never,
      createSessionFromServices: vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } })) as never,
      createRuntime: vi.fn(async (factory, options) => {
        const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
        return {
          session: result.session,
          services: result.services,
          diagnostics: result.diagnostics,
          setRebindSession: vi.fn(),
        };
      }) as never,
    });
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });

    const metadata = await handle.setModel?.("openai-codex/gpt-5.5");

    expect(fakeSession.scopedModelUpdates).toEqual([[], [{ model: codexModel }]]);
    expect(fakeSession.modelUpdates).toEqual([codexModel]);
    expect(metadata).toEqual({ model: "gpt-5.5" });
  });

  it("restores automatic model scope and default model on the active Pi session", async () => {
    const fakeSession = new FakeSession();
    const codexModel = { provider: "openai-codex", id: "gpt-5.5", name: "GPT-5.5" };
    const defaultModel = { provider: "anthropic", id: "claude-opus-4-7", name: "Claude Opus 4.7" };
    const runtime = new PiSdkRuntime({
      getAgentDir: () => "/tmp/.pi/agent",
      createServices: vi.fn(async () => ({
        diagnostics: [],
        settingsManager: {
          getDefaultModel: () => "anthropic/claude-opus-4-7",
          getEnabledModels: () => ["openai-codex/gpt-5.5"],
        },
        modelRuntime: { getAvailable: async () => [codexModel, defaultModel], hasConfiguredAuth: () => true },
      })) as never,
      createSessionFromServices: vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } })) as never,
      createRuntime: vi.fn(async (factory, options) => {
        const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
        return {
          session: result.session,
          services: result.services,
          diagnostics: result.diagnostics,
          setRebindSession: vi.fn(),
        };
      }) as never,
    });
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });

    const metadata = await handle.setModel?.("");

    expect(fakeSession.scopedModelUpdates).toEqual([
      [{ model: codexModel }],
      [{ model: codexModel }],
    ]);
    expect(fakeSession.modelUpdates).toEqual([defaultModel]);
    expect(metadata).toEqual({ model: "claude-opus-4-7" });
  });

  it("updates the active Pi session thinking level", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });

    handle.setThinkingLevel?.("high");

    expect(fakeSession.thinkingLevels).toEqual(["high"]);
  });

  it("uses updated thinking level for future Pi session creation", async () => {
    const fakeSession = new FakeSession();
    const createSessionFromServices = vi.fn(async () => ({ session: fakeSession, extensionsResult: { extensions: [], errors: [], runtime: {} } }));
    const runtime = new PiSdkRuntime({
      getAgentDir: () => "/tmp/.pi/agent",
      thinkingLevel: "medium",
      createServices: vi.fn(async () => ({ diagnostics: [] })) as never,
      createSessionFromServices: createSessionFromServices as never,
      createRuntime: vi.fn(async (factory, options) => {
        const result = await factory({ cwd: options.cwd, agentDir: options.agentDir, sessionManager: options.sessionManager });
        return {
          session: result.session,
          diagnostics: result.diagnostics,
          setRebindSession: vi.fn(),
        };
      }) as never,
    });

    runtime.setThinkingLevel("max");
    await runtime.prewarm({ cwd: "/tmp/project", sessionId: "picky" });

    expect(createSessionFromServices).toHaveBeenCalledWith(expect.objectContaining({ thinkingLevel: "max" }));
  });

  it("records scalar prompt and Pi lifecycle evidence without prompt content", async () => {
    const fakeSession = new FakeSession();
    const runtime = makeRuntime(fakeSession);
    const events: Array<{ event: string; fields: Record<string, unknown> }> = [];
    const lifecycleSpy = vi.spyOn(localLog, "logLifecycleEvent").mockImplementation((event, fields) => {
      events.push({ event, fields: fields ?? {} });
    });
    try {
      const handle = await runtime.prewarm({ cwd: "/tmp/project", sessionId: "lifecycle" });
      fakeSession.isStreaming = true;
      await handle.followUp({ text: "do not expose this private request", imagePaths: [] });
      fakeSession.emit("event", { type: "queue_update", steering: [], followUp: ["queued"] });
      fakeSession.emit("event", { type: "agent_settled" });

      expect(events.map(({ event }) => event)).toContain("piPromptPreflight");
      expect(events.map(({ event }) => event)).toContain("piPromptPreflightAccepted");
      expect(events.map(({ event }) => event)).toContain("piPromptResolved");
      expect(events).toContainEqual(expect.objectContaining({ event: "piRuntimeEvent", fields: expect.objectContaining({ piEvent: "queue_update", queuedFollowUpCount: 1 }) }));
      expect(events).toContainEqual(expect.objectContaining({ event: "piRuntimeEvent", fields: expect.objectContaining({ piEvent: "agent_settled" }) }));
      expect(JSON.stringify(events)).not.toContain("do not expose this private request");
    } finally {
      lifecycleSpy.mockRestore();
    }
  });

  it.skipIf(process.env.PICKY_RUN_PI_INTEGRATION !== "1")("runs real Pi integration when PICKY_RUN_PI_INTEGRATION=1", async () => {
    const runtime = new PiSdkRuntime();
    const handle = await runtime.create({ text: "Say hello and stop.", imagePaths: [] }, { cwd: process.cwd(), sessionId: "integration" });
    expect(handle.id).toBe("integration");
    await handle.abort();
  });
});

function statusEvents(events: unknown[]): Array<{ type: "status"; status: string; summary?: string }> {
  return events.filter((event): event is { type: "status"; status: string; summary?: string } => (
    typeof event === "object" && event !== null && (event as { type?: string }).type === "status"
  ));
}

async function delay(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}
