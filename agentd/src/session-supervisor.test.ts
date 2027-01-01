import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, readdir, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import type { ModelCycleDirection, PickyAgentSession, PickyContextPacket, PickyMainAgentMessage, PickyMainAgentState, PickyPreparedVisualNarrationVisual, PickyQueueItem, PickySessionMessage, PickySessionProjectionMutation, PickyVisualNarrationSegmentIdentity } from "./protocol.js";
import { MockRuntime } from "./runtime/mock-runtime.js";
import type { BuiltPrompt } from "./prompt-builder.js";
import { buildPickyRuntimeContract } from "./domain/picky-runtime-contract.js";
import type { AgentRuntime, AnswerExtensionUiOptions, RuntimeAssistantRunMetadata, RuntimeEvent, RuntimeResourceReloadOutcome, RuntimeSessionHandle, RuntimeSlashCommand, RuntimeSteerResult, RuntimeTodoStateResolution, ThinkingLevel } from "./runtime/types.js";
import type { TaskRouteDecision, TaskRouter } from "./task-router.js";
import { ORPHANED_CHILD_SESSION_RECOVERY_LOG, ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY, SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";
import { TOOL_PROGRESS_INTERVAL_MS } from "./application/tool-progress-coalescer.js";
import { MainAgentCoordinator } from "./application/main-agent-coordinator.js";

const context = (text: string): PickyContextPacket => ({
  id: `context-${text}`,
  source: "text",
  capturedAt: "2026-05-01T00:00:00.000Z",
  transcript: text,
  cwd: "/tmp/project",
  screenshots: [],
  inkMarks: [],
  warnings: [],
});

const contextWithPiSessionFile = (text: string, sessionFilePath: string): PickyContextPacket => ({
  ...context(text),
  transcript: `${text}\n\n## Source Pi session\n- CWD: /tmp/project\n- Session file: ${sessionFilePath}\n`,
});

type PreparedVisualNarrationTestEvent = {
  identity: PickyVisualNarrationSegmentIdentity;
  visual: PickyPreparedVisualNarrationVisual;
};

type VisualNarrationSentenceTestEvent = {
  identity: PickyVisualNarrationSegmentIdentity;
  index: number;
  text: string;
  originSource?: string;
  replyKind?: string;
};

type CommittedVisualNarrationTestEvent = {
  identity: PickyVisualNarrationSegmentIdentity;
  text?: string;
  sentenceCount: number;
};

// Runtime subscriptions are intentionally fire-and-forget in production. Track
// their promises in this test module so settle() can drain the real async work
// instead of guessing how long filesystem-backed event handling will take.
const pendingSupervisorOperations = new Set<Promise<unknown>>();
type AsyncTrackedMethod = (this: unknown, ...args: unknown[]) => Promise<unknown>;
function trackPendingOperations(prototype: object, methodNames: readonly string[]): void {
  const methods = prototype as unknown as Record<string, AsyncTrackedMethod>;
  for (const methodName of methodNames) {
    const original = methods[methodName]!;
    methods[methodName] = function (...args: unknown[]): Promise<unknown> {
      const operation = original.apply(this, args);
      pendingSupervisorOperations.add(operation);
      void operation.then(
        () => pendingSupervisorOperations.delete(operation),
        () => pendingSupervisorOperations.delete(operation),
      );
      return operation;
    };
  }
}
trackPendingOperations(SessionSupervisor.prototype, ["applyRuntimeEvent"]);
trackPendingOperations(MainAgentCoordinator.prototype, ["applyMainRuntimeEvent"]);

describe("SessionSupervisor", () => {
  it("keeps the live session unchanged when a patch save fails and allows a retry", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-save-failure-"));
    const store = new SessionStore(dir);
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();
    const session = await supervisor.create(context("save failure"));
    const internals = supervisor as unknown as {
      patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
    };
    const sessionMetaEvents: PickyAgentSession[] = [];
    supervisor.on("sessionMeta", (emitted: PickyAgentSession) => sessionMetaEvents.push(emitted));
    vi.spyOn(store, "save").mockRejectedValueOnce(new Error("disk full"));

    await expect(internals.patch(session.id, { title: "Persisted title" })).rejects.toThrow("disk full");

    expect(supervisor.get(session.id)?.title).toBe(session.title);
    expect(supervisor.get(session.id)?.revision).toBe(session.revision);
    expect(sessionMetaEvents).toEqual([]);

    await internals.patch(session.id, { title: "Persisted title" });

    expect(supervisor.get(session.id)?.title).toBe("Persisted title");
    expect(supervisor.get(session.id)?.revision).toBe((session.revision ?? 0) + 1);
    expect(sessionMetaEvents).toHaveLength(1);
  });

  it("serializes a projection recovery publication before a later session revision", async () => {
    const supervisor = await makeSupervisor();
    const session = await supervisor.create(context("projection barrier"));
    const initialRevision = supervisor.get(session.id)?.revision ?? 0;
    const internals = supervisor as unknown as {
      patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
    };
    const publicationOrder: string[] = [];
    supervisor.on("sessionMeta", () => publicationOrder.push("revision"));
    let release!: () => void;
    const holdPublication = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const enteredBarrier = new Promise<void>((resolve) => { entered = resolve; });

    const recovery = supervisor.withSessionProjectionBarrier(session.id, async ({ session: snapshot }) => {
      publicationOrder.push(`snapshot:${snapshot.revision}`);
      entered();
      await holdPublication;
    });
    await enteredBarrier;

    let patchSettled = false;
    const laterRevision = internals.patch(session.id, { title: "Updated after recovery snapshot" }).then(() => { patchSettled = true; });
    await Promise.resolve();
    expect(patchSettled).toBe(false);

    release();
    await Promise.all([recovery, laterRevision]);

    expect(publicationOrder).toEqual([`snapshot:${initialRevision}`, "revision"]);
    expect(supervisor.get(session.id)?.revision).toBe(initialRevision + 1);
  });

  it("semantic no-op patch preserves the timestamp without saving or emitting a session update", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-semantic-no-op-"));
    const store = new SessionStore(dir);
    const save = vi.spyOn(store, "save");
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();
    const session = await supervisor.create(context("semantic no-op"));
    const internals = supervisor as unknown as {
      patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
    };

    await internals.patch(session.id, { title: "Updated title" });
    const updatedAt = supervisor.get(session.id)?.updatedAt;
    const revision = supervisor.get(session.id)?.revision;
    save.mockClear();
    const sessionEvents: PickyAgentSession[] = [];
    const sessionMetaEvents: PickyAgentSession[] = [];
    supervisor.on("session", (emitted: PickyAgentSession) => sessionEvents.push(emitted));
    supervisor.on("sessionMeta", (emitted: PickyAgentSession) => sessionMetaEvents.push(emitted));

    await internals.patch(session.id, { title: "Updated title" });

    expect(supervisor.get(session.id)?.updatedAt).toBe(updatedAt);
    expect(supervisor.get(session.id)?.revision).toBe(revision);
    expect(save).not.toHaveBeenCalled();
    expect(sessionEvents).toEqual([]);
    expect(sessionMetaEvents).toEqual([]);
  });

  it("persists newly constructed sessions at zero and increments each commit family once", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-revision-commit-"));
    const store = new SessionStore(dir);
    const save = vi.spyOn(store, "save");
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();
    const session = await supervisor.create(context("revision commit families"));
    expect(save.mock.calls[0]?.[0].revision).toBe(0);
    const internals = supervisor as unknown as {
      syncSessionMessages(sessionId: string, messages: readonly PickySessionMessage[]): Promise<void>;
      updateTodoState(sessionId: string, todoState: PickyAgentSession["todoState"]): Promise<void>;
    };

    // Each family commits an observable change, so each advances the client's
    // projection chain exactly once. Commits with no observable change hold the
    // revision instead; that rule is covered by `projectionCommitRevision`.
    const startingRevision = session.revision ?? 0;
    await internals.syncSessionMessages(session.id, [
      { id: "m1", kind: "user_text", text: "first prompt", createdAt: "2026-08-24T00:00:00.000Z" },
    ]);
    expect(supervisor.get(session.id)?.revision).toBe(startingRevision + 1);

    await internals.updateTodoState(session.id, { tasks: [], updatedAt: "2026-08-24T00:00:00.000Z" });
    expect(supervisor.get(session.id)?.revision).toBe(startingRevision + 2);

    await supervisor.applyQueueUpdate(session.id, ["steer"], []);
    expect(supervisor.get(session.id)?.revision).toBe(startingRevision + 3);
  });

  it("reloads credentials on every attached Pickle and main runtime handle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-auth-reload-"));
    const pickleRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(pickleRuntime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    await supervisor.create(context("auth reload"));
    await supervisor.prewarmMainAgent("/tmp/project");

    const reloadedHandleCount = await supervisor.reloadPiAuthentication();

    expect(reloadedHandleCount).toBe(2);
    expect(pickleRuntime.handle?.reloadAuthenticationCalls).toBe(1);
    expect(mainRuntime.handle?.reloadAuthenticationCalls).toBe(1);
  });

  it("waits for a pending Pickle handle before acknowledging authentication reload", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pending-auth-reload-"));
    const runtime = new DeferredCreateRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const creating = supervisor.create(context("pending auth reload"));
    await waitUntil(() => runtime.createCalls === 1);

    const reloading = supervisor.reloadPiAuthentication();
    runtime.resolveAll();
    await creating;

    await expect(reloading).resolves.toBe(1);
    expect(runtime.handles[0]?.reloadAuthenticationCalls).toBe(1);
  });

  it("attempts every runtime authentication reload before reporting failures", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-failed-auth-reload-"));
    const runtime = new DeferredCreateRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const creating = [
      supervisor.create(context("failed auth reload one")),
      supervisor.create(context("failed auth reload two")),
    ];
    await waitUntil(() => runtime.createCalls === 2);
    runtime.resolveAll();
    await Promise.all(creating);
    runtime.handles[0]!.reloadAuthenticationError = new Error("first reload failed");

    await expect(supervisor.reloadPiAuthentication()).rejects.toThrow("first reload failed");
    expect(runtime.handles.map((handle) => handle.reloadAuthenticationCalls)).toEqual([1, 1]);
  });

  it("creates multiple mock sessions concurrently", async () => {
    const supervisor = await makeSupervisor();
    const [first, second] = await Promise.all([supervisor.create(context("first")), supervisor.create(context("second"))]);
    expect(first.id).not.toBe(second.id);
    expect(supervisor.list()).toHaveLength(2);
  });

  it("records archivedAt timestamp when a session is archived", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    const session = await supervisor.create(context("test archivedAt"));

    const before = Date.now();
    const archived = await supervisor.setSessionArchived(session.id, true);
    const after = Date.now();

    expect(archived.archived).toBe(true);
    expect(archived.archivedAt).toBeDefined();
    const ts = new Date(archived.archivedAt!).getTime();
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
  });

  it("rejects followUp/steer/abort on an archived session so external callers (e.g. picky CLI) cannot steer hidden Pickles", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-archived-guard-"));
    const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("archived guard"));
    await supervisor.setSessionArchived(session.id, true);

    await expect(supervisor.followUp(session.id, "more please")).rejects.toThrow(/Cannot follow up an archived session/);
    await expect(supervisor.steer(session.id, "please change direction")).rejects.toThrow(/Cannot steer an archived session/);
    await expect(supervisor.abort(session.id)).rejects.toThrow(/Cannot abort an archived session/);
  });

  it("rejects user bash steer input on an archived session before dispatching it", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-archived-bash-steer-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("archived bash steer"));
    await supervisor.setSessionArchived(session.id, true);

    await expect(supervisor.steer(session.id, "!echo x")).rejects.toThrow(/Cannot steer an archived session/);
    await expect(supervisor.steer(session.id, "!!echo x")).rejects.toThrow(/Cannot steer an archived session/);

    expect(runtime.handle!.userBashExecutions).toEqual([]);
    expect((supervisor.get(session.id)?.messages ?? []).some((message) => message.kind === "system" && message.text?.includes("### 🖥️ echo x"))).toBe(false);
  });

  it("keeps a session cancelled when abort happens while runtime create is pending", async () => {
    const runtime = new DeferredCreateRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pending-create-abort-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { sessionIdFactory: () => "pending-create" });
    await supervisor.load();

    const creating = supervisor.create(context("slow create"));
    await waitUntil(() => supervisor.get("pending-create")?.status === "queued");
    await supervisor.abort("pending-create");
    expect(supervisor.get("pending-create")?.status).toBe("cancelled");

    runtime.resolveAll();
    const created = await creating;
    await settle();

    expect(created.status).toBe("cancelled");
    expect(supervisor.get("pending-create")?.status).toBe("cancelled");
    expect(runtime.handles[0]?.aborts).toBe(1);
  });

  it("keeps a session cancelled when pending runtime create rejects after abort", async () => {
    const runtime = new DeferredCreateRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pending-create-reject-after-abort-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { sessionIdFactory: () => "pending-create-reject" });
    await supervisor.load();

    const creating = supervisor.create(context("slow create rejects"));
    await waitUntil(() => supervisor.get("pending-create-reject")?.status === "queued");
    await supervisor.abort("pending-create-reject");
    expect(supervisor.get("pending-create-reject")?.status).toBe("cancelled");

    runtime.rejectAll(new Error("runtime boot failed"));
    const created = await creating;
    await settle();

    expect(created.status).toBe("cancelled");
    expect(supervisor.get("pending-create-reject")?.status).toBe("cancelled");
    expect(supervisor.get("pending-create-reject")?.lastSummary).toBe("Cancelled");
  });

  it("queues follow-up for a selected session", async () => {
    const supervisor = await makeSupervisor();
    const session = await supervisor.create(context("initial"));
    const updated = await supervisor.followUp(session.id, "next step");
    expect(updated.status).toBe("running");
    expect(updated.logs.some((line) => line.includes("next step"))).toBe(true);
  });

  it("executes ! follow-up input as Pi user bash without starting an agent turn", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-user-bash-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Initial done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");

    const updated = await supervisor.followUp(session.id, "!pwd");
    await waitUntil(() => supervisor.get(session.id)?.activitySummary?.bash === 1);

    expect(runtime.handle!.followUps).toEqual([]);
    expect(runtime.handle!.userBashExecutions).toEqual([{ command: "pwd", excludeFromContext: false }]);
    expect(updated.status).toBe("completed");
    expect(supervisor.get(session.id)?.messages?.some((message) => message.kind === "system" && message.text?.includes("### 🖥️ pwd") && message.text.includes("✅ Completed · exit 0 · added to Pi context"))).toBe(true);
  });

  it("tells the server a Pickle's turn ended early when it is aborted, so a device run it started stops", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pickle-interrupted-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    const interrupted: string[] = [];
    supervisor.on("sessionTurnInterrupted", (sessionId) => interrupted.push(sessionId));

    await supervisor.abort(session.id);

    expect(interrupted).toEqual([session.id]);
  });

  it("tells the server a Pickle's turn ended when it completes or stops to ask the user", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pickle-turn-ended-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    const ended: string[] = [];
    supervisor.on("sessionTurnEnded", (sessionId) => ended.push(sessionId));

    runtime.handle!.emit({ type: "status", status: "running", summary: "Agent started" });
    runtime.handle!.emit({ type: "status", status: "waiting_for_input", summary: "Question" });
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");

    expect(ended).toEqual([session.id, session.id]);
  });

  it("keeps a session cancelled when in-flight direct bash finishes after abort", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-user-bash-abort-race-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Initial done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");

    let finishBash!: () => void;
    runtime.handle!.onUserBash = async () => {
      await new Promise<void>((resolve) => { finishBash = resolve; });
    };
    const running = supervisor.followUp(session.id, "!sleep 1");
    await waitUntil(() => supervisor.get(session.id)?.status === "running" && runtime.handle!.userBashExecutions.length === 1);

    await supervisor.abort(session.id);
    expect(supervisor.get(session.id)?.status).toBe("cancelled");
    finishBash();
    await running;
    await settle();

    expect(supervisor.get(session.id)?.status).toBe("cancelled");
    expect(supervisor.get(session.id)?.lastSummary).toBe("Cancelled");
  });

  it("journals a sign-in failure with Pi's text and a code the app can act on", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-auth-failure-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("needs an account"));
    const summary = "No API key found for anthropic.\n\nUse /login to sign in with a subscription, or set an API key.";

    runtime.handle!.emit({ type: "status", status: "failed", summary });
    await waitUntil(() => supervisor.get(session.id)?.messages?.some((message) => message.kind === "agent_error") === true);

    const error = supervisor.get(session.id)?.messages?.find((message) => message.kind === "agent_error");
    expect(error?.errorMessage).toBe(summary);
    expect(error?.presentation).toEqual({ code: "providerAuthRequired" });
    const persisted = (await new SessionStore(dir).loadAll()).find((saved) => saved.id === session.id);
    expect(persisted?.messages?.find((message) => message.kind === "agent_error")?.presentation).toEqual({ code: "providerAuthRequired" });
  });

  it("journals a failed direct bash with the shell detail Picky can localize around", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-user-bash-failure-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Initial done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");
    runtime.handle!.onUserBash = async () => { throw new Error("command not found: nope"); };

    await expect(supervisor.followUp(session.id, "!nope")).rejects.toThrow(/command not found: nope/);
    await waitUntil(() => supervisor.get(session.id)?.messages?.some((message) => message.kind === "agent_error") === true);

    const error = supervisor.get(session.id)?.messages?.find((message) => message.kind === "agent_error");
    expect(error?.errorMessage).toBe("Bash failed: command not found: nope");
    // The shell's own words travel verbatim as a parameter; Picky owns only the sentence around them.
    expect(error?.presentation).toEqual({ code: "userBashFailed", params: { detail: "command not found: nope" } });
  });

  it("rejects ! follow-up input for cancelled and failed sessions", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-user-bash-terminal-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const cancelled = await supervisor.create(context("cancelled bash"));
    await supervisor.abort(cancelled.id);

    await expect(supervisor.followUp(cancelled.id, "!pwd")).rejects.toThrow(/Cannot follow up cancelled session/);
    expect(runtime.handle!.userBashExecutions).toEqual([]);

    const failed = await supervisor.create(context("failed bash"));
    runtime.handle!.emit({ type: "status", status: "failed", summary: "failed turn" });
    await waitUntil(() => supervisor.get(failed.id)?.status === "failed");

    await expect(supervisor.followUp(failed.id, "!pwd")).rejects.toThrow(/Cannot follow up failed session/);
    expect(runtime.handle!.userBashExecutions).toEqual([]);
  });

  it("updates the user bash HUD message while the command is still running", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-user-bash-live-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { userBashLiveUpdateIntervalMs: 10 });
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Initial done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
    runtime.handle!.onUserBash = async (_handle, _command, options) => {
      options?.onOutputChunk?.("first line\n");
      await firstGate;
      options?.onOutputChunk?.("second line\n");
      await secondGate;
    };

    const running = supervisor.followUp(session.id, "!printf live");

    await waitUntil(() => supervisor.get(session.id)?.messages?.some((message) => message.kind === "system" && message.text?.includes("⏳ Running") && message.text.includes("first line")) === true);
    releaseFirst();
    await waitUntil(() => supervisor.get(session.id)?.messages?.some((message) => message.kind === "system" && message.text?.includes("⏳ Running") && message.text.includes("second line")) === true);
    releaseSecond();
    await running;
    const bashMessages = supervisor.get(session.id)?.messages?.filter((message) => message.kind === "system" && message.text?.includes("### 🖥️ printf live")) ?? [];
    expect(bashMessages).toHaveLength(1);
    expect(bashMessages[0]?.text).toContain("✅ Completed · exit 0 · added to Pi context");
  });

  it("executes !! steer input as hidden Pi user bash", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-hidden-user-bash-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Initial done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");

    await supervisor.steer(session.id, "!!printenv SECRET");

    expect(runtime.handle!.steerPrompts).toEqual([]);
    expect(runtime.handle!.userBashExecutions).toEqual([{ command: "printenv SECRET", excludeFromContext: true }]);
    expect(supervisor.get(session.id)?.messages?.some((message) => message.kind === "system" && message.text?.includes("### 🖥️ printenv SECRET") && message.text.includes("✅ Completed · exit 0 · hidden from Pi context"))).toBe(true);
  });

  it("projects queue updates with monotonic sequence numbers", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-queue-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    const events: Array<{ sessionId: string; steering: unknown[]; followUp: unknown[]; seq: number }> = [];
    supervisor.on("queueUpdated", (sessionId, steering, followUp, _steeringMode, _followUpMode, seq) => events.push({ sessionId, steering, followUp, seq }));

    runtime.handle!.emit({ type: "queue_update", steering: ["first"], followUp: [] });
    runtime.handle!.emit({ type: "queue_update", steering: ["first"], followUp: ["second"] });
    runtime.handle!.emit({ type: "queue_update", steering: [], followUp: ["second"] });
    await waitUntil(() => events.length === 3);

    expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(events.at(0)).toMatchObject({ sessionId: session.id, steering: [{ text: "first" }], followUp: [] });
    expect(supervisor.get(session.id)?.queuedSteers ?? []).toEqual([]);
    expect((supervisor.get(session.id)?.queuedFollowUps ?? []).map((item) => item.text)).toEqual(["second"]);
  });

  it("projects queued steer and follow-up screenshot counts through snapshots, events, and persistence", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-queued-attachment-evidence-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    const emitted: Array<{ steering: PickyQueueItem[]; followUp: PickyQueueItem[] }> = [];
    supervisor.on("queueUpdated", (_sessionId, steering, followUp) => emitted.push({ steering, followUp }));
    runtime.handle!.isStreaming = true;

    await supervisor.steer(session.id, "inspect this", {
      ...context("steer with screens"),
      screenshots: [
        { id: "s1", label: "Main", path: "/tmp/main.png" },
        { id: "s2", label: "Secondary", path: "/tmp/secondary.png" },
      ],
    });
    await waitUntil(() => (supervisor.get(session.id)?.queuedSteers?.length ?? 0) === 1);
    await supervisor.followUp(session.id, "compare these", {
      ...context("follow-up with screen"),
      screenshots: [{ id: "s3", label: "Main", path: "/tmp/follow-up.png" }],
    });
    await waitUntil(() => (supervisor.get(session.id)?.queuedFollowUps?.length ?? 0) === 1);

    expect(supervisor.get(session.id)?.queuedSteers?.map((item) => item.attachedImagesCount)).toEqual([2]);
    expect(supervisor.get(session.id)?.queuedFollowUps?.map((item) => item.attachedImagesCount)).toEqual([1]);
    expect(emitted.at(-1)?.steering.map((item) => item.attachedImagesCount)).toEqual([2]);
    expect(emitted.at(-1)?.followUp.map((item) => item.attachedImagesCount)).toEqual([1]);
    const persisted = (await new SessionStore(dir).loadAll()).find((entry) => entry.id === session.id);
    expect(persisted?.queuedSteers?.map((item) => item.attachedImagesCount)).toEqual([2]);
    expect(persisted?.queuedFollowUps?.map((item) => item.attachedImagesCount)).toEqual([1]);
  });

  it("records the inbox item on a Pickle follow-up only once the queued message is delivered", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-queued-inbox-item-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    runtime.handle!.isStreaming = true;
    const inboxItem = { id: "inbox-item-001", title: "Weekly release: follow up" };

    await supervisor.followUp(session.id, "이거 보여?", { ...context("continue from inbox"), inboxItem });
    await waitUntil(() => (supervisor.get(session.id)?.queuedFollowUps?.length ?? 0) === 1);
    expect(userTexts(supervisor.get(session.id))).toEqual([]);

    runtime.handle!.emit({ type: "queue_update", steering: [], followUp: [] });
    await waitUntil(() => userTexts(supervisor.get(session.id)).length === 1);

    const delivered = (supervisor.get(session.id)?.messages ?? []).filter((message) => message.kind === "user_text");
    expect(delivered.map((message) => ({ text: message.text, inboxItem: message.inboxItem }))).toEqual([{ text: "이거 보여?", inboxItem }]);
    const persisted = (await new SessionStore(dir).loadAll()).find((entry) => entry.id === session.id);
    expect(persisted?.messages?.find((message) => message.kind === "user_text")?.inboxItem).toEqual(inboxItem);
  });

  it("hands a Pickle the excerpt a follow-up replies to and records it on the user message once delivered", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-queued-reply-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    runtime.handle!.isStreaming = true;
    const replyTo = { role: "assistant" as const, excerpt: "배포는 금요일에 해요.", partial: true };

    // A reply alone is enough to wrap the follow-up: without it the model would get the bare words and no excerpt.
    await supervisor.followUp(session.id, "왜 금요일이야?", { ...context("reply"), replyTo });
    await waitUntil(() => (supervisor.get(session.id)?.queuedFollowUps?.length ?? 0) === 1);
    expect(runtime.handle!.followUps.at(-1)?.text).toContain("## Replying to\nThe user is replying to one of your earlier messages. Excerpt (the part they selected):\n> 배포는 금요일에 해요.");
    expect(supervisor.get(session.id)?.queuedFollowUps?.[0]?.displayText).toBe("왜 금요일이야?");

    runtime.handle!.emit({ type: "queue_update", steering: [], followUp: [] });
    await waitUntil(() => userTexts(supervisor.get(session.id)).length === 1);
    const delivered = (supervisor.get(session.id)?.messages ?? []).filter((message) => message.kind === "user_text");
    expect(delivered.map((message) => ({ text: message.text, replyTo: message.replyTo }))).toEqual([{ text: "왜 금요일이야?", replyTo }]);
    const persisted = (await new SessionStore(dir).loadAll()).find((entry) => entry.id === session.id);
    expect(persisted?.messages?.find((message) => message.kind === "user_text")?.replyTo).toEqual(replyTo);
  });

  it("records the pull request activity of a Host hand-off on the user message, and hands the Pickle the instruction unchanged", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-github-handoff-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    runtime.handle!.isStreaming = true;
    const githubActivity = { repo: "orbitlab/picky", number: 812, url: "https://github.com/orbitlab/picky/pull/812", trigger: "autoManage" as const, reviews: 2, ciFailed: {} };
    const instruction = "There is new activity on pull request orbitlab/picky#812 (https://github.com/orbitlab/picky/pull/812).\nCame in: 2 new reviews.";

    await supervisor.followUp(session.id, instruction, { ...context("handoff"), source: "system", githubActivity });
    await waitUntil(() => (supervisor.get(session.id)?.queuedFollowUps?.length ?? 0) === 1);
    runtime.handle!.emit({ type: "queue_update", steering: [], followUp: [] });
    await waitUntil(() => userTexts(supervisor.get(session.id)).length === 1);

    expect(runtime.handle!.followUps.at(-1)?.text).toBe(instruction);
    const delivered = (supervisor.get(session.id)?.messages ?? []).find((message) => message.kind === "user_text");
    expect(delivered).toMatchObject({ text: instruction, githubActivity });
    const persisted = (await new SessionStore(dir).loadAll()).find((entry) => entry.id === session.id);
    expect(persisted?.messages?.find((message) => message.kind === "user_text")?.githubActivity).toEqual(githubActivity);
  });

  it("omits queued attachment evidence for a text-only steer", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-queued-attachment-absent-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    runtime.handle!.isStreaming = true;

    await supervisor.steer(session.id, "no screenshots here");
    await waitUntil(() => (supervisor.get(session.id)?.queuedSteers?.length ?? 0) === 1);

    expect(supervisor.get(session.id)?.queuedSteers?.[0]?.attachedImagesCount).toBeUndefined();
  });

  it("emits queue modes only when they change", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-mode-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    const events: Array<{ steeringMode?: string; followUpMode?: string }> = [];
    supervisor.on("queueUpdated", (_sessionId, _steering, _followUp, steeringMode, followUpMode) => {
      events.push({ ...(steeringMode ? { steeringMode } : {}), ...(followUpMode ? { followUpMode } : {}) });
    });

    runtime.handle!.emit({ type: "queue_update", steering: ["first"], followUp: [] });
    runtime.handle!.steeringMode = "all";
    runtime.handle!.emit({ type: "queue_update", steering: ["first", "second"], followUp: [] });
    runtime.handle!.emit({ type: "queue_update", steering: ["first", "second", "third"], followUp: [] });
    await waitUntil(() => events.length === 3);

    expect(events).toEqual([{}, { steeringMode: "all" }, {}]);
    expect(supervisor.get(session.id)?.steeringMode).toBe("all");
  });

  it("increments activity once per new running tool call", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-activity-tool-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("activity tools"));
    const events: Array<{ summary: NonNullable<ReturnType<SessionSupervisor["get"]>>["activitySummary"]; seq: number }> = [];
    supervisor.on("activityUpdated", (_sessionId, activitySummary, seq) => events.push({ summary: activitySummary, seq }));

    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running", preview: "npm test" });
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running", preview: "npm test --watch" });
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "succeeded", preview: "done" });
    await waitUntil(() => supervisor.get(session.id)?.activitySummary?.bash === 1 && events.length === 1);

    expect(supervisor.get(session.id)?.activitySummary).toMatchObject({ read: 0, bash: 1, edit: 0, write: 0, thinking: 0, other: 0 });
    expect(events.map((event) => event.seq)).toEqual([1]);
  });

  it("broadcasts tool activity via toolActivityUpdated without an accompanying full sessionUpdated", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-tool-activity-no-session-update-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("tool activity no session emit"));

    const sessionEvents: PickyAgentSession[] = [];
    const toolEvents: Array<{ sessionId: string; toolCallId: string; status: string; preview?: string }> = [];
    supervisor.on("session", (emitted: PickyAgentSession) => sessionEvents.push(emitted));
    supervisor.on("toolActivityUpdated", (sessionId, tool) => toolEvents.push({ sessionId, toolCallId: tool.toolCallId, status: tool.status, preview: tool.preview }));

    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running", preview: "npm test" });
    await waitUntil(() => toolEvents.length === 1);

    expect(toolEvents).toEqual([{ sessionId: session.id, toolCallId: "tool-1", status: "running", preview: "npm test" }]);
    expect(sessionEvents).toHaveLength(0);
    expect(supervisor.get(session.id)?.tools).toMatchObject([{ toolCallId: "tool-1", name: "bash", status: "running", preview: "npm test" }]);

    const persisted = await new SessionStore(dir).loadAll();
    const restored = persisted.find((entry) => entry.id === session.id);
    expect(restored?.tools).toMatchObject([{ toolCallId: "tool-1", name: "bash", status: "running", preview: "npm test" }]);
  });

  it("commits a burst of a running tool's output reports once and keeps the newest", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-tool-progress-burst-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("tool progress burst"));
    const previews: Array<string | undefined> = [];
    supervisor.on("toolActivityUpdated", (_sessionId, tool) => previews.push(tool.preview));

    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running", preview: "npm test", argsPreview: "npm test" });
    for (const line of ["line 1", "line 2", "line 3"]) runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running", preview: line });
    // The first report passes at once; the rest of the burst arrives as one commit when the interval is over.
    await waitUntil(() => previews.length === 3);
    expect(previews).toEqual(["npm test", "line 1", "line 3"]);
    expect(supervisor.get(session.id)?.tools).toMatchObject([{ toolCallId: "tool-1", status: "running", preview: "line 3", argsPreview: "npm test" }]);

    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "succeeded", preview: "done", resultPreview: "done" });
    await waitUntil(() => supervisor.get(session.id)?.tools[0]?.status === "succeeded");

    expect(previews).toEqual(["npm test", "line 1", "line 3", "done"]);
    const restored = (await new SessionStore(dir).loadAll()).find((entry) => entry.id === session.id);
    expect(restored?.tools).toMatchObject([{ toolCallId: "tool-1", status: "succeeded", preview: "done", argsPreview: "npm test", resultPreview: "done" }]);
  });

  it("does not bring a stopped tool back when a held output report arrives after the stop", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-tool-progress-abort-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("tool progress abort"));
    const statuses: string[] = [];
    supervisor.on("toolActivityUpdated", (_sessionId, tool) => statuses.push(tool.status));
    runtime.handle!.emit({ type: "status", status: "running", summary: "Agent started" });
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running", preview: "npm test" });
    for (const line of ["line 1", "line 2"]) runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running", preview: line });
    await waitUntil(() => supervisor.get(session.id)?.tools[0]?.preview === "line 1");

    await supervisor.abort(session.id);
    const stopped = supervisor.get(session.id)?.tools;
    const reportedBeforeStop = [...statuses];
    expect(stopped).toMatchObject([{ toolCallId: "tool-1", status: "failed" }]);
    // The interval of the held "line 2" ends now. Whether it was delivered before the stop or is still held, nothing may
    // follow the stop: the stopped tool stays as the stop left it.
    await delay(TOOL_PROGRESS_INTERVAL_MS + 150);

    expect(supervisor.get(session.id)?.tools).toEqual(stopped);
    expect(statuses).toEqual(reportedBeforeStop);
  });

  it("persists todo state and broadcasts slim ordered updates including automatic clear", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-todo-state-update-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("todo state update"));
    const sessionEvents: PickyAgentSession[] = [];
    const todoEvents: Array<{ todoState: PickyAgentSession["todoState"]; seq: number }> = [];
    supervisor.on("session", (emitted: PickyAgentSession) => sessionEvents.push(emitted));
    supervisor.on("todoStateUpdated", (_sessionId, todoState, seq) => todoEvents.push({ todoState, seq }));
    const todoState = {
      tasks: [
        { id: "todo-1", content: "Inspect protocol", status: "completed" as const },
        { id: "todo-2", content: "Implement HUD", status: "in_progress" as const, activeForm: "Implementing HUD" },
      ],
      updatedAt: "2026-07-14T01:00:00.000Z",
    };
    const clearedState = { tasks: [], updatedAt: "2026-07-14T01:01:00.000Z" };

    runtime.handle!.emit({ type: "todo_state", todoState });
    await waitUntil(() => todoEvents.length === 1);
    expect(sessionEvents).toHaveLength(0);

    runtime.handle!.emit({ type: "status", status: "completed", summary: "Done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");
    sessionEvents.length = 0;
    runtime.handle!.emit({ type: "todo_state", todoState: clearedState });
    await waitUntil(() => todoEvents.length === 2);

    expect(todoEvents.map((event) => event.todoState)).toEqual([todoState, clearedState]);
    expect(todoEvents[1]?.seq).toBe((todoEvents[0]?.seq ?? 0) + 1);
    expect(sessionEvents).toHaveLength(0);
    expect(supervisor.get(session.id)?.todoState).toEqual(clearedState);
    const restored = (await new SessionStore(dir).loadAll()).find((entry) => entry.id === session.id);
    expect(restored?.todoState).toEqual(clearedState);
  });

  it("persists slim subagent run updates after every run settles", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-subagent-runs-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("subagent runs"));
    const events: Array<{ runs: unknown[]; seq: number }> = [];
    supervisor.on("subagentRunsUpdated", (_sessionId, runs, seq) => events.push({ runs, seq }));

    runtime.handle!.emit({ type: "subagent_run_update", update: { runId: 2, agent: "worker", task: "Inspect", status: "running" } });
    runtime.handle!.emit({ type: "subagent_run_update", update: { runId: 1, agent: "reviewer", task: "Review", status: "done", elapsedMs: 50 } });
    await waitUntil(() => events.length === 2);
    expect(supervisor.get(session.id)?.subagentRuns?.map((run) => run.runId)).toEqual([1, 2]);

    runtime.handle!.emit({ type: "status", status: "completed", summary: "Done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");
    expect(supervisor.get(session.id)?.subagentRuns).toHaveLength(2);

    runtime.handle!.emit({ type: "subagent_run_update", update: { runId: 2, agent: "worker", task: "Inspect", status: "done", elapsedMs: 100 } });
    await waitUntil(() => supervisor.get(session.id)?.subagentRuns?.every((run) => run.status === "done") ?? false);
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Done" });
    await waitUntil(() => supervisor.get(session.id)?.subagentRuns?.length === 2);
    const restored = (await new SessionStore(dir).loadAll()).find((entry) => entry.id === session.id);
    expect(restored?.subagentRuns?.every((run) => run.status === "done")).toBe(true);
  });

  it("broadcasts activitySummary via sessionActivityUpdated without an accompanying full sessionUpdated", async () => {
    // Streaming tool/thinking turns previously fired a full sessionUpdated (full PickyAgentSession
    // payload) on top of every sessionActivityUpdated. Both live projections remain disk-persistent,
    // but neither preview-only patch may emit a full session event.
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-activity-no-session-update-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("activity no session emit"));

    const sessionEvents: PickyAgentSession[] = [];
    const activityEvents: Array<{ seq: number; summary: NonNullable<ReturnType<SessionSupervisor["get"]>>["activitySummary"] }> = [];
    supervisor.on("session", (emitted: PickyAgentSession) => sessionEvents.push(emitted));
    supervisor.on("activityUpdated", (_sessionId, summary, seq) => activityEvents.push({ seq, summary }));

    // Drive a thinking-only turn so the only patches in flight are activity + thinking preview.
    // Queue paths still legitimately emit sessions for their own fields and would mask the
    // assertion we care about here.
    runtime.handle!.emit({ type: "thinking_delta", delta: "reasoning step" });
    await waitUntil(() => activityEvents.length === 1);
    await waitUntil(() => supervisor.get(session.id)?.thinkingPreview === "reasoning step");

    // Disk persistence still mirrors both live projections so reconnect/snapshot is correct.
    let restored: PickyAgentSession | undefined;
    await waitUntilAsync(async () => {
      restored = (await new SessionStore(dir).loadAll()).find((entry) => entry.id === session.id);
      return restored?.thinkingPreview === "reasoning step";
    });
    await Promise.resolve();

    expect(activityEvents.map((event) => event.summary)).toEqual([{ read: 0, bash: 0, edit: 0, write: 0, thinking: 1, other: 0 }]);
    expect(sessionEvents).toHaveLength(0);
    expect(restored?.activitySummary).toEqual({ read: 0, bash: 0, edit: 0, write: 0, thinking: 1, other: 0 });
  });

  it("emits a turn-local activity message at terminal turn boundary and resets it for the next turn", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-activity-message-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("activity message"));
    const messages: Array<{ kind: string; activitySnapshot?: unknown }> = [];
    supervisor.on("messageAppended", (_sessionId, message) => messages.push({ kind: message.kind, activitySnapshot: message.activitySnapshot }));

    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running" });
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => messages.some((message) => message.kind === "agent_activity"));

    await supervisor.followUp(session.id, "next turn");
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-2", name: "edit", status: "running" });
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => messages.filter((message) => message.kind === "agent_activity").length === 2);

    const activityMessages = messages.filter((message) => message.kind === "agent_activity");
    expect(activityMessages.map((message) => message.activitySnapshot)).toEqual([
      { read: 0, bash: 1, edit: 0, write: 0, thinking: 0, other: 0 },
      { read: 0, bash: 0, edit: 1, write: 0, thinking: 0, other: 0 },
    ]);
    // activitySummary tracks the live turn only, so it resets to zero once each turn commits.
    expect(supervisor.get(session.id)?.activitySummary).toEqual({ read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 });
  });

  it("classifies todo and subagent separately from other tools in the activity summary", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-activity-category-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("activity categories"));

    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "read", status: "running" });
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-2", name: "bash", status: "running" });
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-3", name: "edit", status: "running" });
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-4", name: "write", status: "running" });
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-5", name: "todo_write", status: "running" });
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-6", name: "subagent", status: "running" });
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-7", name: "mcp__notion__readPage", status: "running" });
    await waitUntil(() => supervisor.get(session.id)?.activitySummary?.other === 1);

    expect(supervisor.get(session.id)?.activitySummary).toEqual({
      read: 1,
      bash: 1,
      edit: 1,
      write: 1,
      todo: 1,
      subagent: 1,
      thinking: 0,
      other: 1,
    });
  });

  it("counts one thinking step per contiguous thinking run", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-activity-thinking-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("activity thinking"));

    for (let index = 0; index < 5; index += 1) runtime.handle!.emit({ type: "thinking_delta", delta: `step ${index} ` });
    await waitUntil(() => supervisor.get(session.id)?.activitySummary?.thinking === 1);

    expect(supervisor.get(session.id)?.activitySummary).toMatchObject({ thinking: 1 });
  });

  it("starts a new thinking step after assistant text or tool activity", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-activity-thinking-boundary-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("activity thinking boundaries"));

    runtime.handle!.emit({ type: "thinking_delta", delta: "first" });
    runtime.handle!.emit({ type: "assistant_delta", delta: "answer" });
    runtime.handle!.emit({ type: "thinking_delta", delta: "second" });
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "read", status: "running" });
    runtime.handle!.emit({ type: "thinking_delta", delta: "third" });
    await waitUntil(() => supervisor.get(session.id)?.activitySummary?.thinking === 3);

    expect(supervisor.get(session.id)?.activitySummary).toEqual({ read: 1, bash: 0, edit: 0, write: 0, thinking: 3, other: 0 });
  });

  it("shares monotonic sequence numbers across queue and activity updates", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-activity-seq-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    await supervisor.create(context("activity seq"));
    const events: Array<{ type: "queue" | "activity"; seq: number }> = [];
    supervisor.on("queueUpdated", (_sessionId, _steering, _followUp, _steeringMode, _followUpMode, seq) => events.push({ type: "queue", seq }));
    supervisor.on("activityUpdated", (_sessionId, _activitySummary, seq) => events.push({ type: "activity", seq }));

    runtime.handle!.emit({ type: "queue_update", steering: ["first"], followUp: [] });
    await waitUntil(() => events.length === 1);
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running" });
    await waitUntil(() => events.length === 2);
    runtime.handle!.emit({ type: "queue_update", steering: [], followUp: ["second"] });
    await waitUntil(() => events.length === 3);

    expect(events).toEqual([{ type: "queue", seq: 1 }, { type: "activity", seq: 2 }, { type: "queue", seq: 3 }]);
  });

  it("keeps pinned sessions at zero activity without activity events", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-activity-pinned-test-"));
    const supervisor = new SessionSupervisor(new ThrowingRuntime(), new SessionStore(dir));
    const events: unknown[] = [];
    supervisor.on("activityUpdated", (...args) => events.push(args));
    await supervisor.load();

    const pinned = await supervisor.pinPickleSession(context("pin completed source"), "Pinned source");

    expect(pinned.activitySummary).toEqual({ read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 });
    expect(events).toEqual([]);
  });

  it("dedupes tool calls per turn and resets the live activity summary at each turn boundary", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-activity-followup-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("activity follow-up"));

    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running" });
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running" });
    await waitUntil(() => supervisor.get(session.id)?.activitySummary?.bash === 1);

    runtime.handle!.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(session.id)?.activitySummary?.bash === 0);
    expect(supervisor.get(session.id)?.activitySummary).toEqual({ read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 });

    await supervisor.followUp(session.id, "next turn");
    runtime.handle!.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running" });
    await waitUntil(() => supervisor.get(session.id)?.activitySummary?.bash === 1);

    expect(supervisor.get(session.id)?.activitySummary).toEqual({ read: 0, bash: 1, edit: 0, write: 0, thinking: 0, other: 0 });
  });

  it("preserves enqueuedAt for unchanged queue items", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-queue-timestamp-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("queue timestamp"));

    runtime.handle!.emit({ type: "queue_update", steering: ["first"], followUp: [] });
    await waitUntil(() => (supervisor.get(session.id)?.queuedSteers ?? []).length === 1);
    const firstEnqueuedAt = supervisor.get(session.id)?.queuedSteers?.[0]?.enqueuedAt;
    await delay(2);
    runtime.handle!.emit({ type: "queue_update", steering: ["first", "second"], followUp: [] });
    await waitUntil(() => (supervisor.get(session.id)?.queuedSteers ?? []).length === 2);

    expect(supervisor.get(session.id)?.queuedSteers?.[0]?.enqueuedAt).toBe(firstEnqueuedAt);
    expect(supervisor.get(session.id)?.queuedSteers?.[1]?.enqueuedAt).not.toBe(firstEnqueuedAt);
  });

  it("preserves enqueuedAt for queue items that shift after a dequeue", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-queue-shift-timestamp-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("queue shift timestamp"));

    runtime.handle!.emit({ type: "queue_update", steering: ["first", "second", "third"], followUp: [] });
    await waitUntil(() => (supervisor.get(session.id)?.queuedSteers ?? []).length === 3);
    const secondEnqueuedAt = supervisor.get(session.id)?.queuedSteers?.[1]?.enqueuedAt;
    const thirdEnqueuedAt = supervisor.get(session.id)?.queuedSteers?.[2]?.enqueuedAt;
    await delay(2);

    runtime.handle!.emit({ type: "queue_update", steering: ["second", "third"], followUp: [] });
    await waitUntil(() => (supervisor.get(session.id)?.queuedSteers ?? []).length === 2);

    expect(supervisor.get(session.id)?.queuedSteers?.map((item) => ({ text: item.text, enqueuedAt: item.enqueuedAt }))).toEqual([
      { text: "second", enqueuedAt: secondEnqueuedAt },
      { text: "third", enqueuedAt: thirdEnqueuedAt },
    ]);
  });

  it("captures initial queue and modes on runtime attach", async () => {
    const runtime = new InitialQueueRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-initial-queue-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();

    const session = await supervisor.create(context("initial queue"));

    expect(supervisor.get(session.id)?.queuedSteers?.map((item) => item.text)).toEqual(["initial steer"]);
    expect(supervisor.get(session.id)?.queuedFollowUps?.map((item) => item.text)).toEqual(["initial follow-up"]);
    expect(supervisor.get(session.id)?.steeringMode).toBe("all");
    expect(supervisor.get(session.id)?.followUpMode).toBe("all");
  });

  it("clears all queues for any clear kind and immediately broadcasts empty queue state", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-clear-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    const events: Array<{ steering: unknown[]; followUp: unknown[] }> = [];
    supervisor.on("queueUpdated", (_sessionId, steering, followUp) => events.push({ steering, followUp }));
    await runtime.handle!.steer({ text: "steer a", imagePaths: [] });
    await runtime.handle!.steer({ text: "steer b", imagePaths: [] });
    await runtime.handle!.followUp({ text: "follow a", imagePaths: [] });
    await runtime.handle!.followUp({ text: "follow b", imagePaths: [] });
    runtime.handle!.emit({ type: "queue_update", steering: ["steer a", "steer b"], followUp: ["follow a", "follow b"] });
    await waitUntil(() => (supervisor.get(session.id)?.queuedSteers ?? []).length === 2);

    await supervisor.clearQueue(session.id, "steering");
    expect(runtime.handle!.getSteeringMessages()).toEqual([]);
    expect(runtime.handle!.getFollowUpMessages()).toEqual([]);
    expect(supervisor.get(session.id)?.queuedSteers).toEqual([]);
    expect(supervisor.get(session.id)?.queuedFollowUps).toEqual([]);
    expect(events.at(-1)).toMatchObject({ steering: [], followUp: [] });

    await runtime.handle!.steer({ text: "steer c", imagePaths: [] });
    await runtime.handle!.followUp({ text: "follow c", imagePaths: [] });
    await supervisor.clearQueue(session.id, "followUp");
    expect(runtime.handle!.getSteeringMessages()).toEqual([]);
    expect(runtime.handle!.getFollowUpMessages()).toEqual([]);

    await runtime.handle!.steer({ text: "steer d", imagePaths: [] });
    await runtime.handle!.followUp({ text: "follow d", imagePaths: [] });
    await supervisor.clearQueue(session.id, "all");
    expect(runtime.handle!.getSteeringMessages()).toEqual([]);
    expect(runtime.handle!.getFollowUpMessages()).toEqual([]);
  });

  it("clears queued input before aborting and does not journal it as delivered", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-abort-clear-queue-test-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("abort queued input"));
    const handle = runtime.handle!;
    handle.isStreaming = true;

    await supervisor.followUp(session.id, "do not deliver after abort");
    await waitUntil(() => supervisor.get(session.id)?.queuedFollowUps?.[0]?.text === "do not deliver after abort");

    await supervisor.abort(session.id);

    expect(handle.queueSnapshotsAtAbort).toEqual([{ steering: [], followUp: [] }]);
    expect(supervisor.get(session.id)?.queuedSteers).toEqual([]);
    expect(supervisor.get(session.id)?.queuedFollowUps).toEqual([]);
    expect(userTexts(supervisor.get(session.id))).not.toContain("do not deliver after abort");
  });

  it("lists and resumes Pickle sessions created from a legacy handoff log", async () => {
    const supervisor = await makeSupervisor();
    const regular = await supervisor.create(context("regular"));
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    expect(supervisor.isPickleSession(pickle.id)).toBe(true);
    expect(pickle.notifyMainOnCompletion).toBe(false);
    expect(pickle.notifyMacOSOnCompletion).toBe(false);
    expect(supervisor.listPickleSessions().map((session) => session.id)).toEqual([pickle.id]);

    const updated = await supervisor.steerPickleSession(pickle.id, "추가로 원인도 정리해줘");
    expect(updated.lastSummary).toBe("Steering message sent");
    expect(updated.logs.some((line) => line.includes("추가로 원인도 정리해줘"))).toBe(true);
    await expect(supervisor.steerPickleSession(regular.id, "wrong target")).rejects.toThrow(/not a Pickle/);
  });

  it("persists an enabled completion preference for a new handoff Pickle", async () => {
    const supervisor = await makeSupervisor();

    const pickle = await supervisor.createPickleFromHandoff(
      context("enabled handoff"),
      { title: "Enabled Pickle", instructions: "Investigate", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true },
    );

    expect(pickle.notifyMainOnCompletion).toBe(true);
    expect(supervisor.get(pickle.id)?.notifyMainOnCompletion).toBe(true);
    expect(supervisor.get(pickle.id)?.notifyMacOSOnCompletion).toBe(true);
  });

  it("resumes a busy handoff from a snapshot of the source Pi transcript before continuing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-handoff-resume-"));
    const runtime = new ResumableRuntime();
    const resume = vi.spyOn(runtime, "resume");
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const sourceFilePath = join(dir, "source-pi.jsonl");
    await writeFile(sourceFilePath, '{"type":"session","version":3,"id":"11111111-1111-4111-8111-111111111111","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp/project"}\n{"type":"custom","id":"memory-entry","customType":"memory-layer-agent-memory","details":{"ownerSessionId":"11111111-1111-4111-8111-111111111111"}}\n{"type":"user_text","text":"original task"}\n{"type":"agent_text","text":"partial answer"}\n');

    const pickle = await supervisor.createPickleFromHandoff(
      contextWithPiSessionFile("continue this work", sourceFilePath),
      { runtimeDefaults: { modelPattern: "openai-codex/gpt-6-astra", thinkingLevel: "max" }, title: "Continue source", instructions: "continue", cwd: "/tmp/override-project", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true },
    );

    expect(resume).toHaveBeenCalledWith(expect.any(String), { cwd: "/tmp/override-project", sessionId: pickle.id });
    expect(runtime.resumeCalls).toHaveLength(1);
    expect(runtime.resumeCalls[0]?.sessionId).toBe(pickle.id);
    expect(runtime.resumeCalls[0]?.cwd).toBe("/tmp/override-project");
    expect(runtime.resumeCalls[0]?.sessionFilePath).not.toBe(sourceFilePath);
    expect(runtime.resumeCalls[0]?.sessionFilePath?.endsWith(`${pickle.id}.jsonl`)).toBe(true);
    expect(pickle.piSessionFilePath).toBe(runtime.resumeCalls[0]?.sessionFilePath);
    expect(runtime.handle?.followUps.at(-1)?.text).toContain("continue");
    expect(runtime.handle?.followUps.at(-1)?.text).not.toContain("## Recent source-session branch excerpt");

    const copied = await readFile(runtime.resumeCalls[0]!.sessionFilePath, "utf8");
    const original = await readFile(sourceFilePath, "utf8");
    const copiedHeader = JSON.parse(copied.split("\n")[0]!) as { id: string };
    expect(copied).not.toBe(original);
    expect(copiedHeader.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu);
    expect(copiedHeader.id).not.toBe("11111111-1111-4111-8111-111111111111");
    expect(copied).toContain('"ownerSessionId":"11111111-1111-4111-8111-111111111111"');
    expect(SessionManager.open(runtime.resumeCalls[0]!.sessionFilePath, undefined, "/tmp/project").getSessionId()).toBe(copiedHeader.id);
    expect(await readFile(sourceFilePath, "utf8")).toBe(original);
    expect(supervisor.isPickleSession(pickle.id)).toBe(true);
    expect(pickle.notifyMainOnCompletion).toBe(true);
    expect(pickle.notifyMacOSOnCompletion).toBe(true);
    expect(pickle.logs).toContain("Picky handoff: continue");
  });

  it("duplicates a Pickle session by snapshotting its Pi transcript and resuming the copy", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-duplicate-"));
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const sourceFilePath = join(dir, "source-pi.jsonl");
    await writeFile(sourceFilePath, '{"type":"session","version":3,"id":"22222222-2222-4222-8222-222222222222","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp/project"}\n{"type":"user_text","text":"hello"}\n{"type":"agent_text","text":"world"}\n');
    const source = await supervisor.pinPickleSession(contextWithPiSessionFile("original work", sourceFilePath), "Original work");

    const fork = await supervisor.duplicatePickleSession(source.id);

    expect(fork.id).not.toBe(source.id);
    expect(fork.title).toBe("Original work");
    expect(fork.status).toBe("waiting_for_input");
    expect(fork.cwd).toBe("/tmp/project");
    expect(fork.activitySummary).toEqual({ read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 });
    expect(fork.tools).toEqual([]);
    expect(fork.artifacts).toEqual([]);
    expect(fork.changedFiles).toEqual([]);
    expect(supervisor.isPickleSession(fork.id)).toBe(true);

    expect(runtime.resumeCalls).toHaveLength(1);
    const [resume] = runtime.resumeCalls;
    expect(resume?.sessionId).toBe(fork.id);
    expect(resume?.cwd).toBe("/tmp/project");
    expect(resume?.sessionFilePath).not.toBe(sourceFilePath);
    expect(resume?.sessionFilePath?.endsWith(`${fork.id}.jsonl`)).toBe(true);
    expect(fork.piSessionFilePath).toBe(resume?.sessionFilePath);

    const copied = await readFile(resume!.sessionFilePath, "utf8");
    const original = await readFile(sourceFilePath, "utf8");
    const copiedHeader = JSON.parse(copied.split("\n")[0]!) as { id: string };
    expect(copiedHeader.id).not.toBe("22222222-2222-4222-8222-222222222222");
    expect(SessionManager.open(resume!.sessionFilePath, undefined, "/tmp/project").getSessionId()).toBe(copiedHeader.id);
    expect(await readFile(sourceFilePath, "utf8")).toBe(original);
  });

  it("copies the source Pickle session's message history and notify-on-completion preference", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-duplicate-history-"));
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const sourceFilePath = join(dir, "history-pi.jsonl");
    await writeFile(sourceFilePath, '{"hello":1}\n');
    const source = await supervisor.createPickleFromHandoff(
      context("history source"),
      { title: "History source", instructions: "Investigate" },
    );
    // Emit the diagnostic log Pi normally fires once the runtime binds, so the supervisor
    // captures piSessionFilePath the same way it would in production.
    runtime.handle!.emit({ type: "log", line: `pi session: ${sourceFilePath}` });
    await waitUntil(() => supervisor.get(source.id)?.piSessionFilePath === sourceFilePath);
    runtime.handle!.emit({ type: "assistant_delta", delta: "step one" });
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => (supervisor.get(source.id)?.messages ?? []).some((message) => message.kind === "agent_text"));
    await supervisor.setNotifyMainOnCompletion(source.id, false);
    await supervisor.setNotifyMacOSOnCompletion(source.id, true);

    const fork = await supervisor.duplicatePickleSession(source.id);

    const sourceMessages = supervisor.get(source.id)?.messages ?? [];
    expect(sourceMessages.length).toBeGreaterThan(0);
    expect((fork.messages ?? []).map((message) => ({ id: message.id, kind: message.kind, text: message.text }))).toEqual(
      sourceMessages.map((message) => ({ id: message.id, kind: message.kind, text: message.text })),
    );
    expect(fork.notifyMainOnCompletion).toBe(false);
    expect(fork.notifyMacOSOnCompletion).toBe(true);
  });

  it("snapshots a streaming source by trimming a partial trailing JSONL line before resuming", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-duplicate-streaming-"));
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const sourceFilePath = join(dir, "streaming-pi.jsonl");
    // Simulate a Pi JSONL that is being written mid-line: two complete records plus a partial
    // third line that has not yet flushed its trailing newline.
    await writeFile(sourceFilePath, '{"line":1}\n{"line":2}\n{"line":3,"partial":');
    const source = await supervisor.pinPickleSession(contextWithPiSessionFile("streaming source", sourceFilePath), "Streaming");

    const fork = await supervisor.duplicatePickleSession(source.id);

    const copyPath = runtime.resumeCalls[0]?.sessionFilePath;
    expect(copyPath).toBeTruthy();
    const copied = await readFile(copyPath!, "utf8");
    expect(copied).toBe('{"line":1}\n{"line":2}\n');
    expect(fork.title).toBe("Streaming");
  });

  it("keeps a name the user gave the source on its duplicate when Pi names the copy", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-duplicate-title-"));
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const sourceFilePath = join(dir, "source-pi.jsonl");
    await writeFile(sourceFilePath, '{"type":"session","version":3,"id":"33333333-3333-4333-8333-333333333333","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp/project"}\n{"type":"user_text","text":"hello"}\n');
    const source = await supervisor.pinPickleSession(contextWithPiSessionFile("original work", sourceFilePath), "Original work");
    await supervisor.renamePickleSession(source.id, "My own name");

    const copy = await supervisor.duplicatePickleSession(source.id);
    expect(copy.title).toBe("My own name");

    // A Picky rename does not change Pi's own session name, so Pi can still name the copied session something else.
    runtime.handle?.emit({ type: "session_info", name: "Name Pi chose" });
    await waitForRuntimeEvents(supervisor, copy.id);

    expect(supervisor.get(copy.id)?.title).toBe("My own name");
  });

  it("throws when the source Pickle session has no Pi transcript on disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-duplicate-missing-"));
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const source = await supervisor.createPickleFromHandoff(context("no transcript"), { title: "No transcript", instructions: "Investigate" });

    await expect(supervisor.duplicatePickleSession(source.id)).rejects.toThrow(/no Pi session file to duplicate/);
  });

  it("throws when the runtime cannot resume sessions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-duplicate-no-resume-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const source = await supervisor.createPickleFromHandoff(
      contextWithPiSessionFile("resume unsupported", "/tmp/whatever.jsonl"),
      { title: "Resume unsupported", instructions: "Investigate" },
    );

    await expect(supervisor.duplicatePickleSession(source.id)).rejects.toThrow(/Runtime cannot duplicate sessions/);
  });

  it("prewarms an empty manual Pickle session and waits for the first instruction", async () => {
    const runtime = new ManualRuntime({ supportsPrewarm: true, assistantRunMetadata: { model: "anthropic/claude-opus-4-7", thinkingLevel: "high" } });
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-empty-pickle-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();

    const session = await supervisor.createEmptyPickleSession(
      { ...context("manual"), source: "system", transcript: undefined, cwd: "  /tmp/manual-project  " },
      true,
      true,
    );

    expect(runtime.createCalls).toBe(0);
    expect(runtime.prewarmCalls).toBe(1);
    expect(runtime.prewarmOptions).toEqual([{ cwd: "/tmp/manual-project", sessionId: session.id }]);
    expect(session.status).toBe("waiting_for_input");
    expect(session.cwd).toBe("/tmp/manual-project");
    expect(session.title).toBe("New Pickle · manual-project");
    expect(session.notifyMainOnCompletion).toBe(true);
    expect(session.notifyMacOSOnCompletion).toBe(true);
    expect(session.currentAssistantRun).toEqual({ model: "anthropic/claude-opus-4-7", thinkingLevel: "high" });
    expect(supervisor.isPickleSession(session.id)).toBe(true);
    expect(supervisor.listPickleSessions().map((pickle) => pickle.id)).toEqual([session.id]);
    expect(session.logs).toContain("manual pickle: waiting for first instruction");

    const steered = await supervisor.steerPickleSession(session.id, "첫 작업 시작해줘");
    expect(steered.status).toBe("running");
    expect(runtime.handle?.interrupts).toEqual([]);
    expect(runtime.handle?.steers).toEqual(["첫 작업 시작해줘"]);
  });

  it("defaults an empty Pickle completion preference to false when the command omits it", async () => {
    const runtime = new ManualRuntime({ supportsPrewarm: true });
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-empty-pickle-default-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();

    const session = await supervisor.createEmptyPickleSession({ ...context("manual default"), source: "system", transcript: undefined });

    expect(session.notifyMainOnCompletion).toBe(false);
    expect(session.notifyMacOSOnCompletion).toBe(false);
  });

  it("accepts the first empty Pickle instruction while prewarm is still pending", async () => {
    const runtime = new DeferredPrewarmRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-empty-pickle-early-input-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { sessionIdFactory: () => "empty-pickle-early-input" });
    await supervisor.load();

    const creating = supervisor.createEmptyPickleSession({ ...context("manual"), source: "system", transcript: undefined });
    await waitForPendingPrewarm(runtime);

    const steering = supervisor.steerPickleSession("empty-pickle-early-input", "첫 작업 시작해줘");
    await settle();
    expect(runtime.handle?.steers).toEqual([]);

    runtime.resolvePendingPrewarm();
    const [created, steered] = await Promise.all([creating, steering]);
    await settle();

    expect(created.id).toBe("empty-pickle-early-input");
    expect(steered.status).toBe("running");
    expect(runtime.handle?.steers).toEqual(["첫 작업 시작해줘"]);
    expect(supervisor.get("empty-pickle-early-input")?.logs.some((line) => line === "steer: 첫 작업 시작해줘")).toBe(true);
  });

  it("ignores pending steer when abort happens before prewarm resolves", async () => {
    const runtime = new DeferredPrewarmRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-empty-pickle-pending-steer-abort-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { sessionIdFactory: () => "pending-steer-abort" });
    await supervisor.load();

    const creating = supervisor.createEmptyPickleSession({ ...context("manual"), source: "system", transcript: undefined });
    await waitForPendingPrewarm(runtime);

    const steering = supervisor.steerPickleSession("pending-steer-abort", "do not run");
    await settle();
    await supervisor.abort("pending-steer-abort");

    const steered = await steering;
    runtime.resolvePendingPrewarm();
    const created = await creating;
    await settle();

    expect(steered.status).toBe("cancelled");
    expect(created.status).toBe("cancelled");
    expect(supervisor.get("pending-steer-abort")?.status).toBe("cancelled");
    expect(runtime.handle?.steers).toEqual([]);
    expect(runtime.handle?.aborts).toBe(1);
  });

  it("ignores pending follow-up when abort happens before prewarm resolves", async () => {
    const runtime = new DeferredPrewarmRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-empty-pickle-pending-followup-abort-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { sessionIdFactory: () => "pending-followup-abort" });
    await supervisor.load();

    const creating = supervisor.createEmptyPickleSession({ ...context("manual"), source: "system", transcript: undefined });
    await waitForPendingPrewarm(runtime);

    const following = supervisor.followUp("pending-followup-abort", "do not follow");
    await settle();
    await supervisor.abort("pending-followup-abort");

    const followed = await following;
    runtime.resolvePendingPrewarm();
    await creating;
    await settle();

    expect(followed.status).toBe("cancelled");
    expect(supervisor.get("pending-followup-abort")?.status).toBe("cancelled");
    expect(runtime.handle?.followUps).toEqual([]);
  });

  it("ignores pending user bash when abort happens before prewarm resolves", async () => {
    const runtime = new DeferredPrewarmRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-empty-pickle-pending-bash-abort-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { sessionIdFactory: () => "pending-bash-abort" });
    await supervisor.load();

    const creating = supervisor.createEmptyPickleSession({ ...context("manual"), source: "system", transcript: undefined });
    await waitForPendingPrewarm(runtime);

    const bash = supervisor.followUp("pending-bash-abort", "!pwd");
    await settle();
    await supervisor.abort("pending-bash-abort");

    const result = await bash;
    runtime.resolvePendingPrewarm();
    await creating;
    await settle();

    expect(result.status).toBe("cancelled");
    expect(supervisor.get("pending-bash-abort")?.status).toBe("cancelled");
    expect(runtime.handle?.userBashExecutions).toEqual([]);
  });

  it("settles pending input with failed state when prewarm rejects", async () => {
    const runtime = new DeferredPrewarmRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-empty-pickle-pending-prewarm-reject-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { sessionIdFactory: () => "pending-prewarm-reject" });
    await supervisor.load();

    const creating = supervisor.createEmptyPickleSession({ ...context("manual"), source: "system", transcript: undefined });
    await waitForPendingPrewarm(runtime);
    const steering = supervisor.steerPickleSession("pending-prewarm-reject", "will fail");
    await settle();

    runtime.rejectPendingPrewarm(new Error("prewarm exploded"));

    await expect(creating).rejects.toThrow(/prewarm exploded/);
    const steered = await steering;
    expect(steered.status).toBe("failed");
    expect(steered.lastSummary).toBe("Failed to start runtime: prewarm exploded");
    expect(supervisor.get("pending-prewarm-reject")?.logs).toContain("Failed to start runtime: prewarm exploded");
  });

  it("applies pending create completion patch before pending steering patch", async () => {
    const runtime = new DeferredCreateRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pending-create-steer-order-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { sessionIdFactory: () => "pending-create-steer-order" });
    await supervisor.load();
    const summaries: string[] = [];
    supervisor.on("sessionMeta", (session: PickyAgentSession) => {
      if (session.id === "pending-create-steer-order" && session.lastSummary) summaries.push(session.lastSummary);
    });

    const creating = supervisor.create(context("slow create for steer"));
    await waitUntil(() => supervisor.get("pending-create-steer-order")?.status === "queued");
    const steering = supervisor.steer("pending-create-steer-order", "adjust while starting");
    await settle();
    expect(runtime.handles[0]?.steers).toEqual([]);

    runtime.resolveAll();
    await Promise.all([creating, steering]);
    await settle();

    expect(runtime.handles[0]?.steers).toEqual(["adjust while starting"]);
    expect(summaries.indexOf("Started")).toBeGreaterThanOrEqual(0);
    expect(summaries.indexOf("Steering message sent")).toBeGreaterThan(summaries.indexOf("Started"));
    expect(supervisor.get("pending-create-steer-order")?.lastSummary).toBe("Steering message sent");
  });

  it("preserves consecutive pending inputs after prewarm resolves", async () => {
    const runtime = new DeferredPrewarmRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-empty-pickle-pending-consecutive-inputs-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { sessionIdFactory: () => "pending-consecutive-inputs" });
    await supervisor.load();

    const creating = supervisor.createEmptyPickleSession({ ...context("manual"), source: "system", transcript: undefined });
    await waitForPendingPrewarm(runtime);

    const first = supervisor.steerPickleSession("pending-consecutive-inputs", "first");
    const second = supervisor.followUp("pending-consecutive-inputs", "second");
    await settle();
    runtime.resolvePendingPrewarm();
    await Promise.all([creating, first, second]);
    await settle();

    expect(runtime.handle?.steers).toEqual(["first"]);
    expect(runtime.handle?.followUps.map((prompt) => prompt.text)).toEqual(["second"]);
    expect(userTexts(supervisor.get("pending-consecutive-inputs"))).toEqual(["first", "second"]);
  });

  it("queues active Pickle-session steering without interrupting current work", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pickle-steer-queue-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "Pickle work", instructions: "Investigate" });

    runtime.handle!.isStreaming = true;
    runtime.handle?.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running", preview: "sleep 50" });
    await waitUntil(() => supervisor.get(session.id)?.tools[0]?.status === "running");

    const steered = await supervisor.steerPickleSession(session.id, "아니다 10초");

    expect(runtime.handle?.interrupts).toEqual([]);
    expect(runtime.handle?.steers).toEqual(["아니다 10초"]);
    expect(steered.status).toBe("running");
    expect(steered.lastSummary).toBe("Steering message sent");
    expect(steered.tools[0]).toMatchObject({ toolCallId: "tool-1", status: "running", preview: "sleep 50" });
    expect(steered.queuedSteers?.map((item) => item.text)).toEqual(["아니다 10초"]);
  });

  it("falls back to queued steer for active Pickle sessions when interrupt is unavailable", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pickle-steer-fallback-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "Pickle work", instructions: "Investigate" });
    (runtime.handle as unknown as { interrupt?: undefined }).interrupt = undefined;

    const steered = await supervisor.steerPickleSession(session.id, "기존 큐 방식");

    expect(runtime.handle?.interrupts).toEqual([]);
    expect(runtime.handle?.steers).toEqual(["기존 큐 방식"]);
    expect(steered.status).toBe("running");
  });

  it("validates and emits visual-only pointer overlays against captured screenshots", async () => {
    const supervisor = await makeSupervisor();
    const pointerContext: PickyContextPacket = {
      ...context("point here"),
      screenshots: [
        {
          id: "shot-1",
          label: "screen 1 — cursor is on this screen",
          path: "/tmp/shot-1.jpg",
          screenId: "screen1",
          bounds: { x: 100, y: 200, width: 300, height: 400 },
          screenshotWidthInPixels: 600,
          screenshotHeightInPixels: 800,
          isCursorScreen: true,
        },
      ],
    };
    await supervisor.create(pointerContext);
    const emitted: unknown[] = [];
    supervisor.on("pointerOverlayRequested", (request) => emitted.push(request));

    const result = await supervisor.requestPointerOverlay({ x: -20, y: 900, label: "target" });

    expect(emitted).toHaveLength(1);
    expect(result.request).toMatchObject({
      contextId: pointerContext.id,
      contextGeneration: 0,
      screenId: "screen1",
      x: 0,
      y: 800,
      clamped: true,
      screenBounds: { x: 100, y: 200, width: 300, height: 400 },
      screenshotSize: { width: 600, height: 800 },
    });
  });

  it("validates and emits structured annotation overlays against captured screenshots", async () => {
    const supervisor = await makeSupervisor();
    const annotationContext: PickyContextPacket = {
      ...context("annotate here"),
      screenshots: [{
        id: "shot-annotation",
        label: "cursor screen",
        path: "/tmp/shot-annotation.jpg",
        screenId: "screen-annotation",
        bounds: { x: 100, y: 200, width: 300, height: 400 },
        screenshotWidthInPixels: 600,
        screenshotHeightInPixels: 800,
        isCursorScreen: true,
      }],
    };
    await supervisor.create(annotationContext);
    const emitted: unknown[] = [];
    supervisor.on("annotationOverlayRequested", (request) => emitted.push(request));

    const result = await supervisor.requestAnnotationOverlay({
      mode: "replace",
      annotations: [
        { id: "rect", shape: "rect", x: -20, y: 900, w: 80, h: 30, spotlight: true },
        { id: "line", shape: "line", x1: 0, y1: 0, x2: 900, y2: 900 },
      ],
    });

    expect(emitted).toEqual([result.request]);
    expect(result.request).toMatchObject({
      mode: "replace",
      contextId: annotationContext.id,
      contextGeneration: 0,
      screenId: "screen-annotation",
      screenBounds: { x: 100, y: 200, width: 300, height: 400 },
      screenshotSize: { width: 600, height: 800 },
      annotations: [
        { id: "rect", shape: "rect", x: 0, y: 800, w: 60, h: 0, spotlight: true, clamped: true },
        { id: "line", shape: "line", x1: 0, y1: 0, x2: 600, y2: 800, clamped: true },
      ],
    });
  });

  it("emits a clear annotation overlay without a captured context", async () => {
    const supervisor = await makeSupervisor();
    const emitted: unknown[] = [];
    supervisor.on("annotationOverlayRequested", (request) => emitted.push(request));

    const result = await supervisor.requestAnnotationOverlay({ mode: "clear", annotations: [] });

    expect(result.request).toMatchObject({ mode: "clear", annotations: [] });
    expect(result.request.contextId).toBeUndefined();
    expect(result.request.screenBounds).toBeUndefined();
    expect(emitted).toEqual([result.request]);
  });

  it("increments overlay capture generation when the main context is replaced", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-overlay-generation-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    const screenshot = {
      id: "shot-main",
      label: "cursor screen",
      path: "/tmp/shot-main.jpg",
      screenId: "screen-main",
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      screenshotWidthInPixels: 100,
      screenshotHeightInPixels: 100,
      isCursorScreen: true,
    };

    await supervisor.route({ ...context("first overlay context"), screenshots: [screenshot] });
    const first = await supervisor.requestPointerOverlay({ x: 50, y: 50 });
    await supervisor.route({ ...context("second overlay context"), screenshots: [screenshot] });
    const second = await supervisor.requestPointerOverlay({ x: 50, y: 50 });

    expect(first.request).toMatchObject({ contextId: "context-first overlay context", contextGeneration: 1 });
    expect(second.request).toMatchObject({ contextId: "context-second overlay context", contextGeneration: 2 });
  });

  it("prepares visual segments, streams their sentences, and commits at the next opener colon", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-visual-segment-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const prepared: PreparedVisualNarrationTestEvent[] = [];
    const sentences: VisualNarrationSentenceTestEvent[] = [];
    const committed: CommittedVisualNarrationTestEvent[] = [];
    supervisor.on("mainVisualNarrationSegmentPrepared", (event) => prepared.push(event));
    supervisor.on("mainVisualNarrationSegmentSentence", (event) => sentences.push(event));
    supervisor.on("mainVisualNarrationSegmentCommitted", (event) => committed.push(event));

    await supervisor.route({
      ...context("progressive visual narration"),
      source: "voice",
      screenshots: [{
        id: "shot-progressive",
        label: "cursor screen",
        path: "/tmp/shot-progressive.jpg",
        screenId: "screen-progressive",
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        screenshotWidthInPixels: 1600,
        screenshotHeightInPixels: 1200,
        isCursorScreen: true,
      }],
    });

    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "[RECT: x=10 y=20 w=100 h=40] 첫 문장. 둘째" });
    await waitUntil(() => prepared.length === 1 && sentences.length === 1);
    expect(sentences[0]).toMatchObject({ index: 0, text: "첫 문장.", originSource: "voice", replyKind: "main" });

    mainRuntime.handle?.emit({ type: "assistant_delta", delta: " 문장! [PA" });
    await settle();
    expect(committed).toEqual([]);

    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "TH:" });
    await waitUntil(() => committed.length === 1 && sentences.length === 2);
    expect(sentences[1]).toMatchObject({ index: 1, text: "둘째 문장!" });
    expect(committed[0]).toMatchObject({ text: "첫 문장. 둘째 문장!", sentenceCount: 2 });
    expect(prepared[0].identity).toEqual(committed[0].identity);

    mainRuntime.handle?.emit({ type: "assistant_delta", delta: " d=\"M 10 20 L 30 40 C 50 60 70 80 90 100\" label=\"Trend\"] 마지막 설명" });
    await waitUntil(() => prepared.length === 2);
    expect(prepared[1]).toMatchObject({
      visual: {
        kind: "annotations",
        request: {
          annotations: [{
            shape: "path",
            commands: [
              { type: "move", x: 10, y: 20 },
              { type: "line", x: 30, y: 40 },
              { type: "cubic", c1x: 50, c1y: 60, c2x: 70, c2y: 80, x: 90, y: 100 },
            ],
            label: "Trend",
          }],
        },
      },
    });
    expect(prepared[1].identity.ordinal).toBe(1);
    expect(prepared[1].identity.turnToken).toBe(prepared[0].identity.turnToken);

    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => committed.length === 2);
    expect(sentences[2]).toMatchObject({ index: 0, text: "마지막 설명" });
    expect(committed[1]).toMatchObject({ text: "마지막 설명", sentenceCount: 1 });
  });

  it("turns a guide TARGET into one prepared annotation with its step and drops a second guide tag", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-guide-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const prepared: PreparedVisualNarrationTestEvent[] = [];
    supervisor.on("mainVisualNarrationSegmentPrepared", (event) => prepared.push(event));

    await supervisor.route({
      ...context("where is send"),
      screenshots: [{
        id: "shot-guide",
        label: "cursor screen",
        path: "/tmp/shot-guide.jpg",
        screenId: "screen-guide",
        bounds: { x: 0, y: 0, width: 500, height: 400 },
        screenshotWidthInPixels: 1000,
        screenshotHeightInPixels: 800,
        isCursorScreen: true,
      }],
    });

    const committed: CommittedVisualNarrationTestEvent[] = [];
    supervisor.on("mainVisualNarrationSegmentCommitted", (event) => committed.push(event));
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: '[TARGET: x=900 y=700 w=200 h=40 label="Send" step="2/3"] Click Send. [HOVER: x=1 y=1 w=5 h=5] Then wait.' });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    // The turn has finished and the first segment is committed, so a second guide segment would already have been prepared.
    await waitUntil(() => committed.length >= 1);

    expect(prepared).toHaveLength(1);
    expect(prepared[0]).toMatchObject({
      visual: {
        kind: "annotations",
        request: { annotations: [{ shape: "target", x: 900, y: 700, w: 100, h: 40, label: "Send", step: "2/3", clamped: true }] },
      },
    });
  });

  it("emits ordinary narration sentences even when main-agent TTS is disabled", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-visible-narration-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const chunks: Array<{ text: string }> = [];
    supervisor.on("mainNarrationChunk", (chunk) => chunks.push(chunk));
    supervisor.setTTSEnabled(false);

    await supervisor.route(context("visible streamed response"));
    // Trailing space after the last period confirms the sentence break mid-stream;
    // a terminator at the buffer edge would otherwise wait for the next delta.
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "첫 문장. 둘째 문장. " });

    await waitUntil(() => chunks.length === 2);
    expect(chunks.map((chunk) => chunk.text)).toEqual(["첫 문장.", "둘째 문장."]);
  });

  it("tells the app which break of the reply preceded each narration sentence", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-narration-breaks-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const chunks: Array<{ text: string; leadingBreak?: string }> = [];
    supervisor.on("mainNarrationChunk", (chunk) => chunks.push(chunk));

    await supervisor.route(context("reply with paragraphs"));
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "결과예요.\n\n빌드는 통과했어요. 테스트도요.\n- 끝. " });

    await waitUntil(() => chunks.length === 4);
    expect(chunks.map((chunk) => [chunk.text, chunk.leadingBreak])).toEqual([
      ["결과예요.", undefined],
      ["빌드는 통과했어요.", "paragraph"],
      ["테스트도요.", undefined],
      ["- 끝.", "line"],
    ]);
  });

  it("emits DSL overlays mid-stream and persists only clean main-agent text", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-dsl-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const preparedSegments: PreparedVisualNarrationTestEvent[] = [];
    const quickReplies: string[] = [];
    const eventOrder: string[] = [];
    supervisor.on("mainVisualNarrationSegmentPrepared", (segment) => {
      preparedSegments.push(segment);
      eventOrder.push(`prepared:${segment.visual.kind}`);
    });
    supervisor.on("mainNarrationChunk", () => eventOrder.push("narration"));
    supervisor.on("quickReply", (_contextId, text) => quickReplies.push(text));
    const mainContext: PickyContextPacket = {
      ...context("화면에서 알려줘"),
      screenshots: [{
        id: "shot-main-dsl",
        label: "cursor screen",
        path: "/tmp/shot-main-dsl.jpg",
        screenId: "screen-main-dsl",
        bounds: { x: 0, y: 0, width: 500, height: 400 },
        screenshotWidthInPixels: 1000,
        screenshotHeightInPixels: 800,
        isCursorScreen: true,
      }],
    };

    await supervisor.route(mainContext);
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Running" });
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "여기를 먼저 보세요. [SCREEN: id=screen-main-dsl] [RECT:" });
    await settle();
    expect(preparedSegments).toEqual([]);
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: " x=50 y=60 w=200 h=80 label=\"영역\"] 다음입니다." });
    await waitUntil(() => preparedSegments.length === 1);

    // Prepared geometry arrives before completion without using legacy overlay events.
    expect(quickReplies).toEqual([]);
    expect(preparedSegments[0]).toMatchObject({
      visual: {
        kind: "annotations",
        request: {
          mode: "append",
          screenId: "screen-main-dsl",
          contextGeneration: 1,
          annotations: [{ shape: "rect", x: 50, y: 60, w: 200, h: 80, label: "영역" }],
        },
      },
    });
    expect(eventOrder.indexOf("narration")).toBeLessThan(eventOrder.indexOf("prepared:annotations"));

    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => quickReplies.length === 1);
    expect(quickReplies[0]).toBe("여기를 먼저 보세요. 다음입니다.");
    expect(supervisor.listMainMessages().at(-1)).toMatchObject({ role: "assistant", text: "여기를 먼저 보세요. 다음입니다." });
  });

  it("preserves narration offsets for multiple RECT tags emitted in one delta", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-dsl-ordered-rects-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const eventOrder: string[] = [];
    supervisor.on("mainVisualNarrationSegmentPrepared", (segment) => eventOrder.push(`prepared:${segment.visual.request.annotations[0]?.label ?? ""}`));
    supervisor.on("mainVisualNarrationSegmentSentence", (sentence) => eventOrder.push(`sentence:${sentence.text}`));

    await supervisor.route({
      ...context("explain several rows"),
      screenshots: [{
        id: "shot-ordered-rects",
        label: "cursor screen",
        path: "/tmp/shot-ordered-rects.jpg",
        screenId: "screen-ordered-rects",
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        screenshotWidthInPixels: 1600,
        screenshotHeightInPixels: 1200,
        isCursorScreen: true,
      }],
    });

    mainRuntime.handle?.emit({
      type: "assistant_delta",
      delta: [
        "[RECT: x=10 y=10 w=100 h=40 label=\"첫째\"] 첫 번째 영역입니다.",
        "[RECT: x=10 y=60 w=100 h=40 label=\"둘째\"] 두 번째 영역입니다.",
        "[RECT: x=10 y=110 w=100 h=40 label=\"셋째\"] 세 번째 영역입니다.",
        "[RECT: x=10 y=160 w=100 h=40 label=\"넷째\"] 네 번째 영역입니다.",
        "[RECT: x=10 y=210 w=100 h=40 label=\"다섯째\"] 다섯 번째 영역입니다.",
      ].join(" ") + " ",
    });

    await waitUntil(() => eventOrder.length === 10);
    expect(eventOrder).toEqual([
      "prepared:첫째", "sentence:첫 번째 영역입니다.",
      "prepared:둘째", "sentence:두 번째 영역입니다.",
      "prepared:셋째", "sentence:세 번째 영역입니다.",
      "prepared:넷째", "sentence:네 번째 영역입니다.",
      "prepared:다섯째", "sentence:다섯 번째 영역입니다.",
    ]);
  });

  it("settles a DSL-only main turn without emitting a quick reply", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-dsl-only-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const preparedSegments: unknown[] = [];
    const quickReplies: string[] = [];
    const settledContexts: string[] = [];
    supervisor.on("mainVisualNarrationSegmentPrepared", (segment) => preparedSegments.push(segment));
    supervisor.on("quickReply", (_contextId, text) => quickReplies.push(text));
    const finalFlags: boolean[] = [];
    supervisor.on("mainTurnSettled", (contextId, isFinal) => {
      settledContexts.push(contextId);
      finalFlags.push(isFinal);
    });

    await supervisor.route({
      ...context("show the save button"),
      screenshots: [{
        id: "shot-main-dsl-only",
        label: "cursor screen",
        path: "/tmp/shot-main-dsl-only.jpg",
        screenId: "screen-main-dsl-only",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        screenshotWidthInPixels: 100,
        screenshotHeightInPixels: 100,
        isCursorScreen: true,
      }],
    });

    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "[RECT: x=20 y=30 w=10 h=10]" });
    await waitUntil(() => preparedSegments.length === 1);
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => settledContexts.length === 1);

    expect(settledContexts).toEqual(["context-show the save button"]);
    expect(quickReplies).toEqual([]);
    expect(finalFlags).toEqual([true]);
  });

  it("tags a main reply for a refused sign-in so the app can say it, keeping Pi's text", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-auth-failure-"));
    const store = new SessionStore(dir);
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), store, { mainRuntime });
    const replies: Array<{ text: string; metadata: { presentation?: unknown } }> = [];
    supervisor.on("quickReply", (_contextId, text, metadata) => replies.push({ text, metadata }));
    const summary = "Authentication failed for \"anthropic\". Credentials may have expired or network is unavailable. Run '/login anthropic' to re-authenticate.";

    await supervisor.route(context("summarize this"));
    mainRuntime.handle?.emit({ type: "status", status: "failed", summary });
    await waitUntil(() => replies.length === 1);

    expect(replies[0]).toEqual({ text: summary, metadata: expect.objectContaining({ replyKind: "error", presentation: { code: "providerAuthRequired" } }) });
    const persisted = (await store.loadMainAgentState()).messages.at(-1);
    expect(persisted).toMatchObject({ role: "assistant", text: summary, presentation: { code: "providerAuthRequired" } });

    await supervisor.route(context("try again"));
    mainRuntime.handle?.emit({ type: "status", status: "failed", summary: "Model refused the request" });
    await waitUntil(() => replies.length === 2);
    expect(replies[1].metadata).toMatchObject({ replyKind: "error" });
    const unnamed = { code: "requestFailed", params: { reason: "unknown", explanation: "Model refused the request" } };
    expect(replies[1].metadata.presentation).toEqual(unnamed);
    expect((await store.loadMainAgentState()).messages.at(-1)?.presentation).toEqual(unnamed);
  });

  // Pi reports the refusal before the delivery call throws, so the failure used to land above the message it is about.
  it("keeps a refused message above its failure, and lets a voice user hear why a narrated answer stopped", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-refused-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    await supervisor.route(context("first"));
    const handle = mainRuntime.handle!;
    handle.emit({ type: "status", status: "completed", finalAnswer: "ok" });
    const refuse = async (): Promise<never> => {
      handle.emit({ type: "status", status: "failed", summary: "No API key found for anthropic." });
      throw new Error("No API key found for anthropic.");
    };
    vi.spyOn(handle, "followUp").mockImplementation(refuse);
    vi.spyOn(handle, "interrupt").mockImplementation(refuse);

    await supervisor.route(context("second")).catch(() => {});

    await waitUntil(() => supervisor.listMainMessages().some((message) => message.presentation));
    expect(supervisor.listMainMessages().slice(-2)).toMatchObject([
      { role: "user", text: "second" }, { role: "assistant", presentation: { code: "providerAuthRequired" } },
    ]);
    expect(supervisor.listMainMessages().filter((message) => message.text === "second")).toHaveLength(1);
  });

  it("keeps each of two messages sent while the session starts above its own failure", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-overlap-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const create = mainRuntime.create.bind(mainRuntime);
    let start!: () => void;
    const started = new Promise<void>((resolve) => { start = resolve; });
    vi.spyOn(mainRuntime, "create").mockImplementation(async (prompt, options) => {
      await started;
      const handle = await create(prompt, options) as ManualHandle;
      const refuse = (): void => handle.emit({ type: "status", status: "failed", summary: "No API key found for anthropic." });
      // Pi refuses the first prompt while the rest of the session is still being set up.
      vi.spyOn(handle, "injectInitialBootstrap").mockImplementation(async () => { refuse(); });
      const refuseDelivery = async (): Promise<never> => { refuse(); throw new Error("refused"); };
      vi.spyOn(handle, "followUp").mockImplementation(refuseDelivery);
      vi.spyOn(handle, "interrupt").mockImplementation(refuseDelivery);
      return handle;
    });

    const routes = [supervisor.route(context("first")), supervisor.route({ ...context("second"), id: "context-second" })];
    await new Promise((resolve) => setTimeout(resolve, 20));
    start();
    await Promise.allSettled(routes);

    await waitUntil(() => supervisor.listMainMessages().filter((message) => message.presentation).length === 2);
    expect(supervisor.listMainMessages().map((message) => message.presentation?.code ?? message.text)).toEqual([
      "first", "providerAuthRequired", "second", "providerAuthRequired",
    ]);
  });

  it("keeps a half-written answer and reports the failure when the error has no words", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-wordless-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    await supervisor.route(context("tell me"));
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "Half an answer" });
    mainRuntime.handle?.emit({ type: "status", status: "failed", summary: "" });
    await waitUntil(() => supervisor.listMainMessages().length === 3);
    expect(supervisor.listMainMessages().slice(1)).toMatchObject([
      { role: "assistant", text: "Half an answer" }, { role: "assistant", presentation: { code: "agentFailedWithoutDetail" } },
    ]);
  });

  it("does not mark a failure as already spoken when the answer before it was", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-narrated-failure-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const replies: Array<{ text: string; metadata: { didStreamNarration?: boolean; isFinal?: boolean } }> = [];
    supervisor.on("quickReply", (_contextId, text, metadata) => replies.push({ text, metadata }));
    await supervisor.route(context("tell me"));
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "This is the first full sentence of it. This is the second one. " });
    mainRuntime.handle?.emit({ type: "status", status: "failed", summary: "fetch failed" });
    await waitUntil(() => replies.length === 2);
    expect(replies[0].metadata).toMatchObject({ isFinal: false, didStreamNarration: true });
    expect(replies[1]).toMatchObject({ text: "fetch failed", metadata: { isFinal: true } });
    expect(replies[1].metadata.didStreamNarration).not.toBe(true);
  });

  it("gives an expired sign-in to the app as a code, for the main agent and a Pickle alike", async () => {
    const { summary } = JSON.parse(await readFile(new URL("../../contracts/errors/expired-sign-in.json", import.meta.url), "utf8")) as { summary: string };
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-expired-"));
    const store = new SessionStore(dir);
    const mainRuntime = new ManualRuntime();
    const pickleRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(pickleRuntime, store, { mainRuntime });
    const replies: Array<{ metadata: { presentation?: unknown; isError?: boolean } }> = [];
    supervisor.on("quickReply", (_contextId, _text, metadata) => replies.push({ metadata }));
    const failure = { type: "status", status: "failed", summary, failedProvider: "anthropic", failedAccount: { id: "acc-1", label: "me@example.com" } } as const;
    const presentation = { code: "providerSignInRequired", params: { provider: "anthropic", cause: "expired", accountId: "acc-1", accountLabel: "me@example.com" } };

    await supervisor.route(context("hi"));
    mainRuntime.handle?.emit(failure);
    await waitUntil(() => replies.length === 1);
    expect(replies[0].metadata).toMatchObject({ isError: true, presentation });
    // The user's message stays in the conversation, so nothing has to be typed again.
    expect((await store.loadMainAgentState()).messages).toMatchObject([{ role: "user", text: "hi" }, { role: "assistant", presentation }]);

    const session = await supervisor.create(context("fix it"));
    pickleRuntime.handle?.emit(failure);
    await waitUntil(() => supervisor.get(session.id)?.status === "failed");
    expect((await store.loadAll()).find((entry) => entry.id === session.id)?.messages?.find((message) => message.kind === "agent_error")?.presentation).toEqual(presentation);
  });

  it("emits DSL-clean narration sentences before the final quick reply", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-narration-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const chunks: Array<{ contextId: string; text: string }> = [];
    const visualSentences: Array<{ text: string }> = [];
    const replies: Array<{ text: string; metadata: { didStreamNarration?: boolean } }> = [];
    supervisor.on("mainNarrationChunk", (chunk) => chunks.push(chunk));
    supervisor.on("mainVisualNarrationSegmentSentence", (sentence) => visualSentences.push(sentence));
    supervisor.on("quickReply", (_contextId, text, metadata) => replies.push({ text, metadata }));

    await supervisor.route({
      ...context("narrate this"),
      screenshots: [{
        id: "shot-narrate",
        label: "cursor screen",
        path: "/tmp/shot-narrate.jpg",
        screenId: "screen-narrate",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        screenshotWidthInPixels: 100,
        screenshotHeightInPixels: 100,
        isCursorScreen: true,
      }],
    });
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "먼저 저장하세요. [RECT: x=10 y=20 w=30 h=20] 다음 화면을 확인" });
    await waitUntil(() => chunks.length === 1);
    expect(chunks).toEqual([expect.objectContaining({ contextId: "context-narrate this", text: "먼저 저장하세요." })]);

    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "하세요." });
    // The visual segment's only sentence ends at the buffer edge with no following
    // whitespace, so it flushes when the turn terminates rather than mid-stream.
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => replies.length === 1);
    expect(chunks.map((chunk) => chunk.text)).toEqual(["먼저 저장하세요."]);
    expect(visualSentences.map((sentence) => sentence.text)).toEqual(["다음 화면을 확인하세요."]);
    expect(replies[0]).toEqual({ text: "먼저 저장하세요. 다음 화면을 확인하세요.", metadata: expect.objectContaining({ didStreamNarration: true }) });
  });

  it("strips disabled annotation DSL tags without emitting an overlay", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-dsl-annotation-disabled-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const annotationEvents: unknown[] = [];
    const quickReplies: string[] = [];
    supervisor.on("annotationOverlayRequested", (request) => annotationEvents.push(request));
    supervisor.on("quickReply", (_contextId, text) => quickReplies.push(text));
    await supervisor.setDisabledBuiltinTools(["picky_screen_overlay"]);
    await supervisor.route({
      ...context("annotation disabled"),
      screenshots: [{
        id: "shot-annotation-disabled",
        label: "cursor screen",
        path: "/tmp/shot-annotation-disabled.jpg",
        screenId: "screen-annotation-disabled",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        screenshotWidthInPixels: 100,
        screenshotHeightInPixels: 100,
        isCursorScreen: true,
      }],
    });

    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "여기입니다. [RECT: x=20 y=30 w=10 h=10]" });
    await settle();
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => quickReplies.length === 1);

    expect(annotationEvents).toEqual([]);
    expect(quickReplies).toEqual(["여기입니다."]);
  });

  it("keeps the live main session when a toggle only changes prompt content", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-toggle-prompt-only-"));
    const mainRuntime = new ManualRuntime();
    const published: Array<ReadonlySet<string>> = [];
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), {
      mainRuntime,
      // Screen overlay is prompt-gated, so the tool registry is identical either way.
      mainCustomToolsBuilder: () => [{ name: "read_picky_user_guide" } as never],
      onDisabledBuiltinToolsChanged: (disabled) => published.push(disabled),
    });
    await supervisor.route(context("첫 턴"));
    await waitUntil(() => mainRuntime.handle !== undefined);
    const handle = mainRuntime.handle;

    await supervisor.setDisabledBuiltinTools(["picky_screen_overlay"]);

    // The contract is re-sent every turn from the system prompt, so there is no reason to throw
    // away the conversation just to change prompt text.
    expect(mainRuntime.handle).toBe(handle);
    expect(mainRuntime.createCalls).toBe(1);
    expect(handle?.aborts).toBe(0);
    expect(published).toHaveLength(1);
    expect([...published[0]!]).toEqual(["picky_screen_overlay"]);
  });

  it("disposes the main session without a hidden resume when a toggle changes the custom tool registry", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-toggle-tool-registry-"));
    const mainRuntime = new ResumeTrackingRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), {
      mainRuntime,
      mainCustomToolsBuilder: (disabled) =>
        disabled.has("read_picky_user_guide") ? [] : [{ name: "read_picky_user_guide" } as never],
    });
    await supervisor.route(context("첫 턴"));
    await waitUntil(() => mainRuntime.handle !== undefined);
    const handle = mainRuntime.handle;

    await supervisor.setDisabledBuiltinTools(["read_picky_user_guide"]);

    // Pi resolves the tool registry when a handle is created, so this one still needs a reset.
    await waitUntil(() => handle?.disposes === 1);
    expect(mainRuntime.resumeCalls).toEqual([]);
    await expect(handle!.followUp({ text: "deferred cron input", imagePaths: [] })).rejects.toThrow(/disposed/);
  });

  it("carries a summary of the old main session into the session a tool registry change starts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-toggle-tool-registry-memo-"));
    const mainRuntime = new ResumeTrackingRuntime();
    const summarized: string[] = [];
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), {
      mainRuntime,
      mainCustomToolsBuilder: (disabled) =>
        disabled.has("read_picky_user_guide") ? [] : [{ name: "read_picky_user_guide" } as never],
      summarizeMainSessionFile: async (file) => {
        summarized.push(file);
        return "앞서 TOTP 약자를 물어봄";
      },
    });
    await supervisor.route(context("totp가 뭐의 약자야?"));
    await waitUntil(() => mainRuntime.handle !== undefined);
    const oldHandle = mainRuntime.handle!;
    oldHandle.emit({ type: "log", line: "pi session: /tmp/old-main-session.jsonl" });
    oldHandle.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.mainAgentSessionInfo().sessionFilePath === "/tmp/old-main-session.jsonl");

    await supervisor.setDisabledBuiltinTools(["read_picky_user_guide"]);
    await waitUntil(() => oldHandle.disposes === 1);
    await supervisor.route(context("아까 totp가 뭐랬지?"));
    await waitUntil(() => mainRuntime.handle !== oldHandle);

    expect(summarized).toEqual(["/tmp/old-main-session.jsonl"]);
    expect(mainRuntime.handle?.bootstrapInjections.at(-1)?.user).toContain("앞서 TOTP 약자를 물어봄");
  });

  it("resumes the stored main session when startup restores a tool the user turned off", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-restore-disabled-tools-"));
    const store = new SessionStore(dir);
    await store.saveMainAgentState({ sessionFilePath: "/tmp/main-pi-session.jsonl", cwd: "/tmp/project", messages: [] });
    const mainRuntime = new ToolRegistryRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), store, {
      mainRuntime,
      mainCustomToolsBuilder: (disabled) =>
        disabled.has("read_picky_user_guide") ? [] : [{ name: "read_picky_user_guide" } as never],
    });
    await supervisor.load();

    // The stored set is the one the last run ended with, so the session it left still fits it.
    await supervisor.setDisabledBuiltinTools(["read_picky_user_guide"], { restore: true });
    await supervisor.route(context("재시작 후 질문"));

    expect(mainRuntime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/main-pi-session.jsonl", cwd: "/tmp/project", sessionId: "picky" }]);
    expect(mainRuntime.registries.at(-1)).toEqual([]);
  });

  it("drops DSL overlays after the turn context is replaced", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-dsl-stale-context-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const annotationEvents: unknown[] = [];
    supervisor.on("annotationOverlayRequested", (request) => annotationEvents.push(request));
    const initialContext: PickyContextPacket = {
      ...context("initial DSL context"),
      screenshots: [{
        id: "shot-initial-dsl",
        label: "cursor screen",
        path: "/tmp/shot-initial-dsl.jpg",
        screenId: "screen-initial-dsl",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        screenshotWidthInPixels: 100,
        screenshotHeightInPixels: 100,
        isCursorScreen: true,
      }],
    };
    await supervisor.route(initialContext);

    // Mirror routeThroughMainAgent's context replacement while retaining the
    // active turn envelope, as can happen before a delayed old-turn tag emits.
    const replacement = { ...context("replacement DSL context"), screenshots: initialContext.screenshots };
    const internal = (supervisor as unknown as { mainAgent: { mainContext?: PickyContextPacket; mainContextGeneration: number } }).mainAgent;
    internal.mainContext = replacement;
    internal.mainContextGeneration += 1;
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "[RECT: x=20 y=30 w=10 h=10]" });
    await settle();

    expect(annotationEvents).toEqual([]);
  });

  it("derives screenshot pixel dimensions from image files when context metadata is missing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const imagePath = join(dir, "shot.jpg");
    const jpegHeader = Buffer.from([
      0xff, 0xd8,
      0xff, 0xe0, 0x00, 0x10,
      0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
      0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x3b, 0x05, 0x00, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
    ]);
    await writeFile(imagePath, jpegHeader);

    const supervisor = await makeSupervisor();
    await supervisor.create({
      ...context("point here"),
      screenshots: [{ id: "shot-3", label: "screen 3", path: imagePath, screenId: "screen3", bounds: { x: 0, y: 0, width: 1728, height: 1117 } }],
    });

    const result = await supervisor.requestPointerOverlay({ screenId: "screen3", x: 405, y: 180 });

    expect(result.request).toMatchObject({
      x: 405,
      y: 180,
      screenshotSize: { width: 1280, height: 827 },
      screenBounds: { x: 0, y: 0, width: 1728, height: 1117 },
    });
  });

  it("does not append pointer hints to visible Pickle prompts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new RecordingRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();

    await supervisor.create(context("direct visual task"));
    await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate" });

    expect(runtime.creates[0].prompt.text).not.toContain("## Picky visual pointer overlay");
    expect(runtime.creates[0].prompt.text).not.toContain("sourceSessionId");
    expect(runtime.creates[1].prompt.text).toContain("# Picky Pickle task");
    expect(runtime.creates[1].prompt.text).not.toContain("## Picky visual pointer overlay");
    expect(runtime.creates[1].prompt.text).not.toContain("sourceSessionId");
  });

  it("uses the handoff cwd override for Pickle session metadata and runtime cwd", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new RecordingRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();

    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate", cwd: "  /tmp/override-project  " });

    expect(pickle.cwd).toBe("/tmp/override-project");
    expect(pickle.logs).toContain("Picky handoff cwd: /tmp/override-project");
    expect(runtime.creates[0].options.cwd).toBe("/tmp/override-project");
  });

  it("names the Pi session with an explicit handoff title but leaves context-derived titles to Pi", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new RecordingRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();

    await supervisor.createPickleFromHandoff(context("pickle request"), { title: "  어필리에이트 핫픽스  ", instructions: "Investigate", runtimeDefaults: { modelPattern: "openai-codex/gpt-6-astra" } });
    await supervisor.create(context("direct task"));

    expect(runtime.creates[0].options).toMatchObject({ sessionName: "어필리에이트 핫픽스", modelPattern: "openai-codex/gpt-6-astra" });
    expect(runtime.creates[1].options).not.toHaveProperty("sessionName");
  });

  it("routes Pickle-session follow-ups through the follow-up queue", async () => {
    const supervisor = await makeSupervisor();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    const result = await supervisor.followUp(pickle.id, "추가로 원인도 정리해줘", context("follow-up"));
    await waitUntil(() => supervisor.get(pickle.id)?.queuedFollowUps?.[0]?.text === "추가로 원인도 정리해줘");

    const updated = supervisor.get(pickle.id)!;
    expect(result.lastSummary).toBe("Follow-up queued");
    expect(updated.logs.some((line: string) => line === "follow-up: 추가로 원인도 정리해줘")).toBe(true);
    expect((updated.queuedFollowUps ?? []).map((item) => item.text)).toEqual(["추가로 원인도 정리해줘"]);
    expect(updated.queuedSteers ?? []).toEqual([]);
  });

  it("delivers a follow-up typed while a question is open as a reply the model reads before its next step", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-followup-cancel-ui-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("pending follow-up"));

    runtime.handle?.emit({ type: "extension_ui", waitsForInput: true, request: { id: "ui-follow", sessionId: session.id, method: "input", prompt: "Need input", createdAt: "2026-05-01T00:00:00.000Z" } });
    await waitUntil(() => supervisor.get(session.id)?.pendingExtensionUiRequest?.id === "ui-follow");
    let steersWhenAnswered: string[] | undefined;
    runtime.handle!.onAnswerExtensionUi = (handle) => { steersWhenAnswered = [...handle.steers]; };

    await supervisor.followUp(session.id, "continue instead");
    await settle();

    const updated = supervisor.get(session.id)!;
    expect(runtime.handle?.extensionUiAnswers).toEqual([{ requestId: "ui-follow", value: { cancelled: true, answeredInChat: true }, options: { ignoreUnknown: true } }]);
    expect(steersWhenAnswered).toEqual(["continue instead"]);
    expect(runtime.handle?.followUps).toEqual([]);
    expect(updated.pendingExtensionUiRequest).toBeUndefined();
    expect(updated.messages?.find((message) => message.id === "ui-follow")?.cancelledAt).toBeDefined();
  });

  it("keeps follow-up flowing when the pending extension UI dialog is already stale on the runtime side", async () => {
    // Regression for the case where supervisor.state.pendingExtensionUiRequest has
    // an id the bridge no longer knows about (turn completed, runtime resume,
    // timeout, etc.). Previously the cleanup call threw "Unknown extension UI
    // request" and supervisor.followUp surfaced it as command failed, so the
    // user's chat message disappeared without ever reaching the runtime.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-followup-stale-ui-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("pending stale follow-up"));

    runtime.handle?.emit({ type: "extension_ui", waitsForInput: true, request: { id: "ui-stale", sessionId: session.id, method: "confirm", prompt: "Confirm?", createdAt: "2026-05-01T00:00:00.000Z" } });
    await waitUntil(() => supervisor.get(session.id)?.pendingExtensionUiRequest?.id === "ui-stale");
    runtime.handle!.stalePendingRequestIds.add("ui-stale");

    await expect(supervisor.followUp(session.id, "continue anyway")).resolves.toBeDefined();
    await settle();

    const updated = supervisor.get(session.id)!;
    expect(runtime.handle?.extensionUiAnswers).toEqual([{ requestId: "ui-stale", value: { cancelled: true, answeredInChat: true }, options: { ignoreUnknown: true } }]);
    expect(updated.pendingExtensionUiRequest).toBeUndefined();
    expect(updated.messages?.find((message) => message.id === "ui-stale")?.cancelledAt).toBeDefined();
    expect(runtime.handle?.steers).toContain("continue anyway");
  });

  it("clears a pending extension UI request when the runtime dialog is cancelled", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-cancelled-pending-ui-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("cancelled pending ui"));

    runtime.handle?.emit({ type: "extension_ui", waitsForInput: true, request: { id: "ui-timeout", sessionId: session.id, method: "confirm", prompt: "Confirm?", createdAt: "2026-05-01T00:00:00.000Z" } });
    await waitUntil(() => supervisor.get(session.id)?.status === "waiting_for_input" && supervisor.get(session.id)?.pendingExtensionUiRequest?.id === "ui-timeout");

    runtime.handle?.emit({ type: "extension_ui_cancelled", requestId: "ui-timeout" });
    await waitUntil(() => supervisor.get(session.id)?.status === "running" && supervisor.get(session.id)?.pendingExtensionUiRequest === undefined);

    const updated = supervisor.get(session.id)!;
    expect(updated.status).toBe("running");
    expect(updated.pendingExtensionUiRequest).toBeUndefined();
    expect(updated.lastSummary).toBe("Extension UI cancelled");
    expect(updated.messages?.find((message) => message.id === "ui-timeout")?.cancelledAt).toBeDefined();
  });

  it("clears a pending extension UI request when the runtime turn completes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-pending-ui-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("terminal pending ui"));

    runtime.handle?.emit({ type: "extension_ui", waitsForInput: true, request: { id: "ui-terminal", sessionId: session.id, method: "confirm", prompt: "Confirm?", createdAt: "2026-05-01T00:00:00.000Z" } });
    await waitUntil(() => supervisor.get(session.id)?.pendingExtensionUiRequest?.id === "ui-terminal" && supervisor.get(session.id)?.messages?.some((message) => message.id === "ui-terminal") === true);

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: "done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed" && supervisor.get(session.id)?.pendingExtensionUiRequest === undefined);

    const updated = supervisor.get(session.id)!;
    expect(updated.status).toBe("completed");
    expect(updated.pendingExtensionUiRequest).toBeUndefined();
    expect(updated.messages?.find((message) => message.id === "ui-terminal")?.cancelledAt).toBeDefined();
  });

  it("queues a chat reply before closing the open question it answers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-steer-cancel-ui-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("pending steer"));

    runtime.handle?.emit({ type: "extension_ui", waitsForInput: true, request: { id: "ui-steer", sessionId: session.id, method: "input", prompt: "Need input", createdAt: "2026-05-01T00:00:00.000Z" } });
    await waitUntil(() => supervisor.get(session.id)?.pendingExtensionUiRequest?.id === "ui-steer");

    let steersWhenAnswered: string[] | undefined;
    runtime.handle!.onAnswerExtensionUi = (handle) => { steersWhenAnswered = [...handle.steers]; };

    await supervisor.steer(session.id, "do this instead");

    const updated = supervisor.get(session.id)!;
    // The reply is queued before the form closes, so Pi hands it to the model right after the tool result.
    expect(steersWhenAnswered).toEqual(["do this instead"]);
    expect(runtime.handle?.extensionUiAnswers).toEqual([{ requestId: "ui-steer", value: { cancelled: true, answeredInChat: true }, options: { ignoreUnknown: true } }]);
    expect(updated.pendingExtensionUiRequest).toBeUndefined();
    expect(updated.messages?.find((message) => message.id === "ui-steer")?.cancelledAt).toBeDefined();
    expect(runtime.handle?.interrupts).toEqual([]);
    expect(runtime.handle?.steers).toEqual(["do this instead"]);
  });

  describe("input that is not a chat reply to an open question", () => {
    async function sessionWithOpenQuestion(name: string) {
      const dir = await mkdtemp(join(tmpdir(), `picky-agentd-${name}-`));
      const runtime = new ManualRuntime();
      const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
      await supervisor.load();
      const session = await supervisor.create(context(name));
      runtime.handle?.emit({ type: "extension_ui", waitsForInput: true, request: { id: `ui-${name}`, sessionId: session.id, method: "askUserQuestion", createdAt: "2026-05-01T00:00:00.000Z" } });
      await waitUntil(() => supervisor.get(session.id)?.pendingExtensionUiRequest?.id === `ui-${name}`);
      const steersWhenAnswered: string[][] = [];
      runtime.handle!.onAnswerExtensionUi = (handle) => { steersWhenAnswered.push([...handle.steers]); };
      return { runtime, supervisor, session, steersWhenAnswered };
    }

    it("closes the question before a slash command runs", async () => {
      const { runtime, supervisor, session, steersWhenAnswered } = await sessionWithOpenQuestion("slash-question");

      await supervisor.steer(session.id, "/skill:review");

      expect(steersWhenAnswered).toEqual([[]]);
      expect(runtime.handle?.extensionUiAnswers).toEqual([{ requestId: "ui-slash-question", value: { cancelled: true }, options: { ignoreUnknown: true } }]);
      expect(runtime.handle?.steers).toEqual(["/skill:review"]);
    });

    it("closes the question as a plain dismissal when an input handler consumed the text", async () => {
      const { runtime, supervisor, session } = await sessionWithOpenQuestion("consumed-question");
      runtime.handle!.steerOutcome = { handledSynchronously: false };

      await supervisor.steer(session.id, ">> run the tests");

      expect(runtime.handle?.extensionUiAnswers).toEqual([{ requestId: "ui-consumed-question", value: { cancelled: true }, options: { ignoreUnknown: true } }]);
      expect(supervisor.get(session.id)?.pendingExtensionUiRequest).toBeUndefined();
    });

    it("closes the question when the reply could not be delivered", async () => {
      const { runtime, supervisor, session } = await sessionWithOpenQuestion("failed-question");
      runtime.handle!.onSteer = () => { throw new Error("runtime refused"); };

      await expect(supervisor.steer(session.id, "the second option")).rejects.toThrow("runtime refused");

      expect(runtime.handle?.extensionUiAnswers).toEqual([{ requestId: "ui-failed-question", value: { cancelled: true }, options: { ignoreUnknown: true } }]);
      expect(supervisor.get(session.id)?.pendingExtensionUiRequest).toBeUndefined();
    });

    it("keeps a pull request hand-off a follow-up that does not answer the question", async () => {
      const { runtime, supervisor, session } = await sessionWithOpenQuestion("handoff-question");

      await supervisor.followUp(session.id, "New review on PR #140", { ...context("handoff"), source: "system" });
      await waitUntil(() => runtime.handle?.followUps.some((prompt) => prompt.text === "New review on PR #140") === true);

      expect(runtime.handle?.extensionUiAnswers).toEqual([{ requestId: "ui-handoff-question", value: { cancelled: true }, options: { ignoreUnknown: true } }]);
      expect(runtime.handle?.steers).toEqual([]);
    });
  });

  it("keeps a delivered chat reply sent when closing the question fails afterwards", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-close-fails-after-reply-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("close fails"));
    runtime.handle?.emit({ type: "extension_ui", waitsForInput: true, request: { id: "ui-close-fails", sessionId: session.id, method: "askUserQuestion", createdAt: "2026-05-01T00:00:00.000Z" } });
    await waitUntil(() => supervisor.get(session.id)?.pendingExtensionUiRequest?.id === "ui-close-fails");
    runtime.handle!.onAnswerExtensionUi = () => { throw new Error("disk full"); };

    await expect(supervisor.steer(session.id, "the second option")).resolves.toBeDefined();

    expect(runtime.handle?.steers).toEqual(["the second option"]);
    expect(supervisor.get(session.id)?.logs.some((line: string) => line.endsWith("the second option"))).toBe(true);
  });

  it("prefers the runtime status finalAnswer over the streamed accumulator so reports do not include intermediate ReAct turns", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("multi-turn"), { title: "멀티턴 조사", instructions: "Investigate" });

    runtime.handle?.emit({ type: "assistant_delta", delta: "조사 중입니다." });
    runtime.handle?.emit({ type: "assistant_delta", delta: "계속 조사 중입니다." });
    runtime.handle?.emit({ type: "assistant_delta", delta: "최종 답변입니다." });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: "최종 답변입니다." });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed" && supervisor.get(pickle.id)?.finalAnswer === "최종 답변입니다.");

    const completed = supervisor.get(pickle.id)!;
    expect(completed.status).toBe("completed");
    expect(completed.finalAnswer).toBe("최종 답변입니다.");
    expect(completed.finalAnswer).not.toContain("조사 중입니다.");
  });

  it("marks completed Pickle sessions as running when they are steered", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "assistant_delta", delta: "조사 완료입니다." });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed" && supervisor.get(pickle.id)?.finalAnswer === "조사 완료입니다.");

    expect(supervisor.get(pickle.id)?.status).toBe("completed");
    expect(supervisor.get(pickle.id)?.finalAnswer).toBe("조사 완료입니다.");

    const updated = await supervisor.steerPickleSession(pickle.id, "추가로 원인도 정리해줘");

    expect(runtime.handle?.steers).toEqual(["추가로 원인도 정리해줘"]);
    expect(updated.status).toBe("running");
    expect(updated.finalAnswer).toBeUndefined();
    expect(updated.lastSummary).toBe("Steering message sent");
  });

  it("restores a terminal Pickle session if runtime steer throws during revival", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-steer-error-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "assistant_delta", delta: "조사 완료입니다." });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed");
    const completed = supervisor.get(pickle.id)!;
    runtime.handle!.onSteer = () => { throw new Error("Pi SDK steer failed"); };

    await expect(supervisor.steerPickleSession(pickle.id, "다시 시도해줘")).rejects.toThrow("Pi SDK steer failed");

    expect(supervisor.get(pickle.id)).toMatchObject({
      status: completed.status,
      lastSummary: completed.lastSummary,
      finalAnswer: completed.finalAnswer,
    });
  });

  it("passes follow-up context and screenshot image paths to the runtime", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-follow-up-context-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    const followUpContext: PickyContextPacket = {
      ...context("look here"),
      id: "context-follow-up-visual",
      selectedText: "selected follow-up snippet",
      screenshots: [
        { id: "screenshot-1", label: "Main display", path: "/tmp/picky-follow-up.png", screenId: "main", isCursorScreen: true },
      ],
    };

    await supervisor.followUp(session.id, "use this screenshot", followUpContext);

    expect(runtime.handle?.followUps).toHaveLength(1);
    expect(runtime.handle?.followUps[0]?.text).toContain("## User follow-up\n- Source: text\n\nuse this screenshot");
    expect(runtime.handle?.followUps[0]?.text).toContain("## Captured context");
    expect(runtime.handle?.followUps[0]?.text).toContain("selected follow-up snippet");
    expect(runtime.handle?.followUps[0]?.imagePaths).toEqual(["/tmp/picky-follow-up.png"]);
  });

  it("passes steer context and screenshot image paths to the runtime", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    const steerContext: PickyContextPacket = {
      ...context("look here"),
      id: "context-steer-visual",
      selectedText: "selected snippet",
      screenshots: [
        { id: "screenshot-1", label: "Main display", path: "/tmp/picky-steer.png", screenId: "main", isCursorScreen: true },
      ],
    };

    await supervisor.steer(session.id, "use this screenshot", steerContext);

    expect(runtime.handle?.steerPrompts).toHaveLength(1);
    expect(runtime.handle?.steerPrompts[0]?.text).toContain("## User steering instruction\n- Source: text\n\nuse this screenshot");
    expect(runtime.handle?.steerPrompts[0]?.text).toContain("## Captured context");
    expect(runtime.handle?.steerPrompts[0]?.text).toContain("selected snippet");
    expect(runtime.handle?.steerPrompts[0]?.imagePaths).toEqual(["/tmp/picky-steer.png"]);
  });

  // Regression for the `/diff-review` (and any other Pi `pi.registerCommand` slash command) HUD
  // spinner: PiSdkRuntimeSession.maybeEmitImmediateCompletion synthesizes a `completed` runtime
  // status when Pi handles a slash command synchronously inside `session.prompt()`, and reports
  // back via `RuntimeSteerResult.handledSynchronously`. Previously `steer()` then unconditionally
  // re-patched to `running`, leaving the HUD card stuck on the loading state forever.
  it("keeps a Pickle session terminal when steer reports handledSynchronously (slash command)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "assistant_delta", delta: "조사 완료입니다." });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();
    expect(supervisor.get(pickle.id)?.status).toBe("completed");

    // Replay PiSdkRuntimeSession's behaviour for slash commands: signal `handledSynchronously` and
    // (optionally) the synthetic `completed` status emit. The supervisor must NOT then resurrect
    // the session into `running`.
    runtime.handle!.steerOutcome = { handledSynchronously: true };

    const updated = await supervisor.steerPickleSession(pickle.id, "/diff-review");

    expect(runtime.handle?.steers).toEqual(["/diff-review"]);
    expect(updated.status).toBe("completed");
    expect(updated.lastSummary).not.toBe("Steering message sent");
    expect(updated.logs).toContain("steer: /diff-review");
  });

  it("keeps a running Pickle session running when /name renames its Picky metadata", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "status", status: "running", summary: "Still working" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "running" && supervisor.get(pickle.id)?.lastSummary === "Still working");
    expect(supervisor.get(pickle.id)?.status).toBe("running");
    expect(supervisor.get(pickle.id)?.lastSummary).toBe("Still working");

    // The Pickle name is Picky metadata, so `/name` never reaches Pi and never ends the turn.
    const updated = await supervisor.steerPickleSession(pickle.id, "/name 새 세션 이름");

    expect(updated.status).toBe("running");
    expect(runtime.handle?.steers).toEqual([]);
    expect(supervisor.get(pickle.id)?.status).toBe("running");
    expect(supervisor.get(pickle.id)?.title).toBe("새 세션 이름");
    expect(supervisor.get(pickle.id)?.titleOrigin).toBe("user");
    expect(supervisor.get(pickle.id)?.lastSummary).toBe("Still working");
  });

  it("ignores a stale no-turn restore status after the session was cancelled", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-noturn-abort-race-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("slash restore"));

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Initial done", finalAnswer: "done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");
    await supervisor.steer(session.id, "/reload");
    await supervisor.abort(session.id);
    expect(supervisor.get(session.id)?.status).toBe("cancelled");

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Session renamed", noTurnRan: true, preserveSessionState: true });
    await settle();

    expect(supervisor.get(session.id)?.status).toBe("cancelled");
    expect(supervisor.get(session.id)?.lastSummary).toBe("Cancelled");
  });

  it("persists an image read as its own conversation message after the preceding reply text", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "이미지 확인", instructions: "Look at the screenshot" });

    runtime.handle?.emit({ type: "assistant_delta", delta: "스크린샷을 볼게요" });
    runtime.handle?.emit({ type: "tool", toolCallId: "read-1", name: "read", status: "running" });
    runtime.handle?.emit({ type: "tool", toolCallId: "read-1", name: "read", status: "succeeded", imagePath: "/tmp/screen.png", imageMimeType: "image/png" });
    runtime.handle?.emit({ type: "tool", toolCallId: "read-1", name: "read", status: "succeeded", imagePath: "/tmp/screen.png", imageMimeType: "image/png" });
    await waitUntil(() => supervisor.get(pickle.id)?.messages?.some((message) => message.toolImage) === true);

    const messages = supervisor.get(pickle.id)?.messages ?? [];
    const imageMessages = messages.filter((message) => message.toolImage);
    expect(imageMessages).toEqual([expect.objectContaining({
      kind: "system",
      toolImage: { toolCallId: "read-1", toolName: "read", path: "/tmp/screen.png", mimeType: "image/png" },
    })]);
    const replyIndex = messages.findIndex((message) => message.kind === "agent_text" && message.text === "스크린샷을 볼게요");
    expect(replyIndex).toBeGreaterThanOrEqual(0);
    expect(messages.indexOf(imageMessages[0]!)).toBeGreaterThan(replyIndex);

    const reloaded = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir));
    await reloaded.load();
    expect(reloaded.get(pickle.id)?.messages?.find((message) => message.toolImage)?.toolImage?.path).toBe("/tmp/screen.png");
  });

  it("resets the same Pickle card when /new replaces the underlying Pi session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "기존 작업", instructions: "Investigate the request" });
    const projectionMutations: PickySessionProjectionMutation[][] = [];
    supervisor.on("sessionProjectionTransaction", (_sessionId, _before, _after, mutations: readonly PickySessionProjectionMutation[]) => {
      projectionMutations.push([...mutations]);
    });

    runtime.handle?.emit({ type: "assistant_delta", delta: "기존 답변" });
    runtime.handle?.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running", preview: "old tool" });
    runtime.handle?.emit({ type: "tool", toolCallId: "tool-write", name: "write", status: "succeeded", filePath: "/tmp/old-report.md", fileExistedBefore: false });
    runtime.handle?.emit({
      type: "todo_state",
      todoState: {
        tasks: [{ id: "old-todo", content: "Old session task", status: "in_progress" }],
        updatedAt: "2026-07-14T01:00:00.000Z",
      },
    });
    await waitUntil(() => (supervisor.get(pickle.id)?.messages?.length ?? 0) > 0);
    await waitUntil(() => (supervisor.get(pickle.id)?.tools.length ?? 0) > 0);
    await waitUntil(() => supervisor.get(pickle.id)?.artifacts.length === 1);
    await waitUntil(() => supervisor.get(pickle.id)?.todoState?.tasks[0]?.id === "old-todo");
    expect(supervisor.get(pickle.id)?.lastRequest).toEqual({ source: "handoff", text: "Investigate the request" });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    expect(supervisor.get(pickle.id)?.messages?.length).toBeGreaterThan(0);
    expect(supervisor.get(pickle.id)?.tools.length).toBeGreaterThan(0);

    runtime.handle!.onFollowUp = (handle, prompt) => {
      if (prompt.text === "/new") void handle.newSession();
    };

    await supervisor.followUp(pickle.id, "/new");
    await waitForRuntimeEvents(supervisor, pickle.id);

    const updated = supervisor.get(pickle.id)!;
    expect(updated.id).toBe(pickle.id);
    expect(updated.title).toBe("New Pickle · project");
    expect(updated.status).toBe("waiting_for_input");
    expect(updated.lastSummary).toBe("Ready for instructions");
    expect(updated.messages).toEqual([]);
    expect(updated.logs).toEqual([]);
    expect(updated.tools).toEqual([]);
    expect(updated.artifacts).toEqual([]);
    expect(updated.changedFiles).toEqual([]);
    expect(updated.todoState).toBeUndefined();
    expect(updated.activitySummary).toEqual({ read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 });
    expect(updated.piSessionFilePath).toBe("/tmp/manual-new-session-1.jsonl");
    expect(updated.lastRequest).toBeUndefined();
    expect(JSON.parse(await readFile(join(dir, "sessions", `${pickle.id}.json`), "utf8"))).not.toHaveProperty("lastRequest");
    expect((await new SessionStore(dir).loadAll()).find((session) => session.id === pickle.id)?.lastRequest).toBeUndefined();

    const resetMutations = projectionMutations.find((mutations) => mutations.some((mutation) => mutation.type === "logsSet"));
    expect(resetMutations).toEqual(expect.arrayContaining([
      { type: "logsSet", logs: [] },
      { type: "toolsSet", tools: [] },
      { type: "artifactsSet", artifacts: [] },
      { type: "metaPatch", patch: expect.objectContaining({ lastRequest: null }) },
    ]));
  });

  it("emits empty collection replacements when /new replaces an already-empty session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-replaced-empty-collections-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("empty session replacement"));
    const projectionMutations: PickySessionProjectionMutation[][] = [];
    supervisor.on("sessionProjectionTransaction", (_sessionId, _before, _after, mutations: readonly PickySessionProjectionMutation[]) => {
      projectionMutations.push([...mutations]);
    });

    await runtime.handle!.newSession();
    await waitUntil(() => projectionMutations.some((mutations) => mutations.some((mutation) => mutation.type === "logsSet")));

    const resetMutations = projectionMutations.find((mutations) => mutations.some((mutation) => mutation.type === "logsSet"));
    expect(resetMutations).toEqual(expect.arrayContaining([
      { type: "logsSet", logs: [] },
      { type: "toolsSet", tools: [] },
      { type: "artifactsSet", artifacts: [] },
    ]));
    expect(supervisor.get(session.id)?.logs).toEqual([]);
    expect(supervisor.get(session.id)?.tools).toEqual([]);
    expect(supervisor.get(session.id)?.artifacts).toEqual([]);
  });

  it("clears subagent runs when /new replaces the underlying Pi session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-replaced-subagent-runs-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("subagent replacement"));
    const events: PickyAgentSession["subagentRuns"][] = [];
    supervisor.on("subagentRunsUpdated", (_sessionId, runs) => events.push(runs));

    runtime.handle!.emit({ type: "subagent_run_update", update: { runId: 1, agent: "worker", task: "Old run", status: "running" } });
    await waitUntil(() => events.length === 1);

    await runtime.handle!.newSession();
    await waitUntil(() => supervisor.get(session.id)?.status === "waiting_for_input");

    expect(supervisor.get(session.id)?.subagentRuns).toEqual([]);
  });

  it("resets live turn activity counters when /new replaces the underlying Pi session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-replaced-activity-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "기존 작업", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "tool", toolCallId: "tool-read", name: "read", status: "running", preview: "old file" });
    await waitUntil(() => supervisor.get(pickle.id)?.activitySummary?.read === 1);
    await runtime.handle!.newSession();
    await waitUntil(() => supervisor.get(pickle.id)?.status === "waiting_for_input");

    runtime.handle?.emit({ type: "tool", toolCallId: "tool-bash", name: "bash", status: "running", preview: "ls" });
    await waitUntil(() => supervisor.get(pickle.id)?.activitySummary?.bash === 1);

    expect(supervisor.get(pickle.id)?.activitySummary).toEqual({ read: 0, bash: 1, edit: 0, write: 0, thinking: 0, other: 0 });
  });

  it("does not let in-flight old tool activity reappear after /new replaces the Pi session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-replaced-activity-race-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "기존 작업", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "tool", toolCallId: "tool-read-race", name: "read", status: "running", preview: "old file" });
    await runtime.handle!.newSession();
    await waitForRuntimeEvents(supervisor, pickle.id);

    expect(supervisor.get(pickle.id)?.activitySummary).toEqual({ read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 });
    expect(supervisor.get(pickle.id)?.tools).toEqual([]);
  });

  it("drops stale no-turn state restores when /new replaces the underlying Pi session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-replaced-restore-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "기존 작업", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "assistant_delta", delta: "기존 답변" });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed");
    // A no-turn slash command that still reaches Pi; `/name` is now Picky metadata and never
    // records a restore, so it cannot cover the stale-restore invariant.
    await supervisor.steerPickleSession(pickle.id, "/reload");

    await runtime.handle!.newSession();
    await waitUntil(() => supervisor.get(pickle.id)?.status === "waiting_for_input" && supervisor.get(pickle.id)?.messages?.length === 0);

    expect(supervisor.get(pickle.id)).toMatchObject({
      status: "waiting_for_input",
      lastSummary: "Ready for instructions",
      finalAnswer: undefined,
      messages: [],
    });
  });

  it("routes /compact ahead of steer prompt handling and omits the command receipt", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "status", status: "running", summary: "Still working" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "running");
    runtime.handle!.isStreaming = true;

    await supervisor.steer(pickle.id, "/compact focus on current changes", context("screen context must not wrap the command"));
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed" && supervisor.get(pickle.id)?.lastSummary === "Session compacted");

    expect(runtime.handle!.aborts).toBe(1);
    expect(runtime.handle!.compactCalls).toEqual(["focus on current changes"]);
    expect(runtime.handle!.steerPrompts).toEqual([]);
    expect(runtime.handle!.followUps).toEqual([]);
    expect(commandReceipts(supervisor.get(pickle.id))).toEqual([]);
    expect(userTexts(supervisor.get(pickle.id))).not.toContain("/compact focus on current changes");
    expect(supervisor.get(pickle.id)?.status).toBe("completed");
    expect((supervisor.get(pickle.id)?.messages ?? []).some((message) => message.kind === "system" && message.text === "Session compacted")).toBe(true);
  });

  it("shows manual compaction for a cancelled session and restores its cancelled state", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });
    const statusTransitions: string[] = [];
    supervisor.on("sessionMeta", (session: PickyAgentSession) => {
      if (session.id === pickle.id) statusTransitions.push(`${session.status}:${session.lastSummary}`);
    });

    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "cancelled");
    expect(supervisor.get(pickle.id)?.status).toBe("cancelled");

    await supervisor.steer(pickle.id, "/compact focus on current changes");
    await waitUntil(() => supervisor.get(pickle.id)?.status === "cancelled" && supervisor.get(pickle.id)?.lastSummary === "Session compacted");

    const updated = supervisor.get(pickle.id)!;
    expect(runtime.handle!.compactCalls).toEqual(["focus on current changes"]);
    expect(statusTransitions).toContain("running:Compacting session…");
    expect(updated.status).toBe("cancelled");
    expect(updated.lastSummary).toBe("Session compacted");
    expect((updated.messages ?? []).some((message) => message.kind === "system" && message.text === "Session compacted")).toBe(true);
  });

  it("keeps a cancelled session running when queued input starts after manual compaction", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-compact-queue-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });
    let finishCompaction!: () => void;
    const compactionCanFinish = new Promise<void>((resolve) => { finishCompaction = resolve; });

    runtime.handle!.onCompact = async (handle) => {
      handle.isCompacting = true;
      handle.emit({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "manual" });
      await compactionCanFinish;
      handle.isCompacting = false;
      handle.emit({ type: "status", status: "running", summary: "Session compacted; continuing…", compactionCompleted: true, compactionReason: "manual" });
      handle.isStreaming = true;
      handle.emit({ type: "status", status: "running", summary: "Agent started" });
    };
    runtime.handle!.onSteer = (handle, prompt) => {
      if (!handle.isCompacting) return;
      handle.queuedSteerTexts.push(prompt.text);
      handle.emit({ type: "queue_update", steering: [...handle.queuedSteerTexts], followUp: [] });
    };

    runtime.handle!.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "cancelled");
    const compact = supervisor.steer(pickle.id, "/compact");
    await waitUntil(() => runtime.handle!.isCompacting);

    await supervisor.steer(pickle.id, "continue after compaction");
    finishCompaction();
    await compact;
    await waitForRuntimeEvents(supervisor, pickle.id);

    expect(supervisor.get(pickle.id)).toMatchObject({
      status: "running",
      lastSummary: "Agent started",
    });
  });

  it("ignores automatic compaction events while terminal manual compaction is active", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });
    let resolveCompact!: () => void;
    runtime.handle!.onCompact = () => new Promise<void>((resolve) => { resolveCompact = resolve; });

    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "cancelled");
    const compact = supervisor.steer(pickle.id, "/compact");
    await waitUntil(() => runtime.handle!.compactCalls.length === 1);

    runtime.handle?.emit({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "manual" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "running");

    // The automatic event is intentionally silent while manual compaction is
    // active, so no state mutation can signal its completion. Await the same
    // serialized runtime-event handler directly instead of guessing with a timer.
    const internals = supervisor as unknown as {
      applyRuntimeEvent(sessionId: string, event: RuntimeEvent): Promise<void>;
    };
    await internals.applyRuntimeEvent(pickle.id, { type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "threshold" });
    expect(supervisor.get(pickle.id)?.status).toBe("running");
    expect((supervisor.get(pickle.id)?.messages ?? []).some((message) => message.kind === "system" && message.text === "Session compacted")).toBe(false);

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "manual" });
    resolveCompact();
    await compact;
    await waitUntil(() => supervisor.get(pickle.id)?.status === "cancelled");
    expect((supervisor.get(pickle.id)?.messages ?? []).some((message) => message.kind === "system" && message.text === "Session compacted")).toBe(true);
  });

  it("ignores delayed manual compaction events after abort", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });
    runtime.handle!.onCompact = () => {};

    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "cancelled");
    await supervisor.steer(pickle.id, "/compact");
    await supervisor.abort(pickle.id);

    // Both late events must finish their serialized handling before asserting
    // that cancellation rejected them. They intentionally leave no state signal.
    const internals = supervisor as unknown as {
      applyRuntimeEvent(sessionId: string, event: RuntimeEvent): Promise<void>;
    };
    await internals.applyRuntimeEvent(pickle.id, { type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "manual" });
    await internals.applyRuntimeEvent(pickle.id, { type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "manual" });

    const updated = supervisor.get(pickle.id)!;
    expect(updated.status).toBe("cancelled");
    expect(updated.lastSummary).toBe("Cancelled");
    expect((updated.messages ?? []).some((message) => message.kind === "system" && message.text === "Session compacted")).toBe(false);
  });

  it("suppresses manual completion emitted while abort is settling", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });
    const statusTransitions: string[] = [];
    supervisor.on("session", (session: PickyAgentSession) => {
      if (session.id === pickle.id) statusTransitions.push(`${session.status}:${session.lastSummary}`);
    });
    let resolveCompact!: () => void;
    runtime.handle!.onCompact = () => new Promise<void>((resolve) => { resolveCompact = resolve; });

    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "cancelled");
    const compact = supervisor.steer(pickle.id, "/compact");
    await waitUntil(() => runtime.handle!.compactCalls.length === 1);
    runtime.handle?.emit({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "manual" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "running");

    const abort = supervisor.abort(pickle.id);
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "manual" });
    await abort;
    resolveCompact();
    await compact;

    const updated = supervisor.get(pickle.id)!;
    expect(updated.status).toBe("cancelled");
    expect((updated.messages ?? []).some((message) => message.kind === "system" && message.text === "Session compacted")).toBe(false);
    expect(statusTransitions).not.toContain("completed:Session compacted");
  });

  it("rejects duplicate terminal manual compaction while the first request is active", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });
    let resolveCompact!: () => void;
    runtime.handle!.onCompact = () => new Promise<void>((resolve) => { resolveCompact = resolve; });

    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "cancelled");
    const first = supervisor.steer(pickle.id, "/compact");
    await waitUntil(() => runtime.handle!.compactCalls.length === 1);
    runtime.handle?.emit({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "manual" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "running");
    expect(supervisor.get(pickle.id)?.status).toBe("running");

    await expect(supervisor.steer(pickle.id, "/compact")).rejects.toThrow("Manual compaction is already in progress");
    expect(runtime.handle!.compactCalls).toHaveLength(1);

    resolveCompact();
    await first;
  });

  it("blocks retry until an aborted terminal manual compaction settles", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });
    let resolveCompact!: () => void;
    runtime.handle!.onCompact = () => new Promise<void>((resolve) => { resolveCompact = resolve; });

    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "cancelled");
    const first = supervisor.steer(pickle.id, "/compact");
    await waitUntil(() => runtime.handle!.compactCalls.length === 1);
    await supervisor.abort(pickle.id);

    runtime.handle?.emit({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "manual" });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "manual" });
    await waitForRuntimeEvents(supervisor, pickle.id);
    await expect(supervisor.steer(pickle.id, "/compact")).rejects.toThrow("Manual compaction is already in progress");

    resolveCompact();
    await first;
    runtime.handle!.onCompact = undefined;
    await supervisor.steer(pickle.id, "/compact");
    await waitForRuntimeEvents(supervisor, pickle.id);

    expect(runtime.handle!.compactCalls).toHaveLength(2);
    expect(supervisor.get(pickle.id)?.status).toBe("cancelled");
  });

  it("restores failed state after terminal manual compaction", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "status", status: "failed", summary: "Initial failure" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "failed");
    await supervisor.steer(pickle.id, "/compact");
    await waitUntil(() => supervisor.get(pickle.id)?.status === "failed" && supervisor.get(pickle.id)?.lastSummary === "Session compacted");

    const updated = supervisor.get(pickle.id)!;
    expect(updated.status).toBe("failed");
    expect(updated.lastSummary).toBe("Session compacted");
    expect((updated.messages ?? []).some((message) => message.kind === "system" && message.text === "Session compacted")).toBe(true);
  });

  it("accepts only one same-tick terminal manual compaction request", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });
    let resolveCompact!: () => void;
    runtime.handle!.onCompact = () => new Promise<void>((resolve) => { resolveCompact = resolve; });

    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "cancelled");
    const outcomesPromise = Promise.allSettled([supervisor.steer(pickle.id, "/compact"), supervisor.steer(pickle.id, "/compact")]);
    await waitUntil(() => runtime.handle!.compactCalls.length === 1);
    resolveCompact();
    const outcomes = await outcomesPromise;

    expect(runtime.handle!.compactCalls).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
  });

  it("restores terminal state when Pi reports a reasonless manual compaction failure", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });
    let resolveCompact!: () => void;
    runtime.handle!.onCompact = () => new Promise<void>((resolve) => { resolveCompact = resolve; });

    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await settle();
    const compact = supervisor.steer(pickle.id, "/compact");
    await waitUntil(() => runtime.handle!.compactCalls.length === 1);

    runtime.handle?.emit({ type: "status", status: "failed", summary: "/compact failed: unavailable", noTurnRan: true });
    resolveCompact();
    await compact;

    const updated = supervisor.get(pickle.id)!;
    expect(updated.status).toBe("cancelled");
    expect(updated.lastSummary).toBe("/compact failed: unavailable");
  });

  it("shows /reload loading state and settles without an agent turn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "assistant_delta", delta: "조사 완료입니다." });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed" && supervisor.get(pickle.id)?.finalAnswer === "조사 완료입니다.");
    expect(supervisor.get(pickle.id)?.status).toBe("completed");

    runtime.handle!.onFollowUp = (handle, prompt) => {
      if (prompt.text === "/reload") {
        handle.emit({ type: "status", status: "running", summary: "Reloading Pi resources…" });
        handle.emit({ type: "status", status: "completed", summary: "Pi resources reloaded", noTurnRan: true });
      }
    };
    const resourcesReloaded: string[] = [];
    supervisor.on("resourcesReloaded", (sessionId) => resourcesReloaded.push(sessionId));

    await supervisor.followUp(pickle.id, "/reload");
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed" && supervisor.get(pickle.id)?.lastSummary === "Pi resources reloaded" && resourcesReloaded.includes(pickle.id));

    const updated = supervisor.get(pickle.id)!;
    expect(updated.status).toBe("completed");
    expect(updated.lastSummary).toBe("Pi resources reloaded");
    expect(resourcesReloaded).toEqual([pickle.id]);
    expect(userTexts(updated)).not.toContain("/reload");
  });

  it("restores the previous state when /reload is rejected before running", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "assistant_delta", delta: "조사 완료입니다." });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed" && supervisor.get(pickle.id)?.lastSummary === "조사 완료입니다.");
    expect(supervisor.get(pickle.id)?.lastSummary).toBe("조사 완료입니다.");

    runtime.handle!.onFollowUp = (handle, prompt) => {
      if (prompt.text === "/reload") {
        handle.emit({ type: "status", status: "completed", summary: "/reload is unavailable while the agent is running", noTurnRan: true, preserveSessionState: true });
      }
    };

    await supervisor.followUp(pickle.id, "/reload");
    await waitForRuntimeEvents(supervisor, pickle.id);

    const updated = supervisor.get(pickle.id)!;
    expect(updated.status).toBe("completed");
    expect(updated.lastSummary).toBe("조사 완료입니다.");
  });

  it("records a compact completion system message after automatic overflow compaction", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "status", status: "running", summary: "Compacting after context overflow…" });
    runtime.handle?.emit({ type: "status", status: "running", summary: "Compaction completed; retrying…", compactionCompleted: true, compactionReason: "overflow" });
    await waitUntil(() => {
      const updated = supervisor.get(pickle.id);
      return updated?.status === "running"
        && updated.lastSummary === "Compaction completed; retrying…"
        && (updated.messages ?? []).some((message) => message.kind === "system" && message.text === "Session compacted after context overflow");
    });

    const updated = supervisor.get(pickle.id)!;
    expect(updated.status).toBe("running");
    expect(updated.lastSummary).toBe("Compaction completed; retrying…");
    expect((updated.messages ?? []).some((message) => message.kind === "system" && message.text === "Session compacted after context overflow")).toBe(true);
  });

  it("ignores transient busy failures while an overflow-compacted Pickle continues", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "status", status: "running", summary: "Compacting after context overflow…", compactionStarted: true, compactionReason: "overflow" });
    runtime.handle?.emit({ type: "status", status: "running", summary: "Compaction completed; retrying…", compactionCompleted: true, compactionReason: "overflow" });
    await waitUntil(() => supervisor.get(pickle.id)?.lastSummary === "Compaction completed; retrying…");

    // A transient-busy status is intentionally ignored, so await the real
    // serialized handler instead of relying on a timer for a silent transition.
    const internals = supervisor as unknown as {
      applyRuntimeEvent(sessionId: string, event: RuntimeEvent): Promise<void>;
    };
    await internals.applyRuntimeEvent(pickle.id, { type: "status", status: "failed", summary: "Agent is already processing. Wait for completion before continuing." });

    expect(supervisor.get(pickle.id)?.status).toBe("running");
    expect(supervisor.get(pickle.id)?.messages?.some((message) => message.kind === "agent_error")).toBe(false);

    runtime.handle?.emit({ type: "assistant_delta", delta: "컴팩션 후 계속 진행했습니다." });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed");

    const updated = supervisor.get(pickle.id)!;
    expect(updated.status).toBe("completed");
    expect(updated.lastSummary).toBe("컴팩션 후 계속 진행했습니다.");
    expect((updated.messages ?? []).some((message) => message.kind === "agent_error")).toBe(false);
  });

  it("surfaces threshold compaction even when it starts after a completed turn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "context_usage", usage: { tokens: 184_000, contextWindow: 200_000, percent: 92 } });
    runtime.handle?.emit({ type: "assistant_delta", delta: "완료 답변" });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed" && supervisor.get(pickle.id)?.lastSummary === "완료 답변" && supervisor.get(pickle.id)?.contextUsage?.percent === 92);
    expect(supervisor.get(pickle.id)?.status).toBe("completed");
    expect(supervisor.get(pickle.id)?.lastSummary).toBe("완료 답변");
    expect(supervisor.get(pickle.id)?.contextUsage?.percent).toBe(92);

    runtime.handle?.emit({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "threshold" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "running" && supervisor.get(pickle.id)?.lastSummary === "Compacting session…");
    expect(supervisor.get(pickle.id)?.status).toBe("running");
    expect(supervisor.get(pickle.id)?.lastSummary).toBe("Compacting session…");

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "threshold" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed" && supervisor.get(pickle.id)?.lastSummary === "Session compacted");
    const updated = supervisor.get(pickle.id)!;
    expect(updated.status).toBe("completed");
    expect(updated.lastSummary).toBe("Session compacted");
    expect((updated.messages ?? []).some((message) => message.kind === "system" && message.text === "Session compacted")).toBe(true);
    // contextUsage tokens/percent must reset to null on compactionCompleted so the
    // Pickle header drops to "?%" instead of staying pinned on the stale 92% (the
    // post-compaction count is unknown until the next model response). The contextWindow
    // is preserved so the bar can still show the model's window size.
    expect(updated.contextUsage).toEqual({ tokens: null, contextWindow: 200_000, percent: null });
  });

  it("keeps the newest prompt cache expiry of an idle Pickle, persisted, without marking it recently updated", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed");
    const updatedAt = supervisor.get(pickle.id)!.updatedAt;

    const turn = Date.parse("2026-11-26T01:00:00.000Z");
    runtime.handle?.emit({ type: "prompt_cache", usedAt: turn, expiresAt: turn + 300_000, freeCompaction: true });
    // A cache warm after the turn moves the expiry, like a turn would.
    runtime.handle?.emit({ type: "prompt_cache", usedAt: turn + 270_000, expiresAt: turn + 570_000, freeCompaction: true });
    const expected = { usedAt: "2026-11-26T01:04:30.000Z", expiresAt: "2026-11-26T01:09:30.000Z", freeCompaction: true };
    await waitUntil(() => supervisor.get(pickle.id)?.promptCache?.expiresAt === expected.expiresAt);
    expect(supervisor.get(pickle.id)?.updatedAt).toBe(updatedAt);

    // A request that started earlier but finished later does not move it back.
    runtime.handle?.emit({ type: "prompt_cache", usedAt: turn + 10_000, expiresAt: turn + 310_000, freeCompaction: false });
    // Runtime events apply in order, so once this later one lands the stale write above was handled.
    runtime.handle?.emit({ type: "context_usage", usage: { tokens: 142_000, contextWindow: 200_000, percent: 71 } });
    await waitUntil(() => supervisor.get(pickle.id)?.contextUsage?.percent === 71);
    expect(supervisor.get(pickle.id)?.promptCache).toEqual(expected);
    expect((await store.loadReadOnly(pickle.id))?.promptCache).toEqual(expected);
  });

  it("records a compact failure system message after automatic threshold compaction fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "context_usage", usage: { tokens: 258_568, contextWindow: 272_000, percent: 95.06176470588235 } });
    await waitUntil(() => supervisor.get(pickle.id)?.contextUsage?.percent === 95.06176470588235);
    runtime.handle?.emit({ type: "status", status: "completed", summary: "작업 완료" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed");
    expect(supervisor.get(pickle.id)?.status).toBe("completed");

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Auto-compaction failed: Summarization failed: server overloaded", noTurnRan: true, compactionFailed: true, compactionReason: "threshold" });
    await waitUntil(() => {
      const updated = supervisor.get(pickle.id);
      return updated?.lastSummary === "Auto-compaction failed: Summarization failed: server overloaded"
        && (updated.messages ?? []).some((message) => message.kind === "system" && message.text?.startsWith("Auto-compaction failed") === true);
    });

    const updated = supervisor.get(pickle.id)!;
    expect(updated.status).toBe("completed");
    expect(updated.lastSummary).toBe("Auto-compaction failed: Summarization failed: server overloaded");
    expect(updated.contextUsage?.percent).toBe(95.06176470588235);
    expect((updated.messages ?? []).some((message) => message.kind === "system" && message.text?.startsWith("Auto-compaction failed") && message.text.includes("Summarization failed: server overloaded") && message.text.includes("258,568/272,000 tokens"))).toBe(true);
    expect((updated.messages ?? []).some((message) => message.kind === "agent_error")).toBe(false);
  });

  it("does not let late compaction completion resurrect a cancelled session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "cancelled");
    expect(supervisor.get(pickle.id)?.status).toBe("cancelled");

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "threshold" });
    await waitForRuntimeEvents(supervisor, pickle.id);
    const updated = supervisor.get(pickle.id)!;
    expect(updated.status).toBe("cancelled");
    expect((updated.messages ?? []).some((message) => message.kind === "system" && message.text === "Session compacted")).toBe(false);
  });

  it("keeps a successful /compact result visible when the Pickle is renamed afterwards", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "assistant_delta", delta: "조사 완료입니다." });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed" && supervisor.get(pickle.id)?.lastSummary === "조사 완료입니다.");
    expect(supervisor.get(pickle.id)?.lastSummary).toBe("조사 완료입니다.");

    runtime.handle!.onFollowUp = (handle, prompt) => {
      if (prompt.text === "/compact") {
        handle.emit({ type: "status", status: "running", summary: "Compacting session…" });
        handle.emit({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true });
      }
    };

    await supervisor.followUp(pickle.id, "/compact");
    await waitUntil(() => supervisor.get(pickle.id)?.lastSummary === "Session compacted");
    expect(supervisor.get(pickle.id)?.status).toBe("completed");
    expect(supervisor.get(pickle.id)?.lastSummary).toBe("Session compacted");
    expect((supervisor.get(pickle.id)?.messages ?? []).some((message) => message.kind === "system" && message.text === "Session compacted")).toBe(true);

    // `/name` renames Picky metadata in place, so the compaction result stays on screen.
    await supervisor.followUp(pickle.id, "/name 컴팩션 후 이름");

    expect(supervisor.get(pickle.id)?.status).toBe("completed");
    expect(supervisor.get(pickle.id)?.title).toBe("컴팩션 후 이름");
    expect(supervisor.get(pickle.id)?.lastSummary).toBe("Session compacted");
  });

  it("applies a Pi session rename that arrives while the Pickle is already completed", async () => {
    // Async-task Pickles aggregate a no-turn `/name` follow-up straight back to `completed`
    // before Pi's session_info_changed is handled, and Pi extensions may rename an idle
    // session at any time. The title must still follow Pi's session name.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed");

    runtime.handle?.emit({ type: "session_info", name: "유휴 중 바꾼 이름" });
    await waitUntil(() => supervisor.get(pickle.id)?.title === "유휴 중 바꾼 이름");

    expect(supervisor.get(pickle.id)?.title).toBe("유휴 중 바꾼 이름");
    expect(supervisor.get(pickle.id)?.status).toBe("completed");
  });

  it("keeps the terminal state of a completed Pickle when /name is sent as a follow-up", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "assistant_delta", delta: "조사 완료입니다." });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed" && supervisor.get(pickle.id)?.lastSummary === "조사 완료입니다.");
    expect(supervisor.get(pickle.id)?.status).toBe("completed");
    expect(supervisor.get(pickle.id)?.lastSummary).toBe("조사 완료입니다.");

    await supervisor.followUp(pickle.id, "/name 완료 세션 이름");

    // The name is Picky metadata: Pi receives no prompt and the finished turn stays as it was.
    expect(runtime.handle?.followUps).toEqual([]);
    expect(supervisor.get(pickle.id)?.status).toBe("completed");
    expect(supervisor.get(pickle.id)?.title).toBe("완료 세션 이름");
    expect(supervisor.get(pickle.id)?.lastSummary).toBe("조사 완료입니다.");
    expect(supervisor.get(pickle.id)?.finalAnswer).toBe("조사 완료입니다.");
  });

  it("preserves synchronous runtime tool events when steering a completed Pickle session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed");
    expect(supervisor.get(pickle.id)?.status).toBe("completed");

    runtime.handle!.onSteer = (handle) => {
      handle.emit({ type: "tool", toolCallId: "sync-tool", name: "bash", status: "running", preview: "sleep 10" });
    };

    const updated = await supervisor.steerPickleSession(pickle.id, "interrupt now");

    expect(updated.status).toBe("running");
    expect(updated.tools).toEqual([expect.objectContaining({ toolCallId: "sync-tool", name: "bash", status: "running", preview: "sleep 10" })]);
  });

  it("preserves synchronous runtime queue events when following up a completed Pickle session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();
    expect(supervisor.get(pickle.id)?.status).toBe("completed");

    runtime.handle!.onFollowUp = (handle) => {
      handle.emit({ type: "queue_update", steering: ["queued steer"], followUp: ["queued follow-up"] });
    };

    const updated = await supervisor.followUp(pickle.id, "continue");
    await waitUntil(() => (supervisor.get(pickle.id)?.queuedSteers ?? []).length === 1);

    expect(updated.status).toBe("running");
    expect(supervisor.get(pickle.id)?.queuedSteers?.map((item) => item.text)).toEqual(["queued steer"]);
    expect(supervisor.get(pickle.id)?.queuedFollowUps?.map((item) => item.text)).toEqual(["queued follow-up"]);
  });

  it("settles active tools when a session is aborted", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("abort active tool"));

    runtime.handle?.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running", preview: "sleep 60" });
    await settle();

    await supervisor.abort(session.id);

    const aborted = supervisor.get(session.id)!;
    expect(aborted.status).toBe("cancelled");
    expect(aborted.thinkingPreview).toBeUndefined();
    expect(aborted.tools[0]).toMatchObject({ status: "failed", preview: "Tool stopped because the session was cancelled." });
  });

  it("marks cancelled Pickle sessions as running when they are steered", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    await supervisor.abort(pickle.id);

    expect(supervisor.get(pickle.id)?.status).toBe("cancelled");

    const updated = await supervisor.steerPickleSession(pickle.id, "다시 진행해줘");

    expect(runtime.handle?.steers).toEqual(["다시 진행해줘"]);
    expect(updated.status).toBe("running");
    expect(updated.lastSummary).toBe("Steering message sent");
    expect(updated.logs).toContain("steer: 다시 진행해줘");
  });

  it("routes voice follow-up for a cancelled Pickle session through steer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    await supervisor.abort(pickle.id);

    const updated = await supervisor.followUp(pickle.id, "음성으로 다시 진행해줘", {
      ...context("voice follow-up"),
      source: "voice-follow-up",
    });

    expect(runtime.handle?.steers).toHaveLength(1);
    expect(runtime.handle?.steerPrompts[0]?.text).toContain("음성으로 다시 진행해줘");
    expect(runtime.handle?.followUps).toEqual([]);
    expect(updated.status).toBe("running");
  });

  it("waits for an in-flight abort before routing voice follow-up for a Pickle session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-voice-follow-up-during-abort-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });
    const handle = runtime.handle!;
    handle.isStreaming = true;
    let releaseAbort!: () => void;
    const abortGate = new Promise<void>((resolve) => { releaseAbort = resolve; });
    handle.abort = async () => {
      handle.aborts += 1;
      await abortGate;
      handle.isStreaming = false;
    };

    const aborting = supervisor.abort(pickle.id);
    await waitUntil(() => handle.aborts === 1);
    const following = supervisor.followUp(pickle.id, "음성으로 다시 진행해줘", {
      ...context("voice follow-up during abort"),
      source: "voice-follow-up",
    });
    await settle();

    expect(handle.followUps).toEqual([]);
    expect(handle.steers).toEqual([]);

    releaseAbort();
    await aborting;
    const updated = await following;

    expect(handle.steerPrompts[0]?.text).toContain("음성으로 다시 진행해줘");
    expect(handle.followUps).toEqual([]);
    expect(updated.status).toBe("running");
  });

  it("rejects cancelled Pickle-session follow-up calls", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    await supervisor.abort(pickle.id);

    await expect(supervisor.followUp(pickle.id, "follow-up 경로로 다시 진행")).rejects.toThrow(/Cannot follow up cancelled session/);
    expect(runtime.handle?.followUps).toEqual([]);
    expect(runtime.handle?.steers).toEqual([]);
  });

  it("clears stale cancelled Pickle-session output when a new steering turn starts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "assistant_delta", delta: "취소 전 부분 답변" });
    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await settle();

    expect(supervisor.get(pickle.id)?.status).toBe("cancelled");
    expect(supervisor.get(pickle.id)?.finalAnswer).toBe("취소 전 부분 답변");

    const resumed = await supervisor.steerPickleSession(pickle.id, "새로 다시 진행");

    expect(resumed.status).toBe("running");
    expect(resumed.finalAnswer).toBeUndefined();
    expect(resumed.thinkingPreview).toBeUndefined();

    runtime.handle?.emit({ type: "assistant_delta", delta: "재개 후 답변" });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    const completed = supervisor.get(pickle.id)!;
    expect(completed.status).toBe("completed");
    expect(completed.finalAnswer).toBe("재개 후 답변");
    expect(completed.finalAnswer).not.toContain("취소 전 부분 답변");
  });

  it("allows failed Pickle sessions to be steered back to running", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate the request" });

    runtime.handle?.emit({ type: "status", status: "failed", summary: "Failed" });
    await settle();

    const steered = await supervisor.steerPickleSession(pickle.id, "실패 세션 재개 시도");

    expect(runtime.handle?.steers).toEqual(["실패 세션 재개 시도"]);
    expect(steered.status).toBe("running");
    expect(steered.lastSummary).toBe("Steering message sent");
    expect(steered.thinkingPreview).toBeUndefined();
  });

  it("keeps the runtime failure summary instead of replacing it with partial streamed text", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("failure after partial output"));

    runtime.handle?.emit({ type: "assistant_delta", delta: "부분 출력만 스트리밍됨" });
    runtime.handle?.emit({ type: "status", status: "failed", summary: "Tool crashed before completion" });
    await settle();

    const failed = supervisor.get(session.id)!;
    expect(failed.status).toBe("failed");
    expect(failed.lastSummary).toBe("Tool crashed before completion");
  });

  it("reattaches cancelled persisted Pickle sessions from Pi session files before steering", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "cancelled-with-pi-file",
      title: "Cancelled Pickle",
      status: "cancelled",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Cancelled before restart",
      logs: ["Picky handoff: investigate", "pi session: /tmp/pi-session.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
      finalAnswer: "이전 취소 답변",
    });
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();

    expect(supervisor.isPickleSession("cancelled-with-pi-file")).toBe(true);
    expect(supervisor.get("cancelled-with-pi-file")?.status).toBe("cancelled");
    expect(supervisor.get("cancelled-with-pi-file")?.piSessionFilePath).toBe("/tmp/pi-session.jsonl");

    const updated = await supervisor.steerPickleSession("cancelled-with-pi-file", "재시작 후 다시 진행");

    expect(runtime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/pi-session.jsonl", cwd: "/tmp/project", sessionId: "cancelled-with-pi-file" }]);
    expect(runtime.handle?.steers).toEqual(["재시작 후 다시 진행"]);
    expect(updated.status).toBe("running");
    expect(updated.finalAnswer).toBeUndefined();
    expect(updated.lastSummary).toBe("Steering message sent");
    expect(updated.logs).toContain("runtime reattached from pi session: /tmp/pi-session.jsonl");
    expect(updated.piSessionFilePath).toBe("/tmp/pi-session.jsonl");
    expect(updated.logs).toContain("steer: 재시작 후 다시 진행");
  });

  it("stores Pi session file paths as explicit session metadata", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("capture pi session metadata"));

    runtime.handle?.emit({ type: "log", line: "pi session: /tmp/explicit-pi-session.jsonl" });
    await settle();

    const updated = supervisor.get(session.id);
    expect(updated?.piSessionFilePath).toBe("/tmp/explicit-pi-session.jsonl");
    expect(updated?.logs).toContain("pi session: /tmp/explicit-pi-session.jsonl");
  });

  it("stores only the front of thinking blocks for current work", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("think through the HUD"));

    runtime.handle?.emit({ type: "thinking_delta", delta: "I need to inspect\n" });
    runtime.handle?.emit({ type: "thinking_delta", delta: "the HUD current work state." });
    await waitUntil(() => supervisor.get(session.id)?.thinkingPreview === "I need to inspect the HUD current work state.");

    expect(supervisor.get(session.id)?.thinkingPreview).toBe("I need to inspect the HUD current work state.");

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(session.id)?.thinkingPreview === undefined);

    expect(supervisor.get(session.id)?.thinkingPreview).toBeUndefined();
  });

  it("persists thinking previews without broadcasting full sessions for large histories", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-thinking-preview-payload-"));
    const runtime = new ManualRuntime();
    const store = new SessionStore(dir);
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    const session = await supervisor.create(context("large thinking preview payload"));
    const current = supervisor.get(session.id)!;
    current.tools = Array.from({ length: 400 }, (_, index) => ({
      toolCallId: `tool-${index}`,
      name: "read",
      status: "succeeded" as const,
      preview: "x".repeat(240),
      argsPreview: "y".repeat(240),
      resultPreview: "z".repeat(240),
    }));
    const sessionEventBytes: number[] = [];
    supervisor.on("session", (emitted) => sessionEventBytes.push(Buffer.byteLength(JSON.stringify(emitted), "utf8")));

    runtime.handle?.emit({ type: "thinking_delta", delta: "inspect the large session" });
    await waitUntil(() => supervisor.get(session.id)?.thinkingPreview === "inspect the large session");

    expect(sessionEventBytes).toEqual([]);
    let restored: PickyAgentSession | undefined;
    await waitUntilAsync(async () => {
      restored = (await store.loadAll()).find((entry) => entry.id === session.id);
      return restored?.thinkingPreview === "inspect the large session";
    });
    await Promise.resolve();
    expect(sessionEventBytes).toEqual([]);
    expect(restored?.tools).toHaveLength(400);
  });

  it("persists a later thinking message and preview with one full session save", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-thinking-preview-single-save-"));
    const runtime = new ManualRuntime();
    const store = new SessionStore(dir);
    const saveSpy = vi.spyOn(store, "save");
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    const session = await supervisor.create(context("single thinking flush save"));

    runtime.handle?.emit({ type: "thinking_delta", delta: "inspect" });
    await waitUntilAsync(async () => {
      const restored = (await store.loadAll()).find((entry) => entry.id === session.id);
      return restored?.thinkingPreview === "inspect";
    });
    saveSpy.mockClear();
    const sessionEvents: PickyAgentSession[] = [];
    supervisor.on("session", (emitted) => sessionEvents.push(emitted));

    runtime.handle?.emit({ type: "thinking_delta", delta: " more" });
    let restored: PickyAgentSession | undefined;
    await waitUntilAsync(async () => {
      restored = (await store.loadAll()).find((entry) => entry.id === session.id);
      return restored?.thinkingPreview === "inspect more";
    });
    await Promise.resolve();

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(sessionEvents).toEqual([]);
    expect(restored?.messages?.at(-1)).toMatchObject({ kind: "agent_thinking", text: "inspect more" });
    expect(restored?.thinkingPreview).toBe("inspect more");
  });

  it("journals whitespace-only thinking without creating an empty preview", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-thinking-preview-whitespace-"));
    const runtime = new ManualRuntime();
    const store = new SessionStore(dir);
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    const session = await supervisor.create(context("whitespace thinking preview"));

    runtime.handle?.emit({ type: "thinking_delta", delta: "   \n" });
    let restored: PickyAgentSession | undefined;
    await waitUntilAsync(async () => {
      restored = (await store.loadAll()).find((entry) => entry.id === session.id);
      return restored?.messages?.some((message) => message.kind === "agent_thinking") === true;
    });

    expect(restored?.messages?.at(-1)).toMatchObject({ kind: "agent_thinking", text: "   \n" });
    expect(restored?.thinkingPreview).toBeUndefined();
  });

  it("restores persisted Pickle-session markers from handoff logs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const firstSupervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir));
    const pickle = await firstSupervisor.createPickleFromHandoff(context("persist pickle"), { title: "피클 유지", instructions: "Keep marker" });

    const secondSupervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir));
    await secondSupervisor.load();

    expect(secondSupervisor.isPickleSession(pickle.id)).toBe(true);
    expect(secondSupervisor.listPickleSessions().map((session) => session.id)).toEqual([pickle.id]);
  });

  it("restores Pickle-session markers from manual Pickle logs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "manual-pickle-marker",
      title: "Manual Pickle",
      status: "waiting_for_input",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
      logs: ["manual pickle: waiting for first instruction"],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });

    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();

    expect(supervisor.isPickleSession("manual-pickle-marker")).toBe(true);
    expect(supervisor.listPickleSessions().map((session) => session.id)).toEqual(["manual-pickle-marker"]);
  });

  it("restores Pickle-session markers from handoff cwd logs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "pickle-cwd-marker",
      title: "Pickle",
      status: "blocked",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["pi session: /tmp/pi-session.jsonl", "Picky handoff cwd: /tmp/project"],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });

    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();

    expect(supervisor.isPickleSession("pickle-cwd-marker")).toBe(true);
    expect(supervisor.listPickleSessions().map((session) => session.id)).toEqual(["pickle-cwd-marker"]);
  });

  it("migrates legacy agent_report messages instead of skipping persisted sessions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sessionsDir = join(dir, "sessions");
    await mkdir(sessionsDir, { recursive: true });
    await writeFile(join(sessionsDir, "legacy-report.json"), JSON.stringify({
      id: "legacy-report",
      title: "Legacy report",
      status: "completed",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["Picky handoff: investigate"],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [
        { id: "report-1", kind: "agent_report", createdAt: "2026-05-01T00:00:05.000Z", text: "legacy report body" },
      ],
    }));

    const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir));
    await supervisor.load();

    expect(supervisor.get("legacy-report")?.messages?.[0]?.kind).toBe("agent_text");
    expect(supervisor.isPickleSession("legacy-report")).toBe(true);
  });

  it("pins an idle Pi handoff as a completed Pickle session without starting runtime", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const supervisor = new SessionSupervisor(new ThrowingRuntime(), new SessionStore(dir));
    await supervisor.load();

    const pinnedContext = {
      ...context("pin completed source"),
      transcript: "## Source Pi session\n- CWD: /tmp/project\n- Session file: /tmp/source-pi-session.jsonl\n",
    };
    const pinned = await supervisor.pinPickleSession(pinnedContext, "Pinned source");

    expect(pinned.status).toBe("completed");
    expect(pinned.title).toBe("Pinned source");
    expect(pinned.lastSummary).toBe("Pinned completed Pi session");
    expect(pinned.finalAnswer).toMatch(/No Pickle run/);
    expect(pinned.notifyMainOnCompletion).toBe(false);
    expect(pinned.pinned).toBe(true);
    expect(pinned.logs).toContain("pi session: /tmp/source-pi-session.jsonl");
    expect(pinned.piSessionFilePath).toBe("/tmp/source-pi-session.jsonl");
    expect(pinned.logs.some((line) => line.startsWith("pi-extension handoff pin:"))).toBe(true);
    expect(supervisor.isPickleSession(pinned.id)).toBe(true);
  });

  it("imports the last source Pi turns when pinning an idle Pi handoff, matching HUD default window", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pinned-source-turns-"));
    const piSessionFile = join(dir, "source-pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "first prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "first answer" }], timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-05-01T00:00:03.000Z", message: { role: "user", content: "second prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "second answer" }], timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "u3", parentId: "a2", timestamp: "2026-05-01T00:00:05.000Z", message: { role: "user", content: "third prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a3", parentId: "u3", timestamp: "2026-05-01T00:00:06.000Z", message: { role: "assistant", content: [{ type: "text", text: "third answer" }], timestamp: 0 } }),
      JSON.stringify({ type: "custom", customType: "todo-write-overlay-state", id: "todo-state", parentId: "a3", data: { updatedAt: Date.parse("2026-05-01T00:00:06.500Z"), tasks: [{ id: "todo-1", content: "Continue in Picky", status: "in_progress", activeForm: "Continuing in Picky" }] } }),
      JSON.stringify({ type: "message", id: "u4", parentId: "todo-state", timestamp: "2026-05-01T00:00:07.000Z", message: { role: "user", content: "/handoff-to-picky pin this in Picky", timestamp: 0 } }),
    ].join("\n"));
    const supervisor = new SessionSupervisor(new ThrowingRuntime(), new SessionStore(dir));
    await supervisor.load();

    const pinned = await supervisor.pinPickleSession(contextWithPiSessionFile("pin completed source", piSessionFile), "Pinned source");

    expect(pinned.messages?.map((message) => ({ kind: message.kind, text: message.text, originatedBy: message.originatedBy }))).toEqual([
      { kind: "user_text", text: "first prompt", originatedBy: "pi_extension" },
      { kind: "agent_text", text: "first answer", originatedBy: undefined },
      { kind: "user_text", text: "second prompt", originatedBy: "pi_extension" },
      { kind: "agent_text", text: "second answer", originatedBy: undefined },
      { kind: "user_text", text: "third prompt", originatedBy: "pi_extension" },
      { kind: "agent_text", text: "third answer", originatedBy: undefined },
    ]);
    expect(pinned.lastSummary).toBe("third answer");
    expect(pinned.finalAnswer).toBe("third answer");
    expect(pinned.todoState).toEqual({
      updatedAt: "2026-05-01T00:00:06.500Z",
      tasks: [{ id: "todo-1", content: "Continue in Picky", status: "in_progress", activeForm: "Continuing in Picky" }],
    });
  });

  it("captures pi session file emitted via setTimeout(0) inside prewarm before patchMainState resolves", async () => {
    // Regression: pi 0.74 populates `runtime.session.sessionFile` synchronously inside
    // createHandle, so the runtime's reportDiagnostics emit (scheduled via setTimeout(0))
    // races with the supervisor's `await patchMainState({ cwd })` and used to land before
    // attachMainHandle subscribed. The fix attaches first; this test fails if attach
    // happens after the patch I/O.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-prewarm-race-"));
    const racingMain = new RacingPrewarmRuntime("/tmp/from-prewarm.jsonl");
    const supervisor = new SessionSupervisor(new ThrowingRuntime(), new SessionStore(dir), { mainRuntime: racingMain });
    const observed: Array<{ sessionFilePath?: string; cwd?: string }> = [];
    supervisor.on("mainAgentSessionInfo", (info: { sessionFilePath?: string; cwd?: string }) => observed.push(info));
    await supervisor.load();

    await supervisor.prewarmMainAgent("/tmp/project");
    await settle();

    expect(supervisor.mainAgentSessionInfo().sessionFilePath).toBe("/tmp/from-prewarm.jsonl");
    expect(observed.some((info) => info.sessionFilePath === "/tmp/from-prewarm.jsonl")).toBe(true);
  });

  it("does not notify Picky when a local Pi session is pinned", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(new ThrowingRuntime(), new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));
    await supervisor.load();

    await supervisor.pinPickleSession(context("pin completed source"), "Pinned source");

    expect(mainRuntime.prewarmCalls).toBe(0);
    expect(mainRuntime.handle?.followUps ?? []).toHaveLength(0);
    expect(replies).toEqual([]);
  });

  it("does not attach a prewarmed empty Pickle runtime after the session was cancelled", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-empty-pickle-abort-"));
    const runtime = new DeferredPrewarmRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { sessionIdFactory: () => "empty-pickle-abort" });
    await supervisor.load();

    const creating = supervisor.createEmptyPickleSession(context("manual pickle"));
    await waitForPendingPrewarm(runtime);
    await supervisor.abort("empty-pickle-abort");
    expect(supervisor.get("empty-pickle-abort")?.status).toBe("cancelled");

    runtime.resolvePendingPrewarm();
    const session = await creating;
    await settle();

    expect(session.status).toBe("cancelled");
    expect(supervisor.get("empty-pickle-abort")?.status).toBe("cancelled");
    expect(runtime.handle?.aborts).toBe(1);
    expect((supervisor as unknown as { runtimeHandles: Map<string, RuntimeSessionHandle> }).runtimeHandles.has("empty-pickle-abort")).toBe(false);
    expect(supervisor.get("empty-pickle-abort")?.logs).toEqual([]);
  });

  it("lets Pickle sessions opt out without replaying completed notifications", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate" });

    const disabled = await supervisor.setNotifyMainOnCompletion(pickle.id, false);
    sideRuntime.handle?.emit({ type: "assistant_delta", delta: "조사 완료" });
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(disabled.notifyMainOnCompletion).toBe(false);
    expect(mainRuntime.prewarmCalls).toBe(0);

    const enabled = await supervisor.setNotifyMainOnCompletion(pickle.id, true);
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Duplicate completed" });
    await settle();

    expect(enabled.notifyMainOnCompletion).toBe(true);
    expect(mainRuntime.prewarmCalls).toBe(0);

    await supervisor.followUp(pickle.id, "다시 확인해줘");
    sideRuntime.handle?.emit({ type: "assistant_delta", delta: "재조사 완료" });
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => mainRuntime.prewarmCalls === 1 && (mainRuntime.handle?.followUps.length ?? 0) === 1);

    expect(mainRuntime.prewarmCalls).toBe(1);
    expect(mainRuntime.handle?.followUps).toHaveLength(1);
    expect(mainRuntime.handle?.followUps[0].text).toContain("재조사 완료");
  });

  it("prefers the app completion bridge when a supervisor also owns the main runtime", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-primary-pickle-bridge-forward-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const forwarded: Array<{ sessionId: string }> = [];
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), {
      mainRuntime,
      forwardPickleCompletionToPrimary: async (request) => {
        forwarded.push({ sessionId: request.sessionId });
      },
    });
    await supervisor.load();
    await supervisor.route(context("primary main busy"));
    const prewarmCallsBeforeCompletion = mainRuntime.prewarmCalls;
    const pickle = await supervisor.createPickleFromHandoff(
      context("primary-local bridged pickle"),
      { title: "Primary-local Pickle", instructions: "Investigate", notifyMainOnCompletion: true },
    );

    sideRuntime.handle?.emit({ type: "assistant_delta", delta: "Primary-local answer" });
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => forwarded.length === 1);

    expect(forwarded).toEqual([{ sessionId: pickle.id }]);
    expect(mainRuntime.prewarmCalls).toBe(prewarmCallsBeforeCompletion);
  });

  it("forwards a macOS-only completion with its durable channel snapshot", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-macos-only-completion-"));
    const sideRuntime = new ManualRuntime();
    const forwarded: Array<{ notifyMainOnCompletion: boolean; notifyMacOSOnCompletion: boolean }> = [];
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), {
      forwardPickleCompletionToPrimary: async (request) => {
        forwarded.push({
          notifyMainOnCompletion: request.notifyMainOnCompletion,
          notifyMacOSOnCompletion: request.notifyMacOSOnCompletion,
        });
      },
    });
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(
      context("macOS-only pickle"),
      {
        title: "macOS-only Pickle",
        instructions: "Investigate",
        notifyMainOnCompletion: false,
        notifyMacOSOnCompletion: true,
      },
    );

    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => forwarded.length === 1);
    await supervisor.setNotifyMacOSOnCompletion(pickle.id, false);

    expect(forwarded).toEqual([{ notifyMainOnCompletion: false, notifyMacOSOnCompletion: true }]);
  });

  it("does not hold the Pickle's writes while the completion waits for a Host link that is not connected", async () => {
    // The forward can wait up to a minute for the Host's `pickleCompletion` link. The Pickle's own writes (a follow-up, a rename, an
    // archive, a lease return) must not queue behind that wait, and the completion must still reach the Host once the link is back.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-completion-wait-"));
    const sideRuntime = new ManualRuntime();
    const forwarded: string[] = [];
    let linkConnected!: () => void;
    const link = new Promise<void>((resolve) => { linkConnected = resolve; });
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), {
      forwardPickleCompletionToPrimary: async (request) => {
        await link;
        forwarded.push(request.completionId);
      },
    });
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("waits for the link"), { title: "Waiting", instructions: "Investigate", notifyMacOSOnCompletion: true });

    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(pickle.id)?.status === "completed");
    const completedRevision = supervisor.get(pickle.id)?.revision ?? 0;
    const settled = await Promise.race([
      supervisor.setNotifyMainOnCompletion(pickle.id, true).then(() => "landed"),
      new Promise<string>((resolve) => setTimeout(() => resolve("queued behind the completion"), 500)),
    ]);

    expect(settled).toBe("landed");
    expect(forwarded).toEqual([]);
    linkConnected();
    await waitUntil(() => forwarded.length === 1);
    // Built from the committed state, not from whatever the write that landed meanwhile changed.
    expect(forwarded).toEqual([`${pickle.id}:${completedRevision}`]);
  });

  it("forwards Pickle completion through the bridge when the supervisor has no main runtime", async () => {
    // Regression: per-Pickle child daemons removed the in-process mainRuntime, which silently
    // broke the bell-icon "Notify on completion" because `deliverPickleCompletionToMain` would
    // return from `preparePickyCompletionDelivery` without logging or calling anything. With
    // `forwardPickleCompletionToPrimary` wired, the prebuilt prompt is handed to the Picky app
    // bridge instead.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pickle-bridge-forward-"));
    const sideRuntime = new ManualRuntime();
    const forwarded: Array<{
      sessionId: string;
      prompt: string;
      cwd?: string;
      completionId: string;
      title: string;
      status: "completed";
      summary?: string;
      notifyMainOnCompletion: boolean;
      notifyMacOSOnCompletion: boolean;
    }> = [];
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), {
      forwardPickleCompletionToPrimary: async (request) => {
        forwarded.push(request);
      },
    });
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("bridged pickle"), { title: "Bridged Pickle", instructions: "Investigate" });
    await supervisor.setNotifyMainOnCompletion(pickle.id, true);

    sideRuntime.handle?.emit({ type: "assistant_delta", delta: "Bridged answer" });
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => forwarded.length === 1);

    expect(forwarded).toHaveLength(1);
    expect(forwarded[0].sessionId).toBe(pickle.id);
    expect(forwarded[0].prompt).toContain("Bridged answer");
    expect(forwarded[0].prompt).toContain(`Title: ${pickle.title}`);
    expect(forwarded[0].completionId).toBe(`${pickle.id}:${supervisor.get(pickle.id)?.revision}`);
    expect(forwarded[0].title).toBe(pickle.title);
    expect(forwarded[0].status).toBe("completed");
    expect(forwarded[0].notifyMainOnCompletion).toBe(true);
    expect(forwarded[0].notifyMacOSOnCompletion).toBe(false);
    // Once forwarded the supervisor must not double-notify on later terminal restatements.
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitForRuntimeEvents(supervisor, pickle.id);
    expect(forwarded).toHaveLength(1);
  });

  it("forwards a completion that asks for no channel when both bells are off, so the Host still learns the Pickle finished", async () => {
    // The Host ends the meeting actions a Pickle ran when the Pickle's completion reaches it (`MeetingService.pickleCompleted`).
    // A new Pickle's bells are off by default, and a completion kept here left such an action running for good.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pickle-bridge-off-"));
    const sideRuntime = new ManualRuntime();
    const forwarded: Array<{ sessionId: string; notifyMainOnCompletion: boolean; notifyMacOSOnCompletion: boolean }> = [];
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), {
      forwardPickleCompletionToPrimary: async (request) => {
        forwarded.push({ sessionId: request.sessionId, notifyMainOnCompletion: request.notifyMainOnCompletion, notifyMacOSOnCompletion: request.notifyMacOSOnCompletion });
      },
    });
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("silenced pickle"), { title: "Silenced", instructions: "Investigate" });
    await supervisor.setNotifyMainOnCompletion(pickle.id, false);

    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => forwarded.length === 1);
    // A terminal status stated again is the same completion.
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitForRuntimeEvents(supervisor, pickle.id);

    expect(forwarded).toEqual([{ sessionId: pickle.id, notifyMainOnCompletion: false, notifyMacOSOnCompletion: false }]);
  });

  it("forwards the completion of a handed-off Pickle whose first turn ends while its runtime is being attached, and keeps it completed", async () => {
    // The runtime starts the first prompt right after it is created, and a short turn (or a busy Mac) can end before the creation
    // has finished. The Host then never learned the Pickle finished, and the session was put back to running.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pickle-early-turn-"));
    const sideRuntime = new ManualRuntime();
    const create = sideRuntime.create.bind(sideRuntime);
    sideRuntime.create = async (prompt, options) => {
      const handle = await create(prompt, options) as ManualHandle;
      const subscribe = handle.subscribe.bind(handle);
      handle.subscribe = (listener) => {
        const unsubscribe = subscribe(listener);
        handle.emit({ type: "status", status: "completed", summary: "Completed" });
        return unsubscribe;
      };
      return handle;
    };
    const forwarded: string[] = [];
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), {
      forwardPickleCompletionToPrimary: async (request) => { forwarded.push(request.sessionId); },
    });
    await supervisor.load();

    const pickle = await supervisor.createPickleFromHandoff(context("short pickle"), { title: "Short", instructions: "Answer in one line" });
    await waitForRuntimeEvents(supervisor, pickle.id);

    expect(forwarded).toEqual([pickle.id]);
    expect(supervisor.get(pickle.id)?.status).toBe("completed");
  });

  it.each(["completed", "failed"] as const)("deliverMainAgentPickleCompletion keeps the Pickle completion reply kind when reporting %s", async (status) => {
    // Primary-daemon entrypoint for child-forwarded completions: builds no prompt itself,
    // tags the eventual quickReply as `pickleCompletion`, and lets the main handle complete
    // the turn asynchronously so the bridge ack does not block on the LLM.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pickle-primary-relay-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    const quickReplies: Array<{ contextId: string; text: string; replyKind?: string; sessionId?: string; isError?: boolean }> = [];
    supervisor.on("quickReply", (contextId, text, metadata = {}) => quickReplies.push({ contextId, text, replyKind: metadata.replyKind, sessionId: metadata.sessionId, isError: metadata.isError }));

    await supervisor.deliverMainAgentPickleCompletion("child-session-id", "Pickle finished prompt body", "/tmp/project");
    await waitUntil(() => mainRuntime.prewarmCalls === 1 && mainRuntime.handle?.followUps.length === 1);

    expect(mainRuntime.prewarmCalls).toBe(1);
    expect(mainRuntime.handle?.followUps).toHaveLength(1);
    expect(mainRuntime.handle?.followUps[0].text).toBe("Pickle finished prompt body");

    if (status === "completed") mainRuntime.handle?.emit({ type: "assistant_delta", delta: "피클이 끝났어요" });
    mainRuntime.handle?.emit({ type: "status", status, summary: status === "completed" ? "done" : "Completion report failed" });
    await waitUntil(() => quickReplies.length === 1);

    expect(quickReplies).toHaveLength(1);
    expect(quickReplies[0]).toMatchObject({ contextId: "child-session-id", replyKind: "pickleCompletion", sessionId: "child-session-id", isError: status === "failed" ? true : undefined });
    expect(quickReplies[0].text).toContain(status === "completed" ? "피클이 끝났어요" : "Completion report failed");
  });

  it("serializes simultaneous idle external completions before main-handle preparation", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-external-completion-idle-fifo-"));
    const runtime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    let releaseHandle!: (handle: RuntimeSessionHandle) => void;
    let markPreparationStarted!: () => void;
    const preparationStarted = new Promise<void>((resolve) => { markPreparationStarted = resolve; });
    const pendingHandle = new Promise<RuntimeSessionHandle>((resolve) => { releaseHandle = resolve; });
    mainRuntime.prewarm = async () => {
      markPreparationStarted();
      return pendingHandle;
    };
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    const quickReplies: Array<{ contextId: string; replyKind?: string }> = [];
    supervisor.on("quickReply", (contextId, _text, metadata = {}) => quickReplies.push({ contextId, replyKind: metadata.replyKind }));

    const first = supervisor.deliverMainAgentPickleCompletion({ sessionId: "child-first", completionId: "child-first:1", prompt: "first completion", status: "completed" });
    await preparationStarted;
    const second = supervisor.deliverMainAgentPickleCompletion({ sessionId: "child-second", completionId: "child-second:1", prompt: "second completion", status: "completed" });
    const handle = new ManualHandle("picky");
    releaseHandle(handle);
    await Promise.all([first, second]);

    // Both calls are accepted immediately by Pi's followUp queue. The first
    // reply stays attributed to the idle completion rather than the later one.
    expect(handle.followUps.map((prompt) => prompt.text)).toEqual(["first completion", "second completion"]);
    handle.emit({ type: "input_delivery", role: "user", text: "first completion", originatedBy: "internal", queueKind: "followUp" });
    handle.emit({ type: "assistant_delta", delta: "first reply" });
    handle.emit({ type: "status", status: "completed", summary: "done" });
    await waitUntil(() => quickReplies.length === 1);
    expect(quickReplies[0]).toMatchObject({ contextId: "child-first", replyKind: "pickleCompletion" });
  });

  it("waits for runtime followUp acceptance without waiting for the resulting turn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-external-completion-acceptance-"));
    const runtime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const handle = new ManualHandle("picky");
    let releasePrewarm!: () => void;
    let markPrewarmStarted!: () => void;
    const prewarmStarted = new Promise<void>((resolve) => { markPrewarmStarted = resolve; });
    const prewarmGate = new Promise<void>((resolve) => { releasePrewarm = resolve; });
    mainRuntime.prewarm = async () => {
      markPrewarmStarted();
      await prewarmGate;
      return handle;
    };
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    let releaseAcceptance!: () => void;
    const acceptanceGate = new Promise<void>((resolve) => { releaseAcceptance = resolve; });
    handle.onFollowUp = async () => { await acceptanceGate; };
    let settled = false;
    const delivery = supervisor.deliverMainAgentPickleCompletion({ sessionId: "child-acceptance", completionId: "child-acceptance:1", prompt: "accepted prompt", status: "completed" }).then(() => { settled = true; });
    await prewarmStarted;
    releasePrewarm();
    await waitUntil(() => handle.followUps.length === 1);
    expect(settled).toBe(false);
    releaseAcceptance();
    await delivery;
    expect(settled).toBe(true);
  });

  it("accepts simultaneous busy external completions and switches reply context on input_delivery FIFO", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-external-completion-busy-fifo-"));
    const runtime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    const quickReplies: Array<{ contextId: string; replyKind?: string }> = [];
    supervisor.on("quickReply", (contextId, _text, metadata = {}) => quickReplies.push({ contextId, replyKind: metadata.replyKind }));
    await supervisor.route(context("primary busy"));
    const mainHandle = mainRuntime.handle!;
    await Promise.all([
      supervisor.deliverMainAgentPickleCompletion({ sessionId: "child-a", completionId: "child-a:4", prompt: "first completion", status: "completed" }),
      supervisor.deliverMainAgentPickleCompletion({ sessionId: "child-b", completionId: "child-b:7", prompt: "second completion", status: "completed" }),
    ]);
    expect(mainHandle.followUps.map((prompt) => prompt.text)).toEqual(["first completion", "second completion"]);

    mainHandle.emit({ type: "input_delivery", role: "user", text: "first completion", originatedBy: "internal", queueKind: "followUp" });
    mainHandle.emit({ type: "assistant_delta", delta: "first reply" });
    mainHandle.emit({ type: "status", status: "completed", summary: "done" });
    await waitUntil(() => quickReplies.length === 1);
    expect(quickReplies[0]).toMatchObject({ contextId: "child-a", replyKind: "pickleCompletion" });

    mainHandle.emit({ type: "input_delivery", role: "user", text: "second completion", originatedBy: "internal", queueKind: "followUp" });
    mainHandle.emit({ type: "assistant_delta", delta: "second reply" });
    mainHandle.emit({ type: "status", status: "completed", summary: "done" });
    await waitUntil(() => quickReplies.length === 2);
    expect(quickReplies[1]).toMatchObject({ contextId: "child-b", replyKind: "pickleCompletion" });
  });

  it("returns a runtime acceptance failure and admits the later completion", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-external-completion-rejection-"));
    const runtime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    const quickReplies: Array<{ contextId: string; replyKind?: string }> = [];
    supervisor.on("quickReply", (contextId, _text, metadata = {}) => quickReplies.push({ contextId, replyKind: metadata.replyKind }));
    await supervisor.route(context("primary busy"));
    const mainHandle = mainRuntime.handle!;
    mainHandle.onFollowUp = async (_handle, prompt) => {
      if (prompt.text === "rejected completion") throw new Error("runtime rejected completion");
    };

    const rejected = supervisor.deliverMainAgentPickleCompletion({ sessionId: "child-rejected", completionId: "child-rejected:1", prompt: "rejected completion", status: "completed" });
    const later = supervisor.deliverMainAgentPickleCompletion({ sessionId: "child-later", completionId: "child-later:1", prompt: "later completion", status: "completed" });
    await expect(rejected).rejects.toThrow("runtime rejected completion");
    await later;
    expect(mainHandle.followUps.map((prompt) => prompt.text)).toEqual(["rejected completion", "later completion"]);

    mainHandle.emit({ type: "input_delivery", role: "user", text: "later completion", originatedBy: "internal", queueKind: "followUp" });
    mainHandle.emit({ type: "assistant_delta", delta: "later reply" });
    mainHandle.emit({ type: "status", status: "completed", summary: "done" });
    await waitUntil(() => quickReplies.length === 1);
    expect(quickReplies[0]).toMatchObject({ contextId: "child-later", replyKind: "pickleCompletion" });
  });

  it("shares an in-flight duplicate rejection and permits a later retry", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-external-completion-duplicate-rejection-"));
    const runtime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    await supervisor.route(context("primary busy"));
    const mainHandle = mainRuntime.handle!;
    let rejectAcceptance!: (error: Error) => void;
    const acceptance = new Promise<void>((_resolve, reject) => { rejectAcceptance = reject; });
    mainHandle.onFollowUp = async (_handle, prompt) => {
      if (prompt.text === "duplicate completion") await acceptance;
    };

    const request = { sessionId: "child-duplicate", completionId: "child-duplicate:1", prompt: "duplicate completion", status: "completed" };
    const original = supervisor.deliverMainAgentPickleCompletion(request);
    await waitUntil(() => mainHandle.followUps.length === 1);
    const duplicate = supervisor.deliverMainAgentPickleCompletion(request);
    expect(duplicate).toBe(original);

    rejectAcceptance(new Error("shared runtime rejection"));
    const results = await Promise.allSettled([original, duplicate]);
    expect(results).toEqual([
      expect.objectContaining({ status: "rejected", reason: expect.objectContaining({ message: "shared runtime rejection" }) }),
      expect.objectContaining({ status: "rejected", reason: expect.objectContaining({ message: "shared runtime rejection" }) }),
    ]);

    mainHandle.onFollowUp = undefined;
    await supervisor.deliverMainAgentPickleCompletion(request);
    expect(mainHandle.followUps.map((prompt) => prompt.text)).toEqual(["duplicate completion", "duplicate completion"]);
  });

  it("accepts a later completion generation from the same Pickle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-external-completion-generations-"));
    const runtime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    await supervisor.route(context("primary busy"));
    const mainHandle = mainRuntime.handle!;
    await supervisor.deliverMainAgentPickleCompletion({ sessionId: "child-generation", completionId: "child-generation:4", prompt: "generation four", status: "completed" });
    await supervisor.deliverMainAgentPickleCompletion({ sessionId: "child-generation", completionId: "child-generation:5", prompt: "generation five", status: "completed" });
    expect(mainHandle.followUps.map((prompt) => prompt.text)).toEqual(["generation four", "generation five"]);
  });

  it("keeps a completion accepted before a later bell disable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pickle-snapshot-bell-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    await supervisor.route(context("main busy"));
    const mainHandle = mainRuntime.handle!;
    const pickle = await supervisor.createPickleFromHandoff(context("snapshot pickle"), { title: "Snapshot Pickle", instructions: "Investigate" });
    await supervisor.setNotifyMainOnCompletion(pickle.id, true);
    sideRuntime.handle?.emit({ type: "assistant_delta", delta: "Completed before toggle" });
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Complete" });
    await waitForRuntimeEvents(supervisor, pickle.id);

    await supervisor.setNotifyMainOnCompletion(pickle.id, false);
    mainHandle.emit({ type: "status", status: "completed", summary: "Main complete" });
    await waitUntil(() => mainHandle.followUps.length === 1);
    expect(mainHandle.followUps[0].text).toContain("Completed before toggle");
  });

  it("does not let a late empty terminal event overwrite a cancelled session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("cancel race"));

    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await settle();
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(supervisor.get(session.id)?.status).toBe("cancelled");
    expect(supervisor.get(session.id)?.lastSummary).toBe("Cancelled");
  });

  it("does not let a late terminal answer overwrite a cancelled session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("cancel after answer"));

    runtime.handle?.emit({ type: "assistant_delta", delta: "취소 전에 보이던 답변" });
    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await settle();
    runtime.handle?.emit({ type: "assistant_delta", delta: "늦게 온 완료 답변" });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    const updated = supervisor.get(session.id);
    expect(updated?.status).toBe("cancelled");
    expect(updated?.finalAnswer).toBe("취소 전에 보이던 답변");
    expect(updated?.lastSummary).toBe("취소 전에 보이던 답변");
  });

  it("captures only the latest Pickle-session steering answer when a steered run completes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("pickle request"), { title: "피클 조사", instructions: "Investigate" });

    sideRuntime.handle?.emit({ type: "assistant_delta", delta: "초기 답변" });
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    await supervisor.steerPickleSession(pickle.id, "후속 질문");
    sideRuntime.handle?.emit({ type: "assistant_delta", delta: "후속 답변" });
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    const updated = supervisor.get(pickle.id)!;
    expect(updated.status).toBe("completed");
    expect(updated.finalAnswer).toBe("후속 답변");
    expect(updated.finalAnswer).not.toContain("초기 답변");
  });

  it("restores persisted pinned Pickle sessions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const firstSupervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir));
    const pinned = await firstSupervisor.pinPickleSession(context("persist pinned"), "Pinned persisted");

    const secondSupervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir));
    await secondSupervisor.load();

    expect(secondSupervisor.get(pinned.id)?.status).toBe("completed");
    expect(secondSupervisor.get(pinned.id)?.pinned).toBe(true);
    expect(secondSupervisor.isPickleSession(pinned.id)).toBe(true);
  });

  it("reattaches a persisted pinned session before accepting follow-up input", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    const firstSupervisor = new SessionSupervisor(new MockRuntime(), store);
    await firstSupervisor.load();
    const pinned = await firstSupervisor.pinPickleSession(contextWithPiSessionFile("persist pinned with source", "/tmp/source-pi-session.jsonl"), "Pinned persisted");

    const runtime = new ResumableRuntime();
    const secondSupervisor = new SessionSupervisor(runtime, store);
    await secondSupervisor.load();

    const followedUp = await secondSupervisor.followUp(pinned.id, "continue after app restart");
    await waitUntil(() => userTexts(secondSupervisor.get(pinned.id)).includes("continue after app restart"));

    expect(runtime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/source-pi-session.jsonl", cwd: "/tmp/project", sessionId: pinned.id }]);
    expect(runtime.handle?.followUps.map((prompt) => prompt.text)).toEqual(["continue after app restart"]);
    expect(followedUp.pinned).toBe(false);
    expect(secondSupervisor.get(pinned.id)?.pinned).toBe(false);
    expect(userTexts(secondSupervisor.get(pinned.id))).toContain("continue after app restart");
  });

  it("keeps a session cancelled when abort happens while follow-up is reattaching the runtime", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-followup-reattach-abort-"));
    const store = new SessionStore(dir);
    const firstSupervisor = new SessionSupervisor(new MockRuntime(), store);
    await firstSupervisor.load();
    const pinned = await firstSupervisor.pinPickleSession(contextWithPiSessionFile("persist pinned with source", "/tmp/source-pi-session.jsonl"), "Pinned persisted");

    const runtime = new DeferredResumeRuntime();
    const secondSupervisor = new SessionSupervisor(runtime, store);
    await secondSupervisor.load();

    const following = secondSupervisor.followUp(pinned.id, "continue after app restart");
    await waitUntil(() => runtime.resumeCalls.length === 1);
    await secondSupervisor.abort(pinned.id);
    expect(secondSupervisor.get(pinned.id)?.status).toBe("cancelled");

    runtime.resolvePendingResume();
    const followedUp = await following;
    await settle();

    expect(followedUp.status).toBe("cancelled");
    expect(secondSupervisor.get(pinned.id)?.status).toBe("cancelled");
    expect(secondSupervisor.get(pinned.id)?.lastSummary).toBe("Cancelled");
    expect(runtime.handle?.followUps).toEqual([]);
    expect(runtime.handle?.aborts).toBe(1);
    expect((secondSupervisor as unknown as { runtimeHandles: Map<string, RuntimeSessionHandle> }).runtimeHandles.has(pinned.id)).toBe(false);
    expect(userTexts(secondSupervisor.get(pinned.id))).not.toContain("continue after app restart");
  });

  it("reattaches a pinned session and sends steering input", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pinned = await supervisor.pinPickleSession(contextWithPiSessionFile("pin then steer", "/tmp/source-pi-session.jsonl"), "Pinned source");
    expect(pinned.pinned).toBe(true);

    const steered = await supervisor.steerPickleSession(pinned.id, "continue this work");

    expect(runtime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/source-pi-session.jsonl", cwd: "/tmp/project", sessionId: pinned.id }]);
    expect(runtime.handle?.steerPrompts.map((prompt) => prompt.text)).toEqual(["continue this work"]);
    expect(steered.pinned).toBe(false);
    expect(steered.status).toBe("running");
  });

  it("reattaches a pinned session and sends follow-up input", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pinned = await supervisor.pinPickleSession(contextWithPiSessionFile("pin then follow up", "/tmp/source-pi-session.jsonl"), "Pinned source");

    const followedUp = await supervisor.followUp(pinned.id, "continue this work");
    await waitUntil(() => userTexts(supervisor.get(pinned.id)).includes("continue this work"));

    expect(runtime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/source-pi-session.jsonl", cwd: "/tmp/project", sessionId: pinned.id }]);
    expect(runtime.handle?.followUps.map((prompt) => prompt.text)).toEqual(["continue this work"]);
    expect(followedUp.pinned).toBe(false);
    expect(supervisor.get(pinned.id)?.status).toBe("running");
    expect(userTexts(supervisor.get(pinned.id))).toContain("continue this work");
  });

  it("ignores late tool/thinking/assistant events after abort", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-late-events-after-abort-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("late events after abort"));

    await supervisor.abort(session.id);
    const aborted = supervisor.get(session.id)!;
    runtime.handle?.emit({ type: "assistant_delta", delta: "late answer" });
    runtime.handle?.emit({ type: "thinking_delta", delta: "late thinking" });
    runtime.handle?.emit({ type: "tool", toolCallId: "late-tool", name: "bash", status: "running", preview: "late" });
    runtime.handle?.emit({ type: "queue_update", steering: ["late steer"], followUp: [] });
    runtime.handle?.emit({ type: "extension_ui", waitsForInput: true, request: { id: "late-ui", sessionId: session.id, method: "input", prompt: "Late", createdAt: "2026-05-01T00:00:00.000Z" } });
    runtime.handle?.emit({ type: "input_message", role: "user", text: "late extension input", originatedBy: "pi_extension" });
    await settle();

    expect(supervisor.get(session.id)).toMatchObject({
      status: aborted.status,
      tools: aborted.tools,
      thinkingPreview: aborted.thinkingPreview,
      queuedSteers: aborted.queuedSteers,
    });
    expect(supervisor.get(session.id)?.pendingExtensionUiRequest).toBeUndefined();
    expect(userTexts(supervisor.get(session.id))).not.toContain("late extension input");
  });

  it("waits for an in-flight abort before delivering a new steer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-steer-during-abort-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("steer during abort"));
    const handle = runtime.handle!;
    handle.isStreaming = true;
    let releaseAbort!: () => void;
    const abortGate = new Promise<void>((resolve) => { releaseAbort = resolve; });
    handle.abort = async () => {
      handle.aborts += 1;
      await abortGate;
      handle.isStreaming = false;
    };

    const aborting = supervisor.abort(session.id);
    await waitUntil(() => handle.aborts === 1);
    const steering = supervisor.steer(session.id, "resume after cancel");
    await settle();

    expect(handle.steers).toEqual([]);
    releaseAbort();
    await aborting;
    await steering;

    expect(handle.steers).toEqual(["resume after cancel"]);
    expect(handle.queuedSteerTexts).toEqual([]);
    expect(supervisor.get(session.id)?.status).toBe("running");
  });

  it("takes a follow-up sent while a stop settles only after the stop, so Pi never runs a turn whose reply the cancelled card drops", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-follow-up-during-abort-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("follow-up during abort"));
    const handle = runtime.handle!;
    handle.isStreaming = true;
    let releaseAbort!: () => void;
    const abortGate = new Promise<void>((resolve) => { releaseAbort = resolve; });
    handle.abort = async () => {
      handle.aborts += 1;
      await abortGate;
      handle.isStreaming = false;
      handle.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    };

    const aborting = supervisor.abort(session.id);
    await waitUntil(() => handle.aborts === 1);
    const following = supervisor.followUp(session.id, "sent while stopping");
    const outcome = following.then(() => "delivered", (error: unknown) => String(error));
    releaseAbort();
    await aborting;

    // Like a follow-up sent just after the stop: refused, so the phone and the Mac put the text back in the composer.
    expect(await outcome).toMatch(/Cannot follow up cancelled session/);
    expect(handle.followUps).toEqual([]);
    expect(userTexts(supervisor.get(session.id))).not.toContain("sent while stopping");
    expect(supervisor.get(session.id)?.status).toBe("cancelled");
  });

  it("refuses a follow-up whose stop is pressed while it is still being recorded, before it reaches the runtime", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-stop-during-follow-up-"));
    const store = new GatedFollowUpSaveStore(dir);
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    const session = await supervisor.create(context("stop during follow-up"));
    const handle = runtime.handle!;
    handle.isStreaming = true;
    let releaseAbort!: () => void;
    const abortGate = new Promise<void>((resolve) => { releaseAbort = resolve; });
    handle.abort = async () => {
      handle.aborts += 1;
      await abortGate;
      handle.isStreaming = false;
    };

    store.holdFollowUpSave();
    const outcome = supervisor.followUp(session.id, "sent just before stop").then(() => "delivered", (error: unknown) => String(error));
    await waitUntil(() => store.followUpSaveHeld);
    const aborting = supervisor.abort(session.id);
    store.releaseFollowUpSave();
    await waitUntil(() => handle.aborts === 1);
    releaseAbort();
    await aborting;

    expect(await outcome).toMatch(/Cannot follow up cancelled session/);
    expect(handle.followUps).toEqual([]);
    expect(userTexts(supervisor.get(session.id))).not.toContain("sent just before stop");
    expect(supervisor.get(session.id)?.status).toBe("cancelled");
  });

  it("refuses a follow-up sent while a stop of the response alone settles", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-follow-up-during-response-abort-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("follow-up during response abort"));
    const handle = runtime.handle!;
    handle.isStreaming = true;
    let releaseAbort!: () => void;
    const abortGate = new Promise<void>((resolve) => { releaseAbort = resolve; });
    handle.abort = async () => {
      handle.aborts += 1;
      await abortGate;
      handle.isStreaming = false;
    };

    const aborting = supervisor.abortResponse(session.id);
    await waitUntil(() => handle.aborts === 1);
    const outcome = supervisor.followUp(session.id, "sent while the response stops").then(() => "delivered", (error: unknown) => String(error));
    releaseAbort();
    await aborting;

    expect(await outcome).toMatch(/Cannot follow up cancelled session/);
    expect(handle.followUps).toEqual([]);
  });

  it("does not hold a follow-up behind a stop Picky runs to deliver a message", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-follow-up-during-input-abort-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("follow-up during input abort"));
    const handle = runtime.handle!;
    handle.isStreaming = true;
    let releaseAbort!: () => void;
    const abortGate = new Promise<void>((resolve) => { releaseAbort = resolve; });
    handle.abort = async () => {
      handle.aborts += 1;
      await abortGate;
      handle.isStreaming = false;
    };

    const aborting = supervisor.abortResponse(session.id, "input");
    await waitUntil(() => handle.aborts === 1);
    const following = supervisor.followUp(session.id, "queued behind the delivered message");
    await waitUntil(() => handle.followUps.length === 1);

    expect(handle.queuedFollowUpTexts).toEqual(["queued behind the delivered message"]);
    releaseAbort();
    await aborting;
    await following;
  });

  it("clears a pending extension UI request when aborting", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-abort-pending-ui-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("abort pending ui"));

    runtime.handle?.emit({ type: "extension_ui", waitsForInput: true, request: { id: "ui-abort", sessionId: session.id, method: "input", prompt: "Need input", createdAt: "2026-05-01T00:00:00.000Z" } });
    await waitUntil(() => supervisor.get(session.id)?.pendingExtensionUiRequest?.id === "ui-abort");

    await supervisor.abort(session.id);

    expect(supervisor.get(session.id)?.status).toBe("cancelled");
    expect(supervisor.get(session.id)?.pendingExtensionUiRequest).toBeUndefined();
    expect(supervisor.get(session.id)?.messages?.find((message) => message.id === "ui-abort")?.cancelledAt).toBeDefined();
  });

  it("aborts a session without duplicating the cancellation system message", async () => {
    const supervisor = await makeSupervisor();
    const session = await supervisor.create(context("abort me"));
    const updated = await supervisor.abort(session.id);
    await settle();
    expect(updated.status).toBe("cancelled");
    const cancellations = supervisor.get(session.id)?.messages?.filter((message) => message.kind === "system" && message.text === "Cancelled by user");
    expect(cancellations).toHaveLength(1);
    // The English text stays for the CLI and older clients; the code is what the app renders.
    expect(cancellations?.[0]?.presentation).toEqual({ code: "sessionCancelledByUser" });
  });

  it("records cancellation system messages for separate cancelled turns", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-repeat-cancel-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("cancel twice"));

    await supervisor.abort(session.id);
    await supervisor.steer(session.id, "run again");
    await supervisor.abort(session.id);

    expect(supervisor.get(session.id)?.messages?.filter((message) => message.kind === "system" && message.text === "Cancelled by user")).toHaveLength(2);
  });

  it("coalesces duplicate runtime cancelled status events in the same turn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-duplicate-cancel-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("duplicate cancel"));

    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled again" });
    await settle();

    expect(supervisor.get(session.id)?.messages?.filter((message) => message.kind === "system" && message.text === "Cancelled by user")).toHaveLength(1);
  });

  it("writes link and changed-file artifacts when a terminal status is observed", async () => {
    // Session report file generation was removed; only link extraction and
    // changed-file detection remain in the terminal materialize step. Verify
    // those still run end-to-end on terminal status.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new MockRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("terminal report"));
    await supervisor.followUp(session.id, "Changed file: M Picky/App.swift - HUD follow-up\nhttps://github.com/acme/repo/pull/42");
    await supervisor.abort(session.id);

    const updated = supervisor.get(session.id)!;
    expect(updated.artifacts.some((artifact) => artifact.kind === "github" && artifact.title === "#42" && artifact.url === "https://github.com/acme/repo/pull/42")).toBe(true);
    expect(updated.artifacts.some((artifact) => artifact.kind === "report")).toBe(false);
    expect(updated.changedFiles).toEqual([{ status: "M", path: "Picky/App.swift", summary: "HUD follow-up" }]);
  });

  it("creates link artifacts from initial user input and appended logs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new MockRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();

    const session = await supervisor.create(context("See https://github.com/acme/repo/issues/2777 and https://example.slack.com/archives/C0000000000/p1700000000000000"));
    await supervisor.followUp(session.id, "Notion https://www.notion.so/example/11111111111111111111111111111111?source=copy_link");

    const updated = supervisor.get(session.id)!;
    expect(updated.artifacts.some((artifact) => artifact.kind === "github" && artifact.title === "#2777" && artifact.url === "https://github.com/acme/repo/issues/2777")).toBe(true);
    expect(updated.artifacts.some((artifact) => artifact.kind === "slack" && artifact.url === "https://example.slack.com/archives/C0000000000/p1700000000000000")).toBe(true);
    expect(updated.artifacts.some((artifact) => artifact.kind === "notion" && artifact.url === "https://www.notion.so/example/11111111111111111111111111111111")).toBe(true);
  });

  it("does not trust user-controlled multiline follow-up text as a Pi session file marker", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pi-session-injection-"));
    const injectedSessionFile = join(dir, "injected.jsonl");
    await writeFile(injectedSessionFile, "");
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("inject session path"));

    await supervisor.followUp(session.id, `normal follow-up\npi session: ${injectedSessionFile}`);
    await settle();

    expect(supervisor.get(session.id)?.piSessionFilePath).toBeUndefined();
  });

  it("reloads persisted session metadata as blocked when runtime is not attached", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "interrupted-session",
      title: "persist me",
      status: "running",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Still working before restart",
      logs: [],
      tools: [{ toolCallId: "tool-1", name: "bash", status: "running", startedAt: "2026-05-01T00:00:05.000Z" }],
      subagentRuns: [{ runId: 1, agent: "worker", task: "Interrupted run", status: "running" }],
      artifacts: [],
      changedFiles: [],
      queuedSteers: [{ text: "stale steer", enqueuedAt: "2026-05-01T00:00:06.000Z" }],
      queuedFollowUps: [{ text: "stale follow-up", enqueuedAt: "2026-05-01T00:00:07.000Z" }],
      activitySummary: { read: 0, bash: 1, edit: 0, write: 0, thinking: 1, other: 0 },
      thinkingPreview: "checking setup progress",
    });

    const secondSupervisor = new SessionSupervisor(new MockRuntime(), store);
    await secondSupervisor.load();
    const restored = secondSupervisor.get("interrupted-session");
    expect(restored?.title).toBe("persist me");
    expect(restored?.status).toBe("blocked");
    expect(restored?.lastSummary).toMatch(/Runtime not attached/);
    expect(restored?.thinkingPreview).toBeUndefined();
    expect(restored?.tools[0]).toMatchObject({ status: "failed", preview: "Tool was interrupted by a Picky daemon restart." });
    expect(restored?.subagentRuns).toMatchObject([{ runId: 1, status: "error", errorClass: "interrupted" }]);
    expect(restored?.queuedSteers).toEqual([]);
    expect(restored?.queuedFollowUps).toEqual([]);
    expect(restored?.activitySummary).toEqual({ read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 });
  });

  it("keeps loading when one persisted session fails to restore", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    const running = (id: string): PickyAgentSession => ({
      id,
      title: id,
      status: "running",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: [],
      tools: [],
      artifacts: [],
      changedFiles: [],
      activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    });
    await store.save(running("bad-session"));
    await store.save(running("good-session"));
    const realSave = store.save.bind(store);
    vi.spyOn(store, "save").mockImplementation(async (session) => {
      if (session.id === "bad-session") throw new Error("disk full");
      await realSave(session);
    });

    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await expect(supervisor.load()).resolves.toBeUndefined();

    expect(supervisor.get("bad-session")?.status).toBe("blocked");
    expect(supervisor.get("good-session")?.status).toBe("blocked");
    expect((await new SessionStore(dir).loadAll()).find((entry) => entry.id === "good-session")?.lastSummary).toMatch(/Runtime not attached/);
  });

  it("reattaches non-terminal persisted sessions from Pi session files without leaving stale work active", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "running-with-pi-file",
      title: "Running Pickle",
      status: "running",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Still working before restart",
      logs: ["Picky handoff: investigate", "pi session: /tmp/pi-session.jsonl"],
      tools: [{ toolCallId: "tool-1", name: "bash", status: "running", startedAt: "2026-05-01T00:00:05.000Z" }],
      artifacts: [],
      changedFiles: [],
      queuedSteers: [{ text: "stale steer", enqueuedAt: "2026-05-01T00:00:06.000Z" }],
      queuedFollowUps: [{ text: "stale follow-up", enqueuedAt: "2026-05-01T00:00:07.000Z" }],
      activitySummary: { read: 0, bash: 1, edit: 0, write: 0, thinking: 1, other: 0 },
      thinkingPreview: "checking setup progress",
    });
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);

    await supervisor.load();

    const restored = supervisor.get("running-with-pi-file");
    expect(runtime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/pi-session.jsonl", cwd: "/tmp/project", sessionId: "running-with-pi-file" }]);
    expect(restored?.status).toBe("blocked");
    expect(restored?.lastSummary).toBe("Previous run was interrupted by daemon restart; send a follow-up or steer message to continue.");
    expect(restored?.pendingExtensionUiRequest).toBeUndefined();
    expect(restored?.thinkingPreview).toBeUndefined();
    expect(restored?.tools[0]).toMatchObject({ status: "failed", preview: "Tool was interrupted by a Picky daemon restart." });
    expect(restored?.queuedSteers).toEqual([]);
    expect(restored?.queuedFollowUps).toEqual([]);
    expect(restored?.activitySummary).toEqual({ read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 });
    expect(restored?.logs).toContain("runtime reattached from pi session: /tmp/pi-session.jsonl");
    expect(restored?.logs.some((line) => line.includes("Runtime not attached after daemon restart"))).toBe(false);
    // The cleared queue never reaches the runtime; the conversation says why the Pickle stopped and
    // quotes what was not sent, oldest first, instead of letting it disappear.
    const notices = (restored?.messages ?? []).filter((message) => message.presentation?.code === "sessionInterruptedByRestart");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      kind: "system",
      presentation: { code: "sessionInterruptedByRestart", params: { detail: "stale steer\n\nstale follow-up" } },
    });
    expect(notices[0]?.text).toContain("Not sent:\n\nstale steer\n\nstale follow-up");
    // The schema drops a presentation it cannot read, so a reload proves the wire shape.
    const persisted = (await new SessionStore(dir).loadAll()).find((saved) => saved.id === "running-with-pi-file");
    expect(persisted?.messages?.find((message) => message.presentation?.code === "sessionInterruptedByRestart")?.presentation)
      .toEqual({ code: "sessionInterruptedByRestart", params: { detail: "stale steer\n\nstale follow-up" } });
  });

  it("quotes a queued instruction as the user wrote it, not its prompt envelope", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-restart-notice-display-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "running-with-envelope",
      title: "Running Pickle",
      status: "running",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["Picky handoff: investigate", "pi session: /tmp/pi-session.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
      queuedFollowUps: [{ text: "<picky-context>captured screen</picky-context>\nrename the helper", displayText: "rename the helper", enqueuedAt: "2026-05-01T00:00:07.000Z" }],
      activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    });
    const supervisor = new SessionSupervisor(new ResumableRuntime(), store);

    await supervisor.load();

    const notice = supervisor.get("running-with-envelope")?.messages?.find((message) => message.presentation?.code === "sessionInterruptedByRestart");
    expect(notice?.presentation).toEqual({ code: "sessionInterruptedByRestart", params: { detail: "rename the helper" } });
    expect(notice?.text).not.toContain("picky-context");
  });

  it("adds no restart notice to a Pickle that was not working when Picky stopped", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-restart-notice-idle-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "blocked-with-pi-file",
      title: "Blocked Pickle",
      status: "blocked",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["Picky handoff: investigate", "pi session: /tmp/pi-session.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
      activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    });
    const supervisor = new SessionSupervisor(new ResumableRuntime(), store);

    await supervisor.load();

    expect(supervisor.get("blocked-with-pi-file")?.messages?.some((message) => message.presentation?.code === "sessionInterruptedByRestart") ?? false).toBe(false);
  });

  it("hydrates active-branch todo state when reattaching a persisted session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-reattach-todo-hydrate-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "reattach-todo-hydrate",
      title: "Todo Pickle",
      status: "running",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Still working before restart",
      logs: ["Picky handoff: investigate", "pi session: /tmp/pi-session.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });
    const runtime = new ResumableRuntime();
    runtime.resumeTodoStateResolution = {
      resolved: true,
      todoState: {
        tasks: [{ id: "active-todo", content: "Resume active task", status: "in_progress" }],
        updatedAt: "2026-07-14T01:00:00.000Z",
      },
    };
    const supervisor = new SessionSupervisor(runtime, store);
    const todoEvents: Array<PickyAgentSession["todoState"]> = [];
    supervisor.on("todoStateUpdated", (_sessionId, todoState) => todoEvents.push(todoState));

    await supervisor.load();

    expect(supervisor.get("reattach-todo-hydrate")?.todoState).toEqual(runtime.resumeTodoStateResolution.todoState);
    expect(todoEvents).toEqual([runtime.resumeTodoStateResolution.todoState]);
    expect((await store.loadAll()).find((session) => session.id === "reattach-todo-hydrate")?.todoState).toEqual(runtime.resumeTodoStateResolution.todoState);
  });

  it("clears stale persisted todo state when the reattached active branch has none", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-reattach-todo-clear-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "reattach-todo-clear",
      title: "Todo Pickle",
      status: "running",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Still working before restart",
      logs: ["Picky handoff: investigate", "pi session: /tmp/pi-session.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
      todoState: {
        tasks: [{ id: "stale-todo", content: "Stale task", status: "in_progress" }],
        updatedAt: "2026-07-14T00:00:00.000Z",
      },
    });
    const runtime = new ResumableRuntime();
    runtime.resumeTodoStateResolution = { resolved: true };
    const supervisor = new SessionSupervisor(runtime, store);
    const todoEvents: Array<PickyAgentSession["todoState"]> = [];
    supervisor.on("todoStateUpdated", (_sessionId, todoState) => todoEvents.push(todoState));

    await supervisor.load();

    expect(supervisor.get("reattach-todo-clear")?.todoState).toBeUndefined();
    expect(todoEvents).toEqual([undefined]);
    expect((await store.loadAll()).find((session) => session.id === "reattach-todo-clear")?.todoState).toBeUndefined();
  });

  it("recovers orphaned scoped child non-terminal sessions as blocked without startup resume, and never resumes them for a follow-up", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const scopedStore = new SessionStore(dir, { scopeSessionId: "orphan-child" });
    await scopedStore.save({
      id: "orphan-child",
      title: "Orphan Child Pickle",
      status: "running",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Still working in child before restart",
      logs: ["Picky handoff: investigate", "pi session: /tmp/orphan-child.jsonl"],
      tools: [{ toolCallId: "tool-1", name: "bash", status: "running", startedAt: "2026-05-01T00:00:05.000Z" }],
      artifacts: [],
      changedFiles: [],
      queuedSteers: [{ text: "stale steer", enqueuedAt: "2026-05-01T00:00:06.000Z" }],
      queuedFollowUps: [{ text: "stale follow-up", enqueuedAt: "2026-05-01T00:00:07.000Z" }],
      activitySummary: { read: 0, bash: 1, edit: 0, write: 0, thinking: 1, other: 0 },
      thinkingPreview: "checking setup progress",
    });
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));

    await supervisor.load();

    const restored = supervisor.get("orphan-child");
    expect(runtime.resumeCalls).toEqual([]);
    expect(restored?.status).toBe("blocked");
    expect(restored?.lastSummary).toBe("Child Pickle daemon is not attached after Picky restart; send a follow-up or steer message to continue.");
    expect(restored?.thinkingPreview).toBeUndefined();
    expect(restored?.tools[0]).toMatchObject({ status: "failed", preview: "Tool was interrupted by a Picky daemon restart." });
    expect(restored?.queuedSteers).toEqual([]);
    expect(restored?.queuedFollowUps).toEqual([]);
    expect(restored?.activitySummary).toEqual({ read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 });

    // The recovered state lands in the child's own file; the primary forks no flat copy beside it.
    const scoped = JSON.parse(await readFile(join(dir, "sessions", "orphan-child", "orphan-child.json"), "utf8"));
    expect(scoped.status).toBe("blocked");
    expect(await readdir(join(dir, "sessions"))).toEqual(["orphan-child"]);

    // The primary only remembers and reports the Pickle: a follow-up needs the child the Host starts for it.
    await expect(supervisor.followUp("orphan-child", "continue after recovery")).rejects.toMatchObject({ code: "session_runs_in_child" });
    expect(runtime.resumeCalls).toEqual([]);
    expect(supervisor.get("orphan-child")?.status).toBe("blocked");
  });

  it("strips the orphaned recovery marker on the first restart so it never re-triggers", async () => {
    // Regression: previously the ORPHANED marker stayed in `logs` forever, so every restart
    // re-entered the orphaned branch and the session was permanently stuck on `blocked` even
    // when the Pi session file was still resumable.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const scopedStore = new SessionStore(dir, { scopeSessionId: "orphan-once" });
    await scopedStore.save({
      id: "orphan-once",
      title: "Orphan Once Pickle",
      status: "running",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Still working in child before restart",
      logs: ["Picky handoff: investigate", "pi session: /tmp/orphan-once.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));

    await supervisor.load();

    const restored = supervisor.get("orphan-once");
    expect(restored?.status).toBe("blocked");
    expect(restored?.lastSummary).toBe(ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY);
    expect(restored?.logs).not.toContain(ORPHANED_CHILD_SESSION_RECOVERY_LOG);

    const scoped = JSON.parse(await readFile(join(dir, "sessions", "orphan-once", "orphan-once.json"), "utf8"));
    expect(scoped.status).toBe("blocked");
    expect(scoped.logs).not.toContain(ORPHANED_CHILD_SESSION_RECOVERY_LOG);
    expect(await readdir(join(dir, "sessions"))).toEqual(["orphan-once"]);
  });

  it("keeps an earlier-run child session in place: archive and restore update only its scoped file, and a follow-up is left to its child", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const earlierRun = (overrides: Partial<PickyAgentSession>): PickyAgentSession => ({
      id: "earlier-child",
      title: "Earlier run",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["Picky handoff: investigate", "pi session: /tmp/earlier-child.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
      ...overrides,
    });
    // The pair an older primary left: the child's file and a stale flat copy.
    await new SessionStore(dir).save(earlierRun({ title: "Stale flat copy", updatedAt: "2026-04-30T00:00:00.000Z" }));
    await new SessionStore(dir, { scopeSessionId: "earlier-child" }).save(earlierRun({}));
    const runtime = new ResumableRuntime();
    const store = new SessionStore(dir);
    const supervisor = new SessionSupervisor(runtime, store);

    await supervisor.load();

    expect(supervisor.get("earlier-child")?.title).toBe("Earlier run");
    expect(await readdir(join(dir, "sessions"))).toEqual(["earlier-child"]);
    expect(await readdir(join(dir, "backups"))).toHaveLength(1);

    await supervisor.setSessionArchived("earlier-child", true);
    await supervisor.setSessionArchived("earlier-child", false);
    // A follow-up needs a runtime, which only a child runs: the primary refuses and writes nothing.
    await expect(supervisor.followUp("earlier-child", "continue where the last run stopped")).rejects.toMatchObject({ code: "session_runs_in_child" });

    expect(runtime.resumeCalls).toEqual([]);
    expect(await readdir(join(dir, "sessions"))).toEqual(["earlier-child"]);
    const scoped = JSON.parse(await readFile(join(dir, "sessions", "earlier-child", "earlier-child.json"), "utf8"));
    expect(scoped).toMatchObject({ status: "completed", archived: false });
    const all = await store.loadAll();
    expect(all.map((session) => [session.id, session.status])).toEqual([["earlier-child", "completed"]]);
  });

  it("leaves the sessions of live children alone: no load, no consolidation, no purge, no write", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const running = (id: string, overrides: Partial<PickyAgentSession> = {}): PickyAgentSession => ({
      id, title: id, status: "running", cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z", updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["Picky handoff: investigate", "pi session: /tmp/live.jsonl"], tools: [], artifacts: [], changedFiles: [], ...overrides,
    });
    // `live`: a child is running and owns its file (non-terminal, so a restarted primary would mark it blocked).
    // `live-archived`: long past the archive retention, which the startup purge would delete.
    // `live-pair`: a leftover flat copy beside the child's file, which the consolidation would move out.
    await new SessionStore(dir).save(running("live-pair", { title: "stale flat", updatedAt: "2026-04-30T00:00:00.000Z", status: "completed" }));
    for (const [id, overrides] of [["live", {}], ["live-archived", { archived: true, archivedAt: "2026-01-01T00:00:00.000Z", status: "completed" }], ["live-pair", { status: "completed" }]] as const) {
      await new SessionStore(dir, { scopeSessionId: id }).save(running(id, overrides as Partial<PickyAgentSession>));
    }
    await new SessionStore(dir).save(running("earlier-run", { status: "completed" }));
    const files = ["live", "live-archived", "live-pair"].map((id) => join(dir, "sessions", id, `${id}.json`));
    const flatLeftover = join(dir, "sessions", "live-pair.json");
    const before = await Promise.all([...files, flatLeftover].map((path) => readFile(path, "utf8")));
    const supervisor = new SessionSupervisor(new ResumableRuntime(), new SessionStore(dir), { liveChildSessionIds: new Set(["live", "live-archived", "live-pair"]) });

    await supervisor.load();
    await supervisor.drainWrites(1_000);

    // The primary does not know them, exactly like a session a child created after the primary started.
    expect(supervisor.list().map((session) => session.id)).toEqual(["earlier-run"]);
    expect(supervisor.get("live")).toBeUndefined();
    expect(await Promise.all([...files, flatLeftover].map((path) => readFile(path, "utf8")))).toEqual(before);
    // `earlier-run` is a legacy flat Pickle no child owns, so the migration moved it into its child home: the flat file is gone and the primary still lists it.
    expect((await readdir(join(dir, "sessions"))).sort()).toEqual(["earlier-run", "live", "live-archived", "live-pair", "live-pair.json"]);
    expect(existsSync(join(dir, "sessions", "earlier-run", "earlier-run.json"))).toBe(true);
    expect(existsSync(join(dir, "backups"))).toBe(false);
  });

  it("keeps a previously orphaned child session blocked on the next restart too: only its child runs it, never a restarted primary", async () => {
    // The orphaned marker is stripped on the first restart, so the second one must not re-enter the orphan branch, and
    // since step 2c-2b-2 it must not auto-reattach the runtime in the primary either.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const scopedStore = new SessionStore(dir, { scopeSessionId: "orphan-then-reattach" });
    await scopedStore.save({
      id: "orphan-then-reattach",
      title: "Orphan Then Reattach Pickle",
      status: "running",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Still working in child before restart",
      logs: ["Picky handoff: investigate", "pi session: /tmp/orphan-then-reattach.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });
    const runtime = new ResumableRuntime();

    const firstSupervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await firstSupervisor.load();
    expect(runtime.resumeCalls).toEqual([]);

    const secondSupervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await secondSupervisor.load();

    expect(runtime.resumeCalls).toEqual([]);
    expect(secondSupervisor.get("orphan-then-reattach")).toMatchObject({ status: "blocked", lastSummary: ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY });
  });

  it("reattaches blocked sessions from Pi session files during startup", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "blocked-with-pi-file",
      title: "Blocked Pickle",
      status: "blocked",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Previous run was interrupted by daemon restart; send a follow-up or steer message to continue.",
      logs: ["Picky handoff: investigate", "pi session: /tmp/pi-session.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);

    await supervisor.load();
    const followedUp = await supervisor.followUp("blocked-with-pi-file", "continue after another restart");

    expect(runtime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/pi-session.jsonl", cwd: "/tmp/project", sessionId: "blocked-with-pi-file" }]);
    expect(runtime.handle?.followUps[0].text).toContain("continue after another restart");
    expect(followedUp.status).toBe("running");
    expect(followedUp.logs).toContain("runtime reattached from pi session: /tmp/pi-session.jsonl");
  });

  it("clears stale extension UI requests on reattach because the previous bridge promise is gone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "waiting-with-pending-ui",
      title: "Waiting Pickle",
      status: "waiting_for_input",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Waiting before restart",
      logs: ["Picky handoff: investigate", "pi session: /tmp/pi-session.jsonl"],
      tools: [{ toolCallId: "tool-ui", name: "read", status: "running", startedAt: "2026-05-01T00:00:05.000Z" }],
      artifacts: [],
      changedFiles: [],
      queuedSteers: [{ text: "stale steer", enqueuedAt: "2026-05-01T00:00:06.000Z" }],
      queuedFollowUps: [{ text: "stale follow-up", enqueuedAt: "2026-05-01T00:00:07.000Z" }],
      activitySummary: { read: 1, bash: 0, edit: 0, write: 0, thinking: 1, other: 0 },
      thinkingPreview: "thinking while waiting",
      pendingExtensionUiRequest: {
        id: "ui-1",
        sessionId: "waiting-with-pending-ui",
        method: "input",
        createdAt: "2026-05-01T00:00:05.000Z",
        prompt: "Need input",
      },
      messages: [
        {
          id: "ui-1",
          kind: "agent_question",
          createdAt: "2026-05-01T00:00:05.000Z",
          question: {
            id: "ui-1",
            sessionId: "waiting-with-pending-ui",
            method: "input",
            createdAt: "2026-05-01T00:00:05.000Z",
            prompt: "Need input",
          },
        },
      ],
    });
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);

    await supervisor.load();

    const restored = supervisor.get("waiting-with-pending-ui");
    expect(restored?.status).toBe("blocked");
    expect(restored?.pendingExtensionUiRequest).toBeUndefined();
    expect(restored?.messages?.[0]?.cancelledAt).toBeDefined();
    expect(restored?.thinkingPreview).toBeUndefined();
    expect(restored?.tools[0]).toMatchObject({ status: "failed", preview: "Tool was interrupted by a Picky daemon restart." });
    expect(restored?.queuedSteers).toEqual([]);
    expect(restored?.queuedFollowUps).toEqual([]);
    expect(restored?.activitySummary).toEqual({ read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 });
    expect(restored?.lastSummary).toMatch(/previous question can no longer be answered/);
  });

  it("does not reattach archived non-terminal sessions during startup", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "archived-running-with-pi-file",
      title: "Archived Pickle",
      status: "running",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Archived before restart",
      logs: ["Picky handoff: investigate", "pi session: /tmp/pi-session.jsonl"],
      tools: [{ toolCallId: "tool-1", name: "bash", status: "running", startedAt: "2026-05-01T00:00:05.000Z" }],
      artifacts: [],
      changedFiles: [],
      queuedSteers: [{ text: "stale steer", enqueuedAt: "2026-05-01T00:00:06.000Z" }],
      queuedFollowUps: [{ text: "stale follow-up", enqueuedAt: "2026-05-01T00:00:07.000Z" }],
      activitySummary: { read: 0, bash: 1, edit: 0, write: 0, thinking: 1, other: 0 },
      thinkingPreview: "still thinking before archive restart",
      archived: true,
    });
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);

    await supervisor.load();

    const restored = supervisor.get("archived-running-with-pi-file");
    expect(runtime.resumeCalls).toEqual([]);
    expect(restored?.status).toBe("cancelled");
    expect(restored?.lastSummary).toBe("Archived session was not resumed after daemon restart");
    expect(restored?.thinkingPreview).toBeUndefined();
    expect(restored?.tools[0]).toMatchObject({ status: "failed", preview: "Tool was interrupted by a Picky daemon restart." });
    expect(restored?.queuedSteers).toEqual([]);
    expect(restored?.queuedFollowUps).toEqual([]);
    expect(restored?.activitySummary).toEqual({ read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 });
  });

  it("rejects follow-up for restored sessions without resumable Pi session state", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const firstSupervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir));
    const session = await firstSupervisor.create(context("restore follow up"));
    const secondSupervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir));
    await secondSupervisor.load();

    await expect(secondSupervisor.followUp(session.id, "continue")).rejects.toThrow(/Runtime session is not attached/);
    expect(secondSupervisor.get(session.id)?.status).toBe("blocked");
    expect(secondSupervisor.get(session.id)?.lastSummary).toMatch(/cannot resume saved Pi sessions/);
  });

  it("reattaches restored sessions from recorded Pi session files before follow-up", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "restored-with-pi-file",
      title: "Restored Pickle",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Completed before restart",
      logs: ["pi session: /tmp/pi-session.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();

    const updated = await supervisor.followUp("restored-with-pi-file", "continue after restart");

    expect(runtime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/pi-session.jsonl", cwd: "/tmp/project", sessionId: "restored-with-pi-file" }]);
    expect(runtime.handle?.followUps[0].text).toContain("continue after restart");
    expect(updated.status).toBe("running");
    expect(updated.logs).toContain("runtime reattached from pi session: /tmp/pi-session.jsonl");
  });

  it("marks task creation failures as failed instead of leaving queued ghosts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const supervisor = new SessionSupervisor(new ThrowingRuntime(), new SessionStore(dir));
    await supervisor.load();

    await expect(supervisor.create(context("runtime fail"))).rejects.toThrow(/runtime unavailable/);
    const failed = supervisor.list()[0];
    expect(failed.status).toBe("failed");
    expect(failed.lastSummary).toMatch(/Failed to start runtime: runtime unavailable/);
    expect(failed.logs).toContain("Failed to start runtime: runtime unavailable");
  });

  it("skips corrupt persisted session metadata instead of crashing daemon startup", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sessionsDir = join(dir, "sessions");
    await mkdir(sessionsDir, { recursive: true });
    await writeFile(join(sessionsDir, "corrupt.json"), "{\"id\":\"broken\"}\n}");

    const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir));
    await expect(supervisor.load()).resolves.toBeUndefined();
    expect(supervisor.list()).toEqual([]);
  });

  it("routes simple requests as quick replies without creating agent sessions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const supervisor = new SessionSupervisor(new ThrowingRuntime(), new SessionStore(dir), { taskRouter: new StaticTaskRouter({ route: "quick_reply", reply: "바로 답변" }) });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    const result = await supervisor.route(context("마이크 테스트"));

    expect(result).toBeUndefined();
    expect(supervisor.list()).toEqual([]);
    expect(replies).toEqual([{ contextId: "context-마이크 테스트", text: "바로 답변" }]);
  });

  it("forwards TTS toggle changes to the main runtime", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-tts-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();

    supervisor.setTTSEnabled(false);
    supervisor.setTTSEnabled(false); // idempotent: should not re-forward
    supervisor.setTTSEnabled(true);

    expect(mainRuntime.ttsEnabledCalls).toEqual([false, true]);
  });

  it("routes voice requests through Picky when configured", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    const result = await supervisor.route(context("안녕"));
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "안녕하세요. 무엇을 도와드릴까요?" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(result).toBeUndefined();
    expect(sideRuntime.handle).toBeUndefined();
    expect(replies).toEqual([{ contextId: "context-안녕", text: "안녕하세요. 무엇을 도와드릴까요?" }]);
    expect(supervisor.listMainMessages().map((message) => ({ role: message.role, text: message.text }))).toEqual([
      { role: "user", text: "안녕" },
      { role: "assistant", text: "안녕하세요. 무엇을 도와드릴까요?" },
    ]);
  });

  it("keeps the screenshots a main-agent request sent on its user message", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-screen-context-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const appended: PickyMainAgentMessage[] = [];
    supervisor.on("mainMessage", (message) => appended.push(message));

    await supervisor.route({
      ...context("이 화면 봐줘"),
      activeApp: { name: "Figma" },
      screenshots: [{ id: "s1", label: "Main", path: "/tmp/main.jpg", isCursorScreen: true }],
    });
    await waitUntil(() => supervisor.listMainMessages().length === 1);

    const expected = { screenshots: [{ path: "/tmp/main.jpg", label: "Main", isCursorScreen: true }], appName: "Figma" };
    expect(supervisor.listMainMessages()[0]).toMatchObject({ role: "user", text: "이 화면 봐줘", screenContext: expected });
    expect(appended[0]?.screenContext).toMatchObject(expected);
  });

  it("keeps the inbox item a main-agent request was written about on its user message", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-inbox-item-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const appended: PickyMainAgentMessage[] = [];
    supervisor.on("mainMessage", (message) => appended.push(message));
    const inboxItem = { id: "inbox-item-001", title: "Weekly release: follow up" };

    await supervisor.route({ ...context("이거 보여?"), inboxItem });
    await waitUntil(() => supervisor.listMainMessages().length === 1);

    expect(supervisor.listMainMessages()[0]).toMatchObject({ role: "user", text: "이거 보여?", inboxItem });
    expect(appended[0]?.inboxItem).toEqual(inboxItem);
  });

  it("keeps the excerpt a main-agent message replies to on the user message and in the prompt", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-reply-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const replyTo = { role: "user" as const, excerpt: "내일 3시 회의 잡아 줘" };

    await supervisor.route({ ...context("그거 4시로 바꿔"), replyTo });
    await waitUntil(() => supervisor.listMainMessages().length === 1);

    expect(supervisor.listMainMessages()[0]).toMatchObject({ role: "user", text: "그거 4시로 바꿔", replyTo });
    expect(mainRuntime.createPrompts.at(-1)?.text).toContain("## Replying to\nThe user is replying to one of their own earlier messages. Excerpt (its text, possibly shortened):\n> 내일 3시 회의 잡아 줘");
  });

  it("keeps the meeting a main-agent question asks about on its user message, so the bubble holds only the question", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-meeting-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const appended: PickyMainAgentMessage[] = [];
    supervisor.on("mainMessage", (message) => appended.push(message));
    const meeting = { id: "m_0123456789", title: "클로드 이관 및 CX 에이전트 논의" };

    await supervisor.route({ ...context("이 회의 시작이 된 쓰레드 열어줘"), meeting });
    await waitUntil(() => supervisor.listMainMessages().length === 1);

    expect(supervisor.listMainMessages()[0]).toMatchObject({ role: "user", text: "이 회의 시작이 된 쓰레드 열어줘", meeting });
    expect(appended[0]?.meeting).toEqual(meeting);
  });

  it("shows the display transcript as the user message while the model reads the full instruction", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-display-transcript-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const instruction = "The user finished step 2 of the guide. Trust only the new screenshot and point at the next control.";

    await supervisor.route({ ...context(instruction), displayTranscript: "안내 2단계 완료" });
    await waitUntil(() => supervisor.listMainMessages().length === 1);

    expect(supervisor.listMainMessages()[0]).toMatchObject({ role: "user", text: "안내 2단계 완료" });
    expect(mainRuntime.createPrompts[0]?.text).toContain(instruction);
    expect(mainRuntime.createPrompts[0]?.text).not.toContain("안내 2단계 완료");
  });

  it("emits main tool activity with the runtime preview", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-activity-tool-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const activities: Array<Record<string, unknown> | undefined> = [];
    supervisor.on("mainActivity", (activity) => activities.push(activity));

    await supervisor.route(context("inspect the overlay"));
    mainRuntime.handle?.emit({ type: "tool", toolCallId: "tool-main-1", name: "read", status: "running", argsPreview: "{\"path\":\"Picky/Overlay/BlueCursorView.swift\"}" });
    await settle();

    expect(activities).toContainEqual({
      kind: "tool",
      toolCallId: "tool-main-1",
      toolName: "read",
      status: "running",
      argsPreview: "{\"path\":\"Picky/Overlay/BlueCursorView.swift\"}",
    });
  });

  it("names the image a finished main read returned", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-activity-image-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const activities: Array<Record<string, unknown> | undefined> = [];
    supervisor.on("mainActivity", (activity) => activities.push(activity));

    await supervisor.route(context("look at this"));
    mainRuntime.handle?.emit({ type: "tool", toolCallId: "tool-main-img", name: "read", status: "succeeded", imagePath: "/tmp/shot.png", imageMimeType: "image/png" });
    await waitUntil(() => activities.some((activity) => activity?.toolCallId === "tool-main-img" && activity.status === "succeeded"));

    expect(activities.at(-1)).toMatchObject({ toolCallId: "tool-main-img", status: "succeeded", imagePath: "/tmp/shot.png", imageMimeType: "image/png" });
  });

  it("throttles main thinking activity and clears it after a terminal status", async () => {
    vi.useFakeTimers();
    try {
      const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-activity-thinking-"));
      const mainRuntime = new ManualRuntime();
      const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
      const activities: Array<Record<string, unknown> | undefined> = [];
      supervisor.on("mainActivity", (activity) => activities.push(activity));

      await supervisor.route(context("reason about the overlay"));
      mainRuntime.handle?.emit({ type: "thinking_delta", delta: "first thought\n" });
      mainRuntime.handle?.emit({ type: "thinking_delta", delta: "second thought" });
      expect(activities).toEqual([{ kind: "thinking", thinkingPreview: "first thought" }]);

      await vi.advanceTimersByTimeAsync(400);
      expect(activities).toEqual([
        { kind: "thinking", thinkingPreview: "first thought" },
        { kind: "thinking", thinkingPreview: "first thought second thought" },
      ]);

      mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
      expect(activities.at(-1)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not emit queued thinking after main tool activity begins", async () => {
    vi.useFakeTimers();
    try {
      const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-activity-tool-over-thinking-"));
      const mainRuntime = new ManualRuntime();
      const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
      const activities: Array<Record<string, unknown> | undefined> = [];
      supervisor.on("mainActivity", (activity) => activities.push(activity));

      await supervisor.route(context("inspect the overlay"));
      mainRuntime.handle?.emit({ type: "thinking_delta", delta: "first thought" });
      mainRuntime.handle?.emit({ type: "thinking_delta", delta: "more thought" });
      mainRuntime.handle?.emit({ type: "tool", toolCallId: "tool-main-1", name: "read", status: "running" });
      await vi.advanceTimersByTimeAsync(400);

      expect(activities).toEqual([
        { kind: "thinking", thinkingPreview: "first thought" },
        { kind: "tool", toolCallId: "tool-main-1", toolName: "read", status: "running", argsPreview: undefined },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes main extension UI requests to the main handle, settles an answered one, and cancels them for new input or abort", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-extension-ui-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const requests: Array<Record<string, unknown>> = [];
    const cancelled: string[] = [];
    supervisor.on("mainExtensionUiRequest", (request) => requests.push(request));
    supervisor.on("mainExtensionUiCancelled", (requestId) => cancelled.push(requestId));

    await supervisor.route(context("ask for a decision"));
    mainRuntime.handle?.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: { id: "main-ui-answer", method: "askUserQuestion", questions: [], createdAt: "2026-05-01T00:00:00.000Z" },
    });
    await supervisor.answerMainExtensionUi("main-ui-answer", { choice: "continue" });

    expect(requests).toContainEqual(expect.objectContaining({ id: "main-ui-answer", sessionId: "picky-main", method: "askUserQuestion" }));
    expect(mainRuntime.handle?.extensionUiAnswers).toContainEqual({ requestId: "main-ui-answer", value: { choice: "continue" }, options: undefined });

    mainRuntime.handle?.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: { id: "main-ui-next", method: "askUserQuestion", questions: [], createdAt: "2026-05-01T00:00:00.000Z" },
    });
    await supervisor.route(context("replace the question"));
    mainRuntime.handle?.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: { id: "main-ui-abort", method: "askUserQuestion", questions: [], createdAt: "2026-05-01T00:00:00.000Z" },
    });
    await supervisor.abortMainAgent();

    expect(mainRuntime.handle?.extensionUiAnswers).toEqual([
      { requestId: "main-ui-answer", value: { choice: "continue" }, options: undefined },
      { requestId: "main-ui-next", value: { cancelled: true }, options: { ignoreUnknown: true } },
      { requestId: "main-ui-abort", value: { cancelled: true }, options: { ignoreUnknown: true } },
    ]);
    // An answered question is settled for clients too, or the phone keeps showing it as pending.
    expect(cancelled).toEqual(["main-ui-answer", "main-ui-next", "main-ui-abort"]);
  });

  describe("the app's own main question (askMainQuestion)", () => {
    const appQuestion = (id: string) => ({ id, sessionId: "picky", method: "askUserQuestion" as const, title: "Allow Picky to operate Notes?", questions: [], createdAt: "2026-05-01T00:00:00.000Z" });

    async function mainHarness() {
      const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-app-question-"));
      const mainRuntime = new ManualRuntime();
      const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
      const requested: string[] = [];
      const settled: string[] = [];
      const interrupted: number[] = [];
      supervisor.on("mainExtensionUiRequest", (request) => requested.push(request.id));
      supervisor.on("mainExtensionUiCancelled", (requestId) => settled.push(requestId));
      supervisor.on("mainTurnInterrupted", () => interrupted.push(1));
      await supervisor.route(context("operate Notes"));
      return { supervisor, mainRuntime, requested, settled, interrupted };
    }

    it("posts the question as the main pending question and resolves it with the answer a client sends, without asking Pi", async () => {
      const { supervisor, mainRuntime, requested, settled } = await mainHarness();

      const answer = supervisor.askMainQuestion(appQuestion("app-q-1"));
      expect(requested).toEqual(["app-q-1"]);
      expect(supervisor.mainPendingExtensionUi()).toMatchObject({ id: "app-q-1" });

      await supervisor.answerMainExtensionUi("app-q-1", { answers: [{ choice: "allow" }] });

      await expect(answer).resolves.toEqual({ answers: [{ choice: "allow" }] });
      expect(settled).toEqual(["app-q-1"]);
      expect(supervisor.mainPendingExtensionUi()).toBeUndefined();
      expect(mainRuntime.handle?.extensionUiAnswers).toEqual([]);
    });

    it("answers a second question with cancelled at once while one is pending, and leaves the first alone", async () => {
      const { supervisor, requested, settled } = await mainHarness();
      const first = supervisor.askMainQuestion(appQuestion("app-q-first"));

      await expect(supervisor.askMainQuestion(appQuestion("app-q-second"))).resolves.toEqual({ cancelled: true });

      expect(requested).toEqual(["app-q-first"]);
      expect(supervisor.mainPendingExtensionUi()).toMatchObject({ id: "app-q-first" });
      await supervisor.answerMainExtensionUi("app-q-first", "ok");
      await expect(first).resolves.toBe("ok");
      expect(settled).toEqual(["app-q-first"]);
    });

    it("answers cancelled and settles for clients when the app withdraws it, and ignores a withdraw for another id", async () => {
      const { supervisor, settled } = await mainHarness();
      const answer = supervisor.askMainQuestion(appQuestion("app-q-withdraw"));

      supervisor.withdrawMainQuestion("someone-else");
      expect(supervisor.mainPendingExtensionUi()).toMatchObject({ id: "app-q-withdraw" });
      supervisor.withdrawMainQuestion("app-q-withdraw");

      await expect(answer).resolves.toEqual({ cancelled: true });
      expect(settled).toEqual(["app-q-withdraw"]);
      expect(supervisor.mainPendingExtensionUi()).toBeUndefined();
    });

    it("settles when the main turn is cancelled, and tells the server the turn ended early", async () => {
      const { supervisor, settled, interrupted } = await mainHarness();
      const answer = supervisor.askMainQuestion(appQuestion("app-q-abort"));

      await supervisor.abortMainAgent();

      await expect(answer).resolves.toEqual({ cancelled: true });
      expect(settled).toEqual(["app-q-abort"]);
      expect(interrupted.length).toBeGreaterThan(0);
    });

    it("settles when newer input interrupts the running turn, and tells the server the turn ended early", async () => {
      const { supervisor, mainRuntime, settled, interrupted } = await mainHarness();
      mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Started" });
      const answer = supervisor.askMainQuestion(appQuestion("app-q-interrupt"));
      const before = interrupted.length;

      await supervisor.route(context("never mind, something else"));

      expect(mainRuntime.handle?.interrupts).toHaveLength(1);
      await expect(answer).resolves.toEqual({ cancelled: true });
      expect(settled).toEqual(["app-q-interrupt"]);
      expect(interrupted.length).toBe(before + 1);
    });

    // A question that is not the main turn's (a Task's Vault approval) has to tell a person's answer from losing its place.
    it("tells a person's answer, a no included, from a question that lost its place, and says when the place is free again", async () => {
      const { supervisor, mainRuntime } = await mainHarness();
      const main = supervisor.mainQuestions();

      const answered = main.postMainQuestion(appQuestion("task-q-1"));
      await supervisor.answerMainExtensionUi("task-q-1", { cancelled: true });
      await expect(answered).resolves.toEqual({ answered: { cancelled: true } });

      const first = main.postMainQuestion(appQuestion("task-q-2"));
      await expect(main.postMainQuestion(appQuestion("task-q-3"))).resolves.toEqual({ displaced: true });
      let free = false;
      void main.whenNoMainQuestion().then(() => { free = true; });
      // Pi's own question takes the place: the first one lost it, and the place is not free yet.
      mainRuntime.handle?.emit({ type: "extension_ui", waitsForInput: true, request: { id: "pi-q", method: "askUserQuestion", questions: [], createdAt: "2026-05-01T00:00:00.000Z" } });
      await expect(first).resolves.toEqual({ displaced: true });
      expect(supervisor.mainPendingExtensionUi()).toMatchObject({ id: "pi-q" });
      expect(free).toBe(false);

      await supervisor.answerMainExtensionUi("pi-q", { value: {} });
      await vi.waitFor(() => expect(free).toBe(true));
      await expect(main.whenNoMainQuestion()).resolves.toBeUndefined();

      const cut = main.postMainQuestion(appQuestion("task-q-4"));
      await supervisor.abortMainAgent();
      await expect(cut).resolves.toEqual({ displaced: true });
    });

    it("tells the server the turn ended early on a reset", async () => {
      const { supervisor, settled, interrupted } = await mainHarness();
      const answer = supervisor.askMainQuestion(appQuestion("app-q-reset"));

      await supervisor.resetMainAgent();

      await expect(answer).resolves.toEqual({ cancelled: true });
      expect(settled).toEqual(["app-q-reset"]);
      expect(interrupted.length).toBeGreaterThan(0);
    });
  });

  it("serializes concurrent first main-agent routes through one initial runtime", async () => {    const mainRuntime = new DeferredCreateRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-initial-race-"));
    const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir), { mainRuntime });
    await supervisor.load();

    const first = supervisor.route({ ...context("first main request"), id: "main-race-first" });
    const second = supervisor.route({ ...context("second main request"), id: "main-race-second" });
    await settle();
    const createCallsBeforeResolve = mainRuntime.createCalls;

    mainRuntime.resolveAll();
    await Promise.all([first, second]);

    expect(createCallsBeforeResolve).toBe(1);
    expect(mainRuntime.createCalls).toBe(1);
    expect(mainRuntime.handles).toHaveLength(1);
    expect(mainRuntime.handles[0]?.followUps).toHaveLength(1);
  });

  it("persists concurrent main-agent state writes in logical order", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-state-write-race-"));
    const store = new DelayedFirstMainStateStore(dir);
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();
    const mainMessages = (supervisor as unknown as { mainAgent: { appendMainMessage(role: "user" | "assistant", text: string): Promise<void> } }).mainAgent;

    const first = mainMessages.appendMainMessage("user", "first message");
    await waitUntil(() => store.firstMainSaveStarted);
    const second = mainMessages.appendMainMessage("assistant", "second message");
    await settle();

    store.releaseFirstMainSave();
    await Promise.all([first, second]);

    const persisted = await store.loadMainAgentState();
    expect(persisted.messages.map((message) => ({ role: message.role, text: message.text }))).toEqual([
      { role: "user", text: "first message" },
      { role: "assistant", text: "second message" },
    ]);
  });

  // Pi emits both `turn_end` and `agent_end` for a single agent run, both of which
  // pi-event-normalizer.ts maps to `status:"completed"`. They arrive back-to-back
  // through the same fire-and-forget subscriber, and the previous applyMainRuntimeEvent
  // implementation cleared `mainDraft` only AFTER `await appendMainMessage`, so the
  // second terminal event read the still-populated draft and re-emitted both the
  // `mainMessage` (Picky menu-bar Messages tab) and the `quickReply` (TTS) events.
  // Two consecutive runtime status events with the same draft must produce exactly
  // one assistant message and one quickReply.
  it("deduplicates a duplicated terminal status event so the main reply and TTS only fire once per turn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    const broadcastedMainMessages: Array<{ role: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));
    supervisor.on("mainMessage", (message) => broadcastedMainMessages.push({ role: message.role, text: message.text }));

    await supervisor.route(context("안녕"));
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Running" });
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "안녕하세요. 무엇을 도와드릴까요?" });
    // Replay Pi's `turn_end` -> `agent_end` pair: both normalize to `status:"completed"`
    // and arrive synchronously back-to-back.
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: "안녕하세요. 무엇을 도와드릴까요?" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: "안녕하세요. 무엇을 도와드릴까요?" });
    await settle();

    // Both the user-visible Messages tab (broadcasted via `mainMessage`) and the TTS
    // pipeline (driven by `quickReply`) must see exactly one assistant entry per turn.
    expect(replies.filter((reply) => reply.text === "안녕하세요. 무엇을 도와드릴까요?")).toHaveLength(1);
    expect(broadcastedMainMessages.filter((message) => message.role === "assistant")).toEqual([
      { role: "assistant", text: "안녕하세요. 무엇을 도와드릴까요?" },
    ]);
    expect(supervisor.listMainMessages().map((message) => ({ role: message.role, text: message.text }))).toEqual([
      { role: "user", text: "안녕" },
      { role: "assistant", text: "안녕하세요. 무엇을 도와드릴까요?" },
    ]);

    // The next turn must re-arm: a fresh assistant_delta + status:completed pair
    // (without an explicit status:running between them, mirroring follow-up flows
    // used elsewhere in this suite) should produce a new reply, not be swallowed
    // by the guard.
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "두 번째 답변" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => replies.filter((reply) => reply.text === "두 번째 답변").length === 1);

    expect(replies.filter((reply) => reply.text === "두 번째 답변")).toHaveLength(1);
    expect(broadcastedMainMessages.filter((message) => message.text === "두 번째 답변")).toEqual([
      { role: "assistant", text: "두 번째 답변" },
    ]);
  });

  // Per-turn TTS flush. When the main agent answers with [text -> tool -> text],
  // the user expects each text block to be a separate TTS playback rather than the
  // concatenated 'text1 text2' the supervisor used to emit at agent_end. The runtime
  // surfaces an explicit `turn_text_complete` event for the intermediate-turn case
  // (carrying the text the LLM streamed in that turn), and the supervisor flushes
  // mainDraft right then so the next turn's deltas accumulate cleanly.
  it("flushes per-turn assistant text as separate quickReplies when a turn ends with text followed by tool calls", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    const finalFlags: Array<boolean | undefined> = [];
    supervisor.on("quickReply", (contextId, text, metadata) => {
      replies.push({ contextId, text });
      finalFlags.push(metadata?.isFinal);
    });

    await supervisor.route(context("현재 시각 알려줘"));
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Running" });
    // Turn 1: LLM streamed an intro before calling a tool. The intro deltas land
    // in mainDraft just like a normal reply.
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "잠시만요, 도구 호출하고 이어서 말씀드릴게요." });
    // Pi's turn_end for a turn that mixed text + tool calls now surfaces as an
    // explicit per-turn flush. The supervisor must emit a quickReply with the
    // accumulated text and clear its draft so turn 2's deltas do not stack on
    // top of turn 1's text.
    mainRuntime.handle?.emit({ type: "turn_text_complete", text: "잠시만요, 도구 호출하고 이어서 말씀드릴게요." });
    await settle();

    expect(replies).toEqual([
      { contextId: "context-현재 시각 알려줘", text: "잠시만요, 도구 호출하고 이어서 말씀드릴게요." },
    ]);

    // Turn 2: tool result came back, LLM streams the actual answer and the agent
    // run terminates. The terminal status must produce a fresh quickReply containing
    // ONLY turn 2's text, never the concatenation of turn 1 + turn 2.
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "지금 시각은 소 9시 47분입니다." });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(replies).toEqual([
      { contextId: "context-현재 시각 알려줘", text: "잠시만요, 도구 호출하고 이어서 말씀드릴게요." },
      { contextId: "context-현재 시각 알려줘", text: "지금 시각은 소 9시 47분입니다." },
    ]);
    expect(finalFlags).toEqual([false, true]);
    // The persisted main-message transcript also keeps the two assistant lines
    // separate, matching what the user sees in the menu-bar Messages tab.
    expect(supervisor.listMainMessages().map((message) => ({ role: message.role, text: message.text }))).toEqual([
      { role: "user", text: "현재 시각 알려줘" },
      { role: "assistant", text: "잠시만요, 도구 호출하고 이어서 말씀드릴게요." },
      { role: "assistant", text: "지금 시각은 소 9시 47분입니다." },
    ]);
  });

  // Regression: the app forgets a streamed sentence once it finished speaking it, so a
  // quickReply that arrives later is read aloud again. Tool arguments can stream for
  // seconds after a short sentence, so the intro must flush the moment the tool call
  // starts, not when the message ends, and must not flush a second time then.
  it("speaks a tool's intro text once, as soon as the tool call starts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    const replies: Array<{ text: string; didStreamNarration?: boolean }> = [];
    supervisor.on("quickReply", (_contextId, text, metadata: { didStreamNarration?: boolean } = {}) => replies.push({ text, ...(metadata.didStreamNarration ? { didStreamNarration: true } : {}) }));

    await supervisor.route(context("할인 매출 뽑아줘"));
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Running" });
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "할인 계산 오류를 찾았어. 진행 방식을 골라 줘." });
    mainRuntime.handle?.emit({ type: "tool_call_preparing" });
    await waitUntil(() => replies.length === 1);
    expect(replies).toEqual([{ text: "할인 계산 오류를 찾았어. 진행 방식을 골라 줘.", didStreamNarration: true }]);

    // More argument deltas, then the message ends: nothing is spoken again. The exact reply
    // list below fails if either event flushed the intro a second time.
    mainRuntime.handle?.emit({ type: "tool_call_preparing" });
    mainRuntime.handle?.emit({ type: "turn_text_complete", text: "할인 계산 오류를 찾았어. 진행 방식을 골라 줘." });

    // After the tool, the next step's answer is its own reply.
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "Task로 이어서 고칠게." });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => replies.length === 2);
    expect(replies.map((reply) => reply.text)).toEqual(["할인 계산 오류를 찾았어. 진행 방식을 골라 줘.", "Task로 이어서 고칠게."]);
    expect(supervisor.listMainMessages().filter((message) => message.role === "assistant").map((message) => message.text))
      .toEqual(["할인 계산 오류를 찾았어. 진행 방식을 골라 줘.", "Task로 이어서 고칠게."]);
  });

  // A turn_text_complete without any buffered text (e.g. a noisy normalizer fallback
  // or a runtime that emits it on a DSL-only turn) must not emit a blank quickReply,
  // but must still settle the app-side waiting state.
  it("settles turn_text_complete with no buffered draft text without a quick reply", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    const settledContexts: string[] = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));
    const finalFlags: boolean[] = [];
    supervisor.on("mainTurnSettled", (contextId, isFinal) => {
      settledContexts.push(contextId);
      finalFlags.push(isFinal);
    });

    await supervisor.route(context("도구만"));
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Running" });
    mainRuntime.handle?.emit({ type: "turn_text_complete", text: "" });
    await settle();

    expect(replies).toEqual([]);
    expect(settledContexts).toEqual(["context-도구만"]);
    expect(finalFlags).toEqual([false]);
  });

  // Non-streaming main runtimes (or any future adapter that emits an entire
  // assistant message in one shot rather than via `assistant_delta`) deliver
  // their turn text only through `turn_text_complete.text`. mainDraft is empty
  // in that path, so the supervisor must fall back to the event payload when
  // flushing, otherwise the per-turn TTS announcement is silently dropped.
  it("falls back to turn_text_complete.text when mainDraft is empty", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    await supervisor.route(context("시각 알려줘"));
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Running" });
    mainRuntime.handle?.emit({ type: "turn_text_complete", text: "파일 확인해볼게요." });
    await waitUntil(() => replies.some((reply) => reply.contextId === "context-시각 알려줘" && reply.text === "파일 확인해볼게요."));

    expect(replies).toEqual([
      { contextId: "context-시각 알려줘", text: "파일 확인해볼게요." },
    ]);
    expect(supervisor.listMainMessages().map((message) => ({ role: message.role, text: message.text }))).toEqual([
      { role: "user", text: "시각 알려줘" },
      { role: "assistant", text: "파일 확인해볼게요." },
    ]);
  });

  // Picky's TTS setting (Voice tab) propagates to agentd. The supervisor stores
  // the current value (defaults to true) and fires change listeners on real transitions.
  it("tracks ttsEnabled state and notifies listeners on every change", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir));
    const changes: boolean[] = [];
    const unsubscribe = supervisor.onTTSEnabledChange((enabled) => changes.push(enabled));

    // Default state is enabled so fresh installs keep audio responses until
    // the user explicitly opts out.
    expect(supervisor.getTTSEnabled()).toBe(true);

    supervisor.setTTSEnabled(false);
    expect(supervisor.getTTSEnabled()).toBe(false);
    supervisor.setTTSEnabled(true);
    expect(supervisor.getTTSEnabled()).toBe(true);

    // Idempotent: setting the same value again must NOT fire a listener again,
    // otherwise downstream subscribers would thrash on every settings broadcast
    // even when nothing changed.
    supervisor.setTTSEnabled(true);

    expect(changes).toEqual([false, true]);

    unsubscribe();
    supervisor.setTTSEnabled(false);
    expect(changes).toEqual([false, true]);
  });

  // Defense-in-depth for the user-reported full-text-twice TTS bug. The persisted Pi session
  // JSONL recorded exactly one assistant message (stopReason:"stop") yet TTS played the full
  // reply twice, proving the duplication happens at `applyMainRuntimeEvent` emit time on a
  // path that bypasses Guard A (`mainTerminalProcessed`). Simulate that bypass by re-arming
  // the guard between two terminal events for the same turn and verify the second identical
  // emit on the same context is suppressed within the 2s window.
  it("suppresses a duplicate main quick reply with identical (contextId, text) within a 2s window even if Guard A is bypassed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    await supervisor.route(context("안녕"));
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Running" });
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "응, 잘 들려. 무슨 일 도와줄까?" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();
    // Simulate a Guard-A bypass: a stray assistant_delta replays the same full text and
    // re-arms `mainTerminalProcessed`, then a second status:completed arrives. Without the
    // (contextId, text, time) dedup, this would emit a second identical quickReply and
    // drive a second TTS playback of the same reply.
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "응, 잘 들려. 무슨 일 도와줄까?" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(replies.filter((reply) => reply.text === "응, 잘 들려. 무슨 일 도와줄까?")).toHaveLength(1);
  });

  // Counterpart of the dedup guard: a legitimate same-text reply on a different contextId
  // (e.g. two voice turns that both end with "OK") must still surface as two quickReply
  // emits. The dedup key must include contextId to avoid swallowing this case.
  it("does not suppress an identical reply text when the context id differs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    await supervisor.route(context("첫 질문"));
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "OK" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();
    await supervisor.route(context("두번째 질문"));
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "OK" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(replies.filter((reply) => reply.text === "OK")).toHaveLength(2);
  });

  it("resets Picky messages and starts the next prompt on a new handle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), store, { mainRuntime });

    await supervisor.route(context("이전 질문"));
    const previousHandle = mainRuntime.handle;
    previousHandle?.emit({ type: "log", line: "pi session: /tmp/previous-main.jsonl" });
    previousHandle?.emit({ type: "assistant_delta", delta: "이전 답변" });
    previousHandle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    await supervisor.resetMainAgent();
    previousHandle?.emit({ type: "assistant_delta", delta: "늦은 답변" });
    previousHandle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(previousHandle?.aborts).toBe(1);
    expect(previousHandle?.disposes).toBe(1);
    expect(supervisor.listMainMessages()).toEqual([]);
    expect(await store.loadMainAgentState()).toEqual({ messages: [] });

    await supervisor.route(context("새 질문"));

    expect(mainRuntime.createCalls).toBe(2);
    expect(mainRuntime.handle).not.toBe(previousHandle);
    expect(supervisor.listMainMessages().map((message) => message.text)).toEqual(["새 질문"]);
  });

  it("leaves a reset cron-owning Picky session draining without creating a hidden resume host", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-reset-draining-"));
    const mainRuntime = new ResumeTrackingRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    await supervisor.route(context("cron 작업이 있는 질문"));
    const discardedHandle = mainRuntime.handle;
    discardedHandle?.emit({ type: "log", line: "pi session: /tmp/picky-main-cron-owner.jsonl" });
    await waitUntil(() => supervisor.mainAgentSessionInfo().sessionFilePath === "/tmp/picky-main-cron-owner.jsonl");

    await supervisor.resetMainAgent();

    expect(discardedHandle?.disposes).toBe(1);
    expect(mainRuntime.resumeCalls).toEqual([]);
    await expect(discardedHandle!.followUp({ text: "deferred cron input", imagePaths: [] })).rejects.toThrow(/disposed/);
  });

  it("aborts the active Picky turn without clearing visible message history", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), store, { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    await supervisor.route(context("이전 질문"));
    const previousHandle = mainRuntime.handle;
    previousHandle?.emit({ type: "status", status: "running", summary: "Running" });
    await settle();

    await supervisor.abortMainAgent();
    previousHandle?.emit({ type: "assistant_delta", delta: "늦은 이전 답변" });
    previousHandle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(previousHandle?.aborts).toBe(1);
    expect(replies).toEqual([]);
    expect(supervisor.listMainMessages().map((message) => ({ role: message.role, text: message.text }))).toEqual([
      { role: "user", text: "이전 질문" },
    ]);
    expect((await store.loadMainAgentState()).messages.map((message) => message.text)).toEqual(["이전 질문"]);

    await supervisor.route(context("새 질문"));
    const nextHandle = mainRuntime.handle;
    nextHandle?.emit({ type: "assistant_delta", delta: "새 답변" });
    nextHandle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(mainRuntime.createCalls).toBe(1);
    expect(nextHandle).toBe(previousHandle);
    expect(replies).toEqual([{ contextId: "context-새 질문", text: "새 답변" }]);
    expect(supervisor.listMainMessages().map((message) => ({ role: message.role, text: message.text }))).toEqual([
      { role: "user", text: "이전 질문" },
      { role: "user", text: "새 질문" },
      { role: "assistant", text: "새 답변" },
    ]);
  });

  it("holds external delivery until the replacement voice prompt is accepted", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-external-delivery-pause-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    await supervisor.route(context("첫 음성 입력"));
    const handle = mainRuntime.handle!;
    let pauseStateWhileVoicePromptAccepted: boolean | undefined;
    handle.onFollowUp = (current) => {
      pauseStateWhileVoicePromptAccepted = current.externalDeliveryPaused.at(-1);
    };
    await supervisor.abortMainAgent();
    expect(handle.externalDeliveryPaused.at(-1)).toBe(true);

    await supervisor.route(context("대체 음성 입력"));

    // Cron observes the same host barrier and therefore cannot queue an external
    // follow-up until this explicit voice prompt has been accepted by Pi.
    expect(pauseStateWhileVoicePromptAccepted).toBe(true);
    expect(handle.externalDeliveryPaused.at(-1)).toBe(false);
  });

  it("reuses the aborted Picky handle for the next voice route without a same-file resume", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-abort-reuse-"));
    const mainRuntime = new ResumeTrackingRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    await supervisor.route(context("이전 음성 입력"));
    const interruptedHandle = mainRuntime.handle;
    interruptedHandle?.emit({ type: "log", line: "pi session: /tmp/picky-main-after-abort.jsonl" });
    await settle();

    await supervisor.abortMainAgent();
    // Events from the settled old turn must stay invisible while PTT records.
    interruptedHandle?.emit({ type: "assistant_delta", delta: "늦은 이전 답변" });
    interruptedHandle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitForRuntimeEvents(supervisor, "picky");

    await supervisor.route(context("다음 음성 입력"));

    expect(mainRuntime.resumeCalls).toEqual([]);
    expect(mainRuntime.createCalls).toBe(1);
    expect(mainRuntime.handle).toBe(interruptedHandle);
    expect(mainRuntime.handle?.followUps).toHaveLength(1);
    expect(mainRuntime.handle?.followUps[0]?.text).toContain("다음 음성 입력");
    expect(supervisor.listMainMessages().map((message) => message.text)).toEqual(["이전 음성 입력", "다음 음성 입력"]);
  });

  it("aborts a pending prewarmed Picky handle after voice input cancels it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const mainRuntime = new DeferredPrewarmRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    const prewarm = supervisor.prewarmMainAgent("/tmp/project");
    await settle();
    const pendingHandle = mainRuntime.handle;

    expect(mainRuntime.prewarmCalls).toBe(1);
    expect(pendingHandle).toBeDefined();

    await supervisor.abortMainAgent();
    mainRuntime.resolvePendingPrewarm();
    await prewarm;
    await settle();

    expect(pendingHandle?.aborts).toBe(1);

    await supervisor.route(context("새 음성 입력"));

    expect(mainRuntime.createCalls).toBe(0);
    expect(mainRuntime.handle).toBe(pendingHandle);
    expect(pendingHandle?.followUps[0]?.text).toContain("새 음성 입력");
    expect(supervisor.listMainMessages().map((message) => message.text)).toEqual(["새 음성 입력"]);
  });

  it("keeps only the latest 100 Picky user and assistant messages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    for (let index = 0; index < 101; index += 1) {
      await supervisor.route(context(`메시지 ${index}`));
      mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
      await settle();
    }

    const messages = supervisor.listMainMessages();
    expect(messages).toHaveLength(100);
    expect(messages[0]).toMatchObject({ role: "user", text: "메시지 1" });
    expect(messages.at(-1)).toMatchObject({ role: "user", text: "메시지 100" });
  });

  it("compacts the main Pi session in place after the idle window once the turn limit is reached", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-idle-compaction-turns-"));
    const store = new SessionStore(dir);
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), store, { mainRuntime, mainCompactionIdleMs: 20 });

    for (let index = 0; index < 20; index += 1) {
      await supervisor.route(context(`질문 ${index}`));
      mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
      await settle();
    }
    const handle = mainRuntime.handle;

    // No teardown at route time: the same live handle is kept, so in-memory session state
    // (e.g. scheduled delay timers) survives instead of being lost to a session shutdown.
    expect(mainRuntime.createCalls).toBe(1);
    expect(handle?.aborts).toBe(0);
    expect(handle?.compactCalls).toHaveLength(0);

    // The idle timer fires an in-place compaction on the same handle/session.
    await waitUntil(() => (handle?.compactCalls.length ?? 0) > 0);
    expect(mainRuntime.createCalls).toBe(1);
    expect(mainRuntime.handle).toBe(handle);

    let state = await store.loadMainAgentState();
    for (let attempt = 0; attempt < 50 && state.lastRolloverReason !== "turn-limit:20"; attempt += 1) {
      await settle();
      state = await store.loadMainAgentState();
    }
    expect(state.lastRolloverReason).toBe("turn-limit:20");
    expect(state.epochTurnCount).toBe(0);

    // Regression for standing rules being lost to compaction: the bootstrap message that
    // compaction summarises away must not be the only carrier of the runtime contract.
    for (const injection of mainRuntime.handle?.bootstrapInjections ?? []) {
      expect(injection.user).not.toContain("[RECT:");
      expect(injection.user).not.toContain("Never call `picky submit`");
    }
    expect(buildPickyRuntimeContract(new Set())).toContain("[RECT: x=<number>");
  });

  it("does not compact the main Pi session while it is still being actively used", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-active-no-compaction-"));
    const mainRuntime = new ManualRuntime();
    // Idle window longer than the test's active turns so compaction never becomes eligible mid-use.
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime, mainCompactionIdleMs: 10_000 });

    for (let index = 0; index < 22; index += 1) {
      await supervisor.route(context(`질문 ${index}`));
      mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
      await settle();
    }

    // Threshold is met, but the user never went idle, so no compaction ran.
    expect(mainRuntime.handle?.compactCalls).toHaveLength(0);
    expect(mainRuntime.createCalls).toBe(1);
    expect(mainRuntime.handle?.aborts).toBe(0);
  });

  it("compacts in place once context usage crosses the proactive threshold and the session goes idle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-idle-compaction-context-"));
    const store = new SessionStore(dir);
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), store, { mainRuntime, mainCompactionIdleMs: 20 });

    await supervisor.route(context("첫 질문"));
    const handle = mainRuntime.handle;
    handle?.emit({ type: "context_usage", usage: { tokens: 120_000, contextWindow: 200_000, percent: 60 } });
    handle?.emit({ type: "status", status: "completed", summary: "Completed" });

    await waitUntil(() => (handle?.compactCalls.length ?? 0) > 0);
    expect(mainRuntime.createCalls).toBe(1);
    expect(mainRuntime.handle).toBe(handle);
    let contextState = await store.loadMainAgentState();
    for (let attempt = 0; attempt < 50 && contextState.lastRolloverReason !== "context:60%"; attempt += 1) {
      await settle();
      contextState = await store.loadMainAgentState();
    }
    expect(contextState.lastRolloverReason).toBe("context:60%");
  });

  it("buffers user input that arrives during an in-place compaction and delivers it afterward", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-compaction-buffer-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime, mainCompactionIdleMs: 20 });

    await supervisor.route(context("첫 질문"));
    const handle = mainRuntime.handle!;
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    // Simulate an in-flight compaction, then route input while it is running.
    handle.isCompacting = true;
    handle.emit({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "threshold" });
    await supervisor.route(context("압축 중 입력"));
    expect(handle.followUps.map((prompt) => prompt.text).some((text) => text.includes("압축 중 입력"))).toBe(false);

    // Compaction settles: the buffered input is delivered as a follow-up turn.
    handle.isCompacting = false;
    handle.emit({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "threshold" });
    await waitUntil(() => handle.followUps.some((prompt) => prompt.text.includes("압축 중 입력")));
    expect(supervisor.listMainMessages().at(-1)).toMatchObject({ role: "user", text: "압축 중 입력" });
  });

  it("does not roll over the main Pi session solely because the persisted session file is large", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-large-session-file-"));
    const largeSessionFile = join(dir, "large-main-session.jsonl");
    await writeFile(largeSessionFile, "x".repeat(2_100_000), "utf8");
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    await supervisor.route(context("첫 질문"));
    const handle = mainRuntime.handle;
    handle?.emit({ type: "log", line: `pi session: ${largeSessionFile}` });
    handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    await supervisor.route(context("두 번째 질문"));

    expect(handle?.aborts).toBe(0);
    expect(mainRuntime.createCalls).toBe(1);
    expect(mainRuntime.handle).toBe(handle);
    expect(handle?.followUps).toHaveLength(1);
    expect(handle?.followUps[0].text).toContain("두 번째 질문");
  });

  it("resumes the persisted Picky Pi session after daemon restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    await store.saveMainAgentState({ sessionFilePath: "/tmp/main-pi-session.jsonl", cwd: "/tmp/project", messages: [] });
    const mainRuntime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), store, { mainRuntime });
    await supervisor.load();

    await supervisor.route(context("재시작 후 질문"));

    expect(mainRuntime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/main-pi-session.jsonl", cwd: "/tmp/project", sessionId: "picky" }]);
    expect(mainRuntime.handle?.followUps).toHaveLength(1);
    expect(mainRuntime.handle?.followUps[0].text).toContain("재시작 후 질문");
    expect(supervisor.listMainMessages().map((message) => message.text)).toEqual(["재시작 후 질문"]);
  });

  it("tears down a bloated persisted main Pi session on restart instead of resuming it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-restart-teardown-"));
    const store = new SessionStore(dir);
    const bloatedSessionFile = join(dir, "bloated-main-session.jsonl");
    // Simulate a long-lived session whose file bloated past the teardown threshold from
    // repeated in-place compactions.
    await writeFile(bloatedSessionFile, "x".repeat(2_100_000), "utf8");
    await store.saveMainAgentState({
      sessionFilePath: bloatedSessionFile,
      cwd: "/tmp/project",
      messages: [{ role: "user", text: "이전 질문", createdAt: new Date().toISOString() }],
    });
    const mainRuntime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), store, {
      mainRuntime,
      // The whole old session, summarized: older than the recent messages the memo lists.
      summarizeMainSessionFile: async (file) => (file === bloatedSessionFile ? "TOTP는 시간 기반 일회용 비밀번호라고 답함" : undefined),
    });
    await supervisor.load();

    // Teardown cleared the session file pointer and carried a compact summary as a memo.
    const afterLoad = await store.loadMainAgentState();
    expect(afterLoad.sessionFilePath).toBeUndefined();
    expect(afterLoad.lastRolloverReason).toBe("restart");
    expect(afterLoad.compactSummary).toContain("이전 질문");
    expect(afterLoad.compactSummary).toContain("TOTP는 시간 기반 일회용 비밀번호라고 답함");

    await supervisor.route(context("재시작 후 질문"));

    // No resume: a fresh session is created and seeded with the carried summary.
    expect(mainRuntime.resumeCalls).toEqual([]);
    expect(mainRuntime.handle?.bootstrapInjections.at(-1)?.user).toContain("이전 질문");
    expect(mainRuntime.handle?.bootstrapInjections.at(-1)?.user).toContain("TOTP는 시간 기반 일회용 비밀번호라고 답함");
    expect(supervisor.listMainMessages().map((message) => message.text)).toEqual(["이전 질문", "재시작 후 질문"]);
  });

  it("resumes a main Pi session on restart when screenshots, not conversation, make the file large", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-restart-screenshots-"));
    const store = new SessionStore(dir);
    const sessionFile = join(dir, "screenshot-heavy-main-session.jsonl");
    const screenshotTurn = (index: number) => JSON.stringify({ type: "message", id: `u${index}`, message: { role: "user", content: [
      { type: "text", text: `# Picky turn ${index}` },
      { type: "image", mimeType: "image/jpeg", data: "A".repeat(400_000) },
    ] } });
    await writeFile(sessionFile, Array.from({ length: 10 }, (_, index) => screenshotTurn(index)).join("\n") + "\n", "utf8");
    await store.saveMainAgentState({
      sessionFilePath: sessionFile,
      cwd: "/tmp/project",
      messages: [{ role: "user", text: "이전 질문", createdAt: new Date().toISOString() }],
    });
    const mainRuntime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), store, { mainRuntime });
    await supervisor.load();

    expect((await store.loadMainAgentState()).sessionFilePath).toBe(sessionFile);
    await supervisor.route(context("재시작 후 질문"));
    expect(mainRuntime.resumeCalls).toEqual([{ sessionFilePath: sessionFile, cwd: "/tmp/project", sessionId: "picky" }]);
  });

  it("reuses the same Picky handle for later voice turns", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    await supervisor.route(context("첫 번째"));
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "첫 응답" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();
    await supervisor.route(context("두 번째"));

    expect(mainRuntime.createCalls).toBe(1);
    expect(mainRuntime.handle?.followUps).toHaveLength(1);
    expect(mainRuntime.handle?.followUps[0].text).toContain("두 번째");
  });

  it("soft-switches the active Picky main model without resetting the Pi session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-model-soft-switch-"));
    const store = new SessionStore(dir);
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), store, { mainRuntime });

    await supervisor.route(context("첫 질문"));
    const handle = mainRuntime.handle!;
    handle.emit({ type: "log", line: "pi session: /tmp/picky-main.jsonl" });
    handle.emit({ type: "assistant_delta", delta: "첫 답변" });
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    await supervisor.setMainAgentModel("anthropic/claude-sonnet-4-5");

    expect(mainRuntime.modelPatterns).toEqual(["anthropic/claude-sonnet-4-5"]);
    expect(handle.modelPatterns).toEqual(["anthropic/claude-sonnet-4-5"]);
    expect(handle.aborts).toBe(0);
    expect(mainRuntime.handle).toBe(handle);
    expect((await store.loadMainAgentState()).sessionFilePath).toBe("/tmp/picky-main.jsonl");

    await supervisor.route(context("두 번째 질문"));

    expect(mainRuntime.createCalls).toBe(1);
    expect(mainRuntime.handle).toBe(handle);
    expect(handle.followUps.at(-1)?.text).toContain("두 번째 질문");
  });

  it("restores automatic Picky main model selection on the active Pi session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-model-auto-soft-switch-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    await supervisor.route(context("첫 질문"));
    const handle = mainRuntime.handle!;

    await supervisor.setMainAgentModel("anthropic/claude-sonnet-4-5");
    await supervisor.setMainAgentModel("");

    expect(mainRuntime.modelPatterns).toEqual(["anthropic/claude-sonnet-4-5", undefined]);
    expect(handle.modelPatterns).toEqual(["anthropic/claude-sonnet-4-5", undefined]);
    expect(handle.aborts).toBe(0);
    expect(mainRuntime.handle).toBe(handle);
  });

  it("renames the main agent without touching the live turn, handle, or transcript", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-display-name-"));
    const store = new SessionStore(dir);
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), store, { mainRuntime, mainAgentDisplayName: "루미" });
    expect(supervisor.mainAgentDisplayName()).toBe("루미");

    await supervisor.route(context("첫 질문"));
    const handle = mainRuntime.handle!;
    handle.emit({ type: "log", line: "pi session: /tmp/picky-main-name.jsonl" });
    handle.emit({ type: "status", status: "running", summary: "Started" });
    handle.emit({ type: "assistant_delta", delta: "진행 중인 답변" });
    supervisor.setMainAgentDisplayName("새 이름");

    expect(supervisor.mainAgentDisplayName()).toBe("새 이름");
    expect(mainRuntime.createCalls).toBe(1);
    expect(mainRuntime.handle).toBe(handle);
    expect(handle.aborts).toBe(0);
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntilAsync(async () => {
      const persisted = await store.loadMainAgentState();
      return persisted.sessionFilePath === "/tmp/picky-main-name.jsonl"
        && persisted.messages.some((message) => message.text === "진행 중인 답변");
    });
    expect(supervisor.listMainMessages().map((message) => message.text)).toContain("진행 중인 답변");
    expect((await store.loadMainAgentState()).sessionFilePath).toBe("/tmp/picky-main-name.jsonl");

    await supervisor.route(context("두 번째 질문"));
    expect(mainRuntime.createCalls).toBe(1);
    expect(handle.followUps.at(-1)?.text).toContain("두 번째 질문");
  });

  it("interrupts the active Picky turn when newer voice input arrives", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    await supervisor.prewarmMainAgent("/tmp/project");
    await supervisor.route(context("첫 질문"));
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Started" });
    await supervisor.route(context("두 번째 질문"));
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "두 번째 응답" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(mainRuntime.handle?.followUps).toHaveLength(1);
    expect(mainRuntime.handle?.interrupts).toHaveLength(1);
    expect(mainRuntime.handle?.interrupts[0].text).toContain("두 번째 질문");
    expect(replies).toEqual([{ contextId: "context-두 번째 질문", text: "두 번째 응답" }]);
  });

  it("does not attach an aborted previous main reply to the newer input", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-interrupt-aborted-reply-"));
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    await supervisor.prewarmMainAgent("/tmp/project");
    await supervisor.route(context("이전 입력"));
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Started" });
    await supervisor.route(context("새 입력"));

    // Pi may flush partial assistant text from the aborted previous turn before its
    // cancelled terminal event arrives. That stale text must not become the answer to
    // `새 입력` just because the supervisor already switched `mainReplyContextId`.
    mainRuntime.handle?.emit({ type: "assistant_delta", inputId: "main-turn-2", delta: "이전 입력에 대한 늦은 답변" });
    mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-2", status: "cancelled", summary: "Interrupted turn aborted" });
    mainRuntime.handle?.emit({ type: "assistant_delta", inputId: "main-turn-3", delta: "새 입력에 대한 답변" });
    mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-3", status: "completed", summary: "Completed" });
    await settle();

    expect(mainRuntime.handle?.interrupts).toHaveLength(1);
    expect(replies).toEqual([{ contextId: "context-새 입력", text: "새 입력에 대한 답변" }]);
    expect(supervisor.listMainMessages().map((message) => ({ role: message.role, text: message.text }))).toEqual([
      { role: "user", text: "이전 입력" },
      { role: "user", text: "새 입력" },
      { role: "assistant", text: "새 입력에 대한 답변" },
    ]);
  });

  it("lets replacement main deltas flow when the new running event beats the old cancelled status", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-interrupt-running-before-cancel-"));
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    await supervisor.prewarmMainAgent("/tmp/project");
    await supervisor.route(context("이전 입력"));
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Started" });
    await supervisor.route(context("새 입력"));

    mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-3", status: "running", summary: "Replacement started" });
    mainRuntime.handle?.emit({ type: "assistant_delta", inputId: "main-turn-3", delta: "새 입력에 대한 답변" });
    mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-2", status: "cancelled", summary: "Old turn aborted" });
    mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-3", status: "completed", summary: "Completed" });
    await settle();

    expect(replies).toEqual([{ contextId: "context-새 입력", text: "새 입력에 대한 답변" }]);
    expect(supervisor.listMainMessages().map((message) => ({ role: message.role, text: message.text }))).toEqual([
      { role: "user", text: "이전 입력" },
      { role: "user", text: "새 입력" },
      { role: "assistant", text: "새 입력에 대한 답변" },
    ]);
  });

  for (const replacementTerminalStatus of ["completed", "failed"] as const) {
    it(`finalizes a fast ${replacementTerminalStatus} replacement turn before suppressing the old cancelled turn`, async () => {
      const dir = await mkdtemp(join(tmpdir(), `picky-agentd-main-interrupt-fast-${replacementTerminalStatus}-before-cancel-`));
      const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
      const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
      const replies: Array<{ contextId: string; text: string }> = [];
      supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

      await supervisor.prewarmMainAgent("/tmp/project");
      await supervisor.route(context("이전 입력"));
      mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-2", status: "running", summary: "Started" });
      await supervisor.route(context("새 입력"));

      mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-3", status: "running", summary: "Replacement started" });
      mainRuntime.handle?.emit({ type: "assistant_delta", inputId: "main-turn-3", delta: "빠른 대체 응답" });
      mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-3", status: replacementTerminalStatus, summary: "Replacement ended" });
      mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-2", status: "cancelled", summary: "Old turn aborted late" });
      // A failed turn keeps what it wrote and then says that it failed.
      const texts = replacementTerminalStatus === "failed" ? ["빠른 대체 응답", "Replacement ended"] : ["빠른 대체 응답"];
      await waitUntil(() => replies.length === texts.length);

      expect(replies).toEqual(texts.map((text) => ({ contextId: "context-새 입력", text })));
      expect(supervisor.listMainMessages().map((message) => ({ role: message.role, text: message.text }))).toEqual([
        { role: "user", text: "이전 입력" },
        { role: "user", text: "새 입력" },
        ...texts.map((text) => ({ role: "assistant", text })),
      ]);
      expect(supervisor.listMainMessages().at(-1)?.presentation?.code).toBe(replacementTerminalStatus === "failed" ? "requestFailed" : undefined);
    });
  }

  for (const oldTerminalStatus of ["completed", "failed"] as const) {
    it(`lets replacement main deltas flow when the new running event beats the old ${oldTerminalStatus} status`, async () => {
      const dir = await mkdtemp(join(tmpdir(), `picky-agentd-main-interrupt-running-before-${oldTerminalStatus}-`));
      const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
      const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
      const replies: Array<{ contextId: string; text: string }> = [];
      supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

      await supervisor.prewarmMainAgent("/tmp/project");
      await supervisor.route(context("이전 입력"));
      mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Started" });
      await supervisor.route(context("새 입력"));

      mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-3", status: "running", summary: "Replacement started" });
      mainRuntime.handle?.emit({ type: "assistant_delta", inputId: "main-turn-3", delta: "새 입력에 대한 답변" });
      mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-2", status: oldTerminalStatus, summary: "Old turn ended late" });
      mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-3", status: "completed", summary: "Completed" });
      await settle();

      expect(replies).toEqual([{ contextId: "context-새 입력", text: "새 입력에 대한 답변" }]);
      expect(supervisor.listMainMessages().map((message) => ({ role: message.role, text: message.text }))).toEqual([
        { role: "user", text: "이전 입력" },
        { role: "user", text: "새 입력" },
        { role: "assistant", text: "새 입력에 대한 답변" },
      ]);
    });
  }

  it("keeps only the final main reply across consecutive A-B-C interrupts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-main-interrupt-abc-"));
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    await supervisor.prewarmMainAgent("/tmp/project");
    await supervisor.route(context("A"));
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "A started" });
    await supervisor.route(context("B"));
    mainRuntime.handle?.emit({ type: "assistant_delta", inputId: "main-turn-2", delta: "A stale" });
    await supervisor.route(context("C"));
    mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-2", status: "cancelled", summary: "A cancelled" });
    mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-3", status: "cancelled", summary: "B cancelled" });
    mainRuntime.handle?.emit({ type: "assistant_delta", inputId: "main-turn-4", delta: "C final" });
    mainRuntime.handle?.emit({ type: "status", inputId: "main-turn-4", status: "completed", summary: "Completed" });
    await settle();

    expect(mainRuntime.handle?.interrupts).toHaveLength(2);
    expect(replies).toEqual([{ contextId: "context-C", text: "C final" }]);
    expect(supervisor.listMainMessages().map((message) => ({ role: message.role, text: message.text }))).toEqual([
      { role: "user", text: "A" },
      { role: "user", text: "B" },
      { role: "user", text: "C" },
      { role: "assistant", text: "C final" },
    ]);
  });

  it("prewarms Picky without creating a visible session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    await supervisor.prewarmMainAgent("/tmp/project");
    const prewarmedHandle = mainRuntime.handle;
    await supervisor.route(context("첫 실제 입력"));

    expect(mainRuntime.prewarmCalls).toBe(1);
    expect(mainRuntime.createCalls).toBe(0);
    expect(mainRuntime.handle).toBe(prewarmedHandle);
    expect(prewarmedHandle?.followUps).toHaveLength(1);
    expect(prewarmedHandle?.followUps[0].text).toContain("첫 실제 입력");
    expect(supervisor.list()).toEqual([]);
  });

  it("applies configured thinking level to a future prewarmed main runtime", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    await supervisor.setMainAgentThinkingLevel("high");
    await supervisor.prewarmMainAgent("/tmp/project");

    expect(mainRuntime.thinkingLevels).toEqual(["high"]);
    expect(mainRuntime.handle?.thinkingLevels).toEqual(["high"]);
  });

  it("applies configured thinking level to the active main runtime", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    await supervisor.prewarmMainAgent("/tmp/project");
    const handle = mainRuntime.handle!;
    await supervisor.setMainAgentThinkingLevel("xhigh");

    expect(mainRuntime.thinkingLevels).toEqual(["xhigh"]);
    expect(handle.thinkingLevels).toEqual(["xhigh"]);
  });

  it("injects the one-time Picky bootstrap pair on a fresh prewarm", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    await supervisor.prewarmMainAgent("/tmp/project");
    expect(mainRuntime.handle?.bootstrapInjections).toHaveLength(1);
    const injection = mainRuntime.handle!.bootstrapInjections[0]!;
    expect(injection.user).toContain("one-time bootstrap notice");
    expect(injection.user).toContain("## Standing Picky persona and routing");
    expect(injection.user).not.toContain("## Previous Picky epoch summary");
    expect(injection.assistant).toBe("OK");
  });

  it("does not append synthetic guidance when Picky resumes a persisted Pi session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    await store.saveMainAgentState({ sessionFilePath: "/tmp/main-pi-session.jsonl", cwd: "/tmp/project", messages: [] });
    const mainRuntime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), store, { mainRuntime });
    await supervisor.load();

    await supervisor.route(context("재시작 후 질문"));

    expect(mainRuntime.handle?.bootstrapInjections).toEqual([]);
    expect(mainRuntime.handle?.followUps).toHaveLength(1);
  });

  it("injects the bootstrap pair when the main runtime cannot prewarm and goes straight to create", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(new ManualRuntime(), new SessionStore(dir), { mainRuntime });

    await supervisor.route(context("첫 창을연 텍스트"));

    expect(mainRuntime.createCalls).toBe(1);
    expect(mainRuntime.handle?.bootstrapInjections).toHaveLength(1);
  });

  it("defers a Pickle completion notification while the handoff turn is still in flight, then drains it without losing the reply", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    // 1) Voice command routed to Picky — Picky turn starts running.
    const userCtx = context("피클 띄워서 작업 해줘");
    await supervisor.route(userCtx);
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Running" });
    await settle();

    // 2) Main starts the Pickle. The handoff turn has NOT yet emitted
    //    status:completed, and no synthetic acknowledgement is emitted.
    const pickleSession = await supervisor.createPickleFromHandoff(userCtx, { title: "task", instructions: "do it" });
    await supervisor.setNotifyMainOnCompletion(pickleSession.id, true);
    await settle();

    expect(replies.filter((entry) => entry.contextId === userCtx.id)).toEqual([]);

    // 3) Pickle session finishes BEFORE the main handoff turn ends. The
    //    notification must be deferred — sending it now would clobber
    //    mainReplyContextId/mainDraft.
    sideRuntime.handle?.emit({ type: "assistant_delta", delta: "피클 결과 X" });
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(mainRuntime.handle?.followUps ?? []).toHaveLength(0);

    // 4) The main agent emits its own handoff acknowledgement from the tool result.
    //    Once that turn ends, the deferred Pickle completion is delivered as a fresh turn.
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "피클이 시작됐어요. Dock에서 진행을 확인할 수 있어요." });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(mainRuntime.handle?.followUps).toHaveLength(1);
    expect(mainRuntime.handle?.followUps[0]?.text).toContain(`Title: ${pickleSession.title}`);
    expect(replies.filter((entry) => entry.contextId === pickleSession.id)).toHaveLength(0);
    expect(replies.filter((entry) => entry.contextId === userCtx.id)).toEqual([
      { contextId: userCtx.id, text: "피클이 시작됐어요. Dock에서 진행을 확인할 수 있어요." },
    ]);

    // 5) Main processes the Pickle-completion follow-up. Its reply must arrive
    //    against the Pickle session's id, not the original user context.
    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "피클 작업 마쳤어요" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(replies).toContainEqual({ contextId: pickleSession.id, text: "피클 작업 마쳤어요" });
  });

  // Regression for the `/diff-review` follow-up: the previous fix synthesized a `completed`
  // runtime status with `noTurnRan: true` so the HUD spinner clears, but the Pickle session must
  // NOT also notify Picky (no real turn produced any progress). RuntimeEventHandler
  // skips notifyPickleCompletion + materializeTerminalArtifacts when `noTurnRan` is set.
  it("does not notify Picky when a Pickle session synthesizes a completion without running a turn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });

    const userCtx = context("피클 시작");
    await supervisor.route(userCtx);
    const pickleSession = await supervisor.createPickleFromHandoff(userCtx, { title: "task", instructions: "do it" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    // PiSdkRuntimeSession marks synthetic slash-command completions with `noTurnRan: true`.
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Handled without agent turn", noTurnRan: true });
    await settle();

    expect(supervisor.get(pickleSession.id)?.status).toBe("completed");
    expect(mainRuntime.handle?.followUps ?? []).toHaveLength(0);
  });

  it("delivers a Pickle completion notification immediately when Picky is idle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    const userCtx = context("피클 시작");
    await supervisor.route(userCtx);
    const pickleSession = await supervisor.createPickleFromHandoff(userCtx, { title: "task", instructions: "do it" });
    await supervisor.setNotifyMainOnCompletion(pickleSession.id, true);

    // Handoff turn ends BEFORE the Pickle session emits its terminal status.
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    // Now main is idle; Pickle completion must be delivered immediately.
    // Pi can emit both turn_end and agent_end as completed back-to-back; those
    // duplicate terminal events must still produce only one main follow-up.
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => (mainRuntime.handle?.followUps ?? []).length === 1);

    expect(mainRuntime.handle?.followUps).toHaveLength(1);
    expect(mainRuntime.handle?.followUps[0]?.text).toContain(`Title: ${pickleSession.title}`);

    mainRuntime.handle?.emit({ type: "assistant_delta", delta: "바로 끝났어요" });
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => replies.some((reply) => reply.contextId === pickleSession.id && reply.text === "바로 끝났어요"));

    expect(replies).toContainEqual({ contextId: pickleSession.id, text: "바로 끝났어요" });
  });

  it("never queues a deferred notification when notifyMainOnCompletion is disabled", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });

    const userCtx = context("조용히 진행");
    await supervisor.route(userCtx);
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Running" });
    await settle();
    const pickleSession = await supervisor.createPickleFromHandoff(userCtx, { title: "task", instructions: "do it" });
    await supervisor.setNotifyMainOnCompletion(pickleSession.id, false);

    // Pickle terminal status arrives while main is still busy on the handoff turn.
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    // Main turn ends. Drain runs but the disabled flag must keep the queue empty.
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(mainRuntime.handle?.followUps ?? []).toHaveLength(0);
  });

  it("clears deferred Pickle completion notifications when Picky is aborted", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });

    const userCtx = context("긴 작업");
    await supervisor.route(userCtx);
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Running" });
    await settle();
    await supervisor.createPickleFromHandoff(userCtx, { title: "task", instructions: "do it" });

    // Pickle completes while main is still running the handoff turn → deferred.
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    const handleBeforeAbort = mainRuntime.handle;
    expect(handleBeforeAbort?.followUps ?? []).toHaveLength(0);

    // User aborts Picky before the handoff turn finishes. The pending
    // queue must be cleared so a stale terminal event from the orphaned handle
    // can never re-trigger delivery against a fresh main session.
    await supervisor.abortMainAgent();
    handleBeforeAbort?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(handleBeforeAbort?.followUps ?? []).toHaveLength(0);

    // A new Picky turn must not see the dropped notification either.
    await supervisor.route(context("다음 질문"));
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    // The same reusable handle receives the new user turn once. The old deferred
    // Pickle completion must not be appended as a second follow-up after abort.
    expect(mainRuntime.handle?.followUps ?? []).toHaveLength(1);
    expect(mainRuntime.handle?.followUps[0]?.text).toContain("다음 질문");
  });

  it("drops a queued Pickle completion when the user steers the Pickle session before Picky drains it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const sideRuntime = new ManualRuntime();
    const mainRuntime = new ManualRuntime();
    const supervisor = new SessionSupervisor(sideRuntime, new SessionStore(dir), { mainRuntime });
    const replies: Array<{ contextId: string; text: string }> = [];
    supervisor.on("quickReply", (contextId, text) => replies.push({ contextId, text }));

    const userCtx = context("이어서 진행");
    await supervisor.route(userCtx);
    mainRuntime.handle?.emit({ type: "status", status: "running", summary: "Running" });
    await settle();
    const pickleSession = await supervisor.createPickleFromHandoff(userCtx, { title: "task", instructions: "do it" });

    // Pickle completes while main is mid-turn → deferred.
    sideRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    // User immediately steers the Pickle session, which also drops the deferred
    // notification because the pickle run is no longer terminal.
    await supervisor.steerPickleSession(pickleSession.id, "한 번 더 다듬어줘");

    // Main handoff turn ends; the drain must find an empty queue.
    mainRuntime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    expect(mainRuntime.handle?.followUps ?? []).toHaveLength(0);
    expect(replies.filter((entry) => entry.contextId === pickleSession.id)).toEqual([]);
  });


  it("routes complex requests to the long-running runtime", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir), { taskRouter: new StaticTaskRouter({ route: "handoff", reason: "needs tools" }) });

    const session = await supervisor.route(context("코드 수정해줘"));

    expect(session?.title).toBe("코드 수정해줘");
    expect(supervisor.list()).toHaveLength(1);
  });

  it("ignores fire-and-forget setWidget updates", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("widget update"));
    const logEvents: string[] = [];
    let sessionEvents = 0;
    supervisor.on("log", (_sessionId, line) => logEvents.push(line));
    supervisor.on("session", () => { sessionEvents += 1; });
    const logCountBefore = supervisor.get(session.id)?.logs.length ?? 0;

    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: false,
      request: { id: "widget-1", sessionId: session.id, method: "setWidget", createdAt: "2026-05-01T00:00:00.000Z", title: "setWidget" },
    });
    await settle();

    const updated = supervisor.get(session.id);
    expect(updated?.status).toBe("running");
    expect(updated?.pendingExtensionUiRequest).toBeUndefined();
    expect(updated?.logs.length).toBe(logCountBefore);
    expect(logEvents).toEqual([]);
    expect(sessionEvents).toBe(0);
  });

  it("records non-blocking notify requests as visible session messages with severity", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("notify update"));
    const appended: Array<{ text?: string; notifyType?: string }> = [];
    supervisor.on("messageAppended", (_sessionId, message) => appended.push({ text: message.text, notifyType: message.notifyType }));

    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: false,
      request: { id: "notify-1", sessionId: session.id, method: "notify", createdAt: "2026-05-01T00:00:00.000Z", prompt: "Long extension update", notifyType: "warning" },
    });
    await waitUntil(() => appended.some((message) => message.text === "Long extension update" && message.notifyType === "warning"));

    const updated = supervisor.get(session.id);
    expect(updated?.status).toBe("running");
    expect(updated?.pendingExtensionUiRequest).toBeUndefined();
    expect(updated?.messages?.some((message) => message.id === "notify-1" && message.text === "Long extension update" && message.notifyType === "warning")).toBe(true);
    expect(appended).toContainEqual({ text: "Long extension update", notifyType: "warning" });
  });

  it("keeps streamed assistant text in one bubble when notify fires mid-stream", async () => {
    // Regression: an extension `notify` arriving while assistant deltas were still
    // streaming used to flush the in-flight draft and force the remaining deltas
    // into a fresh agent_text message, visibly cutting the response in half with
    // the notify wedged in between (e.g. observational memory hooks bisecting an
    // answer). The notify should record as its own message without splitting the
    // surrounding assistant reply.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("notify mid-stream"));

    runtime.handle?.emit({ type: "assistant_delta", delta: "PR 생성 완료. " });
    runtime.handle?.emit({ type: "assistant_delta", delta: "본문 wrapper 는 flex-1..." });
    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: false,
      request: { id: "notify-mid", sessionId: session.id, method: "notify", createdAt: "2026-05-01T00:00:00.000Z", prompt: "Observational memory: 3 observations recorded", notifyType: "info" },
    });
    runtime.handle?.emit({ type: "assistant_delta", delta: " 은 현상이 안 났는데, " });
    runtime.handle?.emit({ type: "assistant_delta", delta: "Lexical 기본값 이후 회귀로 드러남." });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "done" });
    await waitUntil(() => (supervisor.get(session.id)?.messages ?? []).some((message) => message.kind === "agent_text"));

    const textBubbles = (supervisor.get(session.id)?.messages ?? []).filter((message) => message.kind === "agent_text");
    expect(textBubbles).toHaveLength(1);
    expect(textBubbles[0].text).toBe("PR 생성 완료. 본문 wrapper 는 flex-1... 은 현상이 안 났는데, Lexical 기본값 이후 회귀로 드러남.");
    const visible = (supervisor.get(session.id)?.messages ?? []).filter((message) => message.kind === "agent_text" || message.id === "notify-mid");
    expect(visible.map((message) => ({ id: message.id, kind: message.kind }))).toEqual([
      { id: "notify-mid", kind: "system" },
      { id: textBubbles[0].id, kind: "agent_text" },
    ]);
  });

  it("appends runtime logs without emitting full session updates", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const store = new SessionStore(dir);
    const supervisor = new SessionSupervisor(runtime, store);
    const session = await supervisor.create(context("runtime log"));
    const logEvents: string[] = [];
    let sessionEvents = 0;
    supervisor.on("log", (_sessionId, line) => logEvents.push(line));
    supervisor.on("session", () => { sessionEvents += 1; });

    runtime.handle?.emit({ type: "log", line: "tool output line" });
    await waitUntil(() => logEvents.length === 1);

    expect(supervisor.get(session.id)?.logs.at(-1)).toBe("tool output line");
    expect(logEvents).toEqual(["tool output line"]);
    expect(sessionEvents).toBe(0);
    const persisted = (await store.loadAll()).find((candidate) => candidate.id === session.id);
    expect(persisted?.logs.at(-1)).toBe("tool output line");
  });

  it("preserves concurrent logs while deriving artifacts only from user input", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-concurrent-log-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("concurrent logs"));
    const appendLog = (supervisor as unknown as { appendLog(sessionId: string, line: string): Promise<void> }).appendLog.bind(supervisor);

    await Promise.all([
      appendLog(session.id, "Changed file: M Picky/App.swift - HUD fix\nhttps://github.com/acme/repo/pull/42"),
      appendLog(session.id, "steer: https://github.com/acme/repo/pull/43"),
      appendLog(session.id, "pi session: /tmp/picky-concurrent-pi-session.jsonl"),
    ]);

    const updated = supervisor.get(session.id);
    expect(updated?.logs).toEqual(expect.arrayContaining([
      "Changed file: M Picky/App.swift - HUD fix\nhttps://github.com/acme/repo/pull/42",
      "steer: https://github.com/acme/repo/pull/43",
      "pi session: /tmp/picky-concurrent-pi-session.jsonl",
    ]));
    expect(updated?.changedFiles).toEqual([{ status: "M", path: "Picky/App.swift", summary: "HUD fix" }]);
    expect(updated?.artifacts.some((artifact) => artifact.kind === "github" && artifact.url === "https://github.com/acme/repo/pull/42")).toBe(false);
    expect(updated?.artifacts.some((artifact) => artifact.kind === "github" && artifact.url === "https://github.com/acme/repo/pull/43")).toBe(true);
    expect(updated?.piSessionFilePath).toBe("/tmp/picky-concurrent-pi-session.jsonl");
  });

  it("stores the final assistant answer instead of replacing it with a generic completion label", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("summarize video"));

    runtime.handle?.emit({ type: "assistant_delta", delta: "영상 요약입니다.\n\n핵심 내용은 agentic engineering입니다." });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await settle();

    const updated = supervisor.get(session.id)!;
    expect(updated.status).toBe("completed");
    expect(updated.finalAnswer).toBe("영상 요약입니다.\n\n핵심 내용은 agentic engineering입니다.");
    expect(updated.lastSummary).toBe("영상 요약입니다.");
    expect(updated.artifacts.some((artifact) => artifact.id === "report")).toBe(false);
  });

  it("surfaces a GitHub PR link badge as soon as the assistant message commits, even before terminal status", async () => {
    // Regression: a `/skill:create-pr` follow-up typically leaves the Pickle session at
    // waiting_for_input (not terminal) once the assistant emits "PR 생성 완료:
    // https://github.com/...". `materializeTerminalArtifacts` only runs at terminal status, so
    // the Links row in the HUD used to stay empty until either a new patch refreshed the
    // `gh pr view` cache or the session eventually terminated. The status handler must extract
    // link artifacts from the flushed assistant text on waiting_for_input so the PR badge
    // appears immediately.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-link-waiting-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("create pr"));

    runtime.handle?.emit({ type: "assistant_delta", delta: "PR 생성 완료: https://github.com/example/product/pull/1006\n- 브랜치: refactor/cli-shared-arg-helpers" });
    runtime.handle?.emit({ type: "status", status: "waiting_for_input", summary: "Awaiting next instruction", finalAnswer: "PR 생성 완료: https://github.com/example/product/pull/1006\n- 브랜치: refactor/cli-shared-arg-helpers" });
    await settle();

    const updated = supervisor.get(session.id)!;
    expect(updated.status).toBe("waiting_for_input");
    expect(updated.artifacts.some((artifact) => artifact.kind === "github" && artifact.url === "https://github.com/example/product/pull/1006")).toBe(true);
  });

  it("emits terminal session meta update before terminal artifacts", async () => {
    // Use a link in the final answer so the materializer emits a github
    // artifact at terminal status — this is the only artifact type produced
    // automatically now that session report file generation is gone.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const events: string[] = [];
    supervisor.on("sessionMeta", (updated) => {
      if (updated.status === "completed") events.push("sessionMeta:completed");
    });
    supervisor.on("artifact", (_sessionId, artifact) => events.push(`artifact:${artifact.kind}`));
    // Emit the GitHub URL inside the assistant's final answer so it shows up in
    // session.finalAnswer when the materializer runs at terminal status — not in
    // the initial context (which would emit the artifact at create time, before
    // sessionMeta:completed).
    const session = await supervisor.create(context("ordering terminal"));

    runtime.handle?.emit({ type: "assistant_delta", delta: "Done. PR: https://github.com/acme/repo/pull/99" });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => events.includes("sessionMeta:completed") && events.includes("artifact:github"));

    expect(events.indexOf("sessionMeta:completed")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("artifact:github")).toBeGreaterThan(events.indexOf("sessionMeta:completed"));
    expect(supervisor.get(session.id)?.status).toBe("completed");
  });

  it("appends an `extension ui answer:` log entry summarizing the user's askUserQuestion answer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("answer log"));

    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: {
        id: "ui-form",
        sessionId: session.id,
        method: "askUserQuestion",
        title: "Confirm",
        questions: [
          {
            id: "commit-confirm",
            type: "radio",
            prompt: "Continue?",
            options: [
              { value: "commit", label: "Commit" },
              { value: "stop", label: "Stop and review" },
            ],
          },
        ],
        createdAt: "2026-05-01T00:00:00.000Z",
      },
    });
    await settle();

    await supervisor.answerExtensionUi(session.id, "ui-form", { value: { "commit-confirm": "stop" } });

    const updated = supervisor.get(session.id)!;
    expect(runtime.handle?.extensionUiAnswers).toEqual([{ requestId: "ui-form", value: { value: { "commit-confirm": "stop" } } }]);
    expect(updated.pendingExtensionUiRequest).toBeUndefined();
    expect(updated.logs.includes("extension ui answer: Stop and review")).toBe(true);
    expect(updated.messages?.find((message) => message.id === "ui-form")?.answerRows).toEqual([{ label: "", value: "Stop and review" }]);
    expect(updated.messages?.find((message) => message.id === "ui-form")?.answerValues).toEqual({ "commit-confirm": "stop" });
    // The answered question bubble carries the answer; no user bubble repeats it.
    expect(updated.messages?.some((message) => message.kind === "user_text" && message.text?.includes("Stop and review"))).toBe(false);
  });

  it("keeps an askUserQuestion answer on its bubble when the session is aborted mid-answer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-answer-abort-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("answer then abort"));
    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: {
        id: "ui-race", sessionId: session.id, method: "askUserQuestion", title: "PR",
        questions: [{ id: "link", type: "text", prompt: "Which PR?" }],
        createdAt: "2026-05-01T00:00:00.000Z",
      },
    });
    await waitUntil(() => supervisor.get(session.id)?.pendingExtensionUiRequest?.id === "ui-race");
    // Abort lands while the answer is still being recorded, before the pending request clears.
    runtime.handle!.onAnswerExtensionUi = () => { void supervisor.abort(session.id); };
    await supervisor.answerExtensionUi(session.id, "ui-race", { value: { link: "https://github.com/acme/app/pull/42" } });
    await waitUntil(() => supervisor.get(session.id)?.status === "cancelled");

    const updated = supervisor.get(session.id)!;
    const question = updated.messages?.find((message) => message.id === "ui-race");
    expect(question?.cancelledAt).toBeUndefined();
    expect(question?.answerValues).toEqual({ link: "https://github.com/acme/app/pull/42" });
    // The answer has no user bubble of its own, yet its link still surfaces as an artifact.
    expect(updated.artifacts.some((artifact) => artifact.url === "https://github.com/acme/app/pull/42")).toBe(true);
  });

  it("records per-question answer rows on a multi-question form and none on a skipped one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-answer-rows-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("answer rows"));
    const questions = [
      { id: "version", type: "radio", label: "버전", prompt: "어떤 버전?", options: [{ value: "b2", label: "0.9.3-beta.2" }] },
      { id: "notes", type: "checkbox", prompt: "노트 항목", options: [{ value: "lag", label: "HUD 렉 수정" }] },
      { id: "memo", type: "text", label: "공지" },
    ];
    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: { id: "ui-rows", sessionId: session.id, method: "askUserQuestion", title: "릴리즈", questions, createdAt: "2026-05-01T00:00:00.000Z" },
    });
    await waitUntil(() => supervisor.get(session.id)?.pendingExtensionUiRequest?.id === "ui-rows");
    await supervisor.answerExtensionUi(session.id, "ui-rows", { value: { version: "b2", notes: ["lag", "표 렌더링"], memo: "  " } });

    expect(supervisor.get(session.id)!.messages?.find((message) => message.id === "ui-rows")?.answerRows).toEqual([
      { label: "버전", value: "0.9.3-beta.2" },
      { label: "노트 항목", value: "HUD 렉 수정, 표 렌더링" },
    ]);
    expect(supervisor.get(session.id)!.messages?.find((message) => message.id === "ui-rows")?.answerValues).toEqual({ version: "b2", notes: ["lag", "표 렌더링"] });

    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: { id: "ui-skip", sessionId: session.id, method: "askUserQuestion", title: "다음", questions, createdAt: "2026-05-01T00:00:01.000Z" },
    });
    await waitUntil(() => supervisor.get(session.id)?.pendingExtensionUiRequest?.id === "ui-skip");
    await supervisor.answerExtensionUi(session.id, "ui-skip", { cancelled: true });
    expect(supervisor.get(session.id)!.messages?.find((message) => message.id === "ui-skip")?.answerRows).toBeUndefined();
  });

  it("emits one full session event after answering an extension UI request", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-extension-answer-session-event-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("answer session event"));

    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: { id: "ui-session-event", sessionId: session.id, method: "input", prompt: "Need input", createdAt: "2026-05-01T00:00:00.000Z" },
    });
    await settle();

    const emitted: PickyAgentSession[] = [];
    supervisor.on("session", (updated: PickyAgentSession) => emitted.push(updated));

    await supervisor.answerExtensionUi(session.id, "ui-session-event", "answer");

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ id: session.id, status: "running" });
    expect(emitted[0].pendingExtensionUiRequest).toBeUndefined();
  });

  it("does not emit a session event when an extension UI answer request id is stale", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-extension-answer-stale-event-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("stale answer session event"));

    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: { id: "ui-current", sessionId: session.id, method: "input", prompt: "Need input", createdAt: "2026-05-01T00:00:00.000Z" },
    });
    await settle();

    const emitted: PickyAgentSession[] = [];
    supervisor.on("session", (updated: PickyAgentSession) => emitted.push(updated));

    await supervisor.answerExtensionUi(session.id, "ui-stale", "answer");

    expect(emitted).toEqual([]);
    expect(supervisor.get(session.id)?.pendingExtensionUiRequest?.id).toBe("ui-current");
  });

  it("keeps a follow-up extension UI dialog pending when it arrives while the previous answer is being recorded", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("chained dialogs"));

    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: { id: "ui-first", sessionId: session.id, method: "select", title: "Pick a delay", options: ["delay-1"], createdAt: "2026-05-01T00:00:00.000Z" },
    });
    await settle();

    // Mirror /delay-list: the extension opens its next dialog as soon as the
    // first answer resolves, while the supervisor is still recording the answer.
    runtime.handle!.onAnswerExtensionUi = (handle) => {
      handle.emit({
        type: "extension_ui",
        waitsForInput: true,
        request: { id: "ui-second", sessionId: session.id, method: "select", title: "delay-1 actions", options: ["send now", "cancel"], createdAt: "2026-05-01T00:00:01.000Z" },
      });
    };
    await supervisor.answerExtensionUi(session.id, "ui-first", "delay-1");
    await settle();

    const updated = supervisor.get(session.id)!;
    expect(updated.logs.includes("extension ui answer: delay-1")).toBe(true);
    expect(updated.pendingExtensionUiRequest?.id).toBe("ui-second");
    expect(updated.status).toBe("waiting_for_input");
  });

  it("does not append an answer log when the user cancels an extension UI request", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const session = await supervisor.create(context("cancel answer"));

    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: { id: "ui-cancel", sessionId: session.id, method: "input", prompt: "Need input", createdAt: "2026-05-01T00:00:00.000Z" },
    });
    await settle();

    await supervisor.answerExtensionUi(session.id, "ui-cancel", { cancelled: true });

    const updated = supervisor.get(session.id)!;
    expect(updated.pendingExtensionUiRequest).toBeUndefined();
    expect(updated.logs.some((line) => line.startsWith("extension ui answer:"))).toBe(false);
  });

  it("emits waiting_for_input session meta update before extension UI request", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const events: string[] = [];
    supervisor.on("sessionMeta", (updated) => {
      if (updated.status === "waiting_for_input") events.push("sessionMeta:waiting_for_input");
    });
    supervisor.on("extensionUiRequest", (request) => events.push(`extension:${request.id}`));
    const session = await supervisor.create(context("extension ordering"));

    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: { id: "question-1", sessionId: session.id, method: "input", createdAt: "2026-05-01T00:00:00.000Z", prompt: "Need input" },
    });
    await settle();

    expect(events).toEqual(["sessionMeta:waiting_for_input", "extension:question-1"]);
    expect(supervisor.get(session.id)?.pendingExtensionUiRequest?.id).toBe("question-1");
  });

  it("forwards non-blocking editor text requests without entering waiting_for_input", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const requests: Array<{ id: string; method: string; text?: string }> = [];
    supervisor.on("extensionUiRequest", (request) => requests.push({ id: request.id, method: request.method, text: request.text }));
    const session = await supervisor.create(context("editor text"));

    runtime.handle?.emit({
      type: "extension_ui",
      waitsForInput: false,
      request: { id: "editor-1", sessionId: session.id, method: "set_editor_text", createdAt: "2026-05-01T00:00:00.000Z", text: "review comments" },
    });
    await settle();

    expect(requests).toEqual([{ id: "editor-1", method: "set_editor_text", text: "review comments" }]);
    expect(supervisor.get(session.id)?.status).not.toBe("waiting_for_input");
    expect(supervisor.get(session.id)?.pendingExtensionUiRequest).toBeUndefined();
    expect(supervisor.get(session.id)?.logs).toContain("extension ui: set_editor_text");
  });

  it("lists slash commands from the attached runtime handle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("slash commands"));
    runtime.handle!.slashCommands = [
      { name: "deploy", description: "Deploy", source: "extension" },
      { name: "deploy", description: "Duplicate", source: "extension" },
      { name: "  skill:context7-cli  ", description: "  Docs  ", source: "skill" },
    ];

    await expect(supervisor.listSlashCommands(session.id)).resolves.toEqual([
      { name: "deploy", description: "Deploy", source: "extension" },
      { name: "skill:context7-cli", description: "Docs", source: "skill" },
    ]);
  });

  it("waits for a pending session runtime before falling back to the main command catalog", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    const session = await supervisor.create({ ...context("slash command race"), cwd: "/tmp/product" });
    await supervisor.prewarmMainAgent("/tmp/picky");
    mainRuntime.handle!.slashCommands = [{ name: "skill:context7-cli", description: "Docs", source: "skill" }];

    const sideHandle = new ManualHandle(session.id);
    sideHandle.slashCommands = [{ name: "skill:general-click-event-insight", description: "Product insight", source: "skill" }];
    (supervisor as unknown as { runtimeHandles: Map<string, RuntimeSessionHandle> }).runtimeHandles.delete(session.id);
    (supervisor as unknown as { pendingRuntimeHandles: Map<string, Promise<RuntimeSessionHandle>> }).pendingRuntimeHandles.set(
      session.id,
      delay(20).then(() => sideHandle),
    );

    await expect(supervisor.listSlashCommands(session.id)).resolves.toEqual([
      { name: "skill:general-click-event-insight", description: "Product insight", source: "skill" },
    ]);
  });

  it("resumes a persisted Pickle session command catalog before falling back to the main catalog", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "restored-product-session",
      title: "Restored product session",
      status: "completed",
      cwd: "/tmp/product",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["Picky handoff: investigate", "pi session: /tmp/product-pi-session.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });
    const runtime = new ResumableRuntime([
      { name: "skill:general-click-event-insight", description: "Product insight", source: "skill" },
    ]);
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(runtime, store, { mainRuntime });
    await supervisor.load();
    await supervisor.prewarmMainAgent("/tmp/picky");
    mainRuntime.handle!.slashCommands = [{ name: "skill:context7-cli", description: "Docs", source: "skill" }];

    await expect(supervisor.listSlashCommands("restored-product-session")).resolves.toEqual([
      { name: "skill:general-click-event-insight", description: "Product insight", source: "skill" },
    ]);
    expect(runtime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/product-pi-session.jsonl", cwd: "/tmp/product", sessionId: "restored-product-session" }]);
  });

  it("keeps persisted activity time and projection order when opening or reloading a completed Pickle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-view-"));
    const store = new SessionStore(dir);
    const older = "2026-05-01T00:00:10.000Z";
    const newer = "2026-05-02T00:00:10.000Z";
    for (const [id, updatedAt] of [["viewed", older], ["recent", newer]]) {
      await store.save({
        id: id!, title: id!, status: "completed", createdAt: older, updatedAt: updatedAt!,
        logs: ["Picky handoff: investigate", "pi session: /tmp/view-only.jsonl"],
        tools: [], artifacts: [], changedFiles: [],
      });
    }
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    const projected: PickyAgentSession[] = [];
    supervisor.on("sessionProjectionTransaction", (id, _before, after) => {
      if (id === "viewed") projected.push(after);
    });

    await supervisor.listSlashCommands("viewed");
    await supervisor.getAutocompleteCapabilities("viewed");
    await supervisor.runtimeControls.listOptions("viewed");
    // Match the SDK's resume diagnostic sequence after the supervisor binds the handle.
    const diagnostics = [
      "pi transcript repaired: skipped 1 interrupted tool call(s) (bash) from a previous runtime",
      'pi diagnostic: {"type":"warning","message":"extension unavailable"}',
      "pi session: /tmp/view-only.jsonl",
    ];
    for (const line of diagnostics) runtime.handle!.emit({ type: "log", line });
    await waitUntilAsync(async () => {
      const persisted = await store.loadReadOnly("viewed");
      return JSON.stringify(persisted?.logs.slice(-diagnostics.length)) === JSON.stringify(diagnostics);
    });

    // The plugin reload reaches finished runtimes too. Replay the SDK events,
    // including extension chrome and a binding error, through the production handler.
    const reloadLog = "pi resources reloaded";
    runtime.handle!.requestResourceReload = async () => {
      runtime.handle!.emit({ type: "extension_ui", request: { method: "setStatus" }, waitsForInput: false });
      runtime.handle!.emit({ type: "extension_ui", request: { method: "setTitle", title: "Pickle" }, waitsForInput: false });
      runtime.handle!.emit({ type: "log", line: "extension error: [object Object]" });
      runtime.handle!.emit({ type: "log", line: reloadLog });
      runtime.handle!.emit({ type: "resources_reloaded" });
      return "reloaded";
    };
    const reloaded: string[] = [];
    supervisor.on("resourcesReloaded", (id: string) => reloaded.push(id));
    expect((await supervisor.reloadPlugins()).pickleReloadedCount).toBe(1);
    await waitUntil(() => reloaded.includes("viewed"));
    // A status bar repaint leaves no log line; the title change and the diagnostics stay.
    expect((await store.loadReadOnly("viewed"))?.logs.slice(-4)).toEqual([
      "pi session: /tmp/view-only.jsonl", "extension ui: setTitle Pickle", "extension error: [object Object]", reloadLog,
    ]);

    expect(projected.length).toBeGreaterThan(0);
    expect(projected.map((session) => session.updatedAt)).toEqual(projected.map(() => older));
    expect((await store.loadReadOnly("viewed"))?.updatedAt).toBe(older);
    expect(supervisor.list().map((session) => session.id)).toEqual(["recent", "viewed"]);

    await supervisor.steer("viewed", "Read the latest changes");
    runtime.handle!.emit({ type: "tool", toolCallId: "new-read", name: "read", status: "running" });
    await waitUntilAsync(async () => {
      const persisted = await store.loadReadOnly("viewed");
      return persisted?.tools.some((tool) => tool.toolCallId === "new-read" && tool.status === "running") ?? false;
    });
    expect((await store.loadReadOnly("viewed"))!.updatedAt > newer).toBe(true);
    expect(supervisor.list()[0]?.id).toBe("viewed");
  });

  it("direct runtime selections publish the actual assistant run without changing the cycle scope", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-runtime-control-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("runtime controls"));
    runtime.handle!.assistantRunMetadata = { model: "openai-codex/gpt-5.5", thinkingLevel: "low" };

    await expect(supervisor.runtimeControls.listOptions(session.id)).resolves.toEqual(runtime.handle!.runtimeOptions);
    await expect(supervisor.runtimeControls.setModel(session.id, "openai-codex", "gpt-5.5")).resolves.toMatchObject({ currentAssistantRun: { model: "openai-codex/gpt-5.5" } });
    await expect(supervisor.runtimeControls.setThinkingLevel(session.id, "high")).resolves.toMatchObject({ currentAssistantRun: { thinkingLevel: "low" } });
    expect(runtime.handle!.exactModels).toEqual([{ provider: "openai-codex", modelId: "gpt-5.5" }]);
    expect(runtime.handle!.modelPatterns).toEqual([]);
  });

  it("persists a Pickle's fast mode choice, follows model support, and restores it on resume", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-fast-mode-"));
    const store = new SessionStore(dir);
    const runtime = new MockRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    const created = await supervisor.create(context("fast mode"));
    await waitUntil(() => supervisor.get(created.id)?.fastModeSupported === true);
    expect(supervisor.get(created.id)?.fastMode).toBeUndefined();

    await expect(supervisor.runtimeControls.setFastMode(created.id, true)).resolves.toMatchObject({ fastMode: true, fastModeSupported: true });
    expect((await store.loadReadOnly(created.id))?.fastMode).toBe(true);

    // The choice survives a model without fast mode; only availability changes.
    await expect(supervisor.runtimeControls.setModel(created.id, "mock", "opus-4-7")).resolves.toMatchObject({ fastMode: true, fastModeSupported: false });

    await store.save({ ...(await store.loadReadOnly(created.id))!, status: "completed", logs: ["pi session: /tmp/fast-mode.jsonl"] });
    const resumedHandles: RuntimeSessionHandle[] = [];
    const resumingRuntime = new MockRuntime();
    Object.assign(resumingRuntime, {
      resume: async () => {
        const handle = await resumingRuntime.prewarm();
        resumedHandles.push(handle);
        return handle;
      },
    });
    const restarted = new SessionSupervisor(resumingRuntime, store);
    await restarted.load();
    await expect(restarted.runtimeControls.setModel(created.id, "mock", "gpt-5.5")).resolves.toMatchObject({ fastMode: true, fastModeSupported: true });
    expect(resumedHandles).toHaveLength(1);
    expect(resumedHandles[0]!.getFastModeState?.()).toEqual({ enabled: true, supported: true });
  });

  it("resolves a detached runtime before serializing direct model mutations", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-runtime-control-resume-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "restored-runtime-control-session",
      title: "Restored runtime control session",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["pi session: /tmp/restored-runtime-control.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });
    const runtime = new DeferredResumeRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();

    const selection = supervisor.runtimeControls.setModel("restored-runtime-control-session", "openai-codex", "gpt-5.5");
    await waitUntil(() => runtime.resumeCalls.length === 1);
    runtime.resolvePendingResume();

    await expect(selection).resolves.toMatchObject({ currentAssistantRun: { model: "openai-codex/gpt-5.5" } });
    expect(runtime.handle?.exactModels).toEqual([{ provider: "openai-codex", modelId: "gpt-5.5" }]);
  });

  it("preserves direct model mutation admission order while a detached runtime resumes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-runtime-control-resume-fifo-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "restored-runtime-control-fifo-session",
      title: "Restored runtime control FIFO session",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["pi session: /tmp/restored-runtime-control-fifo.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });
    const runtime = new DeferredResumeRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();

    const first = supervisor.runtimeControls.setModel("restored-runtime-control-fifo-session", "provider", "first");
    await waitUntil(() => runtime.resumeCalls.length === 1);
    const second = supervisor.runtimeControls.setModel("restored-runtime-control-fifo-session", "provider", "second");
    runtime.resolvePendingResume();

    await Promise.all([first, second]);
    expect(runtime.handle?.exactModels).toEqual([
      { provider: "provider", modelId: "first" },
      { provider: "provider", modelId: "second" },
    ]);
  });

  it("serializes concurrent direct model mutations in FIFO order", async () => {
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(await mkdtemp(join(tmpdir(), "picky-agentd-runtime-control-fifo-"))));
    await supervisor.load();
    const session = await supervisor.create(context("runtime controls fifo"));
    let releaseFirst!: () => void;
    const firstMutation = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let firstCompleted = false;
    let secondStartedBeforeFirstCompleted = false;
    runtime.handle!.onSetExactModel = async (_handle, model) => {
      if (model.modelId === "first") {
        await firstMutation;
        firstCompleted = true;
        return;
      }
      if (!firstCompleted) secondStartedBeforeFirstCompleted = true;
    };

    const first = supervisor.runtimeControls.setModel(session.id, "provider", "first");
    await waitUntil(() => runtime.handle!.exactModels.length === 1);
    const second = supervisor.runtimeControls.setModel(session.id, "provider", "second");

    releaseFirst();
    await Promise.all([first, second]);
    expect(secondStartedBeforeFirstCompleted).toBe(false);
    expect(runtime.handle!.exactModels).toEqual([
      { provider: "provider", modelId: "first" },
      { provider: "provider", modelId: "second" },
    ]);
  });

  it("shares a pending resumed Pickle runtime between slash command listing and model cycling", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-resume-single-flight-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "restored-product-session",
      title: "Restored product session",
      status: "completed",
      cwd: "/tmp/product",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["Picky handoff: investigate", "pi session: /tmp/product-pi-session.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });
    const runtime = new DeferredResumeRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();

    const listing = supervisor.listSlashCommands("restored-product-session");
    await waitUntil(() => runtime.resumeCalls.length === 1);
    runtime.handle!.slashCommands = [{ name: "skill:general-click-event-insight", description: "Product insight", source: "skill" }];
    runtime.handle!.modelCycleResults = [{ model: "anthropic/claude-opus-4-7", thinkingLevel: "high" }];

    const cycling = supervisor.runtimeControls.cycleModel("restored-product-session", "forward");
    await settle();

    expect(runtime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/product-pi-session.jsonl", cwd: "/tmp/product", sessionId: "restored-product-session" }]);

    runtime.resolvePendingResume();

    await expect(listing).resolves.toEqual([
      { name: "skill:general-click-event-insight", description: "Product insight", source: "skill" },
    ]);
    await expect(cycling).resolves.toMatchObject({ currentAssistantRun: { model: "anthropic/claude-opus-4-7", thinkingLevel: "high" } });
    expect(runtime.handle!.modelCycleDirections).toEqual(["forward"]);
  });

  it("resumes a restored Pickle once when several app requests arrive in the same tick", async () => {
    // Opening a restored Pickle card sends slash-command, autocomplete and runtime-option
    // requests together. Each used to start its own resume, leaving a second live Pi runtime
    // whose extensions (for example a restored delayed-action timer) later ran against it.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-resume-same-tick-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "restored-same-tick",
      title: "Restored same tick",
      status: "completed",
      cwd: "/tmp/product",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["Picky handoff: investigate", "pi session: /tmp/product-pi-session.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });
    const runtime = new ConcurrentResumeRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();

    const listing = supervisor.listSlashCommands("restored-same-tick");
    const cycling = supervisor.runtimeControls.cycleModel("restored-same-tick", "forward");

    await expect(listing).resolves.toEqual([{ name: "deploy", description: "Deploy", source: "extension" }]);
    await expect(cycling).resolves.toMatchObject({ currentAssistantRun: { model: "anthropic/claude-opus-4-7", thinkingLevel: "high" } });
    expect(runtime.handles).toHaveLength(1);
    expect(runtime.handles[0]!.modelCycleDirections).toEqual(["forward"]);
  });

  it("keeps the attached runtime and disposes a second one attached to the same session", async () => {
    // A second runtime must never stay alive next to the attached one: its events would keep
    // flowing into the session and could fail a turn the user never sent to it.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-second-attach-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("second attach"));
    const attached = runtime.handle!;
    attached.slashCommands = [{ name: "attached", description: "Attached runtime", source: "extension" }];

    const stale = new ManualHandle(session.id);
    stale.slashCommands = [{ name: "stale", description: "Stale runtime", source: "extension" }];
    const attach = (supervisor as unknown as { attachRuntimeHandle(id: string, handle: RuntimeSessionHandle): Promise<RuntimeSessionHandle> }).attachRuntimeHandle.bind(supervisor);
    const effective = await attach(session.id, stale);

    await expect(supervisor.listSlashCommands(session.id)).resolves.toEqual([
      { name: "attached", description: "Attached runtime", source: "extension" },
    ]);
    expect(stale.disposes).toBe(1);
    // Callers continue with the runtime that actually owns the session.
    expect(effective).toBe(attached);
  });

  it("falls back to the main runtime command catalog when the session handle is missing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { mainRuntime });
    await supervisor.load();
    const session = await supervisor.create(context("slash commands"));
    await supervisor.prewarmMainAgent("/tmp/project");
    mainRuntime.handle!.slashCommands = [{ name: "deploy", description: "Deploy", source: "extension" }];
    (supervisor as unknown as { runtimeHandles: Map<string, RuntimeSessionHandle> }).runtimeHandles.delete(session.id);

    await expect(supervisor.listSlashCommands(session.id)).resolves.toEqual([
      { name: "deploy", description: "Deploy", source: "extension" },
    ]);
  });

  it("returns an empty slash command list when the runtime handle is missing and no fallback is available", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("slash commands"));
    runtime.handle!.slashCommands = [{ name: "attached", description: "Attached runtime", source: "extension" }];
    (supervisor as unknown as { runtimeHandles: Map<string, RuntimeSessionHandle> }).runtimeHandles.delete(session.id);

    await expect(supervisor.listSlashCommands(session.id)).resolves.toEqual([]);
  });

  it("appends user_text messages from steer, follow-up, extension answer, and Picky handoff sources", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-message-sources-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("message sources"));

    await supervisor.steer(session.id, "user steer");
    await supervisor.followUp(session.id, "user follow-up");
    runtime.handle?.emit({ type: "extension_ui", waitsForInput: true, request: { id: "ui-message", sessionId: session.id, method: "input", prompt: "Need input", createdAt: "2026-05-01T00:00:00.000Z" } });
    await settle();
    await supervisor.answerExtensionUi(session.id, "ui-message", "answer text");
    const pickle = await supervisor.createPickleFromHandoff(context("handoff"), { title: "Pickle", instructions: "main instructions" });

    expect(supervisor.get(session.id)?.messages?.filter((message) => message.kind === "user_text").map((message) => ({ text: message.text, originatedBy: message.originatedBy }))).toEqual([
      { text: "user steer", originatedBy: "user" },
      { text: "user follow-up", originatedBy: "user" },
      // An input answer collapses to one line on its question, so the user bubble stays.
      { text: "answer text", originatedBy: "user" },
    ]);
    expect(supervisor.get(pickle.id)?.messages).toMatchObject([{ kind: "user_text", text: "main instructions", originatedBy: "main_agent" }]);
  });

  it("keeps Pi extension custom messages out of user bubbles", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pi-extension-input-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("extension input"));

    runtime.handle?.emit({ type: "input_message", role: "user", text: "subagent finished", originatedBy: "pi_extension" });
    runtime.handle?.emit({ type: "input_message", role: "custom", text: "custom extension note", originatedBy: "pi_extension" });
    runtime.handle?.emit({ type: "input_message", role: "custom", text: "hidden custom note", originatedBy: "pi_extension", display: false });
    await settle();

    expect(supervisor.get(session.id)?.messages?.map((message) => ({ kind: message.kind, text: message.text, originatedBy: message.originatedBy }))).toEqual([
      { kind: "user_text", text: "subagent finished", originatedBy: "pi_extension" },
      { kind: "system", text: "custom extension note", originatedBy: "pi_extension" },
    ]);
  });

  it("revives a terminal session when a Pi extension triggers a new input turn", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pi-extension-revive-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("extension revive"));

    runtime.handle?.emit({ type: "assistant_delta", delta: "old answer" });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: "old answer" });
    await settle();
    expect(supervisor.get(session.id)?.status).toBe("completed");

    runtime.handle?.emit({ type: "input_message", role: "user", text: "extension follow-up", originatedBy: "pi_extension" });
    await waitUntil(() => supervisor.get(session.id)?.status === "running");

    expect(supervisor.get(session.id)?.status).toBe("running");
    expect(supervisor.get(session.id)?.finalAnswer).toBeUndefined();
    expect(supervisor.get(session.id)?.messages?.at(-1)).toMatchObject({ kind: "user_text", text: "extension follow-up", originatedBy: "pi_extension" });
  });

  it("revives and unpins a completed Pickle for a hidden custom message during an active Pi turn without journaling it", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pi-extension-custom-revive-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.createPickleFromHandoff(context("custom extension revive"), { title: "Pickle", instructions: "Investigate" });
    await supervisor.setNotifyMainOnCompletion(session.id, false);
    const internals = supervisor as unknown as {
      patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
    };
    await internals.patch(session.id, { pinned: true });

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: "old answer" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");

    // Pi's agent_start was ignored because this Pickle was already completed. The Pi adapter
    // supplies turnActive from session.isStreaming so the subsequent hidden custom event still
    // revives it, while display:false keeps it out of the conversation journal.
    runtime.handle!.isStreaming = true;
    runtime.handle?.emit({ type: "input_message", role: "custom", text: "subagent begins active work", originatedBy: "pi_extension", customType: "subagent", display: false, turnActive: true });
    await waitUntil(() => supervisor.get(session.id)?.status === "running");

    expect(supervisor.get(session.id)).toMatchObject({ status: "running", pinned: false, finalAnswer: undefined });
    expect(supervisor.get(session.id)?.messages?.some((message) => message.kind === "user_text" && message.text === "subagent begins active work")).toBe(false);
  });

  it.each(["cancelled", "failed"] as const)("does not revive a %s Pickle on a late assistant turn start", async (status) => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-late-assistant-start-"));
    const store = new SessionStore(dir);
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    const session = await supervisor.createPickleFromHandoff(context("late assistant"), { title: "Pickle", instructions: "Investigate" });
    runtime.handle!.emit({ type: "status", status, summary: status });
    await waitUntilAsync(async () => (await store.loadReadOnly(session.id))?.status === status);
    const before = await store.loadReadOnly(session.id);
    const projected: PickyAgentSession[] = [];
    supervisor.on("sessionProjectionTransaction", (id, _before, after) => {
      if (id === session.id) projected.push(after);
    });

    runtime.handle!.emit({ type: "assistant_turn_start" });
    runtime.handle!.emit({ type: "assistant_delta", delta: "late response" });
    runtime.handle!.emit({ type: "tool", toolCallId: "late", name: "read", status: "running" });
    // A log is persisted even for terminal sessions and follows the same event chain.
    runtime.handle!.emit({ type: "log", line: "Late events drained" });
    await waitUntilAsync(async () => (await store.loadReadOnly(session.id))?.logs.at(-1) === "Late events drained");

    const after = await store.loadReadOnly(session.id);
    expect(after?.status).toBe(status);
    expect(after?.messages).toEqual(before?.messages);
    expect(after?.tools).toEqual(before?.tools);
    expect(projected.some((item) => item.status === "running")).toBe(false);
  });

  it("preserves completed Pickle state for an idle custom extension message", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-pi-extension-custom-idle-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.createPickleFromHandoff(context("idle custom extension"), { title: "Pickle", instructions: "Investigate" });
    await supervisor.setNotifyMainOnCompletion(session.id, false);
    const internals = supervisor as unknown as {
      patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
    };
    await internals.patch(session.id, { pinned: true });

    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed", finalAnswer: "completed answer" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");

    runtime.handle?.emit({ type: "input_message", role: "custom", text: "subagent status update", originatedBy: "pi_extension", customType: "subagent", turnActive: false });
    await settle();

    expect(supervisor.get(session.id)).toMatchObject({
      status: "completed",
      finalAnswer: "completed answer",
      lastSummary: "completed answer",
      pinned: true,
    });
    expect(supervisor.get(session.id)?.messages?.at(-1)).toMatchObject({ kind: "system", text: "subagent status update", originatedBy: "pi_extension" });
  });

  it("defers user_text for queued follow-ups until Pi dequeues them", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-deferred-followup-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("deferred follow-up"));
    runtime.handle!.isStreaming = true;

    await supervisor.followUp(session.id, "queued one");
    await supervisor.followUp(session.id, "queued two");
    runtime.handle?.emit({ type: "queue_update", steering: [], followUp: ["queued one", "queued two"] });
    await settle();

    // While items sit in Pi's queue we must NOT have written user_text yet (otherwise the HUD
    // would hide the pending bubbles). queuedFollowUps is the source of truth for the UI.
    expect(userTexts(supervisor.get(session.id))).toEqual([]);
    expect(supervisor.get(session.id)?.queuedFollowUps?.map((item) => item.text)).toEqual(["queued one", "queued two"]);

    // Pi dequeues "queued one" → user_text is recorded for that text only.
    runtime.handle?.emit({ type: "queue_update", steering: [], followUp: ["queued two"] });
    await settle();
    expect(userTexts(supervisor.get(session.id))).toEqual(["queued one"]);
    expect(supervisor.get(session.id)?.queuedFollowUps?.map((item) => item.text)).toEqual(["queued two"]);

    // Pi dequeues "queued two" → second user_text recorded.
    runtime.handle?.emit({ type: "queue_update", steering: [], followUp: [] });
    await waitUntil(() => userTexts(supervisor.get(session.id)).length === 2);
    expect(userTexts(supervisor.get(session.id))).toEqual(["queued one", "queued two"]);
    expect(supervisor.get(session.id)?.queuedFollowUps).toEqual([]);
  });

  it("tags duplicate queued follow-ups with stable delivery ids and drains one occurrence at a time", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-queued-followup-ids-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("duplicate follow-up ids"));
    runtime.handle!.isStreaming = true;

    await supervisor.followUp(session.id, "repeat");
    await supervisor.followUp(session.id, "repeat");
    await settle();

    const queued = supervisor.get(session.id)?.queuedFollowUps ?? [];
    expect(queued.map((item) => item.text)).toEqual(["repeat", "repeat"]);
    expect(queued.every((item) => typeof item.id === "string" && item.id.length > 0)).toBe(true);
    expect(new Set(queued.map((item) => item.id)).size).toBe(2);

    runtime.handle?.emit({ type: "queue_update", steering: [], followUp: ["repeat"] });
    await waitUntil(() => userTexts(supervisor.get(session.id)).length === 1);

    expect(userTexts(supervisor.get(session.id))).toEqual(["repeat"]);
    expect(supervisor.get(session.id)?.queuedFollowUps?.map((item) => ({ id: item.id, text: item.text }))).toEqual([
      { id: queued[1]!.id, text: "repeat" },
    ]);

    runtime.handle?.emit({ type: "queue_update", steering: [], followUp: [] });
    await waitUntil(() => userTexts(supervisor.get(session.id)).length === 2);

    expect(userTexts(supervisor.get(session.id))).toEqual(["repeat", "repeat"]);
    expect(supervisor.get(session.id)?.queuedFollowUps).toEqual([]);
  });

  it("clears the matching pending bubble when a queued follow-up materializes without a final queue_update", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-stale-followup-bubble-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("stale pending follow-up"));
    runtime.handle!.isStreaming = true;
    runtime.handle!.onFollowUp = (handle) => {
      // Pi accepted and then consumed the prompt before emitting the trailing empty queue_update.
      // The supervisor must not leave the already-materialized user_text visible as a pending item.
      handle.queuedFollowUpTexts = [];
    };

    await supervisor.followUp(session.id, "materialize me");
    await waitUntil(() => userTexts(supervisor.get(session.id)).length === 1);

    expect(userTexts(supervisor.get(session.id))).toEqual(["materialize me"]);
    expect(supervisor.get(session.id)?.queuedFollowUps).toEqual([]);
  });

  it("records user_text without waiting for queue_update when Pi runs the prompt inline", async () => {
    // Simulate Pi's direct path: handle.followUp accepts the prompt but never queues it. The
    // supervisor should detect the prompt is not in Pi's queue snapshot and drain the pending
    // user_text immediately so the journal does not stay empty forever.
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-idle-followup-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("idle follow-up"));
    runtime.handle!.onFollowUp = (handle) => {
      // Mimic Pi's direct (non-streaming) path: the prompt is consumed inline rather than enqueued.
      handle.followUps = [];
    };

    await supervisor.followUp(session.id, "idle text");
    await waitUntil(() => userTexts(supervisor.get(session.id)).length === 1);

    expect(userTexts(supervisor.get(session.id))).toEqual(["idle text"]);
  });

  it("enables Pickle visual DSL only for an explicitly enabled turn with screenshots", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-armed-pickle-visual-dsl-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const narrationChunks: unknown[] = [];
    const preparedSegments: unknown[] = [];
    const sentences: unknown[] = [];
    const committedSegments: unknown[] = [];
    const quickReplies: Array<{ contextId: string; text: string; metadata: Record<string, unknown> }> = [];
    supervisor.on("mainNarrationChunk", (event) => narrationChunks.push(event));
    supervisor.on("mainVisualNarrationSegmentPrepared", (event) => preparedSegments.push(event));
    supervisor.on("mainVisualNarrationSegmentSentence", (event) => sentences.push(event));
    supervisor.on("mainVisualNarrationSegmentCommitted", (event) => committedSegments.push(event));
    supervisor.on("quickReply", (contextId, text, metadata) => quickReplies.push({ contextId, text, metadata }));
    await supervisor.load();
    const session = await supervisor.createPickleFromHandoff(context("create visual pickle"), {
      title: "Visual Pickle",
      instructions: "wait for follow-up",
    });
    const armedContext = {
      ...context("show the screenshot"),
      id: "context-armed-visual",
      screenshots: [{
        id: "shot-armed",
        label: "Main",
        path: "/tmp/armed.png",
        screenId: "screen-armed",
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        screenshotWidthInPixels: 1600,
        screenshotHeightInPixels: 1200,
        isCursorScreen: true,
      }],
    };

    await supervisor.followUp(session.id, "show this", armedContext, true);
    expect(runtime.handle?.followUps.at(-1)?.text).toContain("## Picky visual overlay DSL for this turn");

    runtime.handle?.emit({ type: "assistant_delta", delta: "여기입니다. [RECT: x=10 y=20 w=30 h=40 label=\"영역\"] 확인하세요." });
    runtime.handle?.emit({
      type: "status",
      status: "completed",
      summary: "Completed",
      finalAnswer: "여기입니다. [RECT: x=10 y=20 w=30 h=40 label=\"영역\"] 확인하세요.",
    });
    await waitUntil(() => quickReplies.length === 1);

    expect(narrationChunks).toEqual([
      expect.objectContaining({ contextId: "context-armed-visual", text: "여기입니다.", originSource: "text", sessionId: session.id }),
    ]);
    expect(preparedSegments).toHaveLength(1);
    expect(preparedSegments[0]).toMatchObject({
      identity: { contextId: "context-armed-visual", contextGeneration: 0, ordinal: 0 },
      visual: {
        kind: "annotations",
        request: {
          contextId: "context-armed-visual",
          contextGeneration: 0,
          screenId: "screen-armed",
          annotations: [{ shape: "rect", x: 10, y: 20, w: 30, h: 40, label: "영역" }],
        },
      },
    });
    expect(sentences).toEqual([
      expect.objectContaining({ index: 0, text: "확인하세요.", originSource: "text", replyKind: "main", sessionId: session.id }),
    ]);
    expect(committedSegments).toEqual([
      expect.objectContaining({ text: "확인하세요.", sentenceCount: 1, sessionId: session.id }),
    ]);
    expect(quickReplies).toEqual([{
      contextId: "context-armed-visual",
      text: "여기입니다. 확인하세요.",
      metadata: expect.objectContaining({ originSource: "text", replyKind: "main", sessionId: session.id, didStreamNarration: true }),
    }]);
    expect(supervisor.get(session.id)?.status).toBe("completed");
    expect(supervisor.get(session.id)?.finalAnswer).toBe("여기입니다. 확인하세요.");
    expect(supervisor.get(session.id)?.messages?.filter((message) => message.kind === "agent_text").at(-1)?.text).toBe("여기입니다. 확인하세요.");
  });

  it("does not enable Pickle visual DSL when the armed context has no screenshots", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-armed-pickle-no-screenshot-dsl-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const preparedSegments: unknown[] = [];
    supervisor.on("mainVisualNarrationSegmentPrepared", (event) => preparedSegments.push(event));
    await supervisor.load();
    const session = await supervisor.createPickleFromHandoff(context("create plain pickle"), {
      title: "Plain Pickle",
      instructions: "wait for follow-up",
    });

    await supervisor.followUp(session.id, "plain turn", { ...context("plain turn"), screenshots: [] }, true);

    expect(runtime.handle?.followUps.at(-1)?.text).not.toContain("## Picky visual overlay DSL for this turn");
    runtime.handle?.emit({ type: "assistant_delta", delta: "[RECT: x=1 y=2 w=3 h=4] raw" });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");
    expect(preparedSegments).toEqual([]);
    expect(supervisor.get(session.id)?.finalAnswer).toBe("[RECT: x=1 y=2 w=3 h=4] raw");
  });

  it("keeps the Pickle visual lease active after an ignored transient busy status", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-busy-pickle-visual-dsl-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const preparedSegments: unknown[] = [];
    supervisor.on("mainVisualNarrationSegmentPrepared", (event) => preparedSegments.push(event));
    await supervisor.load();
    const session = await supervisor.createPickleFromHandoff(context("create busy pickle"), {
      title: "Busy Pickle",
      instructions: "wait for follow-up",
    });
    const armedContext = {
      ...context("busy visual turn"),
      id: "context-busy-visual",
      screenshots: [{
        id: "shot-busy",
        label: "Main",
        path: "/tmp/busy.png",
        screenId: "screen-busy",
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        screenshotWidthInPixels: 1600,
        screenshotHeightInPixels: 1200,
        isCursorScreen: true,
      }],
    };

    await supervisor.followUp(session.id, "busy show", armedContext, true);
    runtime.handle?.emit({ type: "status", status: "failed", summary: "Agent is already processing" });
    await settle();
    expect(supervisor.get(session.id)?.status).toBe("running");

    runtime.handle?.emit({ type: "assistant_delta", delta: "[RECT: x=1 y=2 w=3 h=4] still active" });
    await waitUntil(() => preparedSegments.length === 1);
    expect(preparedSegments[0]).toMatchObject({
      identity: { contextId: "context-busy-visual" },
      visual: { kind: "annotations", request: { annotations: [{ shape: "rect" }] } },
    });
  });

  it("activates queued Pickle visual DSL only when the matching input is delivered", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-queued-pickle-visual-dsl-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    const preparedSegments: unknown[] = [];
    supervisor.on("mainVisualNarrationSegmentPrepared", (event) => preparedSegments.push(event));
    await supervisor.load();
    const session = await supervisor.createPickleFromHandoff(context("create queued pickle"), {
      title: "Queued Pickle",
      instructions: "wait for follow-up",
    });
    runtime.handle!.isStreaming = true;
    const armedContext = {
      ...context("queued visual turn"),
      id: "context-queued-visual",
      screenshots: [{
        id: "shot-queued",
        label: "Main",
        path: "/tmp/queued.png",
        screenId: "screen-queued",
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        screenshotWidthInPixels: 1600,
        screenshotHeightInPixels: 1200,
        isCursorScreen: true,
      }],
    };

    await supervisor.followUp(session.id, "queued show", armedContext, true);
    runtime.handle?.emit({ type: "assistant_delta", delta: "[RECT: x=1 y=2 w=3 h=4] old turn" });
    await settle();
    expect(preparedSegments).toEqual([]);

    runtime.handle?.emit({ type: "input_delivery", role: "user", text: "queued show", originatedBy: "user", queueKind: "followUp" });
    runtime.handle?.emit({ type: "assistant_delta", delta: "[LINE: x1=1 y1=2 x2=3 y2=4] new turn" });
    await waitUntil(() => preparedSegments.length === 1);
    expect(preparedSegments[0]).toMatchObject({
      identity: { contextId: "context-queued-visual" },
      visual: { kind: "annotations", request: { annotations: [{ shape: "line" }] } },
    });
  });

  it("carries attachedImagesCount from the context screenshots to the journaled user_text on steer", async () => {
    // PTT / QuickInput on an armed Pickle ships screenshots via the structured
    // context channel, not in the message body. The HUD needs the count back
    // on the user_text bubble so the user can tell the model received them.
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-attached-images-count-steer-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("armed pickle"));

    await supervisor.steer(session.id, "refocus on this", {
      ...context("new direction"),
      id: "ctx-attached-steer",
      capturedAt: "2026-10-24T05:40:00.000Z",
      activeApp: { name: "Safari" },
      activeWindow: { title: "Manual" },
      browser: { url: "https://picky.day/manual", selectedText: "  the sentence  " },
      screenshots: [
        { id: "s2", label: "Sec", path: "/tmp/b.png", screenId: "sec", screenshotWidthInPixels: 1120, screenshotHeightInPixels: 700 },
        { id: "s1", label: "Main", path: "/tmp/a.png", screenId: "main", isCursorScreen: true },
      ],
    });
    await waitUntil(() => userTexts(supervisor.get(session.id)).length === 1);

    const userMessages = (supervisor.get(session.id)?.messages ?? []).filter(
      (message) => message.kind === "user_text",
    );
    expect(userMessages.map((m) => ({ text: m.text, count: m.attachedImagesCount }))).toEqual([
      { text: "refocus on this", count: 2 },
    ]);
    // The bubble shows the images that went to the model, cursor screen first, with the details.
    expect(userMessages[0]?.screenContext).toEqual({
      screenshots: [
        { path: "/tmp/a.png", label: "Main", isCursorScreen: true },
        { path: "/tmp/b.png", label: "Sec", widthInPixels: 1120, heightInPixels: 700 },
      ],
      appName: "Safari",
      windowTitle: "Manual",
      url: "https://picky.day/manual",
      selectedText: "the sentence",
      capturedAt: "2026-10-24T05:40:00.000Z",
    });
    const persisted = (await new SessionStore(dir).loadAll()).find((entry) => entry.id === session.id);
    expect(persisted?.messages?.find((m) => m.kind === "user_text")?.screenContext?.screenshots.map((shot) => shot.path))
      .toEqual(["/tmp/a.png", "/tmp/b.png"]);
  });

  it("carries attachedImagesCount from the context screenshots to the journaled user_text on follow-up", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-attached-images-count-followup-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("armed pickle"));
    // Mimic Pi's direct (non-streaming) path: the prompt is consumed inline rather than enqueued,
    // so the supervisor drains the pending user_text immediately.
    runtime.handle!.onFollowUp = (handle) => {
      handle.followUps = [];
    };

    await supervisor.followUp(session.id, "check the screen", {
      ...context("look here"),
      id: "ctx-attached-followup",
      screenshots: [
        { id: "s1", label: "Main", path: "/tmp/a.png", screenId: "main", isCursorScreen: true },
      ],
    });
    await waitUntil(() => userTexts(supervisor.get(session.id)).length === 1);

    const userMessages = (supervisor.get(session.id)?.messages ?? []).filter(
      (message) => message.kind === "user_text",
    );
    expect(userMessages.map((m) => ({ text: m.text, count: m.attachedImagesCount }))).toEqual([
      { text: "check the screen", count: 1 },
    ]);
    expect(userMessages[0]?.screenContext?.screenshots).toEqual([{ path: "/tmp/a.png", label: "Main", isCursorScreen: true }]);
  });

  it("omits attachedImagesCount when no screenshots are attached", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-no-attached-images-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("plain pickle"));

    await supervisor.steer(session.id, "plain text steer");
    await waitUntil(() => userTexts(supervisor.get(session.id)).length === 1);

    const userMessages = (supervisor.get(session.id)?.messages ?? []).filter(
      (message) => message.kind === "user_text",
    );
    expect(userMessages).toHaveLength(1);
    expect(userMessages[0]?.text).toBe("plain text steer");
    expect(userMessages[0]?.attachedImagesCount).toBeUndefined();
    expect(userMessages[0]?.screenContext).toBeUndefined();
  });

  it("discards pending follow-up text when runtime delivery fails", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-failed-followup-pending-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("failed follow-up"));
    runtime.handle!.onFollowUp = () => {
      throw new Error("delivery down");
    };

    await supervisor.followUp(session.id, "retry me");
    await waitUntil(() => supervisor.get(session.id)?.status === "failed");

    const pending = (supervisor as unknown as { pendingQueueDeliveries: Map<string, unknown[]> }).pendingQueueDeliveries;
    expect(pending.get(session.id)).toBeUndefined();
    expect(userTexts(supervisor.get(session.id))).toEqual([]);
  });

  it("records a command receipt instead of user_text for non-skill slash follow-ups", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-slash-receipt-followup-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("slash follow-up receipt"));

    await supervisor.followUp(session.id, "/c");
    await settle();

    expect(userTexts(supervisor.get(session.id))).toEqual([]);
    expect(commandReceipts(supervisor.get(session.id))).toEqual([{ command: "/c", status: "submitted", detail: undefined }]);
  });

  it("marks a non-skill slash command receipt as failed when delivery fails", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-slash-receipt-failed-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("slash receipt failure"));
    runtime.handle!.onSteer = () => {
      throw new Error("unmerged paths");
    };

    await expect(supervisor.steer(session.id, "/c")).rejects.toThrow("unmerged paths");
    await settle();

    expect(userTexts(supervisor.get(session.id))).toEqual([]);
    expect(commandReceipts(supervisor.get(session.id))).toEqual([{ command: "/c", status: "failed", detail: "unmerged paths" }]);
  });

  it("records exactly one raw user_text for a queued /skill: follow-up after the runtime adapter translates Pi's expansion", async () => {
    // Regression: before the runtime adapter translated Pi-side slash command expansions back to
    // the raw user text, this scenario produced THREE artifacts for one follow-up: a premature
    // raw user bubble from drainPendingTextOnce (because isPromptInRuntimeQueue looked up raw
    // text in a queue that contained the expansion), a pending-bubble showing the expansion in
    // the HUD follow-up area, and a duplicate "from Pi extension" bubble when Pi emitted the
    // expansion as a role="custom" message. With the adapter translating both queue snapshots
    // and suppressing the custom echo, the supervisor sees the raw text in `queue_update` and
    // records it exactly once.
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-skill-followup-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("skill follow-up"));
    runtime.handle!.isStreaming = true;

    const rawText = "/skill:self-healing 으로 검증";
    await supervisor.followUp(session.id, rawText);
    await settle();

    // While the slash command sits in Pi's queue (post-translation: raw text), nothing should
    // have been written to the journal yet. The HUD shows the raw text in the pending bubble.
    expect(userTexts(supervisor.get(session.id))).toEqual([]);
    expect(supervisor.get(session.id)?.queuedFollowUps?.map((item) => item.text)).toEqual([rawText]);

    // Pi dequeues the slash command and starts the turn. The adapter has suppressed the
    // role="custom" echo that Pi would have emitted with the SKILL.md body.
    runtime.handle?.emit({ type: "queue_update", steering: [], followUp: [] });
    await settle();

    const messages = supervisor.get(session.id)?.messages ?? [];
    expect(messages.filter((message) => message.kind === "user_text").map((message) => ({ text: message.text, originatedBy: message.originatedBy }))).toEqual([
      { text: rawText, originatedBy: "user" },
    ]);
    expect(supervisor.get(session.id)?.queuedFollowUps).toEqual([]);
  });

  it("drops pending queue deliveries on clearQueue without recording user_text", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-clearqueue-pending-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("clearqueue"));
    runtime.handle!.isStreaming = true;

    await supervisor.followUp(session.id, "discard me");
    runtime.handle?.emit({ type: "queue_update", steering: [], followUp: ["discard me"] });
    await settle();
    expect(supervisor.get(session.id)?.queuedFollowUps?.map((item) => item.text)).toEqual(["discard me"]);

    await supervisor.clearQueue(session.id, "all");
    await settle();
    expect(supervisor.get(session.id)?.queuedFollowUps).toEqual([]);
    expect(userTexts(supervisor.get(session.id))).toEqual([]);
  });

  it("clears a pending steer when a revived cancelled session starts the queued input without a final queue_update", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-cancelled-steer-delivery-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("cancelled retry"));
    runtime.handle!.isStreaming = true;

    await supervisor.abort(session.id);
    expect(supervisor.get(session.id)?.status).toBe("cancelled");

    await supervisor.steer(session.id, "x");
    await waitUntil(() => supervisor.get(session.id)?.queuedSteers?.length === 1);
    expect(userTexts(supervisor.get(session.id))).toEqual([]);
    expect(supervisor.get(session.id)?.queuedSteers?.map((item) => item.text)).toEqual(["x"]);

    runtime.handle?.emit({ type: "input_delivery", role: "user", text: "x", originatedBy: "internal", queueKind: "steering" });
    await waitUntil(() => userTexts(supervisor.get(session.id)).length === 1);

    expect(userTexts(supervisor.get(session.id))).toEqual(["x"]);
    expect(supervisor.get(session.id)?.queuedSteers).toEqual([]);
  });

  it("commits assistant text before queued follow-up turn", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-message-queued-turn-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("queued final answer"));

    runtime.handle?.emit({ type: "assistant_delta", delta: "Turn one answer" });
    runtime.handle?.emit({ type: "status", status: "running", summary: "Next turn started", finalAnswer: "Turn one answer" });
    // The message sync and the finalAnswer patch are separate durable writes; wait for both.
    await waitUntil(() => supervisor.get(session.id)?.messages?.some((message) => message.kind === "agent_text") === true
      && supervisor.get(session.id)?.finalAnswer !== undefined);

    expect(supervisor.get(session.id)?.messages).toMatchObject([{ kind: "agent_text", text: "Turn one answer" }]);
    expect(supervisor.get(session.id)?.finalAnswer).toBe("Turn one answer");
  });

  it("emits incremental events with monotonic seq across message and queue paths", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-message-queue-seq-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    await supervisor.create(context("message queue seq"));
    const events: Array<{ type: "message" | "queue"; seq: number }> = [];
    supervisor.on("messageAppended", (_sessionId, _message, seq) => events.push({ type: "message", seq }));
    supervisor.on("queueUpdated", (_sessionId, _steering, _followUp, _steeringMode, _followUpMode, seq) => events.push({ type: "queue", seq }));

    runtime.handle?.emit({ type: "assistant_delta", delta: "Answer" });
    runtime.handle?.emit({ type: "status", status: "running", summary: "Next", finalAnswer: "Answer" });
    runtime.handle?.emit({ type: "queue_update", steering: ["next steer"], followUp: [] });
    await waitUntil(() => events.length === 2);

    expect(events.map((event) => event.seq)).toEqual([...events].map((event) => event.seq).sort((a, b) => a - b));
    expect(new Set(events.map((event) => event.seq)).size).toBe(events.length);
  });

  it("syncs Pi terminal transcript additions into canonical session messages without duplicating prior HUD history", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-sync-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "old prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "old answer" }], timestamp: 0, stopReason: "stop" } }),
      JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-05-01T00:00:03.000Z", message: { role: "user", content: "terminal thanks", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "terminal reply" }], timestamp: 0, stopReason: "stop" } }),
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-sync-session",
      title: "Terminal sync",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "old answer",
      finalAnswer: "old answer",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [
        { id: "msg-existing-user", kind: "user_text", createdAt: "2026-05-01T00:00:01.000Z", originatedBy: "user", text: "old prompt" },
        { id: "msg-existing-agent", kind: "agent_text", createdAt: "2026-05-01T00:00:02.000Z", text: "old answer" },
      ],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();
    const outcomes: Array<unknown> = [];
    supervisor.on("terminalSessionSyncOutcome", (_sessionId, outcome) => outcomes.push(outcome));

    await supervisor.syncTerminalSession("terminal-sync-session", "a1");

    expect(supervisor.get("terminal-sync-session")?.messages?.map((message) => ({ id: message.id, kind: message.kind, text: message.text, originatedBy: message.originatedBy }))).toEqual([
      { id: "msg-existing-user", kind: "user_text", text: "old prompt", originatedBy: "user" },
      { id: "msg-existing-agent", kind: "agent_text", text: "old answer", originatedBy: undefined },
      { id: "msg-pi-user-u2", kind: "user_text", text: "terminal thanks", originatedBy: "pi_extension" },
      { id: "msg-pi-agent-a2", kind: "agent_text", text: "terminal reply", originatedBy: undefined },
    ]);
    expect(supervisor.get("terminal-sync-session")?.lastSummary).toBe("terminal reply");
    expect(supervisor.get("terminal-sync-session")?.finalAnswer).toBe("terminal reply");
    expect(outcomes).toEqual([{ baselineFound: true, importedMessageCount: 2, activeLastMessageId: "a2", baselinePiMessageId: "a1" }]);

    await supervisor.syncTerminalSession("terminal-sync-session", "a1");
    expect(supervisor.get("terminal-sync-session")?.messages).toHaveLength(4);
    expect(outcomes.at(-1)).toEqual({ baselineFound: true, importedMessageCount: 0, activeLastMessageId: "a2", baselinePiMessageId: "a1" });
  });

  it("invalidates the attached runtime handle after terminal sync imports append-only TUI transcript", async () => {
    // Regression: a user can continue a Pickle through `pi --session` in a TUI without
    // compacting or truncating the JSONL. The HUD sync imports those append-only TUI turns into
    // `session.messages`, but the attached Pi runtime handle still points at the pre-TUI in-memory
    // session. The next HUD follow-up must therefore re-resume from disk instead of delivering to
    // the stale handle and appending a response with a pre-TUI parentId.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-sync-runtime-invalidate-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "old prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "old answer" }], timestamp: 0, stopReason: "stop" } }),
      "",
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-sync-runtime-invalidate",
      title: "Terminal sync runtime invalidate",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "old answer",
      finalAnswer: "old answer",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [
        { id: "msg-existing-user", kind: "user_text", createdAt: "2026-05-01T00:00:01.000Z", originatedBy: "user", text: "old prompt" },
        { id: "msg-existing-agent", kind: "agent_text", createdAt: "2026-05-01T00:00:02.000Z", text: "old answer" },
      ],
    });

    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();

    await supervisor.followUp("terminal-sync-runtime-invalidate", "before TUI follow-up");
    expect(runtime.resumeCalls).toEqual([{ sessionFilePath: piSessionFile, cwd: "/tmp/project", sessionId: "terminal-sync-runtime-invalidate" }]);
    const staleHandle = runtime.handle!;
    expect(staleHandle.followUps.map((prompt) => prompt.text)).toEqual(["before TUI follow-up"]);

    await appendFile(piSessionFile, [
      JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-05-01T00:00:03.000Z", message: { role: "user", content: "terminal prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "terminal reply" }], timestamp: 0, stopReason: "stop" } }),
      "",
    ].join("\n"));
    await supervisor.syncTerminalSession("terminal-sync-runtime-invalidate", "a1");
    expect(supervisor.get("terminal-sync-runtime-invalidate")?.lastSummary).toBe("terminal reply");

    await supervisor.followUp("terminal-sync-runtime-invalidate", "after TUI follow-up");

    expect(runtime.resumeCalls).toHaveLength(2);
    expect(runtime.resumeCalls[1]).toEqual({ sessionFilePath: piSessionFile, cwd: "/tmp/project", sessionId: "terminal-sync-runtime-invalidate" });
    expect(runtime.handle).not.toBe(staleHandle);
    expect(staleHandle.followUps.map((prompt) => prompt.text)).toEqual(["before TUI follow-up"]);
    expect(runtime.handle?.followUps.map((prompt) => prompt.text)).toEqual(["after TUI follow-up"]);
  });

  it("waits for terminal-sync disposal before resuming the same Pi session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-sync-disposal-barrier-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "old prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "old answer" }], timestamp: 0, stopReason: "stop" } }),
      "",
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-sync-disposal-barrier",
      title: "Terminal sync disposal barrier",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: [`pi session: ${piSessionFile}`],
      tools: [], artifacts: [], changedFiles: [], messages: [],
    });
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    await supervisor.followUp("terminal-sync-disposal-barrier", "before terminal sync");
    const staleHandle = runtime.handle!;
    let releaseDispose!: () => void;
    const disposalGate = new Promise<void>((resolve) => { releaseDispose = resolve; });
    staleHandle.dispose = async () => {
      staleHandle.disposes += 1;
      await disposalGate;
    };

    await appendFile(piSessionFile, [
      JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-05-01T00:00:03.000Z", message: { role: "user", content: "terminal prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "terminal reply" }], timestamp: 0, stopReason: "stop" } }),
      "",
    ].join("\n"));
    await supervisor.syncTerminalSession("terminal-sync-disposal-barrier", "a1");
    await waitUntil(() => staleHandle.disposes === 1);

    const continuing = supervisor.followUp("terminal-sync-disposal-barrier", "after terminal sync");
    await Promise.resolve();
    expect(runtime.resumeCalls).toHaveLength(1);

    releaseDispose();
    await continuing;

    expect(runtime.resumeCalls).toHaveLength(2);
    expect(runtime.handle).not.toBe(staleHandle);
    expect(runtime.handle?.followUps.map((prompt) => prompt.text)).toEqual(["after terminal sync"]);

    const failedHandle = runtime.handle!;
    failedHandle.dispose = async () => {
      failedHandle.disposes += 1;
      throw new Error("shutdown failed");
    };
    await appendFile(piSessionFile, [
      JSON.stringify({ type: "message", id: "u3", parentId: "a2", timestamp: "2026-05-01T00:00:05.000Z", message: { role: "user", content: "new terminal prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a3", parentId: "u3", timestamp: "2026-05-01T00:00:06.000Z", message: { role: "assistant", content: [{ type: "text", text: "new terminal reply" }], timestamp: 0, stopReason: "stop" } }),
      "",
    ].join("\n"));
    await supervisor.syncTerminalSession("terminal-sync-disposal-barrier", "a2");
    await waitUntil(() => failedHandle.disposes === 1);

    // The Pickle restarts on its own, on a fork: it never reopens the file the failed runtime holds.
    await waitUntil(() => supervisor.get("terminal-sync-disposal-barrier")?.runtimeRecovery?.phase === "restarted");
    expect(runtime.resumeCalls).toHaveLength(3);
    const forkedFile = runtime.resumeCalls[2]!.sessionFilePath;
    expect(forkedFile).not.toBe(piSessionFile);
    expect(await readFile(forkedFile, "utf8")).toContain("new terminal reply");
    expect(supervisor.get("terminal-sync-disposal-barrier")?.piSessionFilePath).toBe(forkedFile);
    expect(supervisor.get("terminal-sync-disposal-barrier")?.status).not.toBe("blocked");

    await supervisor.followUp("terminal-sync-disposal-barrier", "after automatic restart");
    expect(runtime.handle).not.toBe(failedHandle);
    expect(runtime.handle?.followUps.map((prompt) => prompt.text)).toEqual(["after automatic restart"]);
    expect(failedHandle.followUps.map((prompt) => prompt.text)).not.toContain("after automatic restart");
    expect(supervisor.get("terminal-sync-disposal-barrier")?.runtimeRecovery).toBeUndefined();
  });

  it("rejects input with a coded reason while restarting and after a restart that could not attach", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-runtime-restart-failure-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "old prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "old answer" }], timestamp: 0, stopReason: "stop" } }),
      "",
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "runtime-restart-failure", title: "Runtime restart failure", status: "completed", cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z", updatedAt: "2026-05-01T00:00:10.000Z",
      logs: [`pi session: ${piSessionFile}`], tools: [], artifacts: [], changedFiles: [], messages: [],
    });
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    await supervisor.followUp("runtime-restart-failure", "before terminal sync");
    const failedHandle = runtime.handle!;
    failedHandle.dispose = async () => { failedHandle.disposes += 1; throw new Error("shutdown failed"); };
    let releaseResume!: () => void;
    const resumeHeld = new Promise<void>((resolve) => { releaseResume = resolve; });
    runtime.resume = async (sessionFilePath) => {
      runtime.resumeCalls.push({ sessionFilePath });
      await resumeHeld;
      throw new Error("resume failed");
    };
    await appendFile(piSessionFile, [
      JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-05-01T00:00:03.000Z", message: { role: "user", content: "terminal prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "terminal reply" }], timestamp: 0, stopReason: "stop" } }),
      "",
    ].join("\n"));
    await supervisor.syncTerminalSession("runtime-restart-failure", "a1");
    await waitUntil(() => supervisor.get("runtime-restart-failure")?.runtimeRecovery?.phase === "restarting");

    await expect(supervisor.followUp("runtime-restart-failure", "while restarting")).rejects.toMatchObject({ code: "runtimeRestarting" });

    releaseResume();
    await waitUntil(() => supervisor.get("runtime-restart-failure")?.runtimeRecovery?.phase === "failed");
    expect(supervisor.get("runtime-restart-failure")?.status).toBe("blocked");
    await expect(supervisor.followUp("runtime-restart-failure", "after failed restart")).rejects.toMatchObject({ code: "runtimeUnavailable" });
    expect(failedHandle.followUps.map((prompt) => prompt.text)).toEqual(["before terminal sync"]);
  });

  it("keeps a streaming runtime attached when sync catches up missing live messages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-sync-live-runtime-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "old prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "old answer" }], timestamp: 0, stopReason: "stop" } }),
      "",
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-sync-live-runtime",
      title: "Terminal sync live runtime",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "old answer",
      finalAnswer: "old answer",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [
        { id: "msg-existing-user", kind: "user_text", createdAt: "2026-05-01T00:00:01.000Z", originatedBy: "user", text: "old prompt" },
        { id: "msg-existing-agent", kind: "agent_text", createdAt: "2026-05-01T00:00:02.000Z", text: "old answer" },
      ],
    });

    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    await supervisor.followUp("terminal-sync-live-runtime", "live follow-up");
    const liveHandle = runtime.handle!;
    liveHandle.isStreaming = true;

    await appendFile(piSessionFile, [
      JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-05-01T00:00:03.000Z", message: { role: "user", content: "live follow-up", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "intermediate progress" }, { type: "toolCall", id: "tool-1", name: "read", arguments: {} }], timestamp: 0, stopReason: "toolUse" } }),
      "",
    ].join("\n"));

    await supervisor.syncTerminalSession("terminal-sync-live-runtime", "a1");

    expect(supervisor.get("terminal-sync-live-runtime")?.status).toBe("running");
    expect(supervisor.get("terminal-sync-live-runtime")?.finalAnswer).toBeUndefined();
    expect(supervisor.get("terminal-sync-live-runtime")?.lastSummary).toBe("intermediate progress");

    await supervisor.followUp("terminal-sync-live-runtime", "queue after sync");

    expect(runtime.resumeCalls).toHaveLength(1);
    expect(runtime.handle).toBe(liveHandle);
    expect(liveHandle.followUps.map((prompt) => prompt.text)).toEqual(["live follow-up", "queue after sync"]);
  });

  it("unsubscribes an invalidated terminal-sync handle before deleting its archived session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-sync-delete-unsubscribe-"));
    const store = new SessionStore(dir);
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    const session = await supervisor.create(context("terminal sync delete unsubscribe"));
    const handle = runtime.handle!;
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");

    (supervisor as unknown as {
      invalidateRuntimeHandleAfterTerminalSync: (
        sessionId: string,
        outcome: { activeLastMessageId?: string; baselinePiMessageId?: string; importedMessageCount: number },
      ) => void;
    }).invalidateRuntimeHandleAfterTerminalSync(session.id, {
      activeLastMessageId: "a2",
      baselinePiMessageId: "a1",
      importedMessageCount: 1,
    });
    await supervisor.setSessionArchived(session.id, true);
    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => unhandledRejections.push(reason);
    process.on("unhandledRejection", onUnhandledRejection);

    try {
      await supervisor.deleteSession(session.id);
      handle.emit({ type: "status", status: "completed", summary: "Late completion" });
      await settle();

      expect(handle.aborts).toBe(1);
      expect(handle.disposes).toBe(1);
      expect(unhandledRejections).toEqual([]);
      expect((supervisor as unknown as { runtimeHandleUnsubscribes: Map<string, () => void> }).runtimeHandleUnsubscribes.has(session.id)).toBe(false);
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }
  });

  it("imports Pi terminal thinking and tool-call activity into canonical session messages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-sync-activity-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "old prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "old answer" }], timestamp: 0, stopReason: "stop" } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "a1", timestamp: "2026-05-01T00:00:03.000Z", message: { role: "assistant", content: [{ type: "thinking", thinking: "checking terminal state" }, { type: "toolCall", name: "bash", arguments: { command: "echo hi" } }, { type: "toolCall", name: "read", arguments: { path: "README.md" } }], timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "t1", parentId: "a2", timestamp: "2026-05-01T00:00:04.000Z", message: { role: "toolResult", content: [{ type: "text", text: "tool output" }], timestamp: 0 } }),
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-sync-activity-session",
      title: "Terminal sync activity",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "old answer",
      finalAnswer: "old answer",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [
        { id: "msg-existing-user", kind: "user_text", createdAt: "2026-05-01T00:00:01.000Z", originatedBy: "user", text: "old prompt" },
        { id: "msg-existing-agent", kind: "agent_text", createdAt: "2026-05-01T00:00:02.000Z", text: "old answer" },
      ],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();
    const outcomes: Array<unknown> = [];
    supervisor.on("terminalSessionSyncOutcome", (_sessionId, outcome) => outcomes.push(outcome));

    await supervisor.syncTerminalSession("terminal-sync-activity-session", "a1");

    expect(supervisor.get("terminal-sync-activity-session")?.messages?.map((message) => ({ id: message.id, kind: message.kind, text: message.text, activitySnapshot: message.activitySnapshot }))).toEqual([
      { id: "msg-existing-user", kind: "user_text", text: "old prompt", activitySnapshot: undefined },
      { id: "msg-existing-agent", kind: "agent_text", text: "old answer", activitySnapshot: undefined },
      { id: "msg-pi-thinking-a2", kind: "agent_thinking", text: "checking terminal state", activitySnapshot: undefined },
      { id: "msg-pi-activity-a2", kind: "agent_activity", text: undefined, activitySnapshot: { read: 1, bash: 1, edit: 0, write: 0, thinking: 0, other: 0 } },
    ]);
    expect(supervisor.get("terminal-sync-activity-session")?.lastSummary).toBe("old answer");
    expect(supervisor.get("terminal-sync-activity-session")?.finalAnswer).toBe("old answer");
    expect(outcomes).toEqual([{ baselineFound: true, importedMessageCount: 2, activeLastMessageId: "a2", baselinePiMessageId: "a1" }]);
  });

  it("skips re-importing a HUD follow-up that Pi mirrored to the JSONL while the terminal overlay was open", async () => {
    // Regression: opening the terminal overlay captures a baseline Pi message id. If the user
    // sends a HUD follow-up while the overlay is still open, agentd records the prompt locally
    // as a user_text (originatedBy="user") AND Pi writes the same prompt into the JSONL. When
    // the overlay closes, syncTerminalSession used to import that JSONL user message as a
    // pi_extension duplicate, producing two identical bubbles in the HUD (the second one
    // labelled "from Pi extension"). The sync must dedup the mirrored entry against the
    // HUD-originated user_text recorded after baseline.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-sync-hud-dedup-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "old prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "old answer" }], timestamp: 0, stopReason: "stop" } }),
      // HUD follow-up sent while the terminal overlay was open: agentd already journaled this
      // text locally, and Pi mirrored it into the JSONL.
      JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-05-01T00:00:05.000Z", message: { role: "user", content: "내가 방금 뭐라고 말했지?", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:06.000Z", message: { role: "assistant", content: [{ type: "text", text: "방금 요청은 이거였습니다: ..." }], timestamp: 0, stopReason: "stop" } }),
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-sync-hud-dedup",
      title: "HUD dedup",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "old answer",
      finalAnswer: "old answer",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [
        { id: "msg-existing-user", kind: "user_text", createdAt: "2026-05-01T00:00:01.000Z", originatedBy: "user", text: "old prompt" },
        { id: "msg-existing-agent", kind: "agent_text", createdAt: "2026-05-01T00:00:02.000Z", text: "old answer" },
        // HUD follow-up recorded while terminal overlay was still open. createdAt is later than
        // the baseline (a1) timestamp, so the sync should treat this as a candidate to dedup.
        { id: "msg-hud-followup", kind: "user_text", createdAt: "2026-05-01T00:00:04.000Z", originatedBy: "user", text: "내가 방금 뭐라고 말했지?" },
      ],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();
    const outcomes: Array<{ baselineFound: boolean; importedMessageCount: number; activeLastMessageId?: string; baselinePiMessageId?: string }> = [];
    supervisor.on("terminalSessionSyncOutcome", (_sessionId, outcome) => outcomes.push(outcome));

    await supervisor.syncTerminalSession("terminal-sync-hud-dedup", "a1");

    expect(supervisor.get("terminal-sync-hud-dedup")?.messages?.map((message) => ({ id: message.id, kind: message.kind, text: message.text, originatedBy: message.originatedBy }))).toEqual([
      { id: "msg-existing-user", kind: "user_text", text: "old prompt", originatedBy: "user" },
      { id: "msg-existing-agent", kind: "agent_text", text: "old answer", originatedBy: undefined },
      { id: "msg-hud-followup", kind: "user_text", text: "내가 방금 뭐라고 말했지?", originatedBy: "user" },
      { id: "msg-pi-agent-a2", kind: "agent_text", text: "방금 요청은 이거였습니다: ...", originatedBy: undefined },
    ]);
    // Only the assistant message gets imported; the mirrored HUD user_text is suppressed.
    expect(outcomes).toEqual([{ baselineFound: true, importedMessageCount: 1, activeLastMessageId: "a2", baselinePiMessageId: "a1" }]);
  });

  it("skips re-importing a HUD assistant answer that Pi mirrored to the JSONL while the terminal overlay was open", async () => {
    // Regression: while a terminal overlay is open, the HUD can receive the assistant answer
    // through the live runtime stream first. Closing the overlay then syncs the same Pi JSONL
    // assistant message back into the HUD as msg-pi-agent-*, producing two identical answer
    // bubbles. Dedup post-baseline assistant text against already-journaled HUD agent_text.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-sync-agent-dedup-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "old prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "old answer" }], timestamp: 0, stopReason: "stop" } }),
      JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-05-01T00:00:05.000Z", message: { role: "user", content: "흠", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:06.000Z", message: { role: "assistant", content: [{ type: "text", text: "괜찮습니다. 이어서 볼게요." }], timestamp: 0, stopReason: "stop" } }),
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-sync-agent-dedup",
      title: "Agent dedup",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "괜찮습니다. 이어서 볼게요.",
      finalAnswer: "괜찮습니다. 이어서 볼게요.",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [
        { id: "msg-existing-user", kind: "user_text", createdAt: "2026-05-01T00:00:01.000Z", originatedBy: "user", text: "old prompt" },
        { id: "msg-existing-agent", kind: "agent_text", createdAt: "2026-05-01T00:00:02.000Z", text: "old answer" },
        { id: "msg-hud-followup", kind: "user_text", createdAt: "2026-05-01T00:00:04.000Z", originatedBy: "user", text: "흠" },
        { id: "msg-hud-agent", kind: "agent_text", createdAt: "2026-05-01T00:00:06.000Z", text: "괜찮습니다. 이어서 볼게요." },
      ],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();
    const outcomes: Array<{ baselineFound: boolean; importedMessageCount: number; activeLastMessageId?: string; baselinePiMessageId?: string }> = [];
    supervisor.on("terminalSessionSyncOutcome", (_sessionId, outcome) => outcomes.push(outcome));

    await supervisor.syncTerminalSession("terminal-sync-agent-dedup", "a1");

    expect(supervisor.get("terminal-sync-agent-dedup")?.messages?.map((message) => ({ id: message.id, kind: message.kind, text: message.text, originatedBy: message.originatedBy }))).toEqual([
      { id: "msg-existing-user", kind: "user_text", text: "old prompt", originatedBy: "user" },
      { id: "msg-existing-agent", kind: "agent_text", text: "old answer", originatedBy: undefined },
      { id: "msg-hud-followup", kind: "user_text", text: "흠", originatedBy: "user" },
      { id: "msg-hud-agent", kind: "agent_text", text: "괜찮습니다. 이어서 볼게요.", originatedBy: undefined },
    ]);
    expect(outcomes).toEqual([{ baselineFound: true, importedMessageCount: 0, activeLastMessageId: "a2", baselinePiMessageId: "a1" }]);
  });

  it("still imports a terminal-typed user_text that happens to repeat older HUD text but precedes the baseline", async () => {
    // Guard rail: dedup is scoped to the terminal-open window (createdAt >= baseline). A HUD
    // user_text recorded BEFORE baseline must not suppress an unrelated import even if the
    // text happens to match — that import is legitimately new terminal activity.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-sync-dedup-window-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "ping", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "pong" }], timestamp: 0, stopReason: "stop" } }),
      JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-05-01T00:00:05.000Z", message: { role: "user", content: "ping", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:06.000Z", message: { role: "assistant", content: [{ type: "text", text: "pong again" }], timestamp: 0, stopReason: "stop" } }),
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-sync-window",
      title: "Dedup window",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "pong",
      finalAnswer: "pong",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [
        // Earlier HUD message with the same text as the post-baseline terminal entry. Because
        // its createdAt is before the baseline (a1 at 00:00:02), it must NOT be used to dedup.
        { id: "msg-hud-old", kind: "user_text", createdAt: "2026-05-01T00:00:01.000Z", originatedBy: "user", text: "ping" },
        { id: "msg-existing-agent", kind: "agent_text", createdAt: "2026-05-01T00:00:02.000Z", text: "pong" },
      ],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();

    await supervisor.syncTerminalSession("terminal-sync-window", "a1");

    expect(supervisor.get("terminal-sync-window")?.messages?.map((message) => ({ id: message.id, originatedBy: message.originatedBy, text: message.text }))).toEqual([
      { id: "msg-hud-old", originatedBy: "user", text: "ping" },
      { id: "msg-existing-agent", originatedBy: undefined, text: "pong" },
      { id: "msg-pi-user-u2", originatedBy: "pi_extension", text: "ping" },
      { id: "msg-pi-agent-a2", originatedBy: undefined, text: "pong again" },
    ]);
  });

  it("ignores trailing Pi session_info metadata when syncing terminal messages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-session-info-sync-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "terminal prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "terminal answer" }], timestamp: 0, stopReason: "stop" } }),
      JSON.stringify({ type: "session_info", id: "info1", name: "Renamed terminal session", timestamp: "2026-05-01T00:00:03.000Z" }),
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-session-info-sync",
      title: "Terminal session info sync",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "ready",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();
    const outcomes: Array<unknown> = [];
    supervisor.on("terminalSessionSyncOutcome", (_sessionId, outcome) => outcomes.push(outcome));

    await supervisor.syncTerminalSession("terminal-session-info-sync");

    expect(supervisor.get("terminal-session-info-sync")?.messages?.map((message) => ({ id: message.id, kind: message.kind, text: message.text }))).toEqual([
      { id: "msg-pi-user-u1", kind: "user_text", text: "terminal prompt" },
      { id: "msg-pi-agent-a1", kind: "agent_text", text: "terminal answer" },
    ]);
    expect(outcomes).toEqual([{ baselineFound: true, importedMessageCount: 2, activeLastMessageId: "a1", baselinePiMessageId: undefined }]);
  });

  it("keeps the active terminal sync path connected through custom transcript entries", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-custom-path-sync-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "old prompt", timestamp: 0 } }),
      JSON.stringify({ type: "custom_message", customType: "todo-write-context", id: "custom1", parentId: "u1", timestamp: "2026-05-01T00:00:01.500Z", content: "hidden context" }),
      JSON.stringify({ type: "message", id: "a1", parentId: "custom1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "terminal answer" }], timestamp: 0, stopReason: "stop" } }),
      JSON.stringify({ type: "custom", customType: "todo-write-overlay-state", id: "custom2", parentId: "a1", timestamp: "2026-05-01T00:00:02.500Z", content: "hidden overlay" }),
      JSON.stringify({ type: "message", id: "u2", parentId: "custom2", timestamp: "2026-05-01T00:00:03.000Z", message: { role: "user", content: "follow-up", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "follow-up answer" }], timestamp: 0, stopReason: "stop" } }),
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-custom-path-session",
      title: "Terminal custom path sync",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "old prompt",
      finalAnswer: "old prompt",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [
        { id: "msg-existing-user", kind: "user_text", createdAt: "2026-05-01T00:00:01.000Z", originatedBy: "user", text: "old prompt" },
      ],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();
    const outcomes: Array<unknown> = [];
    supervisor.on("terminalSessionSyncOutcome", (_sessionId, outcome) => outcomes.push(outcome));

    await supervisor.syncTerminalSession("terminal-custom-path-session", "u1");

    expect(supervisor.get("terminal-custom-path-session")?.messages?.map((message) => ({ id: message.id, kind: message.kind, text: message.text, originatedBy: message.originatedBy }))).toEqual([
      { id: "msg-existing-user", kind: "user_text", text: "old prompt", originatedBy: "user" },
      { id: "msg-pi-agent-a1", kind: "agent_text", text: "terminal answer", originatedBy: undefined },
      { id: "msg-pi-user-u2", kind: "user_text", text: "follow-up", originatedBy: "pi_extension" },
      { id: "msg-pi-agent-a2", kind: "agent_text", text: "follow-up answer", originatedBy: undefined },
    ]);
    expect(outcomes).toEqual([{ baselineFound: true, importedMessageCount: 3, activeLastMessageId: "a2", baselinePiMessageId: "u1" }]);
  });

  it("restores trailing todo state even when terminal sync imports no messages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-todo-state-sync-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    const updatedAt = Date.parse("2026-07-14T01:00:00.000Z");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-07-14T00:59:01.000Z", message: { role: "user", content: "prompt" } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-07-14T00:59:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "answer" }] } }),
      JSON.stringify({
        type: "custom",
        customType: "todo-write-overlay-state",
        id: "todo-state",
        parentId: "a1",
        data: { updatedAt, tasks: [{ id: "todo-1", content: "Verify HUD", status: "in_progress", activeForm: "Verifying HUD" }] },
      }),
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-todo-state-session",
      title: "Terminal todo state sync",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-07-14T00:59:00.000Z",
      updatedAt: "2026-07-14T00:59:10.000Z",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [
        { id: "msg-pi-user-u1", kind: "user_text", createdAt: "2026-07-14T00:59:01.000Z", originatedBy: "pi_extension", text: "prompt" },
        { id: "msg-pi-agent-a1", kind: "agent_text", createdAt: "2026-07-14T00:59:02.000Z", text: "answer" },
      ],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();

    await supervisor.syncTerminalSession("terminal-todo-state-session", "a1");

    expect(supervisor.get("terminal-todo-state-session")?.todoState).toEqual({
      updatedAt: "2026-07-14T01:00:00.000Z",
      tasks: [{ id: "todo-1", content: "Verify HUD", status: "in_progress", activeForm: "Verifying HUD" }],
    });
  });

  it("clears persisted todo state when terminal sync resolves an active branch with no todo entry", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-todo-clear-sync-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-07-14T00:59:01.000Z", message: { role: "user", content: "prompt" } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-07-14T00:59:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "answer" }] } }),
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-todo-clear-session",
      title: "Terminal todo clear",
      status: "completed",
      createdAt: "2026-07-14T00:59:00.000Z",
      updatedAt: "2026-07-14T00:59:10.000Z",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      todoState: {
        updatedAt: "2026-07-14T00:58:00.000Z",
        tasks: [{ id: "todo-old", content: "Old branch", status: "in_progress" }],
      },
      artifacts: [],
      changedFiles: [],
      messages: [
        { id: "msg-pi-user-u1", kind: "user_text", createdAt: "2026-07-14T00:59:01.000Z", originatedBy: "pi_extension", text: "prompt" },
        { id: "msg-pi-agent-a1", kind: "agent_text", createdAt: "2026-07-14T00:59:02.000Z", text: "answer" },
      ],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();
    const todoEvents: Array<unknown> = [];
    supervisor.on("todoStateUpdated", (_sessionId, todoState) => todoEvents.push(todoState));

    await supervisor.syncTerminalSession("terminal-todo-clear-session", "a1");

    expect(supervisor.get("terminal-todo-clear-session")?.todoState).toBeUndefined();
    expect(todoEvents).toEqual([undefined]);
  });

  it("emits a baseline-not-found terminalSessionSyncOutcome when the baseline is no longer on the active path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-baseline-miss-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "only entry", timestamp: 0 } }),
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "baseline-miss-session",
      title: "Baseline miss",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "prev",
      finalAnswer: "prev",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();
    const outcomes: Array<unknown> = [];
    supervisor.on("terminalSessionSyncOutcome", (_sessionId, outcome) => outcomes.push(outcome));

    await supervisor.syncTerminalSession("baseline-miss-session", "unknown-baseline-id");

    expect(outcomes).toEqual([{ baselineFound: false, importedMessageCount: 0, activeLastMessageId: "u1", baselinePiMessageId: "unknown-baseline-id" }]);
  });

  it("can retry terminal sync with a valid baseline after a baseline miss", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-baseline-miss-retry-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "old prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "old answer" }], timestamp: 0, stopReason: "stop" } }),
      JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-05-01T00:00:03.000Z", message: { role: "user", content: "terminal prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "terminal reply" }], timestamp: 0, stopReason: "stop" } }),
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "baseline-miss-retry-session",
      title: "Baseline miss retry",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "old answer",
      finalAnswer: "old answer",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [
        { id: "msg-existing-user", kind: "user_text", createdAt: "2026-05-01T00:00:01.000Z", originatedBy: "user", text: "old prompt" },
        { id: "msg-existing-agent", kind: "agent_text", createdAt: "2026-05-01T00:00:02.000Z", text: "old answer" },
      ],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();
    const outcomes: Array<unknown> = [];
    supervisor.on("terminalSessionSyncOutcome", (_sessionId, outcome) => outcomes.push(outcome));

    await supervisor.syncTerminalSession("baseline-miss-retry-session", "unknown-baseline-id");
    expect(supervisor.get("baseline-miss-retry-session")?.messages).toHaveLength(2);

    await supervisor.syncTerminalSession("baseline-miss-retry-session", "a1");

    expect(supervisor.get("baseline-miss-retry-session")?.messages?.map((message) => ({ id: message.id, kind: message.kind, text: message.text, originatedBy: message.originatedBy }))).toEqual([
      { id: "msg-existing-user", kind: "user_text", text: "old prompt", originatedBy: "user" },
      { id: "msg-existing-agent", kind: "agent_text", text: "old answer", originatedBy: undefined },
      { id: "msg-pi-user-u2", kind: "user_text", text: "terminal prompt", originatedBy: "pi_extension" },
      { id: "msg-pi-agent-a2", kind: "agent_text", text: "terminal reply", originatedBy: undefined },
    ]);
    expect(outcomes).toEqual([
      { baselineFound: false, importedMessageCount: 0, activeLastMessageId: "a2", baselinePiMessageId: "unknown-baseline-id" },
      { baselineFound: true, importedMessageCount: 2, activeLastMessageId: "a2", baselinePiMessageId: "a1" },
    ]);
  });

  it("marks a cancelled session completed when terminal sync imports a recovery answer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-cancelled-sync-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "old prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "old answer" }], timestamp: 0, stopReason: "stop" } }),
      JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-05-01T00:00:03.000Z", message: { role: "user", content: "terminal recovery request", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "terminal recovery answer" }], timestamp: 0, stopReason: "stop" } }),
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "cancelled-terminal-sync-session",
      title: "Cancelled terminal sync",
      status: "cancelled",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Cancelled by user",
      finalAnswer: undefined,
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [
        { id: "msg-existing-user", kind: "user_text", createdAt: "2026-05-01T00:00:01.000Z", originatedBy: "user", text: "old prompt" },
        { id: "msg-system-cancelled", kind: "system", createdAt: "2026-05-01T00:00:02.500Z", text: "Cancelled by user" },
      ],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();

    await supervisor.syncTerminalSession("cancelled-terminal-sync-session", "a1");

    const synced = supervisor.get("cancelled-terminal-sync-session");
    expect(synced?.status).toBe("completed");
    expect(synced?.lastSummary).toBe("terminal recovery answer");
    expect(synced?.finalAnswer).toBe("terminal recovery answer");
    expect(synced?.messages?.map((message) => message.text).filter(Boolean)).toContain("terminal recovery request");
  });

  it("tails the Pi JSONL while a terminal session is active and patches status from user/assistant entries", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-tail-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "prior prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "prior answer" }], timestamp: 0, stopReason: "stop" } }),
      "",
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-tail-session",
      title: "Terminal tail",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "prior answer",
      finalAnswer: "prior answer",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();

    await supervisor.setTerminalSessionTailEnabled("terminal-tail-session", true);

    // User just typed a new prompt in the TUI; dock and canonical HUD messages update live.
    await appendFile(piSessionFile, JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-05-01T00:00:03.000Z", message: { role: "user", content: "new TUI prompt", timestamp: 0 } }) + "\n");
    await waitUntil(() => supervisor.get("terminal-tail-session")?.status === "running");
    await waitUntil(() => supervisor.get("terminal-tail-session")?.messages?.some((message) => message.id === "msg-pi-user-u2") === true);

    // Thinking and tool activity should arrive before the turn completes.
    await appendFile(piSessionFile, JSON.stringify({
      type: "message", id: "a2", parentId: "u2", timestamp: "2026-05-01T00:00:04.000Z",
      message: { role: "assistant", content: [{ type: "thinking", thinking: "checking" }, { type: "toolCall", name: "bash", arguments: { command: "pwd" } }], timestamp: 0, stopReason: "toolUse" },
    }) + "\n");
    await waitUntil(() => supervisor.get("terminal-tail-session")?.messages?.some((message) => message.id === "msg-pi-activity-a2") === true);
    expect(supervisor.get("terminal-tail-session")?.status).toBe("running");

    // Pi finishes the turn; final text arrives immediately and the dock flips to completed.
    await appendFile(piSessionFile, JSON.stringify({ type: "message", id: "a3", parentId: "a2", timestamp: "2026-05-01T00:00:05.000Z", message: { role: "assistant", content: [{ type: "text", text: "TUI answer" }], timestamp: 0, stopReason: "stop" } }) + "\n");
    await waitUntil(() => supervisor.get("terminal-tail-session")?.status === "completed");
    await waitUntil(() => supervisor.get("terminal-tail-session")?.messages?.some((message) => message.id === "msg-pi-agent-a3") === true);

    expect(supervisor.get("terminal-tail-session")?.messages?.map((message) => message.id)).toEqual([
      "msg-pi-user-u2",
      "msg-pi-thinking-a2",
      "msg-pi-activity-a2",
      "msg-pi-agent-a3",
    ]);
    expect(supervisor.get("terminal-tail-session")?.finalAnswer).toBe("TUI answer");

    await supervisor.setTerminalSessionTailEnabled("terminal-tail-session", false);
  });

  it("keeps running across empty retryable assistant errors in the tailed transcript", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-tail-retry-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, "");
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-tail-retry",
      title: "Terminal tail retry",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "prev",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();
    await supervisor.setTerminalSessionTailEnabled("terminal-tail-retry", true);

    await appendFile(piSessionFile, JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:11.000Z", message: { role: "user", content: "continue", timestamp: 0 } }) + "\n");
    await waitUntil(() => supervisor.get("terminal-tail-retry")?.status === "running");
    await appendFile(piSessionFile, JSON.stringify({
      type: "message", id: "error1", parentId: "u1", timestamp: "2026-05-01T00:00:12.000Z",
      message: { role: "assistant", content: [], stopReason: "error", errorMessage: "Connection error.", timestamp: 0 },
    }) + "\n");
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(supervisor.get("terminal-tail-retry")?.status).toBe("running");
    expect(supervisor.get("terminal-tail-retry")?.messages?.map((message) => message.id)).toEqual(["msg-pi-user-u1"]);
    await supervisor.setTerminalSessionTailEnabled("terminal-tail-retry", false);
  });

  it("leaves transcript import to runtime events while the attached runtime is streaming", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-tail-runtime-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, "");
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-tail-runtime",
      title: "Terminal tail runtime",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [],
    });
    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    await supervisor.followUp("terminal-tail-runtime", "runtime prompt");
    runtime.handle!.isStreaming = true;
    await supervisor.setTerminalSessionTailEnabled("terminal-tail-runtime", true);

    await appendFile(piSessionFile, JSON.stringify({ type: "message", id: "a1", parentId: null, timestamp: "2026-05-01T00:00:11.000Z", message: { role: "assistant", content: [{ type: "text", text: "runtime answer" }], stopReason: "stop", timestamp: 0 } }) + "\n");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(supervisor.get("terminal-tail-runtime")?.messages?.some((message) => message.id === "msg-pi-agent-a1")).toBe(false);

    await supervisor.setTerminalSessionTailEnabled("terminal-tail-runtime", false);
  });

  it("flips to waiting_for_input when an ask_user_question toolCall is open in the tailed transcript", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-tail-aw-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, "");
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-tail-await",
      title: "Terminal tail awaiting",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "prev",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();

    await supervisor.setTerminalSessionTailEnabled("terminal-tail-await", true);

    // User prompt -> running.
    await appendFile(piSessionFile, JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:11.000Z", message: { role: "user", content: "please ask me", timestamp: 0 } }) + "\n");
    await waitUntil(() => supervisor.get("terminal-tail-await")?.status === "running");

    // Assistant opens ask_user_question (no toolResult yet) -> waiting_for_input.
    await appendFile(piSessionFile, JSON.stringify({
      type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:12.000Z",
      message: { role: "assistant", content: [{ type: "toolCall", name: "ask_user_question", arguments: {} }], timestamp: 0 },
    }) + "\n");
    await waitUntil(() => supervisor.get("terminal-tail-await")?.status === "waiting_for_input");

    // User answers -> the tool resolves; next assistant entry with no open toolCall -> completed.
    await appendFile(piSessionFile, JSON.stringify({
      type: "message", id: "a2", parentId: "a1", timestamp: "2026-05-01T00:00:13.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "thanks!" }], timestamp: 0, stopReason: "stop" },
    }) + "\n");
    await waitUntil(() => supervisor.get("terminal-tail-await")?.status === "completed");

    await supervisor.setTerminalSessionTailEnabled("terminal-tail-await", false);
  });

  it("stays in running when a non-blocking tool (bash) is the open toolCall in the tailed transcript", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-tail-bash-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, "");
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-tail-bash",
      title: "Terminal tail bash",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "prev",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();

    await supervisor.setTerminalSessionTailEnabled("terminal-tail-bash", true);
    await appendFile(piSessionFile, JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:11.000Z", message: { role: "user", content: "run a command", timestamp: 0 } }) + "\n");
    await waitUntil(() => supervisor.get("terminal-tail-bash")?.status === "running");

    await appendFile(piSessionFile, JSON.stringify({
      type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:12.000Z",
      message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { command: "ls" } }], timestamp: 0 },
    }) + "\n");
    // Give the watcher a couple of beats; status should remain running, NOT waiting_for_input.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(supervisor.get("terminal-tail-bash")?.status).toBe("running");

    await supervisor.setTerminalSessionTailEnabled("terminal-tail-bash", false);
  });

  it("keeps cancelled status sticky against tail-derived running transitions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-tail-cancelled-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, "");
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-tail-cancelled",
      title: "Terminal tail cancelled",
      status: "cancelled",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "Cancelled by user",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [],
    });
    const supervisor = new SessionSupervisor(new ManualRuntime(), store);
    await supervisor.load();

    await supervisor.setTerminalSessionTailEnabled("terminal-tail-cancelled", true);
    await appendFile(piSessionFile, JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:11.000Z", message: { role: "user", content: "hi", timestamp: 0 } }) + "\n");
    // The tail import applies lastRequest and any status change in one patch; wait for it first.
    await waitUntil(() => supervisor.get("terminal-tail-cancelled")?.lastRequest?.text === "hi");
    expect(supervisor.get("terminal-tail-cancelled")?.status).toBe("cancelled");
    await supervisor.setTerminalSessionTailEnabled("terminal-tail-cancelled", false);
  });

  it("invalidates the attached runtime handle when the tailed Pi JSONL is rewritten so the next user input re-resumes from disk", async () => {
    // Regression: opening the Pi TUI overlay and running /compact rewrites the JSONL while
    // the agentd's in-memory Pi runtime still holds pre-compaction message ids and parent
    // chains. Without invalidation, the next HUD follow-up would be sent to the LLM with the
    // stale pre-TUI context AND Pi SDK would append the answer with a stale `parentId`,
    // orphaning the compaction summary fork when the user reopens the TUI. The tail watcher
    // must therefore signal the supervisor on truncation and the supervisor must drop the
    // handle so `runtimeHandleForUserInput` falls through to `tryResumeRuntimeHandle`.
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-terminal-tail-truncate-"));
    const piSessionFile = join(dir, "pi-session.jsonl");
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:00.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-05-01T00:00:01.000Z", message: { role: "user", content: "prior prompt", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-05-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "prior answer" }], timestamp: 0, stopReason: "stop" } }),
      "",
    ].join("\n"));
    const store = new SessionStore(dir);
    await store.save({
      id: "terminal-tail-truncate",
      title: "Terminal tail truncate",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      lastSummary: "prior answer",
      finalAnswer: "prior answer",
      logs: [`pi session: ${piSessionFile}`],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [],
    });

    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();

    // First follow-up resumes from disk because the daemon just started; this attaches the
    // in-memory handle that the truncation must invalidate.
    await supervisor.followUp("terminal-tail-truncate", "before TUI follow-up");
    expect(runtime.resumeCalls).toHaveLength(1);
    const staleHandle = runtime.handle!;

    await supervisor.setTerminalSessionTailEnabled("terminal-tail-truncate", true);

    // Simulate `pi --session ... /compact` rewriting the JSONL from the TUI process.
    await truncate(piSessionFile, 0);
    await waitUntil(() => staleHandle.disposes === 1);
    await writeFile(piSessionFile, [
      JSON.stringify({ type: "session", version: 3, id: "pi-session", timestamp: "2026-05-01T00:00:30.000Z", cwd: "/tmp/project" }),
      JSON.stringify({ type: "message", id: "compact-u", parentId: null, timestamp: "2026-05-01T00:00:31.000Z", message: { role: "user", content: "please compact", timestamp: 0 } }),
      JSON.stringify({ type: "message", id: "compact-a", parentId: "compact-u", timestamp: "2026-05-01T00:00:32.000Z", message: { role: "assistant", content: [{ type: "text", text: "compacted summary" }], timestamp: 0, stopReason: "stop" } }),
      "",
    ].join("\n"));
    await new Promise((resolve) => setTimeout(resolve, 200));

    await supervisor.setTerminalSessionTailEnabled("terminal-tail-truncate", false);

    // After the overlay closes, the next follow-up must re-resume from disk so the runtime
    // sees the post-compaction transcript instead of the cached pre-compaction state.
    await supervisor.followUp("terminal-tail-truncate", "after TUI follow-up");

    expect(runtime.resumeCalls).toHaveLength(2);
    expect(runtime.resumeCalls[1]).toEqual({ sessionFilePath: piSessionFile, cwd: "/tmp/project", sessionId: "terminal-tail-truncate" });
  });

  it("preserves persisted messages on daemon restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-message-hydrate-"));
    const store = new SessionStore(dir);
    await store.save({
      id: "persisted-message-session",
      title: "Persisted messages",
      status: "completed",
      cwd: "/tmp/project",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["Picky handoff: investigate", "pi session: /tmp/pi-session.jsonl"],
      tools: [],
      artifacts: [],
      changedFiles: [],
      messages: [{ id: "msg-existing", kind: "user_text", createdAt: "2026-05-01T00:00:00.000Z", originatedBy: "user", text: "first steer" }],
    });

    const runtime = new ResumableRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    await supervisor.steerPickleSession("persisted-message-session", "second steer");

    expect(supervisor.get("persisted-message-session")?.messages?.map((message) => message.kind)).toEqual(["user_text", "user_text"]);
    expect(supervisor.get("persisted-message-session")?.messages?.map((message) => message.text)).toEqual(["first steer", "second steer"]);
  });

  it("coalesces rapid thinking deltas before emitting message replacements", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-thinking-coalesce-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("thinking coalesce"));
    const events: Array<{ type: "append" | "replace"; kind?: string; text?: string }> = [];
    supervisor.on("messageAppended", (_sessionId, message) => events.push({ type: "append", kind: message.kind, text: message.text }));
    supervisor.on("messageReplaced", (_sessionId, _messageId, message) => events.push({ type: "replace", kind: message.kind, text: message.text }));

    for (let index = 0; index < 5; index += 1) runtime.handle?.emit({ type: "thinking_delta", delta: `step ${index} ` });

    await waitUntil(() => (supervisor.get(session.id)?.messages ?? []).some((message) => message.kind === "agent_thinking"));
    await waitUntil(() => events.some((event) => event.kind === "agent_thinking"));

    const thinkingEvents = events.filter((event) => event.kind === "agent_thinking");
    expect(thinkingEvents).toEqual([{ type: "append", kind: "agent_thinking", text: "step 0 step 1 step 2 step 3 step 4 " }]);
    expect(supervisor.get(session.id)?.thinkingPreview).toBe("step 0 step 1 step 2 step 3 step 4");
  });

  it("commits assistant text and thinking messages at runtime boundaries", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-message-runtime-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("runtime messages"));
    const events: Array<{ type: string; kind?: string; messageId?: string; seq: number }> = [];
    supervisor.on("messageAppended", (_sessionId, message, seq) => events.push({ type: "append", kind: message.kind, seq }));
    supervisor.on("messageReplaced", (_sessionId, messageId, _message, seq) => events.push({ type: "replace", messageId, seq }));
    supervisor.on("messageRemoved", (_sessionId, messageId, seq) => events.push({ type: "remove", messageId, seq }));

    runtime.handle?.emit({ type: "thinking_delta", delta: "thinking" });
    runtime.handle?.emit({ type: "thinking_delta", delta: " more" });
    runtime.handle?.emit({ type: "assistant_delta", delta: "Answer" });
    runtime.handle?.emit({ type: "tool", toolCallId: "tool-1", name: "bash", status: "running" });
    runtime.handle?.emit({ type: "assistant_delta", delta: " done" });
    runtime.handle?.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => {
      const messages = supervisor.get(session.id)?.messages ?? [];
      return messages.filter((message) => message.kind === "agent_text").length === 2
        && messages.some((message) => message.kind === "agent_activity");
    });

    expect(events.map((event) => event.type)).toContain("append");
    expect(events.some((event) => event.type === "replace" || event.type === "remove")).toBe(true);
    expect(supervisor.get(session.id)?.messages?.map((message) => ({ kind: message.kind, text: message.text, activitySnapshot: message.activitySnapshot }))).toEqual([
      { kind: "agent_text", text: "Answer", activitySnapshot: undefined },
      { kind: "agent_text", text: " done", activitySnapshot: undefined },
      { kind: "agent_activity", text: undefined, activitySnapshot: { read: 0, bash: 1, edit: 0, write: 0, thinking: 1, other: 0 } },
    ]);
  });

  it("records extension questions, failed status, cancelled status, and pinned intro messages", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-message-terminal-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const questionSession = await supervisor.create(context("question"));

    runtime.handle?.emit({ type: "extension_ui", waitsForInput: true, request: { id: "question-message", sessionId: questionSession.id, method: "input", prompt: "Need input", createdAt: "2026-05-01T00:00:00.000Z" } });
    await waitUntil(() => supervisor.get(questionSession.id)?.messages?.[0]?.kind === "agent_question");

    const failedSession = await supervisor.create(context("failed"));
    runtime.handle?.emit({ type: "status", status: "failed", summary: "Runtime failed" });
    await waitUntil(() => supervisor.get(failedSession.id)?.messages?.some((message) => message.kind === "agent_error") === true);

    const cancelledSession = await supervisor.create(context("cancelled"));
    runtime.handle?.emit({ type: "status", status: "cancelled", summary: "Cancelled" });
    await waitUntil(() => supervisor.get(cancelledSession.id)?.messages?.some((message) => message.kind === "system") === true);

    const pinned = await supervisor.pinPickleSession(context("\nPinned goal\nMore"), "Pinned title");

    expect(supervisor.get(questionSession.id)?.messages?.[0]).toMatchObject({ id: "question-message", kind: "agent_question" });
    expect(supervisor.get(failedSession.id)?.messages).toMatchObject([{ kind: "agent_error", errorMessage: "Runtime failed" }]);
    expect(supervisor.get(cancelledSession.id)?.messages).toMatchObject([{ kind: "system", text: "Cancelled by user" }]);
    expect(pinned.messages?.map((message) => ({ kind: message.kind, text: message.text, originatedBy: message.originatedBy }))).toEqual([
      { kind: "user_text", text: "Pinned goal", originatedBy: "pi_extension" },
      { kind: "system", text: "Pinned from idle Pi session", originatedBy: undefined },
      { kind: "agent_text", text: "Pinned from an idle Pi session. No Pickle run has been started yet.", originatedBy: undefined },
    ]);
  });

  // ----- Unarchive -----

  it("setSessionArchived(false) flips archived back to false and clears archivedAt without touching status", async () => {
    const supervisor = await makeSupervisor();
    const created = await supervisor.create(context("task to archive"));
    const originalStatus = created.status;

    const archived = await supervisor.setSessionArchived(created.id, true);
    expect(archived.archived).toBe(true);
    expect(typeof archived.archivedAt).toBe("string");

    const restored = await supervisor.setSessionArchived(created.id, false);
    expect(restored.archived).toBe(false);
    expect(restored.archivedAt).toBeUndefined();
    // Status is preserved — unarchive only flips the dock visibility flag.
    expect(restored.status).toBe(originalStatus);
  });

  it("setSessionArchived is idempotent when called twice with the same flag", async () => {
    const supervisor = await makeSupervisor();
    const created = await supervisor.create(context("idempotent test"));
    const a = await supervisor.setSessionArchived(created.id, false);
    const b = await supervisor.setSessionArchived(created.id, false);
    expect(a.archived).toBe(false);
    expect(b.archived).toBe(false);
  });

  it("emits sessionArchivedAuthoritative on every setSessionArchived call so Picky can sync its local archive UserDefaults", async () => {
    // Regression: picky_unarchive_pickle calls setSessionArchived(false) but
    // the Picky session view model intentionally ignores the `archived` field
    // on plain `sessionUpdated` events (to avoid mid-flight unarchive flicker
    // when an unrelated update arrives while the user has just
    // archived/unarchived locally). The dedicated event is the only signal
    // Picky trusts to mutate its local manuallyArchivedSessionIDs set.
    const supervisor = await makeSupervisor();
    const created = await supervisor.create(context("emit auth event"));
    const events: Array<{ sessionId: string; archived: boolean }> = [];
    supervisor.on("sessionArchivedAuthoritative", (sessionId: string, archived: boolean) => {
      events.push({ sessionId, archived });
    });

    await supervisor.setSessionArchived(created.id, true);
    await supervisor.setSessionArchived(created.id, false);

    expect(events).toEqual([
      { sessionId: created.id, archived: true },
      { sessionId: created.id, archived: false },
    ]);
  });
});

describe("SessionSupervisor archived session purge", () => {
  const baseSession = (overrides: Partial<PickyAgentSession>): PickyAgentSession => ({
    id: "s",
    title: "t",
    status: "completed",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    logs: [], tools: [], artifacts: [], changedFiles: [],
    queuedSteers: [], queuedFollowUps: [],
    steeringMode: "one-at-a-time", followUpMode: "one-at-a-time",
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...overrides,
  });
  const purge = (sup: SessionSupervisor, now: number) =>
    (sup as unknown as { purgeStaleArchivedSessions: (n: number) => Promise<void> }).purgeStaleArchivedSessions(now);

  it("deletes archived terminal sessions older than 30 days", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-purge-test-"));
    const store = new SessionStore(dir);
    await store.save(baseSession({
      id: "old-archived",
      archived: true,
      archivedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    }));
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();
    const now = new Date("2026-02-01T00:00:00.000Z").getTime();
    await purge(supervisor, now);
    expect(supervisor.get("old-archived")).toBeUndefined();
    const reloaded = await store.loadAll();
    expect(reloaded.find((s) => s.id === "old-archived")).toBeUndefined();
  });

  it("retains archived terminal sessions within 30 days", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-purge-test-"));
    const store = new SessionStore(dir);
    const now = Date.now();
    await store.save(baseSession({
      id: "young-archived",
      archived: true,
      archivedAt: new Date(now - 20 * 24 * 60 * 60 * 1000).toISOString(),
    }));
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();
    await purge(supervisor, now);
    expect(supervisor.get("young-archived")).toBeDefined();
  });

  it("retains non-archived sessions regardless of age", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-purge-test-"));
    const store = new SessionStore(dir);
    await store.save(baseSession({
      id: "old-not-archived",
      archived: false,
      updatedAt: "2024-01-01T00:00:00.000Z",
    }));
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();
    await purge(supervisor, Date.now());
    expect(supervisor.get("old-not-archived")).toBeDefined();
  });

  it("falls back to updatedAt when archivedAt is missing (legacy data)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-purge-test-"));
    const store = new SessionStore(dir);
    await store.save(baseSession({
      id: "legacy",
      archived: true,
      updatedAt: "2026-01-01T00:00:00.000Z",
    }));
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();
    const now = new Date("2026-02-01T00:00:00.000Z").getTime();
    await purge(supervisor, now);
    expect(supervisor.get("legacy")).toBeUndefined();
  });

  // Every archived Pickle goes after 30 days, whatever its status.
  it.each(["failed", "cancelled", "blocked", "waiting_for_input"] as const)("deletes archived %s sessions older than 30 days", async (status) => {
    const dir = await mkdtemp(join(tmpdir(), "picky-purge-test-"));
    const store = new SessionStore(dir);
    await store.save(baseSession({
      id: `old-${status}`,
      status,
      archived: true,
      archivedAt: "2026-01-01T00:00:00.000Z",
    }));
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();
    const now = new Date("2026-02-01T00:00:00.000Z").getTime();
    await purge(supervisor, now);
    expect(supervisor.get(`old-${status}`)).toBeUndefined();
    expect((await store.loadAll()).some((s) => s.id === `old-${status}`)).toBe(false);
  });

  it("purges stale archived sessions automatically during load", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-purge-test-"));
    const store = new SessionStore(dir);
    const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    await store.save(baseSession({
      id: "auto-purged",
      archived: true,
      archivedAt: old,
      updatedAt: old,
    }));
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();
    expect(supervisor.get("auto-purged")).toBeUndefined();
  });

  it("keeps stale archived sessions on load when automatic deletion is off", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-purge-test-"));
    const store = new SessionStore(dir);
    const old = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
    await store.save(baseSession({ id: "kept", archived: true, archivedAt: old, updatedAt: old }));
    const supervisor = new SessionSupervisor(new MockRuntime(), store, { purgeStaleArchivedSessions: false });
    await supervisor.load();
    expect(supervisor.get("kept")).toBeDefined();
    expect((await store.loadAll()).some((s) => s.id === "kept")).toBe(true);
  });

  it("skips sessions with invalid ids without disrupting other purges", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-purge-test-"));
    const store = new SessionStore(dir);
    const archivedAt = Date.now() - 4 * 24 * 60 * 60 * 1000;
    await store.save(baseSession({
      id: "valid-old",
      archived: true,
      archivedAt: new Date(archivedAt).toISOString(),
    }));
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();
    (supervisor as unknown as { sessions: Map<string, PickyAgentSession> }).sessions.set(
      "",
      baseSession({ id: "", archived: true, archivedAt: new Date(archivedAt).toISOString() }),
    );
    const now = archivedAt + 31 * 24 * 60 * 60 * 1000;
    await purge(supervisor, now);
    expect(supervisor.get("valid-old")).toBeUndefined();
    expect((supervisor as unknown as { sessions: Map<string, PickyAgentSession> }).sessions.has("")).toBe(true);
  });
});

describe("SessionSupervisor deleteSession", () => {
  const baseDeleteSession = (overrides: Partial<PickyAgentSession>): PickyAgentSession => ({
    id: "s",
    title: "t",
    status: "completed",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    logs: [], tools: [], artifacts: [], changedFiles: [],
    queuedSteers: [], queuedFollowUps: [],
    steeringMode: "one-at-a-time", followUpMode: "one-at-a-time",
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...overrides,
  });

  it("removes an archived terminal session from disk and the in-memory map", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-delete-test-"));
    const store = new SessionStore(dir);
    await store.save(baseDeleteSession({
      id: "delete-me",
      archived: true,
      archivedAt: "2026-01-02T00:00:00.000Z",
    }));
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();

    await supervisor.deleteSession("delete-me");

    expect(supervisor.get("delete-me")).toBeUndefined();
    const reloaded = await store.loadAll();
    expect(reloaded.find((s) => s.id === "delete-me")).toBeUndefined();
  });

  it("deletes an archived terminal session with an attached idle runtime handle without accepting late events", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-delete-attached-terminal-test-"));
    const store = new SessionStore(dir);
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    const session = await supervisor.create(context("attached terminal"));
    const handle = runtime.handle!;
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");
    await supervisor.setSessionArchived(session.id, true);
    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => unhandledRejections.push(reason);
    process.on("unhandledRejection", onUnhandledRejection);

    try {
      await supervisor.deleteSession(session.id);
      handle.emit({ type: "status", status: "completed", summary: "Late completion" });
      await settle();

      expect(handle.aborts).toBe(1);
      expect(handle.disposes).toBe(1);
      expect(unhandledRejections).toEqual([]);
      expect(supervisor.get(session.id)).toBeUndefined();
      expect((await store.loadAll()).find((entry) => entry.id === session.id)).toBeUndefined();
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }
  });

  it("is a no-op for unknown ids", async () => {
    const supervisor = await makeSupervisor();
    await expect(supervisor.deleteSession("never-existed")).resolves.toBeUndefined();
  });

  it("refuses to delete a session that is not archived", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-delete-test-"));
    const store = new SessionStore(dir);
    await store.save(baseDeleteSession({ id: "unarchived", archived: false }));
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();

    await expect(supervisor.deleteSession("unarchived")).rejects.toThrow(/not archived/);
    expect(supervisor.get("unarchived")).toBeDefined();
  });

  it("deletes an archived running session but leaves unrelated unarchived work intact", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-delete-running-test-"));
    const store = new SessionStore(dir);
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    const session = await supervisor.create(context("running delete"));
    await supervisor.setSessionArchived(session.id, true);
    const other = await supervisor.create(context("unrelated running work"));

    await supervisor.deleteSession(session.id);
    expect(supervisor.get(session.id)).toBeUndefined();
    expect((await store.loadAll()).map((entry) => entry.id)).toEqual([other.id]);
    expect(supervisor.get(other.id)?.status).toBe("running");
  });

  it("deletes archived old-owner history without manufacturing release approval", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-delete-old-owner-test-"));
    const store = new SessionStore(dir);
    await store.save(baseDeleteSession({ id: "old-owner", status: "blocked", archived: true,
      asyncControl: { controlGeneration: 1, admissionState: "closed", operations: [] },
      asyncWorkSummary: { tracking: "reconciling", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: false },
    }));
    const supervisor = new SessionSupervisor(new MockRuntime(), store);
    await supervisor.load();
    expect(supervisor.get("old-owner")?.asyncControl?.releasePrepared).toBeUndefined();

    await supervisor.deleteSession("old-owner");
    expect(supervisor.get("old-owner")).toBeUndefined();
    expect(await store.loadReadOnly("old-owner")).toBeUndefined();
  });

  it("retains an archived record when runtime disposal or storage deletion fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picky-delete-failure-test-"));
    const store = new SessionStore(dir);
    const runtime = new ManualRuntime();
    const supervisor = new SessionSupervisor(runtime, store);
    await supervisor.load();
    const session = await supervisor.create(context("failed deletion"));
    await supervisor.setSessionArchived(session.id, true);
    runtime.handle!.dispose = async () => { throw new Error("resource still open"); };
    await expect(supervisor.deleteSession(session.id)).rejects.toThrow(/teardown did not complete/);
    expect(supervisor.get(session.id)?.archived).toBe(true);
    expect(await store.loadReadOnly(session.id)).toBeDefined();

    const other = await supervisor.create(context("storage failure"));
    await supervisor.setSessionArchived(other.id, true);
    vi.spyOn(store, "deleteSession").mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(supervisor.deleteSession(other.id)).rejects.toThrow("storage unavailable");
    expect(supervisor.get(other.id)?.archived).toBe(true);
    expect(await store.loadReadOnly(other.id)).toBeDefined();
  });

  describe("reloadPlugins", () => {
    it("sends /reload via followUp to every idle Pickle session", async () => {
      const dir = await mkdtemp(join(tmpdir(), "picky-agentd-reload-idle-"));
      const runtime = new ManualRuntime();
      const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
      await supervisor.load();
      const pickle = await supervisor.createPickleFromHandoff(context("idle pickle"), { title: "Idle", instructions: "Investigate idle" });
      // Pickle starts as `running` after createPickleFromHandoff because the
      // supervisor immediately delivers the seed prompt. Park it back at
      // waiting_for_input so reloadPlugins treats it as idle and routes the
      // request through the followUp path instead of the abort path.
      runtime.handle!.isStreaming = false;
      await (supervisor as unknown as { patch: (id: string, p: Partial<PickyAgentSession>) => Promise<void> }).patch(pickle.id, { status: "waiting_for_input" });

      const summary = await supervisor.reloadPlugins();

      expect(summary).toEqual({
        pickyReloaded: false,
        pickleReloadedCount: 1,
        pickleAbortedCount: 0,
        pickleDeferredCount: 0, failedCount: 0,
      });
      const reloadFollowUp = runtime.handle!.followUps.find((prompt) => prompt.text === "/reload");
      expect(reloadFollowUp).toBeDefined();
    });

    it("never aborts a busy legacy Pickle to apply plugins", async () => {
      const dir = await mkdtemp(join(tmpdir(), "picky-agentd-reload-streaming-"));
      const runtime = new ManualRuntime();
      const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
      await supervisor.load();
      const pickle = await supervisor.createPickleFromHandoff(context("busy pickle"), { title: "Busy", instructions: "Investigate busy" });
      for (const busy of [{ isStreaming: true, isCompacting: false }, { isStreaming: false, isCompacting: true }]) {
        runtime.handle!.isStreaming = busy.isStreaming;
        runtime.handle!.isCompacting = busy.isCompacting;
        runtime.handle!.followUps = [];

        const summary = await supervisor.reloadPlugins();

        expect(summary).toEqual({ pickyReloaded: false, pickleReloadedCount: 0, pickleAbortedCount: 0, pickleDeferredCount: 1, failedCount: 0 });
        expect(runtime.handle!.aborts).toBe(0);
        expect(runtime.handle!.followUps.find((prompt) => prompt.text === "/reload")).toBeUndefined();
        expect(supervisor.get(pickle.id)?.status).toBe("running");
      }
    });

    it("asks the main agent and every live Pickle runtime to reload without interrupting", async () => {
      const dir = await mkdtemp(join(tmpdir(), "picky-agentd-reload-runtime-"));
      const runtime = new ManualRuntime();
      const mainRuntime = new ManualRuntime({ supportsPrewarm: true });
      const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), { mainRuntime });
      await supervisor.load();
      await supervisor.prewarmMainAgent("/tmp/project");
      const mainHandle = mainRuntime.handle!;
      const busy = await supervisor.createPickleFromHandoff(context("busy pickle"), { title: "Busy", instructions: "Keep working" });
      const busyHandle = runtime.handle!;
      busyHandle.isStreaming = true;
      const finished = await supervisor.createPickleFromHandoff(context("done pickle"), { title: "Done", instructions: "Done" });
      const finishedHandle = runtime.handle!;
      await (supervisor as unknown as { patch: (id: string, p: Partial<PickyAgentSession>) => Promise<void> }).patch(finished.id, { status: "completed" });
      const requests: string[] = [];
      mainHandle.requestResourceReload = async () => { requests.push("main"); return "reloaded"; };
      busyHandle.requestResourceReload = async () => { requests.push(busy.id); return "deferred"; };
      finishedHandle.requestResourceReload = async () => { requests.push(finished.id); return "reloaded"; };
      busyHandle.followUps = [];

      const summary = await supervisor.reloadPlugins();

      expect(summary).toEqual({ pickyReloaded: true, pickleReloadedCount: 1, pickleAbortedCount: 0, pickleDeferredCount: 1, failedCount: 0 });
      expect(requests.sort()).toEqual(["main", busy.id, finished.id].sort());
      expect(busyHandle.aborts).toBe(0);
      expect(busyHandle.followUps).toEqual([]);
      expect(supervisor.get(busy.id)?.status).toBe("running");

      busyHandle.requestResourceReload = async () => "failed";
      expect((await supervisor.reloadPlugins()).failedCount).toBe(1);

      const reloaded: string[] = [];
      supervisor.on("resourcesReloaded", (sessionId: string) => reloaded.push(sessionId));
      finishedHandle.emit({ type: "resources_reloaded" });
      await waitUntil(() => reloaded.length > 0);
      expect(reloaded).toEqual([finished.id]);
    });

    it("skips terminal Pickle sessions", async () => {
      const dir = await mkdtemp(join(tmpdir(), "picky-agentd-reload-terminal-"));
      const runtime = new ManualRuntime();
      const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
      await supervisor.load();
      const pickle = await supervisor.createPickleFromHandoff(context("old pickle"), { title: "Old", instructions: "Done" });
      await supervisor.abort(pickle.id);
      runtime.handle!.followUps = [];
      runtime.handle!.aborts = 0;

      const summary = await supervisor.reloadPlugins();

      expect(summary).toEqual({
        pickyReloaded: false,
        pickleReloadedCount: 0,
        pickleAbortedCount: 0,
        pickleDeferredCount: 0, failedCount: 0,
      });
      expect(runtime.handle!.aborts).toBe(0);
      expect(runtime.handle!.followUps).toEqual([]);
    });
  });
});

describe("SessionSupervisor lifecycle evidence", () => {
  it("records scalar compaction boundaries and terminal-runtime follow-up mismatches", async () => {
    const runtime = new ManualRuntime();
    const events: Array<{ event: string; fields: Record<string, unknown> }> = [];
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-lifecycle-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), {
      lifecycleEventLogger: (event, fields) => events.push({ event, fields }),
    });
    await supervisor.load();
    const session = await supervisor.create(context("lifecycle"));
    runtime.handle!.emit({ type: "status", status: "completed", summary: "done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");

    await supervisor.followUp(session.id, "/compact focus only");
    expect(events.filter(({ event }) => event.startsWith("manualCompact")).map(({ event }) => event)).toEqual([
      "manualCompactStarted", "manualCompactFinished", "manualCompactSettled",
    ]);
    expect(events.find(({ event }) => event === "manualCompactStarted")?.fields).toMatchObject({
      sessionStatus: "completed", isStreaming: false, isCompacting: false,
      queuedSteeringCount: 0, queuedFollowUpCount: 0, pendingDeliveryCount: 0,
    });

    runtime.handle!.isStreaming = true;
    await supervisor.followUp(session.id, "private follow-up text");
    await waitUntil(() => events.some(({ event }) => event === "followUpQueued"));
    expect(events.find(({ event }) => event === "followUpRequested")?.fields).toMatchObject({
      textChars: "private follow-up text".length,
    });
    expect(events.find(({ event }) => event === "followUpTerminalRuntimeMismatch")?.fields).toMatchObject({
      statusAtRequest: "completed", isStreaming: true,
    });
    expect(JSON.stringify(events)).not.toContain("private follow-up text");
  });

  it("emits and clears terminal-runtime queue stall checks through the injected scheduler", async () => {
    const runtime = new ManualRuntime();
    const events: Array<{ event: string; fields: Record<string, unknown> }> = [];
    const timers = new Map<number, () => void>();
    const cleared: number[] = [];
    let mostRecentCallback: (() => void) | undefined;
    let nextTimer = 0;
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-lifecycle-stall-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir), {
      lifecycleEventLogger: (event, fields) => events.push({ event, fields }),
      followUpStallDelayMs: 30_000,
      scheduleFollowUpStall: (callback) => {
        nextTimer += 1;
        mostRecentCallback = callback;
        timers.set(nextTimer, callback);
        return nextTimer;
      },
      clearFollowUpStall: (timer) => {
        const id = timer as number;
        cleared.push(id);
        timers.delete(id);
      },
    });
    await supervisor.load();
    const session = await supervisor.create(context("stall"));
    runtime.handle!.emit({ type: "status", status: "completed", summary: "done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");
    runtime.handle!.isStreaming = true;

    await supervisor.followUp(session.id, "stalled input");
    await waitUntil(() => timers.size === 1);
    const firstTimer = timers.values().next().value as (() => void) | undefined;
    expect(firstTimer).toBeTypeOf("function");
    firstTimer!();
    expect(events.find(({ event }) => event === "followUpQueueStalled")?.fields).toMatchObject({
      runtimeActiveWhileTerminal: true, isStreaming: true, queuedFollowUpCount: 1,
    });

    runtime.handle!.emit({ type: "status", status: "completed", summary: "done again" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");
    await supervisor.followUp(session.id, "delivered input");
    await waitUntil(() => timers.size === 1);
    runtime.handle!.queuedFollowUpTexts = [];
    runtime.handle!.emit({ type: "queue_update", steering: [], followUp: [] });
    await waitUntil(() => timers.size === 0);
    expect(cleared).not.toEqual([]);
    // A callback already queued by the scheduler must be harmless after delivery cleanup.
    mostRecentCallback?.();
    expect(events.filter(({ event }) => event === "followUpQueueStalled")).toHaveLength(1);

    runtime.handle!.emit({ type: "status", status: "completed", summary: "ready again" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");
    await supervisor.followUp(session.id, "starting input");
    await waitUntil(() => timers.size === 1);
    runtime.handle!.emit({ type: "status", status: "running", summary: "Agent started" });
    await waitUntil(() => timers.size === 0);

    runtime.handle!.emit({ type: "status", status: "completed", summary: "ready to abort" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");
    await supervisor.followUp(session.id, "aborted input");
    await waitUntil(() => timers.size === 1);
    await supervisor.abort(session.id);
    expect(timers.size).toBe(0);
    mostRecentCallback?.();
    expect(events.filter(({ event }) => event === "followUpQueueStalled")).toHaveLength(1);
  });
});

describe("SessionSupervisor unread mark", () => {
  it("keeps a settled session unread until it is read, put back to work, or archived, and persists the mark", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-unread-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const projected: unknown[] = [];
    supervisor.on("sessionProjectionTransaction", (_sessionId, _before, _after, mutations: readonly PickySessionProjectionMutation[]) => {
      for (const mutation of mutations) {
        if (mutation.type === "metaPatch" && "unread" in mutation.patch) projected.push(mutation.patch.unread);
      }
    });
    const persistedUnread = async (id: string) => (await new SessionStore(dir).loadAll()).find((saved) => saved.id === id)?.unread;

    const session = await supervisor.create(context("initial"));
    expect(supervisor.get(session.id)?.unread).toBeUndefined();

    runtime.handle!.emit({ type: "status", status: "completed", summary: "Initial done" });
    await waitUntil(() => supervisor.get(session.id)?.status === "completed");
    expect(supervisor.get(session.id)?.unread).toBe(true);
    expect(await persistedUnread(session.id)).toBe(true);

    // Let the clock move, so a read that stamped updatedAt would show.
    await delay(5);
    const settledAt = supervisor.get(session.id)?.updatedAt;
    await supervisor.markSessionRead(session.id);
    expect(supervisor.get(session.id)?.unread).toBeUndefined();
    // Reading is not activity: the dock shows updatedAt as when the Pickle last changed.
    expect(supervisor.get(session.id)?.updatedAt).toBe(settledAt);
    expect(await persistedUnread(session.id)).toBeUndefined();

    await supervisor.followUp(session.id, "next step");
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Next done" });
    await waitUntil(() => supervisor.get(session.id)?.unread === true);

    // Going back to work clears the mark without an explicit read.
    await supervisor.followUp(session.id, "one more");
    expect(supervisor.get(session.id)?.status).toBe("running");
    expect(supervisor.get(session.id)?.unread).toBeUndefined();

    runtime.handle!.emit({ type: "status", status: "failed", summary: "Broke" });
    await waitUntil(() => supervisor.get(session.id)?.unread === true);
    await supervisor.setSessionArchived(session.id, true);
    expect(supervisor.get(session.id)?.unread).toBeUndefined();
    expect(await persistedUnread(session.id)).toBeUndefined();

    expect(projected).toEqual([true, null, true, null, true, null]);
  });

  it("leaves no dot when a muted Pickle completes, clears the dot muting finds, and keeps marking failures", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-unread-muted-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const pickle = await supervisor.createPickleFromHandoff(context("muted pickle"), { title: "Muted Pickle", instructions: "Investigate" });
    const persisted = async () => (await new SessionStore(dir).loadAll()).find((saved) => saved.id === pickle.id);

    runtime.handle!.emit({ type: "status", status: "completed", summary: "Done" });
    await waitUntil(() => supervisor.get(pickle.id)?.unread === true);

    // Muting clears the dot the last completion left, and the choice persists.
    await supervisor.setMuteCompletionUnread(pickle.id, true);
    expect(supervisor.get(pickle.id)?.unread).toBeUndefined();
    expect((await persisted())?.muteCompletionUnread).toBe(true);

    await supervisor.followUp(pickle.id, "next step");
    runtime.handle!.emit({ type: "status", status: "completed", summary: "Next done" });
    await waitUntil(() => supervisor.get(pickle.id)?.lastSummary === "Next done");
    expect(supervisor.get(pickle.id)?.unread).toBeUndefined();

    await supervisor.followUp(pickle.id, "one more");
    runtime.handle!.emit({ type: "status", status: "failed", summary: "Broke" });
    await waitUntil(() => supervisor.get(pickle.id)?.unread === true);

    // Muting never hides a failure's dot, and unmuting removes the stored flag.
    await supervisor.setMuteCompletionUnread(pickle.id, true);
    expect(supervisor.get(pickle.id)?.unread).toBe(true);
    await supervisor.setMuteCompletionUnread(pickle.id, false);
    expect((await persisted())?.muteCompletionUnread).toBeUndefined();
  });

  it("treats reading an already read session as a no-op and rejects unknown sessions", async () => {
    const runtime = new ManualRuntime();
    const dir = await mkdtemp(join(tmpdir(), "picky-agentd-unread-noop-"));
    const supervisor = new SessionSupervisor(runtime, new SessionStore(dir));
    await supervisor.load();
    const session = await supervisor.create(context("initial"));
    const revision = supervisor.get(session.id)?.revision;

    await supervisor.markSessionRead(session.id);

    expect(supervisor.get(session.id)?.revision).toBe(revision);
    await expect(supervisor.markSessionRead("missing-session")).rejects.toThrow(/Unknown session/);
  });
});

class ThrowingRuntime implements AgentRuntime {
  async create(): Promise<never> {
    throw new Error("runtime unavailable");
  }
}

class StaticTaskRouter implements TaskRouter {
  constructor(private readonly decision: TaskRouteDecision) {}
  async route(): Promise<TaskRouteDecision> {
    return this.decision;
  }
}

class ResumableRuntime implements AgentRuntime {
  handle?: ManualHandle;
  resumeCalls: Array<{ sessionFilePath: string; cwd?: string; sessionId?: string }> = [];
  resumeTodoStateResolution?: RuntimeTodoStateResolution;

  constructor(private readonly slashCommands: RuntimeSlashCommand[] = []) {}

  async create(_prompt: BuiltPrompt, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.handle = new ManualHandle(options.sessionId ?? "manual");
    this.handle.slashCommands = [...this.slashCommands];
    return this.handle;
  }

  async resume(sessionFilePath: string, options: { cwd?: string; sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.resumeCalls.push({ sessionFilePath, cwd: options.cwd, sessionId: options.sessionId });
    this.handle = new ManualHandle(options.sessionId ?? "manual");
    this.handle.slashCommands = [...this.slashCommands];
    this.handle.todoStateResolution = this.resumeTodoStateResolution;
    return this.handle;
  }
}

class DeferredResumeRuntime implements AgentRuntime {
  handle?: ManualHandle;
  resumeCalls: Array<{ sessionFilePath: string; cwd?: string; sessionId?: string }> = [];
  private resolveResume?: () => void;

  async create(_prompt: BuiltPrompt, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.handle = new ManualHandle(options.sessionId ?? "manual");
    return this.handle;
  }

  async resume(sessionFilePath: string, options: { cwd?: string; sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.resumeCalls.push({ sessionFilePath, cwd: options.cwd, sessionId: options.sessionId });
    this.handle = new ManualHandle(options.sessionId ?? "manual");
    return await new Promise<RuntimeSessionHandle>((resolve) => {
      this.resolveResume = () => resolve(this.handle!);
    });
  }

  resolvePendingResume(): void {
    this.resolveResume?.();
    this.resolveResume = undefined;
  }
}

class ConcurrentResumeRuntime implements AgentRuntime {
  handles: ManualHandle[] = [];

  async create(_prompt: BuiltPrompt, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    const handle = new ManualHandle(options.sessionId ?? "manual");
    this.handles.push(handle);
    return handle;
  }

  // Resolves on a later macrotask, so every request issued in the same tick has already asked to
  // resume before the first runtime comes up. Each extra resume shows up as another handle.
  async resume(_sessionFilePath: string, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    const handle = new ManualHandle(options.sessionId ?? "manual");
    handle.slashCommands = [{ name: "deploy", description: "Deploy", source: "extension" }];
    handle.modelCycleResults = [{ model: "anthropic/claude-opus-4-7", thinkingLevel: "high" }];
    this.handles.push(handle);
    await new Promise<void>((resolve) => setImmediate(resolve));
    return handle;
  }
}

class InitialQueueRuntime implements AgentRuntime {
  handle?: ManualHandle;

  async create(_prompt: BuiltPrompt, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.handle = new ManualHandle(options.sessionId ?? "manual");
    this.handle.queuedSteerTexts = ["initial steer"];
    this.handle.queuedFollowUpTexts = ["initial follow-up"];
    this.handle.steeringMode = "all";
    this.handle.followUpMode = "all";
    return this.handle;
  }
}

class RecordingRuntime implements AgentRuntime {
  creates: Array<{ prompt: BuiltPrompt; options: { cwd?: string; sessionId?: string } }> = [];

  async create(prompt: BuiltPrompt, options: { cwd?: string; sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.creates.push({ prompt, options });
    return new ManualHandle(options.sessionId ?? "manual");
  }
}

class DeferredCreateRuntime implements AgentRuntime {
  handles: ManualHandle[] = [];
  createCalls = 0;
  createPrompts: BuiltPrompt[] = [];
  private pendingCreates: Array<{ handle: ManualHandle; resolve: (handle: RuntimeSessionHandle) => void; reject: (error: unknown) => void }> = [];

  async create(prompt: BuiltPrompt, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.createCalls += 1;
    this.createPrompts.push(prompt);
    const handle = new ManualHandle(options.sessionId ?? "manual");
    this.handles.push(handle);
    return await new Promise<RuntimeSessionHandle>((resolve, reject) => {
      this.pendingCreates.push({ handle, resolve, reject });
    });
  }

  resolveAll(): void {
    for (const pending of this.pendingCreates.splice(0)) pending.resolve(pending.handle);
  }

  rejectAll(error: unknown): void {
    for (const pending of this.pendingCreates.splice(0)) pending.reject(error);
  }
}

class GatedFollowUpSaveStore extends SessionStore {
  followUpSaveHeld = false;
  private gate?: Promise<void>;
  private release?: () => void;

  holdFollowUpSave(): void {
    this.gate = new Promise<void>((resolve) => { this.release = resolve; });
  }

  releaseFollowUpSave(): void {
    this.release?.();
    this.gate = undefined;
  }

  async save(session: PickyAgentSession): Promise<void> {
    if (this.gate && session.lastSummary === "Follow-up queued") {
      this.followUpSaveHeld = true;
      await this.gate;
    }
    await super.save(session);
  }
}

class DelayedFirstMainStateStore extends SessionStore {
  firstMainSaveStarted = false;
  private releaseFirstSave?: () => void;

  async saveMainAgentState(state: PickyMainAgentState): Promise<void> {
    const snapshot = JSON.parse(JSON.stringify(state)) as PickyMainAgentState;
    if (!this.firstMainSaveStarted && snapshot.messages.length === 1) {
      this.firstMainSaveStarted = true;
      await new Promise<void>((resolve) => { this.releaseFirstSave = resolve; });
    }
    await super.saveMainAgentState(snapshot);
  }

  releaseFirstMainSave(): void {
    this.releaseFirstSave?.();
    this.releaseFirstSave = undefined;
  }
}

/// Mimics the real pi-sdk-runtime prewarm path: createHandle resolves with the handle
/// already populated (e.g. pi 0.74's eager sessionFile field), and reportDiagnostics is
/// scheduled via setTimeout(0). The supervisor must subscribe BEFORE this timer fires or
/// the "pi session: <path>" log event is dropped on the floor.
class RacingPrewarmRuntime implements AgentRuntime {
  handle?: ManualHandle;
  prewarmCalls = 0;

  constructor(private readonly sessionFilePath: string) {}

  prewarm = async (options: { cwd?: string; sessionId?: string }): Promise<RuntimeSessionHandle> => {
    this.prewarmCalls += 1;
    const handle = new ManualHandle(options.sessionId ?? "racing");
    handle.sessionFilePath = this.sessionFilePath;
    this.handle = handle;
    setTimeout(() => handle.emit({ type: "log", line: `pi session: ${this.sessionFilePath}` }), 0);
    return handle;
  };

  async create(_prompt: BuiltPrompt, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    const handle = new ManualHandle(options.sessionId ?? "racing");
    this.handle = handle;
    return handle;
  }
}

class DeferredPrewarmRuntime implements AgentRuntime {
  handle?: ManualHandle;
  createCalls = 0;
  prewarmCalls = 0;
  private resolvePrewarm?: () => void;
  private rejectPrewarm?: (error: unknown) => void;

  prewarm = async (options: { cwd?: string; sessionId?: string }): Promise<RuntimeSessionHandle> => {
    this.prewarmCalls += 1;
    const handle = new ManualHandle(options.sessionId ?? "manual");
    this.handle = handle;
    return new Promise<RuntimeSessionHandle>((resolve, reject) => {
      this.resolvePrewarm = () => resolve(handle);
      this.rejectPrewarm = reject;
    });
  };

  resolvePendingPrewarm(): void {
    this.resolvePrewarm?.();
    this.resolvePrewarm = undefined;
    this.rejectPrewarm = undefined;
  }

  rejectPendingPrewarm(error: unknown): void {
    this.rejectPrewarm?.(error);
    this.resolvePrewarm = undefined;
    this.rejectPrewarm = undefined;
  }

  hasPendingPrewarm(): boolean {
    return Boolean(this.resolvePrewarm || this.rejectPrewarm);
  }

  async create(_prompt: BuiltPrompt, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.createCalls += 1;
    this.handle = new ManualHandle(options.sessionId ?? "manual");
    return this.handle;
  }
}

class ManualRuntime implements AgentRuntime {
  handle?: ManualHandle;
  createCalls = 0;
  /** Initial prompts captured by `create`, in invocation order. Useful for asserting on the very
   * first message the runtime received before any follow-up calls. */
  createPrompts: BuiltPrompt[] = [];
  thinkingLevels: string[] = [];
  ttsEnabledCalls: boolean[] = [];
  modelPatterns: Array<string | undefined> = [];
  prewarmCalls = 0;
  prewarmOptions: Array<{ cwd?: string; sessionId?: string }> = [];
  prewarm?: (options: { cwd?: string; sessionId?: string }) => Promise<RuntimeSessionHandle>;
  private readonly assistantRunMetadata?: RuntimeAssistantRunMetadata;

  constructor(options: { supportsPrewarm?: boolean; assistantRunMetadata?: RuntimeAssistantRunMetadata } = {}) {
    this.assistantRunMetadata = options.assistantRunMetadata;
    if (options.supportsPrewarm) {
      this.prewarm = async (prewarmOptions) => {
        this.prewarmCalls += 1;
        this.prewarmOptions.push(prewarmOptions);
        this.handle = new ManualHandle(prewarmOptions.sessionId ?? "manual");
        this.handle.assistantRunMetadata = this.assistantRunMetadata;
        return this.handle;
      };
    }
  }

  async create(prompt: BuiltPrompt, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.createCalls += 1;
    this.createPrompts.push(prompt);
    this.handle = new ManualHandle(options.sessionId ?? "manual");
    this.handle.assistantRunMetadata = this.assistantRunMetadata;
    return this.handle;
  }

  setThinkingLevel(level: ThinkingLevel): void {
    this.thinkingLevels.push(level);
  }

  setModelPattern(pattern?: string): boolean {
    const normalized = pattern?.trim() || undefined;
    const previous = this.modelPatterns.at(-1);
    this.modelPatterns.push(normalized);
    return previous !== normalized;
  }

  setMainAgentTTSEnabled(enabled: boolean): void {
    this.ttsEnabledCalls.push(enabled);
  }
}

class ManualHandle implements RuntimeSessionHandle {
  private listeners = new Set<(event: RuntimeEvent) => void>();
  followUps: BuiltPrompt[] = [];
  /** Subset of follow-up prompts Pi would have queued (mirrors `_followUpMessages` when isStreaming). */
  queuedFollowUpTexts: string[] = [];
  interrupts: BuiltPrompt[] = [];
  bootstrapInjections: Array<{ user: string; assistant: string }> = [];
  extensionUiAnswers: Array<{ requestId: string; value: unknown; options?: AnswerExtensionUiOptions }> = [];
  /** Request ids whose runtime-side dialog has already been discarded; mirrors the bridge throwing "Unknown extension UI request". */
  stalePendingRequestIds = new Set<string>();
  thinkingLevels: string[] = [];
  modelPatterns: Array<string | undefined> = [];
  modelCycleDirections: ModelCycleDirection[] = [];
  modelCycleResults: RuntimeAssistantRunMetadata[] = [];
  runtimeOptions = { models: [{ provider: "openai-codex", modelId: "gpt-5.5", displayName: "GPT-5.5", pattern: "openai-codex/gpt-5.5" }], thinkingLevels: ["low", "high"] as ThinkingLevel[] };
  exactModels: Array<{ provider: string; modelId: string }> = [];
  onSetExactModel?: (handle: ManualHandle, model: { provider: string; modelId: string }) => void | Promise<void>;
  userBashExecutions: Array<{ command: string; excludeFromContext?: boolean }> = [];
  newSessionCalls = 0;
  sessionFilePath?: string;
  slashCommands: RuntimeSlashCommand[] = [];
  assistantRunMetadata?: RuntimeAssistantRunMetadata;
  todoStateResolution?: RuntimeTodoStateResolution;
  onFollowUp?: (handle: ManualHandle, prompt: BuiltPrompt) => void | Promise<void>;
  onSteer?: (handle: ManualHandle, prompt: BuiltPrompt) => void;
  onCompact?: (handle: ManualHandle, customInstructions?: string) => void | Promise<void>;
  onUserBash?: (handle: ManualHandle, command: string, options?: { excludeFromContext?: boolean; onOutputChunk?: (chunk: string) => void }) => void | Promise<void>;
  onAnswerExtensionUi?: (handle: ManualHandle, requestId: string, value: unknown) => void;
  compactCalls: Array<string | undefined> = [];
  constructor(readonly id: string) {}
  async followUp(prompt: BuiltPrompt): Promise<void> {
    if (this.disposed) throw new Error(`Runtime session ${this.id} has been disposed`);
    this.followUps.push(prompt);
    if (this.isStreaming) {
      // Mirror Pi's queued path: track the queued text and emit the matching queue_update so the
      // supervisor sees a real Pi-like enqueue/dequeue lifecycle.
      this.queuedFollowUpTexts.push(prompt.text);
      this.emit({ type: "queue_update", steering: [...this.steers], followUp: [...this.queuedFollowUpTexts] });
    }
    await this.onFollowUp?.(this, prompt);
  }
  async interrupt(prompt: BuiltPrompt): Promise<void> {
    this.interrupts.push(prompt);
  }
  steers: string[] = [];
  steerPrompts: BuiltPrompt[] = [];
  /** Subset of steer prompts Pi would have queued (mirrors `_steeringMessages` when isStreaming). */
  queuedSteerTexts: string[] = [];
  steerOutcome: RuntimeSteerResult = { handledSynchronously: false, deliveredToModel: true };
  aborts = 0;
  disposes = 0;
  private disposed = false;
  queueSnapshotsAtAbort: Array<{ steering: string[]; followUp: string[] }> = [];
  reloadAuthenticationCalls = 0;
  reloadAuthenticationError?: Error;
  externalDeliveryPaused: boolean[] = [];
  async steer(prompt: BuiltPrompt): Promise<{ handledSynchronously: boolean }> {
    this.steerPrompts.push(prompt);
    this.steers.push(prompt.text);
    if (this.isStreaming) {
      this.queuedSteerTexts.push(prompt.text);
      this.emit({ type: "queue_update", steering: [...this.queuedSteerTexts], followUp: [...this.queuedFollowUpTexts] });
    }
    this.onSteer?.(this, prompt);
    return this.steerOutcome;
  }
  async abort(): Promise<void> {
    this.queueSnapshotsAtAbort.push({
      steering: [...this.queuedSteerTexts],
      followUp: [...this.queuedFollowUpTexts],
    });
    this.aborts += 1;
  }
  async dispose(): Promise<void> {
    this.disposes += 1;
    this.disposed = true;
    await this.abort();
    this.listeners.clear();
  }
  setExternalDeliveryPaused(paused: boolean): void {
    this.externalDeliveryPaused.push(paused);
  }
  requestResourceReload?: () => Promise<RuntimeResourceReloadOutcome>;
  async reloadAuthentication(): Promise<void> {
    this.reloadAuthenticationCalls += 1;
    if (this.reloadAuthenticationError) throw this.reloadAuthenticationError;
  }
  async compact(customInstructions?: string): Promise<void> {
    this.compactCalls.push(customInstructions);
    if (this.isStreaming) {
      this.aborts += 1;
      this.isStreaming = false;
    }
    if (this.onCompact) return await this.onCompact(this, customInstructions);
    this.isCompacting = true;
    this.emit({ type: "status", status: "running", summary: "Compacting session…", compactionStarted: true, compactionReason: "manual" });
    this.isCompacting = false;
    this.emit({ type: "status", status: "completed", summary: "Session compacted", noTurnRan: true, compactionCompleted: true, compactionReason: "manual" });
  }
  async executeUserBash(command: string, options?: { excludeFromContext?: boolean; onOutputChunk?: (chunk: string) => void }): Promise<{ output: string; exitCode: number; cancelled: boolean; truncated: boolean }> {
    this.userBashExecutions.push({ command, excludeFromContext: options?.excludeFromContext });
    this.emit({ type: "tool", toolCallId: `manual-bash-${this.userBashExecutions.length}`, name: "bash", status: "running", preview: command });
    if (this.onUserBash) {
      await this.onUserBash(this, command, options);
    } else {
      options?.onOutputChunk?.(`${command} output\n`);
    }
    this.emit({ type: "tool", toolCallId: `manual-bash-${this.userBashExecutions.length}`, name: "bash", status: "succeeded", preview: command, resultPreview: "ok" });
    return { output: `${command} output\n`, exitCode: 0, cancelled: false, truncated: false };
  }
  async newSession(): Promise<{ cancelled: boolean }> {
    this.newSessionCalls += 1;
    this.sessionFilePath = `/tmp/manual-new-session-${this.newSessionCalls}.jsonl`;
    this.emit({ type: "session_replaced", reason: "new", cwd: "/tmp/project", sessionFilePath: this.sessionFilePath });
    this.emit({ type: "status", status: "completed", summary: "New session started", noTurnRan: true, preserveSessionState: true });
    return { cancelled: false };
  }
  async answerExtensionUi(requestId: string, value: unknown, options?: AnswerExtensionUiOptions): Promise<void> {
    this.extensionUiAnswers.push({ requestId, value, options });
    if (this.stalePendingRequestIds.has(requestId)) {
      if (options?.ignoreUnknown) return;
      throw new Error(`Unknown extension UI request: ${requestId}`);
    }
    this.onAnswerExtensionUi?.(this, requestId, value);
  }
  async injectInitialBootstrap(messages: { user: string; assistant: string }): Promise<void> {
    this.bootstrapInjections.push(messages);
  }
  setThinkingLevel(level: ThinkingLevel): void {
    this.thinkingLevels.push(level);
  }
  async listRuntimeOptions() {
    return this.runtimeOptions;
  }
  async setExactModel(provider: string, modelId: string): Promise<RuntimeAssistantRunMetadata | undefined> {
    const model = { provider, modelId };
    this.exactModels.push(model);
    await this.onSetExactModel?.(this, model);
    this.assistantRunMetadata = { model: `${provider}/${modelId}`, thinkingLevel: this.assistantRunMetadata?.thinkingLevel };
    return this.assistantRunMetadata;
  }
  async setModel(pattern?: string): Promise<RuntimeAssistantRunMetadata | undefined> {
    const normalized = pattern?.trim() || undefined;
    this.modelPatterns.push(normalized);
    this.assistantRunMetadata = normalized ? { model: normalized } : undefined;
    return this.assistantRunMetadata;
  }
  async cycleModel(direction: ModelCycleDirection): Promise<RuntimeAssistantRunMetadata | undefined> {
    this.modelCycleDirections.push(direction);
    const next = this.modelCycleResults.shift();
    if (next) this.assistantRunMetadata = next;
    return this.assistantRunMetadata;
  }
  getAssistantRunMetadata(): RuntimeAssistantRunMetadata | undefined {
    return this.assistantRunMetadata;
  }
  getTodoStateResolution(): RuntimeTodoStateResolution {
    return this.todoStateResolution ?? { resolved: false };
  }
  clearQueue(): { steering: string[]; followUp: string[] } {
    const result = { steering: [...this.queuedSteerTexts], followUp: [...this.queuedFollowUpTexts] };
    this.queuedSteerTexts = [];
    this.queuedFollowUpTexts = [];
    this.emit({ type: "queue_update", steering: [], followUp: [] });
    return result;
  }
  getSteeringMessages(): readonly string[] {
    return this.queuedSteerTexts;
  }
  getFollowUpMessages(): readonly string[] {
    return this.queuedFollowUpTexts;
  }
  steeringMode: "one-at-a-time" | "all" = "one-at-a-time";
  followUpMode: "one-at-a-time" | "all" = "one-at-a-time";
  /**
   * Mirrors Pi's `session.isStreaming`. Tests can set this to `true` to exercise the queued path
   * (where Pi would enqueue follow-up/steer prompts and emit `queue_update` events) and leave it
   * `false` to exercise the direct path (where Pi runs the prompt inline without enqueueing).
   */
  isStreaming = false;
  /** Mirrors Pi's compacting flag so plugin-reload tests can simulate the
   * supervisor's `pendingPostCompactionReloadIds` deferral path. */
  isCompacting = false;
  listSlashCommands(): RuntimeSlashCommand[] {
    return this.slashCommands;
  }
  getSessionFilePath(): string | undefined {
    return this.sessionFilePath;
  }
  subscribe(listener: (event: RuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: RuntimeEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

class ToolRegistryRuntime extends ResumableRuntime {
  registries: string[][] = [];

  setCustomTools(tools: Array<{ name: string }>): void {
    this.registries.push(tools.map((tool) => tool.name));
  }
}

class ResumeTrackingRuntime extends ManualRuntime {
  resumeCalls: Array<{ sessionFilePath: string; cwd?: string; sessionId?: string }> = [];

  async resume(sessionFilePath: string, options: { cwd?: string; sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.resumeCalls.push({ sessionFilePath, cwd: options.cwd, sessionId: options.sessionId });
    return new ManualHandle(options.sessionId ?? "picky");
  }
}

function userTexts(session: PickyAgentSession | undefined): string[] {
  return (session?.messages ?? []).filter((message) => message.kind === "user_text").map((message) => message.text ?? "");
}

function commandReceipts(session: PickyAgentSession | undefined): Array<{ command: string; status: string; detail: string | undefined }> {
  return (session?.messages ?? [])
    .filter((message) => message.kind === "command_receipt")
    .map((message) => ({
      command: message.commandReceipt?.command ?? "",
      status: message.commandReceipt?.status ?? "",
      detail: message.commandReceipt?.detail,
    }));
}

async function settle(): Promise<void> {
  // Give setTimeout(0)-scheduled runtime diagnostics a chance to enqueue first.
  await delay(0);
  while (pendingSupervisorOperations.size > 0) {
    await Promise.allSettled([...pendingSupervisorOperations]);
  }
}

async function waitForRuntimeEvents(supervisor: SessionSupervisor, sessionId: string): Promise<void> {
  // Runtime handles expose a fire-and-forget callback. For intentional no-op
  // events, the supervisor's own serialized chain is the only exact completion
  // signal, so do not replace this with a timing delay.
  const internals = supervisor as unknown as {
    waitForRuntimeEvents(sessionId: string): Promise<void>;
  };
  await internals.waitForRuntimeEvents(sessionId);
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await delay(10);
  }
}

async function waitUntilAsync(predicate: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for async condition");
    await delay(10);
  }
}

async function waitForPendingPrewarm(runtime: DeferredPrewarmRuntime): Promise<void> {
  await waitUntil(() => runtime.hasPendingPrewarm());
}

async function delay(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function makeSupervisor(): Promise<SessionSupervisor> {
  const dir = await mkdtemp(join(tmpdir(), "picky-agentd-test-"));
  const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(dir));
  await supervisor.load();
  return supervisor;
}

