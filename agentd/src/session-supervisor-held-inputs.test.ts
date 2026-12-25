import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { BuiltPrompt } from "./prompt-builder.js";
import type { PickyContextPacket } from "./protocol.js";
import { imageOptions } from "./runtime/pi-sdk-runtime-helpers.js";
import type { AgentRuntime, RuntimeEvent, RuntimeSessionHandle } from "./runtime/types.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";

/** One model input: the prompt text and the image blocks Pi is handed for it, built the way the Pi runtime builds them. */
interface ModelInput { text: string; imageBlocks: number }

/**
 * Pi as far as a stop and a resend touch it: a queue while a turn streams, and every prompt that reaches the model recorded
 * with its image blocks. A steer to an idle session starts a turn on it (Pi's prompt), so it is a model input at once.
 */
class ModelInputHandle implements RuntimeSessionHandle {
  private listeners = new Set<(event: RuntimeEvent) => void>();
  steering: string[] = [];
  followUpQueue: string[] = [];
  isStreaming = true;
  steeringMode = "one-at-a-time" as const;
  followUpMode = "one-at-a-time" as const;
  modelInputs: ModelInput[] = [];
  /** Built prompts waiting in the queue, so the test can deliver one with its images. */
  private queuedPrompts = new Map<string, BuiltPrompt>();
  rejectSteerFor: string | undefined;

  constructor(readonly id: string) {}

