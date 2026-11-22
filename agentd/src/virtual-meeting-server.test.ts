import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MeetingReplyRequest } from "./domain/meeting.js";
import { VirtualMeetingReplyService } from "./features/virtual-meeting/reply-service.js";
import type { RuntimeTextStreamer } from "./runtime/types.js";
import { MockRuntime } from "./runtime/mock-runtime.js";
import { AgentdServer } from "./server.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";
import { createMeetingReplier } from "./host/meeting-reply-link.js";
import { PrimaryClientLink } from "./host/primary-client-link.js";
import { createWsUpstreamConnector } from "./host/ws-upstream-connector.js";

// The Host's replier against a real primary daemon over a real socket: the primary's conversation model is a scripted streamer.

const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const REQUEST: MeetingReplyRequest = {
  meetingId: "meeting-1",
  title: "Mock interview",
  persona: { name: "Interviewer", description: "A strict hiring manager." },
  mode: "pushToTalk",
  history: [{ speaker: "me", text: "I led the payments migration." }],
  opening: false,
};

async function primaryWith(streamer: RuntimeTextStreamer | undefined, options: { replyIdleMs?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), "picky-virtual-meeting-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(join(root, "sessions")));
  await supervisor.load();
  const server = new AgentdServer({
    port: 0, token: "test-token", supervisor,
    ...(streamer ? { virtualMeetings: new VirtualMeetingReplyService({ streamer }) } : {}),
  });
  const port = await server.start();
  cleanups.push(() => server.stop());
  const link = new PrimaryClientLink({
    connector: createWsUpstreamConnector("test-token"),
    primaryPort: () => port,
    ...(options.replyIdleMs ? { meetingReplyIdleTimeoutMs: options.replyIdleMs } : {}),
  });
  link.start();
  cleanups.push(() => link.stop());
  return createMeetingReplier(link);
}

describe("the Host's replier for virtual meetings", () => {
  it("gets the primary's reply a sentence at a time, in order, and resolves after the last", async () => {
    const replier = await primaryWith({
      async stream(_input, onText) {
        for (const piece of ["Interesting. ", "What was the hardest ", "part? Tell me about ", "the rollback plan."]) onText(piece);
      },
    });
    const sentences: string[] = [];
    await replier.reply(REQUEST, (text) => sentences.push(text));
    expect(sentences).toEqual(["Interesting.", "What was the hardest part?", "Tell me about the rollback plan."]);
  });

  it("stops the primary's model call when the Host aborts, and delivers nothing after it", async () => {
    let modelSignal: AbortSignal | undefined;
    let stopped!: () => void;
    const modelStopped = new Promise<void>((resolve) => { stopped = resolve; });
    const replier = await primaryWith({
      async stream(input, onText) {
        modelSignal = input.signal;
        onText("First sentence of the reply. ");
        await new Promise<void>((resolve) => input.signal?.addEventListener("abort", () => resolve(), { once: true }));
        stopped();
        onText("Never heard. ");
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      },
    });
    const abort = new AbortController();
    const sentences: string[] = [];
    const reply = replier.reply(REQUEST, (text) => {
      sentences.push(text);
      abort.abort();
    }, abort.signal);
    await expect(reply).rejects.toMatchObject({ name: "AbortError" });
    await modelStopped;
    expect(modelSignal?.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sentences).toEqual(["First sentence of the reply."]);
  });

  it("rejects with the primary's reason when its model fails, after the sentences it did write", async () => {
    const replier = await primaryWith({
      async stream(_input, onText) {
        onText("Let me think about that. ");
        throw new Error("The model anthropic/fast is overloaded.");
      },
    });
    const sentences: string[] = [];
    await expect(replier.reply(REQUEST, (text) => sentences.push(text))).rejects.toThrow("overloaded");
    expect(sentences).toEqual(["Let me think about that."]);
  });

  it("rejects instead of waiting when the primary has no conversation model or goes quiet", async () => {
    const without = await primaryWith(undefined);
    await expect(without.reply(REQUEST, () => {})).rejects.toThrow(/not available/);

    const quiet = await primaryWith({ stream: (input) => new Promise((_, reject) => input.signal?.addEventListener("abort", () => reject(new Error("aborted")))) }, { replyIdleMs: 200 });
    await expect(quiet.reply(REQUEST, () => {})).rejects.toThrow(/sent nothing/);
  });

  it("stops the primary's model call when it gives up on a quiet reply", async () => {
    let modelSignal: AbortSignal | undefined;
    const quiet = await primaryWith({
      stream: (input) => {
        modelSignal = input.signal;
        return new Promise((_, reject) => input.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      },
    }, { replyIdleMs: 200 });
    await expect(quiet.reply(REQUEST, () => {})).rejects.toThrow(/sent nothing/);
    await expect.poll(() => modelSignal?.aborted).toBe(true);
  });

  it("fails at once when the primary refuses the request, instead of waiting for the idle limit", async () => {
    const stream = vi.fn(async () => {});
    const replier = await primaryWith({ stream });
    const tooLong = { ...REQUEST, history: [{ speaker: "me" as const, text: "x".repeat(40_001) }] };
    const started = Date.now();
    await expect(replier.reply(tooLong, vi.fn())).rejects.toThrow(/history/);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(stream).not.toHaveBeenCalled();
  });

  it("rejects at once when the primary cannot be reached", async () => {
    const link = new PrimaryClientLink({ connector: createWsUpstreamConnector("test-token"), primaryPort: () => undefined });
    await expect(createMeetingReplier(link).reply(REQUEST, vi.fn())).rejects.toThrow(/not reachable/);
  });
});
