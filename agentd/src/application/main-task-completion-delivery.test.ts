import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { once } from "node:events";
import WebSocket from "ws";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BuiltPrompt } from "../prompt-builder.js";
import { type EventEnvelope, type PickyContextPacket } from "../protocol.js";
import { AgentdServer } from "../server.js";
import { createPickleDelegationTool } from "../runtime/main-task-tools.js";
import type { AgentRuntime, RuntimeEvent, RuntimeSessionHandle } from "../runtime/types.js";
import type { TaskReport, TaskWorker, WorkerEvents, WorkerInput, WorkerOptions } from "../runtime/task/types.js";
import { SessionStore } from "../session-store.js";
import { SessionSupervisor } from "../session-supervisor.js";
import { MainTaskService, type MainAgentTaskHost } from "./main-task-service.js";

const roots: string[] = [];
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

class MainHandle implements RuntimeSessionHandle {
  readonly id = "picky";
  readonly steeringMode = "one-at-a-time" as const;
  readonly followUpMode = "one-at-a-time" as const;
  isStreaming = false;
  followUps: BuiltPrompt[] = [];
  interrupts: BuiltPrompt[] = [];
  private listeners = new Set<(event: RuntimeEvent) => void>();
  async followUp(prompt: BuiltPrompt) { this.followUps.push(prompt); }
  async interrupt(prompt: BuiltPrompt) { this.interrupts.push(prompt); }
  async steer() { return { handledSynchronously: false }; }
  async abort() {}
  clearQueue() { return { steering: [], followUp: [] }; }
  getSteeringMessages() { return []; }
  getFollowUpMessages() { return []; }
  subscribe(listener: (event: RuntimeEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: RuntimeEvent) { for (const listener of this.listeners) listener(event); }
}

class MainRuntime implements AgentRuntime {
  handle?: MainHandle;
  async create(): Promise<RuntimeSessionHandle> { return (this.handle = new MainHandle()); }
  async prewarm(): Promise<RuntimeSessionHandle> { return (this.handle = new MainHandle()); }
}

class Worker implements TaskWorker {
  inputs: WorkerInput[] = [];
  constructor(readonly options: WorkerOptions, readonly events: WorkerEvents) {}
  async start(input: WorkerInput) { this.inputs.push(input); }
  async update(input: WorkerInput) { this.inputs.push(input); }
  async abort() {}
  async stop() { return true; }
  report(summary: string) {
    const report: TaskReport = { taskId: this.options.taskId, revision: 1, status: "success", summary, artifacts: [], verification: [], blockers: [] };
    this.events.onReport(report);
  }
}

const context = (id: string, transcript: string, source: PickyContextPacket["source"] = "voice"): PickyContextPacket => ({
  id, source, capturedAt: new Date().toISOString(), transcript, screenshots: [], inkMarks: [], warnings: [],
});

/** Passing the folder of an earlier setup starts Picky again on the same saved Tasks. */
function setup(root = mkdtempSync(path.join(os.tmpdir(), "main-task-delivery-"))) {
  if (!roots.includes(root)) roots.push(root);
  const workers: Worker[] = [];
  const service = new MainTaskService({
    directory: path.join(root, "main-tasks"),
    maxConcurrency: 2,
    createWorker: (options, events) => {
      const worker = new Worker(options, events);
      workers.push(worker);
      return worker;
    },
    evaluate: async () => ({ tier: "fast", selection: { provider: "test", model: "fast", thinking: "low" } }),
    createPickle: async () => ({ sessionId: "pickle-1" }),
    defaultCwd: () => root,
    log: () => {},
  });
  let host: MainAgentTaskHost | undefined;
  const attach = service.attachMainAgent.bind(service);
  service.attachMainAgent = (attached) => {
    host = attached;
    attach(attached);
  };
  const mainRuntime = new MainRuntime();
  const supervisor = new SessionSupervisor(mainRuntime, new SessionStore(path.join(root, "store")), { mainRuntime, mainTasks: service });
  cleanups.push(() => service.close());
  const replies: Array<{ contextId: string; text: string; originSource?: string; replyKind?: string; isError?: boolean; remoteChannel?: string }> = [];
  supervisor.on("quickReply", (contextId: string, text: string, metadata: { originSource?: string; replyKind?: string; isError?: boolean; remoteChannel?: string } = {}) => replies.push({ contextId, text, originSource: metadata.originSource, replyKind: metadata.replyKind, isError: metadata.isError, ...(metadata.remoteChannel ? { remoteChannel: metadata.remoteChannel } : {}) }));
  // The sentences the Mac speaks while the reply streams; they decide whether it is spoken at all.
  const narration: Array<{ contextId: string; replyKind?: string }> = [];
  supervisor.on("mainNarrationChunk", (chunk: { contextId: string; replyKind?: string }) => narration.push({ contextId: chunk.contextId, replyKind: chunk.replyKind }));
  return { root, service, supervisor, mainRuntime, workers, replies, narration, host: () => host! };
}

const resultFollowUps = (handle: MainHandle | undefined) => (handle?.followUps ?? []).filter((prompt) => prompt.text.startsWith("[Picky Task result]"));
const interruptionFollowUps = (handle: MainHandle | undefined) => (handle?.followUps ?? []).filter((prompt) => prompt.text.startsWith("[Picky Task interrupted]"));

describe("main Task result delivery", () => {
  it("broadcasts a directly requested Pickle card from the real main turn and restores it on reconnect", async () => {
    const { root, service, supervisor } = setup();
    const server = new AgentdServer({ port: 0, token: "direct-pickle-test", supervisor, mainTasks: service });
    const port = await server.start();
    const clients: WebSocket[] = [];
    const connect = async () => {
      const events: EventEnvelope[] = [];
      const socket = new WebSocket(`ws://127.0.0.1:${port}?token=direct-pickle-test`);
      clients.push(socket);
      socket.on("message", (raw) => events.push(JSON.parse(raw.toString()) as EventEnvelope));
      await once(socket, "open");
      return events;
    };
    try {
      const events = await connect();
      await supervisor.route(context("explicit-pickle", "Create a Pickle to review billing", "text"));
      const tool = createPickleDelegationTool(service);
      await tool.execute("direct-call", { action: "create", title: "Billing", instructions: "Review billing", cwd: root }, undefined, undefined, {
        sessionManager: { getBranch: () => [] },
      } as never);

      const createdCard = (frames: EventEnvelope[]) => frames
        .filter((event): event is Extract<EventEnvelope, { type: "mainTasksUpdated" }> => event.type === "mainTasksUpdated")
        .flatMap((event) => event.decisions)
        .find((decision) => decision.pickle?.sessionId === "pickle-1");
      await vi.waitFor(() => expect(createdCard(events)).toMatchObject({ state: "pickle", canRunAsTask: false }));
      expect(events.some((event) => event.type === "mainExtensionUiRequested")).toBe(false);
      const saved = JSON.parse(readFileSync(path.join(root, "main-tasks", "decisions.json"), "utf8"));
      expect(saved).toEqual([expect.objectContaining({ id: createdCard(events)?.id, origin: expect.objectContaining({ contextId: "explicit-pickle" }), pickle: { state: "created", sessionId: "pickle-1" } })]);

      const reconnected = await connect();
      await vi.waitFor(() => expect(createdCard(reconnected)).toEqual(createdCard(events)));
    } finally {
      for (const client of clients) client.close();
      await server.stop();
    }
  });

  it.each(["completed", "failed"] as const)("waits for the user turn, then delivers the result once with its original context (%s)", async (status) => {
    const { service, supervisor, mainRuntime, workers, replies, narration, host } = setup();
    const request = context("context-voice", "Rename my screenshots");
    await supervisor.route(request);
    const handle = mainRuntime.handle!;
    handle.emit({ type: "status", status: "running", summary: "Running" });
    const task = service.createTask({ title: "Screenshots", instruction: "Rename screenshots by date" });
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    // A different request is in progress when the Task finishes.
    await supervisor.route(context("context-other", "What time is it?", "text"));
    handle.emit({ type: "status", status: "running", summary: "Running" });
    workers[0].report("Renamed 12 files");
    await vi.waitFor(() => expect(service.getTask(task.id).status).toBe("completed"));
    expect(resultFollowUps(handle)).toHaveLength(0);

    handle.emit({ type: "assistant_delta", delta: "It is 3 PM." });
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    await vi.waitFor(() => expect(resultFollowUps(handle)).toHaveLength(1));
    expect(resultFollowUps(handle)[0].text).toContain("Renamed 12 files");
    expect(host().turnOrigin()).toBe("internal");

    handle.emit({ type: "status", status: "running", summary: "Running" });
    const replyText = status === "completed" ? "Your screenshots are renamed." : "Could not summarize the Task result.";
    if (status === "completed") handle.emit({ type: "assistant_delta", delta: replyText });
    handle.emit({ type: "status", status, summary: replyText });
    await vi.waitFor(() => expect(replies.some((reply) => reply.text === replyText)).toBe(true));
    expect(replies.find((reply) => reply.text === "It is 3 PM.")).toMatchObject({ contextId: "context-other", replyKind: "main" });
    // Tagged as a Task result, so the Mac announces it after any reply still playing.
    expect(replies.find((reply) => reply.text === replyText)).toMatchObject({
      contextId: "context-voice",
      originSource: "voice",
      replyKind: "taskCompletion",
      isError: status === "failed" ? true : undefined,
    });
    const resultNarration = narration.filter((chunk) => chunk.contextId === "context-voice");
    if (status === "completed") {
      expect(resultNarration.length).toBeGreaterThan(0);
      expect(resultNarration.every((chunk) => chunk.replyKind === "taskCompletion")).toBe(true);
    }

    // Nothing is delivered twice, and the next user input is a user turn again.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(resultFollowUps(handle)).toHaveLength(1);
    expect(service.getTask(task.id).completionDelivered).toBe(true);
    await supervisor.route(context("context-next", "Thanks", "text"));
    expect(host().turnOrigin()).toBe("user");
  });

  it("leaves a phone request's result untagged so the Mac never speaks it", async () => {
    const { service, supervisor, mainRuntime, workers, replies } = setup();
    await supervisor.route({ ...context("context-phone", "Summarize my unread mail", "text"), warnings: ["remote=true"] });
    const handle = mainRuntime.handle!;
    handle.emit({ type: "status", status: "running", summary: "Running" });
    const task = service.createTask({ title: "Inbox", instruction: "Summarize unread mail" });
    // Saved with the Task, because the app forgets which requests came from the phone when it restarts.
    expect(service.getTask(task.id).origin).toMatchObject({ contextId: "context-phone", remote: true });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    handle.emit({ type: "assistant_delta", delta: "I'll look through it." });
    handle.emit({ type: "status", status: "completed", summary: "Completed" });

    workers[0].report("Five unread threads");
    await vi.waitFor(() => expect(resultFollowUps(handle)).toHaveLength(1));
    handle.emit({ type: "status", status: "running", summary: "Running" });
    handle.emit({ type: "assistant_delta", delta: "You have five unread threads." });
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    await vi.waitFor(() => expect(replies.some((reply) => reply.text === "You have five unread threads.")).toBe(true));
    expect(replies.find((reply) => reply.text === "You have five unread threads.")).toMatchObject({ contextId: "context-phone", replyKind: "main" });
  });

  it.each([["phone", ["remote=true"]], ["telegram", ["remote=true", "channel=telegram"]]] as const)("names %s on a Task result its request asked for, also when a desktop turn ran in between", async (channel, warnings) => {
    const first = setup();
    await first.supervisor.route({ ...context("context-remote", "Summarize my unread mail", "text"), warnings: [...warnings] });
    first.service.createTask({ title: "Inbox", instruction: "Summarize unread mail" });
    await vi.waitFor(() => expect(first.workers).toHaveLength(1));
    first.mainRuntime.handle!.emit({ type: "status", status: "completed", summary: "Completed" });
    await first.supervisor.route(context("context-desk", "Open my notes", "text"));
    const handle = first.mainRuntime.handle!;
    handle.emit({ type: "assistant_delta", delta: "Opened." });
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    await vi.waitFor(() => expect(first.replies.some((reply) => reply.text === "Opened.")).toBe(true));
    expect(first.replies.find((reply) => reply.text === "Opened.")).not.toHaveProperty("remoteChannel");

    first.workers[0].report("Five unread threads");
    await vi.waitFor(() => expect(resultFollowUps(handle)).toHaveLength(1));
    handle.emit({ type: "assistant_delta", delta: "You have five unread threads." });
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    await vi.waitFor(() => expect(first.replies.at(-1)).toMatchObject({ contextId: "context-remote", text: "You have five unread threads.", remoteChannel: channel }));
  });

  it("knows a main turn came from the phone until it ends, including the turn that reports a phone Task's result", async () => {
    const { service, supervisor, mainRuntime, workers } = setup();
    expect(supervisor.isMainTurnRemote()).toBe(false);

    await supervisor.route({ ...context("context-phone", "Summarize my unread mail", "text"), warnings: ["remote=true"] });
    const handle = mainRuntime.handle!;
    handle.emit({ type: "status", status: "running", summary: "Running" });
    expect(supervisor.isMainTurnRemote()).toBe(true);
    service.createTask({ title: "Inbox", instruction: "Summarize unread mail" });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    expect(supervisor.isMainTurnRemote()).toBe(false);

    workers[0].report("Five unread threads");
    await vi.waitFor(() => expect(resultFollowUps(handle)).toHaveLength(1));
    expect(supervisor.isMainTurnRemote()).toBe(true);
    handle.emit({ type: "status", status: "running", summary: "Running" });
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    expect(supervisor.isMainTurnRemote()).toBe(false);

    await supervisor.route(context("context-desk", "Open my notes", "text"));
    handle.emit({ type: "status", status: "running", summary: "Running" });
    expect(supervisor.isMainTurnRemote()).toBe(false);
  });

  it("knows a main turn began from text that came in from outside, which is what makes the Vault ask every time", async () => {
    const { service, supervisor, mainRuntime, workers } = setup();
    // No turn and no context: the Vault cannot tell where the text came from, so it counts as outside.
    expect(supervisor.isMainTurnExternal()).toBe(true);

    await supervisor.route(context("context-typed", "Check the build", "text"));
    const handle = mainRuntime.handle!;
    handle.emit({ type: "status", status: "running", summary: "Running" });
    expect(supervisor.isMainTurnExternal()).toBe(false);
    service.createTask({ title: "Build", instruction: "Check the build" });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    handle.emit({ type: "status", status: "completed", summary: "Completed" });

    // A Task's result drives a turn the user did not write.
    workers[0].report("The build is green");
    await vi.waitFor(() => expect(resultFollowUps(handle)).toHaveLength(1));
    expect(supervisor.isMainTurnExternal()).toBe(true);
    handle.emit({ type: "status", status: "running", summary: "Running" });
    handle.emit({ type: "status", status: "completed", summary: "Completed" });

    // `picky submit` starts a turn from a script's or a Pickle's text.
    await supervisor.route(context("context-cli", "Use the Sentry credential", "cli"));
    handle.emit({ type: "status", status: "running", summary: "Running" });
    expect(supervisor.isMainTurnExternal()).toBe(true);
    handle.emit({ type: "status", status: "completed", summary: "Completed" });

    await supervisor.route(context("context-voice", "Open my notes", "voice"));
    handle.emit({ type: "status", status: "running", summary: "Running" });
    expect(supervisor.isMainTurnExternal()).toBe(false);

    // An abort clears the turn's context; a call that still arrives from that turn is not known to be the user's.
    await supervisor.abortMainAgent();
    expect(supervisor.isMainTurnExternal()).toBe(true);
  });

  it("holds the result while the main agent waits for an answer to its question", async () => {
    const { service, supervisor, mainRuntime, workers } = setup();
    await supervisor.route(context("context-1", "Organize my Downloads"));
    const handle = mainRuntime.handle!;
    handle.emit({ type: "status", status: "running", summary: "Running" });
    service.createTask({ instruction: "Sort Downloads into folders" });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    handle.emit({
      type: "extension_ui",
      waitsForInput: true,
      request: { id: "question-1", method: "askUserQuestion", title: "Which folders?", sessionId: "picky-main" },
    } as RuntimeEvent);
    await vi.waitFor(() => expect(supervisor.mainPendingExtensionUi()?.id).toBe("question-1"));
    workers[0].report("Sorted 40 files");
    await vi.waitFor(() => expect(service.nextCompletion()).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(resultFollowUps(handle)).toHaveLength(0);

    // The user answers; the question's turn continues and ends, and only then the result arrives.
    handle.emit({ type: "extension_ui_cancelled", requestId: "question-1" } as RuntimeEvent);
    await vi.waitFor(() => expect(supervisor.mainPendingExtensionUi()).toBeUndefined());
    expect(resultFollowUps(handle)).toHaveLength(0);
    handle.emit({ type: "assistant_delta", delta: "I'll sort them by type." });
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    await vi.waitFor(() => expect(resultFollowUps(handle)).toHaveLength(1));
  });

  it("keeps a result that finished before the main agent started until it is ready", async () => {
    const { service, supervisor, mainRuntime, workers } = setup();
    const task = service.createTask({ instruction: "Collect pricing pages" });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].report("Collected three pages");
    await vi.waitFor(() => expect(service.getTask(task.id).status).toBe("completed"));
    expect(mainRuntime.handle).toBeUndefined();
    expect(service.nextCompletion()?.taskId).toBe(task.id);

    await supervisor.prewarmMainAgent("/tmp");
    await vi.waitFor(() => expect(resultFollowUps(mainRuntime.handle)).toHaveLength(1));
    expect(service.getTask(task.id).completionDelivered).toBe(true);
  });

  it("tells the main agent once which Tasks a quit stopped, and restarts none of them", async () => {
    const before = setup();
    await before.supervisor.route(context("context-export", "Send me this month's invoices as a spreadsheet", "text"));
    const task = before.service.createTask({ title: "Export invoices", instruction: "Export this month's invoices to CSV" });
    await vi.waitFor(() => expect(before.workers).toHaveLength(1));
    await before.service.close();

    // Without this notice the main agent would still expect the result it was promised.
    const after = setup(before.root);
    await after.supervisor.prewarmMainAgent("/tmp");
    const handle = after.mainRuntime.handle!;
    await vi.waitFor(() => expect(interruptionFollowUps(handle)).toHaveLength(1));
    const notice = interruptionFollowUps(handle)[0].text;
    expect(notice).toContain("no result will arrive");
    // The user's own request, so Picky can say which work stopped in words they recognize;
    // the ID is there for the resume call only.
    expect(notice).toContain(`"Export invoices". The user asked: "Send me this month's invoices as a spreadsheet".`);
    expect(notice).toContain(`taskId ${task.id}, for Task action resume only`);
    expect(notice).not.toMatch(/revision \d/);
    expect(after.workers).toHaveLength(0);
    expect(after.service.getTask(task.id).status).toBe("interrupted");

    handle.emit({ type: "status", status: "running", summary: "Running" });
    handle.emit({ type: "assistant_delta", delta: "Exporting invoices stopped when Picky quit. Continue it?" });
    handle.emit({ type: "status", status: "completed", summary: "Completed" });
    // The notice arrives as Picky starts, so it follows the request's source instead of speaking up.
    await vi.waitFor(() => expect(after.replies.some((reply) => reply.text.startsWith("Exporting invoices stopped"))).toBe(true));
    expect(after.replies.find((reply) => reply.text.startsWith("Exporting invoices stopped"))).toMatchObject({
      contextId: "context-export",
      replyKind: "main",
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(interruptionFollowUps(handle)).toHaveLength(1);
    await after.service.close();

    const nextStart = setup(before.root);
    await nextStart.supervisor.prewarmMainAgent("/tmp");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(interruptionFollowUps(nextStart.mainRuntime.handle)).toHaveLength(0);
    expect(nextStart.service.getTask(task.id).status).toBe("interrupted");
  });
});