  async followUp(prompt: BuiltPrompt): Promise<void> {
    if (!this.isStreaming) return this.deliver(prompt);
    this.queuedPrompts.set(prompt.text, prompt);
    this.followUpQueue.push(prompt.text);
    this.emitQueueUpdate();
  }
  async steer(prompt: BuiltPrompt): Promise<{ handledSynchronously: boolean }> {
    if (this.rejectSteerFor && prompt.text.includes(this.rejectSteerFor)) throw new Error(`steer rejected: ${this.rejectSteerFor}`);
    if (!this.isStreaming) {
      await this.deliver(prompt);
      return { handledSynchronously: false };
    }
    this.queuedPrompts.set(prompt.text, prompt);
    this.steering.push(prompt.text);
    this.emitQueueUpdate();
    return { handledSynchronously: false };
  }
  async abort(): Promise<void> {
    this.isStreaming = false;
  }
  clearQueue(): { steering: string[]; followUp: string[] } {
    const cleared = { steering: [...this.steering], followUp: [...this.followUpQueue] };
    this.steering = [];
    this.followUpQueue = [];
    this.queuedPrompts.clear();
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
  emitEvent(event: RuntimeEvent): void {
    for (const listener of this.listeners) listener(event);
  }
  emitQueueUpdate(): void {
    this.emitEvent({ type: "queue_update", steering: [...this.steering], followUp: [...this.followUpQueue] });
  }

  private async deliver(prompt: BuiltPrompt): Promise<void> {
    this.modelInputs.push({ text: prompt.text, imageBlocks: (await imageOptions(prompt.imagePaths))?.length ?? 0 });
  }
}

class ModelInputRuntime implements AgentRuntime {
  handle?: ModelInputHandle;
  /** False: like a Pi session file that cannot be opened, so a stopped Pickle has no runtime to take input. */
  canResume = true;
  async create(_prompt: BuiltPrompt, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    this.handle = new ModelInputHandle(options.sessionId ?? "manual");
    return this.handle;
  }
  async resume(_sessionFilePath: string, options: { sessionId?: string }): Promise<RuntimeSessionHandle> {
    if (!this.canResume) throw new Error("pi session file cannot be opened");
    this.handle = new ModelInputHandle(options.sessionId ?? "manual");
    this.handle.isStreaming = false;
    return this.handle;
  }
}

function textContext(text: string): PickyContextPacket {
  return { id: `context-${text}`, source: "text", capturedAt: "2026-12-19T05:52:00.000Z", transcript: text, cwd: "/tmp/project", screenshots: [], inkMarks: [], warnings: [] };
}

async function world(): Promise<{ supervisor: SessionSupervisor; handle: ModelInputHandle; sessionId: string; shotsDir: string; stateDir: string }> {
  const stateDir = await mkdtemp(join(tmpdir(), "picky-held-input-state-"));
  const shotsDir = await mkdtemp(join(tmpdir(), "picky-held-input-shots-"));
  const runtime = new ModelInputRuntime();
  const supervisor = new SessionSupervisor(runtime, new SessionStore(stateDir));
  await supervisor.load();
  const session = await supervisor.create(textContext("initial"));
  // Pi names its session file in the log; a daemon started later resumes the Pickle from it.
  runtime.handle!.emitEvent({ type: "log", line: `pi session: ${join(stateDir, "pi-session.jsonl")}` });
  await vi.waitFor(() => expect(supervisor.get(session.id)?.piSessionFilePath).toBeDefined());
  return { supervisor, handle: runtime.handle!, sessionId: session.id, shotsDir, stateDir };
}

/** A context packet as the app sends it with a screen capture: the screenshot is a file Pi reads into one image block. */
async function screenContext(dir: string, text: string, shots: number): Promise<PickyContextPacket> {
  const screenshots = [];
  for (let index = 0; index < shots; index += 1) {
    const path = join(dir, `${text.replace(/\W+/g, "-")}-shot-${index + 1}.jpg`);
    await writeFile(path, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    screenshots.push({ id: `shot-${index + 1}`, label: `Screen ${index + 1}`, path, isCursorScreen: index === 0 });
  }
  return { ...textContext(text), source: "text-follow-up", activeApp: { name: "Safari" }, screenshots };
}

function userBubbles(supervisor: SessionSupervisor, sessionId: string): Array<{ text: string; shots: number }> {
  return (supervisor.get(sessionId)?.messages ?? [])
    .filter((message) => message.kind === "user_text")
    .map((message) => ({ text: message.text ?? "", shots: message.screenContext?.screenshots.length ?? 0 }));
}

function modelImageBlocks(handle: ModelInputHandle): number {
  return handle.modelInputs.reduce((sum, input) => sum + input.imageBlocks, 0);
}

describe("a stop with queued screen images", () => {
  // Log of the report: 05:52:12 a steer with imageCount=1 waited, 05:52:15 the stop, then only its 17 characters came back.
  // parity: P21-148
  it("holds a queued screen capture instead of discarding it, and sends it again with its one image", async () => {
    const { supervisor, handle, sessionId, shotsDir } = await world();
    await supervisor.steer(sessionId, "이 화면에서 버튼 위치 봐 줘", await screenContext(shotsDir, "capture", 1));
    await vi.waitFor(() => expect(supervisor.get(sessionId)?.queuedSteers).toHaveLength(1));

    await supervisor.abort(sessionId);

    const session = supervisor.get(sessionId)!;
    expect(session.status).toBe("cancelled");
    expect(session.queuedSteers).toEqual([]);
    expect(session.heldInputs).toMatchObject([{ kind: "steering", text: "이 화면에서 버튼 위치 봐 줘", attachedImagesCount: 1 }]);
    expect(session.heldInputs![0]!.screenContext?.screenshots).toHaveLength(1);
    expect(handle.modelInputs).toEqual([]);
    expect(userBubbles(supervisor, sessionId)).toEqual([]);

    await supervisor.sendQueuedFollowUpNow(sessionId, session.heldInputs![0]!.id);

    expect(supervisor.get(sessionId)?.heldInputs).toEqual([]);
    expect(handle.modelInputs).toHaveLength(1);
    expect(handle.modelInputs[0]!.text).toContain("이 화면에서 버튼 위치 봐 줘");
    expect(modelImageBlocks(handle)).toBe(1);
    await vi.waitFor(() => expect(userBubbles(supervisor, sessionId)).toEqual([{ text: "이 화면에서 버튼 위치 봐 줘", shots: 1 }]));
    // Sent once: the row is gone, so a second click cannot send it again.
    await expect(supervisor.sendQueuedFollowUpNow(sessionId, session.heldInputs![0]!.id)).rejects.toMatchObject({ code: "queueItemNotFound" });
    expect(modelImageBlocks(handle)).toBe(1);
  });

  // An image attached in the composer (or uploaded from the phone) travels as its file path inside the message text; Pi gets no
  // image block for it, so nothing about it changes. Held next to a screen capture, it keeps its path and its place.
  // parity: P23-040
  it("keeps every queued input with its own images and in queue order when several are queued", async () => {
    const { supervisor, handle, sessionId, shotsDir } = await world();
    const droppedImage = join(shotsDir, "dropped.png");
    await writeFile(droppedImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await supervisor.steer(sessionId, "first, plain words");
    await supervisor.steer(sessionId, "second, two screens", await screenContext(shotsDir, "two", 2));
    await supervisor.followUp(sessionId, `third, a dropped image\n${droppedImage}`);
    await supervisor.followUp(sessionId, "fourth, one screen", await screenContext(shotsDir, "one", 1));
    await vi.waitFor(() => expect((supervisor.get(sessionId)?.queuedSteers?.length ?? 0) + (supervisor.get(sessionId)?.queuedFollowUps?.length ?? 0)).toBe(4));

    await supervisor.abort(sessionId);

    const held = supervisor.get(sessionId)!.heldInputs!;
    expect(held.map((entry) => ({ text: entry.text, images: entry.attachedImagesCount ?? 0 }))).toEqual([
      { text: "first, plain words", images: 0 },
      { text: "second, two screens", images: 2 },
      { text: `third, a dropped image\n${droppedImage}`, images: 0 },
      { text: "fourth, one screen", images: 1 },
    ]);
    expect(handle.modelInputs).toEqual([]);

    for (const entry of held) await supervisor.sendQueuedFollowUpNow(sessionId, entry.id);

    expect(supervisor.get(sessionId)?.heldInputs).toEqual([]);
    expect(handle.modelInputs.map((input) => input.imageBlocks)).toEqual([0, 2, 0, 1]);
    expect(handle.modelInputs[2]!.text).toContain(droppedImage);
    expect(modelImageBlocks(handle)).toBe(3);
    await vi.waitFor(() => expect(userBubbles(supervisor, sessionId).map((bubble) => bubble.shots)).toEqual([0, 2, 0, 1]));
  });

  // Every client used to put plain queued words in its own composer; the daemon now holds them too, so a stale client view can
  // no longer leave a message in both places or in neither.
  it("holds a queue of words alone too, and sends them without images", async () => {
    const { supervisor, handle, sessionId } = await world();
    await supervisor.steer(sessionId, "plain steer");
    await supervisor.followUp(sessionId, "plain follow-up");
    await vi.waitFor(() => expect(supervisor.get(sessionId)?.queuedFollowUps).toHaveLength(1));

    await supervisor.abort(sessionId);

    const held = supervisor.get(sessionId)!.heldInputs!;
    expect(held.map((entry) => ({ text: entry.text, images: entry.attachedImagesCount ?? 0 }))).toEqual([
      { text: "plain steer", images: 0 },
      { text: "plain follow-up", images: 0 },
    ]);
    expect(supervisor.get(sessionId)?.queuedSteers).toEqual([]);
    expect(supervisor.get(sessionId)?.queuedFollowUps).toEqual([]);
    expect(handle.modelInputs).toEqual([]);

    await supervisor.sendQueuedFollowUpNow(sessionId, held[1]!.id);

    expect(handle.modelInputs.map((input) => input.imageBlocks)).toEqual([0]);
    expect(supervisor.get(sessionId)?.heldInputs?.map((entry) => entry.text)).toEqual(["plain steer"]);
  });

  it("holds nothing when nothing is queued", async () => {
    const { supervisor, sessionId } = await world();

    await supervisor.abort(sessionId);

    expect(supervisor.get(sessionId)?.heldInputs ?? []).toEqual([]);
  });

  // A double click, or the Mac and the phone at once: the second send must find the input gone, not send its images again.
  it("sends a held input once when two sends arrive together, and keeps an edit made meanwhile", async () => {
    const { supervisor, handle, sessionId, shotsDir } = await world();
    await supervisor.steer(sessionId, "send me once", await screenContext(shotsDir, "once", 1));
    await supervisor.steer(sessionId, "edit me meanwhile", await screenContext(shotsDir, "meanwhile", 1));
    await vi.waitFor(() => expect(supervisor.get(sessionId)?.queuedSteers).toHaveLength(2));
    await supervisor.abort(sessionId);
    const [first, second] = supervisor.get(sessionId)!.heldInputs!;

    const results = await Promise.allSettled([
      supervisor.sendQueuedFollowUpNow(sessionId, first!.id),
      supervisor.sendQueuedFollowUpNow(sessionId, first!.id),
      supervisor.editQueuedFollowUp(sessionId, second!.id, "edited meanwhile"),
    ]);

    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    expect((results[1] as PromiseRejectedResult).reason).toMatchObject({ code: "queueItemNotFound" });
    expect(handle.modelInputs).toHaveLength(1);
    expect(modelImageBlocks(handle)).toBe(1);
    expect(supervisor.get(sessionId)?.heldInputs?.map((entry) => entry.text)).toEqual(["edited meanwhile"]);
  });

  // The model takes a queued steer at a tool boundary, so the queue it reads from must be empty before the stop awaits
  // anything (saving the held list); a steer taken in that gap would be delivered and held both.
  it("empties the runtime queue before it saves the held list", async () => {
    const { supervisor, handle, sessionId, shotsDir } = await world();
    await supervisor.steer(sessionId, "taken in the gap?", await screenContext(shotsDir, "gap", 1));
    await vi.waitFor(() => expect(supervisor.get(sessionId)?.queuedSteers).toHaveLength(1));
    const heldWhenCleared: number[] = [];
    const clearQueue = handle.clearQueue.bind(handle);
    handle.clearQueue = () => {
      heldWhenCleared.push(supervisor.get(sessionId)?.heldInputs?.length ?? 0);
      return clearQueue();
    };

    await supervisor.abort(sessionId);

    expect(heldWhenCleared[0]).toBe(0);
    expect(supervisor.get(sessionId)?.heldInputs?.map((entry) => entry.text)).toEqual(["taken in the gap?"]);
  });

  it("edits the words of a held input and keeps its images", async () => {
    const { supervisor, handle, sessionId, shotsDir } = await world();
    await supervisor.followUp(sessionId, "look here", await screenContext(shotsDir, "edit", 1));
    await vi.waitFor(() => expect(supervisor.get(sessionId)?.queuedFollowUps).toHaveLength(1));
    await supervisor.abort(sessionId);
    const [held] = supervisor.get(sessionId)!.heldInputs!;

    await supervisor.editQueuedFollowUp(sessionId, held!.id, "look at the red button");
    await supervisor.sendQueuedFollowUpNow(sessionId, held!.id);

    expect(handle.modelInputs).toHaveLength(1);
    expect(handle.modelInputs[0]!.text).toContain("look at the red button");
    expect(handle.modelInputs[0]!.text).not.toContain("look here");
    expect(modelImageBlocks(handle)).toBe(1);
  });

  it("deletes a held input without sending it", async () => {
    const { supervisor, handle, sessionId, shotsDir } = await world();
    await supervisor.steer(sessionId, "never mind", await screenContext(shotsDir, "delete", 1));
    await vi.waitFor(() => expect(supervisor.get(sessionId)?.queuedSteers).toHaveLength(1));
    await supervisor.abort(sessionId);
    const [held] = supervisor.get(sessionId)!.heldInputs!;

    await supervisor.removeQueuedInput(sessionId, held!.id);

    expect(supervisor.get(sessionId)?.heldInputs).toEqual([]);
    expect(handle.modelInputs).toEqual([]);
    expect(userBubbles(supervisor, sessionId)).toEqual([]);
  });

  it("puts a held input back in its place when the send is refused", async () => {
    const { supervisor, handle, sessionId, shotsDir } = await world();
    await supervisor.steer(sessionId, "keep me first", await screenContext(shotsDir, "first", 1));
    await supervisor.steer(sessionId, "refused one", await screenContext(shotsDir, "refused", 1));
    await vi.waitFor(() => expect(supervisor.get(sessionId)?.queuedSteers).toHaveLength(2));
    await supervisor.abort(sessionId);
    const refused = supervisor.get(sessionId)!.heldInputs![1]!;
    handle.rejectSteerFor = "refused one";

    await expect(supervisor.sendQueuedFollowUpNow(sessionId, refused.id)).rejects.toThrow(/steer rejected/);

    expect(supervisor.get(sessionId)?.heldInputs?.map((entry) => entry.text)).toEqual(["keep me first", "refused one"]);
    expect(modelImageBlocks(handle)).toBe(0);
  });

  it("refuses to send a held input whose screen images are gone instead of sending its words alone", async () => {
    const { supervisor, handle, sessionId, shotsDir } = await world();
    await supervisor.steer(sessionId, "this screen", await screenContext(shotsDir, "gone", 1));
    await vi.waitFor(() => expect(supervisor.get(sessionId)?.queuedSteers).toHaveLength(1));
    await supervisor.abort(sessionId);
    const [held] = supervisor.get(sessionId)!.heldInputs!;
    await rm(shotsDir, { recursive: true, force: true });

    await expect(supervisor.sendQueuedFollowUpNow(sessionId, held!.id)).rejects.toMatchObject({ code: "heldInputImagesMissing" });

    expect(supervisor.get(sessionId)?.heldInputs?.map((entry) => entry.id)).toEqual([held!.id]);
    expect(handle.modelInputs).toEqual([]);
  });

  // The sender's full context lives only in the daemon that held the input; the held record names its screenshots so a
  // daemon started later still sends the same images.
  it("sends a held input's images after the daemon restarts", async () => {
    const { supervisor, sessionId, shotsDir, stateDir } = await world();
    await supervisor.steer(sessionId, "after restart", await screenContext(shotsDir, "restart", 2));
    await vi.waitFor(() => expect(supervisor.get(sessionId)?.queuedSteers).toHaveLength(1));
    await supervisor.abort(sessionId);
    const [held] = supervisor.get(sessionId)!.heldInputs!;

    const runtime = new ModelInputRuntime();
    const restarted = new SessionSupervisor(runtime, new SessionStore(stateDir));
    await restarted.load();
    expect(restarted.get(sessionId)?.heldInputs?.map((entry) => entry.id)).toEqual([held!.id]);

    await restarted.sendQueuedFollowUpNow(sessionId, held!.id);

    expect(runtime.handle?.modelInputs.map((input) => input.imageBlocks)).toEqual([2]);
    expect(restarted.get(sessionId)?.heldInputs).toEqual([]);
  });

  it("keeps a held input when the stopped Pickle has no runtime to take it", async () => {
    const { supervisor, sessionId, shotsDir, stateDir } = await world();
    await supervisor.steer(sessionId, "no runtime", await screenContext(shotsDir, "no-runtime", 1));
    await vi.waitFor(() => expect(supervisor.get(sessionId)?.queuedSteers).toHaveLength(1));
    await supervisor.abort(sessionId);
    const [held] = supervisor.get(sessionId)!.heldInputs!;
    const runtime = new ModelInputRuntime();
    runtime.canResume = false;
    const restarted = new SessionSupervisor(runtime, new SessionStore(stateDir));
    await restarted.load();

    await expect(restarted.sendQueuedFollowUpNow(sessionId, held!.id)).rejects.toThrow(/held message was not sent/);

    expect(restarted.get(sessionId)?.heldInputs?.map((entry) => entry.id)).toEqual([held!.id]);
  });
});
