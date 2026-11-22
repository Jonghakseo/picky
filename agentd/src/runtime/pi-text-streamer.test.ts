import { describe, expect, it, vi } from "vitest";
import type { AssistantMessage, AssistantMessageEvent, Context } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";
import { PiTextStreamer } from "./pi-text-streamer.js";

const MODEL = { provider: "anthropic", id: "fast-model", api: "anthropic-messages", input: ["text"], maxTokens: 4096, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } };

function message(stopReason: AssistantMessage["stopReason"], errorMessage?: string): AssistantMessage {
  return {
    role: "assistant", content: [], api: MODEL.api, provider: MODEL.provider, model: MODEL.id, stopReason, timestamp: 0,
    usage: { input: 10, output: 5, cacheRead: 7, cacheWrite: 0, totalTokens: 22, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    ...(errorMessage ? { errorMessage } : {}),
  } as AssistantMessage;
}

/** A fake `streamSimple` that plays `events` and records what it was given; `gate` holds the stream after its first event. */
function services(events: AssistantMessageEvent[], seen: Array<{ context: Context; options: Record<string, unknown> }>, gate?: Promise<void>, model: object = MODEL) {
  const streamSimple = vi.fn((_model: unknown, context: Context, options: Record<string, unknown>) => {
    seen.push({ context, options });
    const stream = new AssistantMessageEventStream();
    void (async () => {
      for (const [index, event] of events.entries()) {
        if (index === 1 && gate) await gate;
        stream.push(event);
      }
    })();
    return stream;
  });
  return {
    settingsManager: { getEnabledModels: () => undefined },
    modelRuntime: { getAvailable: vi.fn().mockResolvedValue([model]), hasConfiguredAuth: () => true, streamSimple },
  } as unknown as AgentSessionServices;
}

const delta = (text: string): AssistantMessageEvent => ({ type: "text_delta", contentIndex: 0, delta: text, partial: message("stop") });

describe("PiTextStreamer", () => {
  it("hands over the reply's text as it streams, with the conversation, the system prompt, and the chosen model's settings", async () => {
    const seen: Array<{ context: Context; options: Record<string, unknown> }> = [];
    const usage = vi.fn();
    const streamer = new PiTextStreamer({
      createServices: async () => services([delta("Hello. "), delta("Why?"), { type: "done", reason: "stop", message: message("stop") }], seen),
      agentDir: "/tmp/agent",
      modelSelection: () => ({ pattern: "anthropic/fast-model", thinking: "low" }),
      onUsage: usage,
    });
    const pieces: string[] = [];
    await streamer.stream({
      system: "You are the interviewer.",
      messages: [{ role: "user", text: "Hi" }, { role: "assistant", text: "Tell me about you." }, { role: "user", text: "I build apps." }],
      maxTokens: 800,
      cacheKey: "picky-virtual-meeting-m1",
    }, (text) => pieces.push(text));

    expect(pieces).toEqual(["Hello. ", "Why?"]);
    const { context, options } = seen[0]!;
    expect(context.systemPrompt).toBe("You are the interviewer.");
    expect(context.messages.map((entry) => entry.role)).toEqual(["user", "assistant", "user"]);
    expect(context.messages[1]).toMatchObject({ role: "assistant", content: [{ type: "text", text: "Tell me about you." }], provider: "anthropic", model: "fast-model" });
    expect(options).toMatchObject({ maxTokens: 800, reasoning: "low", sessionId: "picky-virtual-meeting-m1" });
    expect(usage).toHaveBeenCalledWith(expect.objectContaining({ provider: "anthropic", model: "fast-model", inputTokens: 10, outputTokens: 5, cacheReadTokens: 7 }));
  });

  it("turns thinking off when asked, and asks a model that cannot turn it off for its lowest level", async () => {
    const done = { type: "done", reason: "stop", message: message("stop") } as const;
    const reasoningOf = async (model: object, thinking: "off" | undefined) => {
      const seen: Array<{ context: Context; options: Record<string, unknown> }> = [];
      const streamer = new PiTextStreamer({ createServices: async () => services([delta("Hi."), done], seen, undefined, model), modelSelection: () => ({ pattern: "anthropic/fast-model", ...(thinking ? { thinking } : {}) }) });
      await streamer.stream({ system: "s", messages: [{ role: "user", text: "Hi" }] }, () => {});
      return seen[0]!.options.reasoning;
    };
    const thinker = { ...MODEL, reasoning: true, thinkingLevelMap: { off: "none", minimal: "low" } };
    const alwaysThinks = { ...MODEL, reasoning: true, thinkingLevelMap: { off: null, minimal: null } };
    expect(await reasoningOf(thinker, "off")).toBeUndefined();
    expect(await reasoningOf(MODEL, "off")).toBeUndefined();
    expect(await reasoningOf(alwaysThinks, "off")).toBe("minimal");
    expect(await reasoningOf(alwaysThinks, undefined)).toBe("minimal");
  });

  it("gives the first piece before the reply ends", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const streamer = new PiTextStreamer({
      createServices: async () => services([delta("First. "), delta("Second."), { type: "done", reason: "stop", message: message("stop") }], [], gate),
      modelSelection: () => ({ pattern: "anthropic/fast-model" }),
    });
    const pieces: string[] = [];
    const done = streamer.stream({ system: "s", messages: [{ role: "user", text: "Hi" }] }, (text) => pieces.push(text));
    await vi.waitFor(() => expect(pieces).toEqual(["First. "]));
    release();
    await done;
    expect(pieces).toEqual(["First. ", "Second."]);
  });

  it("rejects with the model's error, and as AbortError when the reply was cancelled", async () => {
    const failing = new PiTextStreamer({
      createServices: async () => services([delta("Hal"), { type: "error", reason: "error", error: message("error", "overloaded") }], []),
      modelSelection: () => ({ pattern: "anthropic/fast-model" }),
    });
    await expect(failing.stream({ system: "s", messages: [{ role: "user", text: "Hi" }] }, () => {})).rejects.toThrow("overloaded");

    const abort = new AbortController();
    const cancelled = new PiTextStreamer({
      createServices: async () => services([delta("Hal"), { type: "error", reason: "aborted", error: message("aborted") }], []),
      modelSelection: () => ({ pattern: "anthropic/fast-model" }),
    });
    const pieces: string[] = [];
    const run = cancelled.stream({ system: "s", messages: [{ role: "user", text: "Hi" }], signal: abort.signal }, (text) => { pieces.push(text); abort.abort(); });
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
  });

  it("keeps what was written when the reply stops at its length limit", async () => {
    const streamer = new PiTextStreamer({
      createServices: async () => services([delta("A long answer"), { type: "done", reason: "length", message: message("length") }], []),
      modelSelection: () => ({ pattern: "anthropic/fast-model" }),
    });
    await expect(streamer.stream({ system: "s", messages: [{ role: "user", text: "Hi" }] }, () => {})).resolves.toBeUndefined();
  });

  it("says which model is missing, after looking again once for a provider signed in to later", async () => {
    const create = vi.fn(async () => services([], []));
    const streamer = new PiTextStreamer({ createServices: create, modelSelection: () => ({ pattern: "openai/not-there" }) });
    await expect(streamer.stream({ system: "s", messages: [{ role: "user", text: "Hi" }] }, () => {})).rejects.toThrow("openai/not-there");
    expect(create).toHaveBeenCalledTimes(2);
  });
});
