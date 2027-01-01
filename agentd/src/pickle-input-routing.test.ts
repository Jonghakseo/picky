import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PickleInputRouter, pickleInputRouterPort, PickleInputStoppedError } from "./application/pickle-input-router.js";
import { parsePickleInputRoute, pickleInputRouteAction, type PickleInputRoute, type PickleInputRouteSource, type PickleInputRouteSuggestion } from "./domain/pickle-input-route.js";
import type { TurnStopReason } from "./domain/turn-stop-marker.js";
import type { BuiltPrompt } from "./prompt-builder.js";
import type { PickyContextPacket } from "./protocol.js";
import type { AgentRuntime, RuntimeEvent, RuntimeSessionHandle } from "./runtime/types.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";

const context = (text: string): PickyContextPacket => ({
  id: `context-${text}`, source: "text", capturedAt: "2026-05-01T00:00:00.000Z", transcript: text, cwd: "/tmp/project", screenshots: [], inkMarks: [], warnings: [],
});

/**
 * The parts of Pi auto delivery depends on: queues a working turn takes from, a stop that ends the turn and empties no queue,
 * and a steer that starts a turn when none runs. Everything else is the real supervisor and the real router.
 */
class TurnHandle implements RuntimeSessionHandle {
  private listeners = new Set<(event: RuntimeEvent) => void>();
  steering: string[] = [];
  followUpQueue: string[] = [];
  isStreaming = false;
  steeringMode = "one-at-a-time" as const;
  followUpMode = "one-at-a-time" as const;
  stops: Array<TurnStopReason | undefined> = [];
  /** Queue contents at each stop: a stopped turn would still take the first steer left in it. */
  steersAtStop: string[][] = [];

  constructor(readonly id: string) {}

