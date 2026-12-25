/**
 * What Pi's agent loop receives from a model request while the Mac is offline.
 *
 * The agent loop adds an assistant message on every `start` event, so the contract is the event sequence and the
 * final message: one response, or the original failure, never a duplicated start.
 */
import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { isTransportFailure, waitOutOfflineModelRequests } from "./offline-model-wait.js";

type ModelRuntime = AgentSessionServices["modelRuntime"];
type StreamSimple = ModelRuntime["streamSimple"];
type StreamModel = Parameters<StreamSimple>[0];

const cloudModel = { id: "claude", provider: "anthropic", api: "anthropic-messages", baseUrl: "https://api.anthropic.com" } as unknown as StreamModel;
const localModel = { ...cloudModel, baseUrl: "http://127.0.0.1:11434/v1" } as StreamModel;

function message(stopReason: AssistantMessage["stopReason"], text = "", errorMessage?: string): AssistantMessage {
  return {
    role: "assistant",
    content: text ? [{ type: "text", text }] : [],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason,
    ...(errorMessage ? { errorMessage } : {}),
    timestamp: Date.now(),
  } as AssistantMessage;
}

/** A request that failed on the connection before the provider produced anything. */
function failedBeforeContent(errorMessage: string): AssistantMessageEvent[] {
  return [{ type: "start", partial: message("pending") }, { type: "error", reason: "error", error: message("error", "", errorMessage) }];
}

function answered(text: string): AssistantMessageEvent[] {
  return [
    { type: "start", partial: message("pending") },
    { type: "text_start", contentIndex: 0, partial: message("pending") },
    { type: "text_delta", contentIndex: 0, delta: text, partial: message("pending", text) },
    { type: "text_end", contentIndex: 0, content: text, partial: message("pending", text) },
    { type: "done", reason: "stop", message: message("stop", text) },
  ] as AssistantMessageEvent[];
}

/** A pause that lasts until the request is aborted, like a long wait for Wi-Fi. */
function pauseUntilAborted(_ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((_resolve, reject) => {
    if (signal?.aborted) reject(new Error("aborted"));
    signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
}

function harness(
  attempts: AssistantMessageEvent[][],
  connectivity: boolean[],
  model = cloudModel,
  pause?: (ms: number, signal?: AbortSignal) => Promise<void>,
) {
  const state = { requests: 0, checks: 0, pauses: [] as number[], waits: [] as string[] };
  const runtime = {
    streamSimple: () => {
      const stream = new AssistantMessageEventStream();
      const events = attempts[state.requests] ?? [];
      state.requests += 1;
      queueMicrotask(() => {
        for (const event of events) stream.push(event);
      });
      return stream;
    },
  } as unknown as ModelRuntime;
  waitOutOfflineModelRequests(runtime, {
    sessionId: "pickle-1",
    online: async () => connectivity[state.checks++] ?? true,
    sleep: pause ?? (async (ms, signal) => {
      if (signal?.aborted) throw new Error("aborted");
      state.pauses.push(ms);
    }),
    onWaiting: (errorMessage) => state.waits.push(errorMessage),
    log: () => {},
  });
  const request = async (signal?: AbortSignal) => {
    const stream = runtime.streamSimple(model, { messages: [] } as never, signal ? { signal } : undefined);
    const events: string[] = [];
    for await (const event of stream) events.push(event.type);
    return { events, result: await stream.result() };
  };
  return { state, request };
}

describe("a model request while the Mac is offline", () => {
  // parity: P01-120
  it("waits for the network and hands the agent one response", async () => {
    const { state, request } = harness([failedBeforeContent("fetch failed"), answered("Back online")], [false, false, true]);
    const { events, result } = await request();

    expect(events).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
    expect(result.stopReason).toBe("stop");
    expect(state.requests).toBe(2);
    expect(state.waits).toEqual(["fetch failed"]);
    expect(state.pauses).toEqual([2_000, 5_000]);
  });

  it("passes the failure on when the network is up, so Pi retries it as before", async () => {
    const { state, request } = harness([failedBeforeContent("Connection error.")], [true]);
    const { events, result } = await request();

    expect(events).toEqual(["start", "error"]);
    expect(result.errorMessage).toBe("Connection error.");
    expect(state.requests).toBe(1);
    expect(state.waits).toEqual([]);
  });

  it("does not hold back a failure after part of the answer reached the agent", async () => {
    const partial = answered("Half an ans").slice(0, 3);
    const { state, request } = harness([[...partial, { type: "error", reason: "error", error: message("error", "Half an ans", "terminated") }]], [false]);
    const { events, result } = await request();

    expect(events).toEqual(["start", "text_start", "text_delta", "error"]);
    expect(result.errorMessage).toBe("terminated");
    expect(state.checks).toBe(0);
  });

  it("ends as aborted when the user stops the turn during the wait", async () => {
    const controller = new AbortController();
    const { state, request } = harness([failedBeforeContent("getaddrinfo ENOTFOUND api.anthropic.com")], [false], cloudModel, pauseUntilAborted);
    const pending = request(controller.signal);
    await expect.poll(() => state.waits.length).toBe(1);
    controller.abort();
    const { events, result } = await pending;

    expect(events.at(-1)).toBe("error");
    expect(result.stopReason).toBe("aborted");
    expect(state.requests).toBe(1);
  });

  it.each([
    ["an answer from the provider", "503 Service Unavailable", cloudModel],
    ["a model served on this Mac", "fetch failed", localModel],
  ])("leaves %s alone", async (_case, errorMessage, model) => {
    const { state, request } = harness([failedBeforeContent(errorMessage)], [false], model);
    const { result } = await request();

    expect(result.errorMessage).toBe(errorMessage);
    expect(state.checks).toBe(0);
    expect(state.requests).toBe(1);
  });
});

describe("isTransportFailure", () => {
  it.each([
    ["fetch failed", true],
    ["OAuth refresh failed for openai-codex: fetch failed", true],
    ["connect ENETUNREACH 1.2.3.4:443", true],
    ["WebSocket closed 1006", true],
    ["429 rate limit exceeded", false],
    ["Invalid API key", false],
  ])("%s -> %s", (errorMessage, expected) => {
    expect(isTransportFailure(errorMessage)).toBe(expected);
  });
});