  async followUp(prompt: BuiltPrompt): Promise<void> {
    if (!this.isStreaming) return;
    this.followUpQueue.push(prompt.text);
    this.emitQueueUpdate();
  }
  async steer(prompt: BuiltPrompt): Promise<{ handledSynchronously: boolean }> {
    if (this.isStreaming) {
      this.steering.push(prompt.text);
      this.emitQueueUpdate();
    } else {
      this.isStreaming = true;
    }
    return { handledSynchronously: false };
  }
  async abort(reason?: TurnStopReason): Promise<void> {
    this.stops.push(reason);
    this.steersAtStop.push([...this.steering]);
    this.isStreaming = false;
    this.emit({ type: "status", status: "cancelled", summary: "Cancelled", ...(reason ? { stoppedFor: reason } : {}) });
  }
  clearQueue(): { steering: string[]; followUp: string[] } {
    const cleared = { steering: [...this.steering], followUp: [...this.followUpQueue] };
    this.steering = [];
    this.followUpQueue = [];
    this.emitQueueUpdate();
    return cleared;
  }
  getSteeringMessages(): readonly string[] { return this.steering; }
  getFollowUpMessages(): readonly string[] { return this.followUpQueue; }
  removeQueuedMessage(kind: "steering" | "followUp", index: number): boolean {
    const queue = kind === "steering" ? this.steering : this.followUpQueue;
    if (index < 0 || index >= queue.length) return false;
    queue.splice(index, 1);
    this.emitQueueUpdate();
    return true;
  }
  replaceQueuedFollowUpText(): boolean { return false; }
  moveFollowUpToSteering(): boolean { return false; }
  subscribe(listener: (event: RuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: RuntimeEvent): void { for (const listener of this.listeners) listener(event); }
  emitQueueUpdate(): void { this.emit({ type: "queue_update", steering: [...this.steering], followUp: [...this.followUpQueue] }); }
  /** The turn takes the first queued steer, as Pi does at a turn boundary. */
  takeFirstSteer(): void {
    const [text] = this.steering.splice(0, 1);
    this.emitQueueUpdate();
    this.emit({ type: "input_delivery", role: "user", text: text!, originatedBy: "user", queueKind: "steering" });
  }
  startTools(): void { this.emit({ type: "tool", toolCallId: `tool-${Math.random()}`, name: "bash", status: "running" }); }
}

class TurnRuntime implements AgentRuntime {
  handle?: TurnHandle;
  async create(_prompt: BuiltPrompt, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.handle = new TurnHandle(options.sessionId ?? "manual");
    return this.handle;
  }
}

/** Answers each message with the route the test names for it; a function may hold the answer back. */
function sourceOf(routes: Record<string, PickleInputRoute | "off" | Promise<PickleInputRouteSuggestion>>): PickleInputRouteSource {
  return {
    suggest: async (message) => {
      const route = routes[message] ?? "steer";
      if (typeof route !== "string") return route;
      return route === "off" ? { skipped: "disabled" } : { route };
    },
  };
}

async function workingPickle(source: PickleInputRouteSource, deadlineMs = 10_000): Promise<{ supervisor: SessionSupervisor; router: PickleInputRouter; handle: TurnHandle; sessionId: string; store: SessionStore }> {
  const runtime = new TurnRuntime();
  let router: PickleInputRouter | undefined;
  const store = new SessionStore(await mkdtemp(join(tmpdir(), "picky-input-routing-")));
  const supervisor = new SessionSupervisor(runtime, store, {
    onRuntimeEvent: (sessionId, event) => router?.noteRuntimeEvent(sessionId, event),
  });
  await supervisor.load();
  const session = await supervisor.create(context("refactor the login flow"));
  router = new PickleInputRouter(pickleInputRouterPort(supervisor), source, { deadlineMs });
  const handle = runtime.handle!;
  handle.isStreaming = true;
  return { supervisor, router, handle, sessionId: session.id, store };
}

const userTexts = (supervisor: SessionSupervisor, sessionId: string): string[] =>
  (supervisor.get(sessionId)?.messages ?? []).filter((message) => message.kind === "user_text").map((message) => message.text ?? "").filter((text) => text !== "refactor the login flow");
const systemCodes = (supervisor: SessionSupervisor, sessionId: string): Array<string | undefined> =>
  (supervisor.get(sessionId)?.messages ?? []).filter((message) => message.kind === "system").map((message) => message.presentation?.code);
/** Every line of the conversation in order, by its code, its text, or its kind. */
const conversation = (supervisor: SessionSupervisor, sessionId: string): string[] =>
  (supervisor.get(sessionId)?.messages ?? []).map((message) => message.presentation?.code ?? message.errorMessage ?? message.text ?? message.kind);
const queued = (supervisor: SessionSupervisor, sessionId: string): { steers: string[]; followUps: string[] } => ({
  steers: (supervisor.get(sessionId)?.queuedSteers ?? []).map((item) => item.displayText ?? item.text),
  followUps: (supervisor.get(sessionId)?.queuedFollowUps ?? []).map((item) => item.displayText ?? item.text),
});

describe("auto delivery of a message sent to a working Pickle", () => {
  it("sends a plain steer while the plugin is off", async () => {
    const { supervisor, router, handle, sessionId } = await workingPickle(sourceOf({ "use vitest": "off" }));

    await router.submit(sessionId, "use vitest");

    expect(queued(supervisor, sessionId)).toEqual({ steers: ["use vitest"], followUps: [] });
    expect(handle.stops).toEqual([]);
  });

  it("stops a reply being written and delivers the message after the steers that were queued, keeping the user's follow-ups", async () => {
    const { supervisor, router, handle, sessionId } = await workingPickle(sourceOf({ "use vitest": "steer", "stop, that is the wrong branch": "interrupt" }));
    await router.submit(sessionId, "use vitest");
    // A follow-up the user chose (Option + Return) does not go through auto delivery.
    await supervisor.followUp(sessionId, "commit when done");
    await vi.waitFor(() => expect(queued(supervisor, sessionId).followUps).toEqual(["commit when done"]));

    await router.submit(sessionId, "stop, that is the wrong branch");

    // Stopped by Picky, with nothing left for the stopped turn to take.
    expect(handle.stops).toEqual(["input"]);
    expect(handle.steersAtStop).toEqual([[]]);
    // The earlier steer started the new turn; the message follows it and has not been read twice.
    await vi.waitFor(() => expect(userTexts(supervisor, sessionId)).toEqual(["use vitest"]));
    expect(queued(supervisor, sessionId)).toEqual({ steers: ["stop, that is the wrong branch"], followUps: ["commit when done"] });
    expect(systemCodes(supervisor, sessionId)).toEqual([]);
    expect(supervisor.get(sessionId)?.status).toBe("running");
  });

  it("delivers two messages that each stop the reply once and in order", async () => {
    const { supervisor, router, handle, sessionId } = await workingPickle(sourceOf({ "not the login page": "interrupt", "the sign-up page": "interrupt" }));

    await Promise.all([router.submit(sessionId, "not the login page"), router.submit(sessionId, "the sign-up page")]);

    expect(handle.stops).toEqual(["input", "input"]);
    expect(userTexts(supervisor, sessionId)).toEqual(["not the login page", "the sign-up page"]);
    expect(queued(supervisor, sessionId)).toEqual({ steers: [], followUps: [] });
    expect(handle.isStreaming).toBe(true);
  });

  it("leaves no line for stops that deliver a message, and keeps the work and its state as they were", async () => {
    const { supervisor, router, handle, sessionId } = await workingPickle(sourceOf({ "not the login page": "urgent", "the sign-up page": "urgent" }));
    handle.emit({ type: "assistant_delta", delta: "Looking at the login page." });
    handle.startTools();

    await router.submit(sessionId, "not the login page");
    handle.startTools();
    await router.submit(sessionId, "the sign-up page");

    await vi.waitFor(() => expect(userTexts(supervisor, sessionId)).toEqual(["not the login page", "the sign-up page"]));
    expect(handle.stops).toEqual(["input", "input"]);
    // Each stopped turn keeps its own reply and tool summary, closed by the message that stopped it.
    expect(conversation(supervisor, sessionId)).toEqual([
      "Looking at the login page.", "agent_activity", "not the login page", "agent_activity", "the sign-up page",
    ]);
    expect(supervisor.get(sessionId)?.status).toBe("running");

    handle.isStreaming = false;
    handle.emit({ type: "status", status: "completed", finalAnswer: "The sign-up page is done." });
    await vi.waitFor(() => expect(supervisor.get(sessionId)).toMatchObject({ status: "completed", finalAnswer: "The sign-up page is done." }));
    expect(conversation(supervisor, sessionId).slice(-2)).toEqual(["the sign-up page", "The sign-up page is done."]);
  });

  it("keeps the lines of a failure and of the user's stop after a stop for a message, also after a restart", async () => {
    const { supervisor, router, handle, sessionId, store } = await workingPickle(sourceOf({ "not the login page": "interrupt" }));
    await router.submit(sessionId, "not the login page");
    handle.isStreaming = false;
    handle.emit({ type: "status", status: "failed", summary: "The model is overloaded." });
    await vi.waitFor(() => expect(supervisor.get(sessionId)?.status).toBe("failed"));
    await supervisor.steer(sessionId, "try again");
    await supervisor.abort(sessionId);

    const expected = ["not the login page", "The model is overloaded.", "try again", "sessionCancelledByUser"];
    expect(conversation(supervisor, sessionId)).toEqual(expected);
    const reopened = new SessionSupervisor(new TurnRuntime(), store);
    await reopened.load();
    expect(conversation(reopened, sessionId)).toEqual(expected);
  });

  it("starts the new turn with the message itself when nothing was queued", async () => {
    const { supervisor, router, handle, sessionId } = await workingPickle(sourceOf({ "stop, that is the wrong branch": "interrupt" }));

    await router.submit(sessionId, "stop, that is the wrong branch");

    expect(handle.stops).toEqual(["input"]);
    await vi.waitFor(() => expect(userTexts(supervisor, sessionId)).toEqual(["stop, that is the wrong branch"]));
    expect(queued(supervisor, sessionId)).toEqual({ steers: [], followUps: [] });
    expect(handle.isStreaming).toBe(true);
  });

  it("lets tools that just started go on, and stops them once the batch has run for the deadline", async () => {
    const { supervisor, router, handle, sessionId } = await workingPickle(sourceOf({ "that approach is wrong, use the old API": "interrupt" }), 60);
    handle.startTools();

    await router.submit(sessionId, "that approach is wrong, use the old API");

    expect(handle.stops).toEqual([]);
    expect(queued(supervisor, sessionId).steers).toEqual(["that approach is wrong, use the old API"]);
    await vi.waitFor(() => expect(handle.stops).toEqual(["input"]));
    await vi.waitFor(() => expect(userTexts(supervisor, sessionId)).toEqual(["that approach is wrong, use the old API"]));
    expect(queued(supervisor, sessionId).steers).toEqual([]);
  });

  it("stops nothing when the batch ends in time and the turn takes the message", async () => {
    const { supervisor, router, handle, sessionId } = await workingPickle(sourceOf({ "that approach is wrong, use the old API": "interrupt" }), 40);
    handle.startTools();
    await router.submit(sessionId, "that approach is wrong, use the old API");

    handle.takeFirstSteer();
    handle.emit({ type: "assistant_turn_start" });
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(handle.stops).toEqual([]);
    expect(userTexts(supervisor, sessionId)).toEqual(["that approach is wrong, use the old API"]);
  });

  it("stops running tools at once for a message that says the running step must not finish", async () => {
    const { router, handle, sessionId } = await workingPickle(sourceOf({ "stop! that pushes to main": "urgent" }));
    handle.startTools();

    await router.submit(sessionId, "stop! that pushes to main");

    expect(handle.stops).toEqual(["input"]);
  });

  it("applies decisions in the order the messages were sent, whichever answer comes first", async () => {
    let answerFirst: (suggestion: PickleInputRouteSuggestion) => void = () => undefined;
    const first = new Promise<PickleInputRouteSuggestion>((resolve) => { answerFirst = resolve; });
    const { supervisor, router, sessionId } = await workingPickle(sourceOf({ "first": first, "second": "steer" }));

    const sentFirst = router.submit(sessionId, "first");
    const sentSecond = router.submit(sessionId, "second");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(queued(supervisor, sessionId).steers).toEqual([]);
    answerFirst({ route: "steer" });
    await Promise.all([sentFirst, sentSecond]);

    expect(queued(supervisor, sessionId).steers).toEqual(["first", "second"]);
  });

  it("holds the user's follow-up behind an earlier message still being decided, and queues it at once otherwise", async () => {
    let answerFirst: (suggestion: PickleInputRouteSuggestion) => void = () => undefined;
    const first = new Promise<PickleInputRouteSuggestion>((resolve) => { answerFirst = resolve; });
    const { supervisor, router, sessionId } = await workingPickle(sourceOf({ "use vitest": first }));

    const sentSteer = router.submit(sessionId, "use vitest");
    const sentFollowUp = router.followUp(sessionId, "then commit");
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Queued now, a turn ending before the decision would read the follow-up first.
    expect(queued(supervisor, sessionId)).toEqual({ steers: [], followUps: [] });
    answerFirst({ route: "steer" });
    await Promise.all([sentSteer, sentFollowUp]);
    await vi.waitFor(() => expect(queued(supervisor, sessionId)).toEqual({ steers: ["use vitest"], followUps: ["then commit"] }));

    await router.followUp(sessionId, "and push");
    await vi.waitFor(() => expect(queued(supervisor, sessionId).followUps).toEqual(["then commit", "and push"]));
  });

  it("decides by the turn as it is when the answer arrives, not as it was when the message was sent", async () => {
    let answer: (suggestion: PickleInputRouteSuggestion) => void = () => undefined;
    const pending = new Promise<PickleInputRouteSuggestion>((resolve) => { answer = resolve; });
    const { supervisor, router, handle, sessionId } = await workingPickle(sourceOf({ "use the old API instead": pending }));

    const sent = router.submit(sessionId, "use the old API instead"); // sent while the reply is being written
    handle.startTools(); // tools start before the decision arrives
    answer({ route: "interrupt" });
    await sent;

    expect(handle.stops).toEqual([]);
    expect(queued(supervisor, sessionId).steers).toEqual(["use the old API instead"]);
  });

  it("fails a message the user's stop overtakes, so the app puts it back in the composer, and starts nothing afterwards", async () => {
    const never = new Promise<PickleInputRouteSuggestion>(() => undefined);
    const { supervisor, router, handle, sessionId } = await workingPickle(sourceOf({ "use vitest": never }));

    const sent = router.submit(sessionId, "use vitest").then(() => undefined, (error: unknown) => error);
    await router.beforeStop(sessionId);
    await supervisor.abort(sessionId);

    expect(await sent).toBeInstanceOf(PickleInputStoppedError);
    expect(handle.isStreaming).toBe(false);
    expect(userTexts(supervisor, sessionId)).toEqual([]);
    expect(queued(supervisor, sessionId)).toEqual({ steers: [], followUps: [] });
    expect(systemCodes(supervisor, sessionId)).toEqual(["sessionCancelledByUser"]);
  });

  it("sends a plain steer when no decision comes", async () => {
    const { supervisor, router, handle, sessionId } = await workingPickle({ suggest: async () => { throw new Error("The model is not available."); } });

    await router.submit(sessionId, "use vitest");

    expect(queued(supervisor, sessionId).steers).toEqual(["use vitest"]);
    expect(handle.stops).toEqual([]);
  });
});

describe("the decision", () => {
  it("reads the first route word and falls back to a steer", () => {
    expect(parsePickleInputRoute("Interrupt.")).toBe("interrupt");
    // Holding a message back is the user's choice only: a model that answers `queue` gets a steer.
    expect(parsePickleInputRoute("queue\nBecause it is a later task")).toBe("steer");
    expect(parsePickleInputRoute("I think the user wants to stop")).toBe("steer");
    expect(parsePickleInputRoute("")).toBe("steer");
  });

  it.each([
    ["steer", { kind: "tools", batchElapsedMs: 60_000 }, "send"],
    ["interrupt", { kind: "responding" }, "interruptNow"],
    ["interrupt", { kind: "tools", batchElapsedMs: 9_999 }, "steerWithDeadline"],
    ["interrupt", { kind: "tools", batchElapsedMs: 10_000 }, "interruptNow"],
    ["urgent", { kind: "tools", batchElapsedMs: 0 }, "interruptNow"],
    ["urgent", { kind: "idle" }, "send"],
  ] as const)("delivers %s during %o as %s", (route, phase, action) => {
    expect(pickleInputRouteAction(route, phase, 10_000)).toBe(action);
  });
});
