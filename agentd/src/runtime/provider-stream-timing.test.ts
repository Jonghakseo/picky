import { describe, expect, it, vi } from "vitest";
import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";
import type { LogField } from "../local-log.js";
import { instrumentProviderStreamTiming } from "./provider-stream-timing.js";

type ModelRuntime = AgentSessionServices["modelRuntime"];
type StreamSimple = ModelRuntime["streamSimple"];
type Options = NonNullable<Parameters<StreamSimple>[2]>;

const realModel = { provider: "openai-codex", api: "openai-codex-responses", id: "gpt-real" };
const virtualModel = { provider: "picky", api: "virtual", id: "auto" };

/** A model runtime whose provider emits events at the given clock times, then settles. */
function harness(eventTimes: number[], settleAt: number, opts: { routeVirtual?: boolean; stopReason?: string } = {}) {
  let clock = 0;
  const lines: Array<Record<string, LogField>> = [];
  const phases: unknown[] = [];
  let finish!: () => void;
  const runtime = {
    streamSimple(model: unknown, context: unknown, options?: Options): ReturnType<StreamSimple> {
      if (opts.routeVirtual && model === virtualModel) return runtime.streamSimple(realModel as never, context as never, { ...options });
      const settled = new Promise<{ stopReason: string }>((resolve) => {
        finish = () => {
          for (const at of eventTimes) {
            clock = at;
            void options?.onProviderStreamEvent?.({ at }, realModel as never);
          }
          clock = settleAt;
          resolve({ stopReason: opts.stopReason ?? "stop" });
        };
      });
      return { result: () => settled } as unknown as ReturnType<StreamSimple>;
    },
  } as unknown as ModelRuntime;
  instrumentProviderStreamTiming(runtime, { sessionId: "picky", now: () => clock, log: (_event, fields) => lines.push(fields), onRequestPhase: (phase) => phases.push(phase) });
  return { runtime, lines, phases, finishRequest: async () => { finish(); await vi.waitFor(() => expect(lines).toHaveLength(1)); } };
}

describe("provider stream timing log", () => {
  it("reports first-event latency and the longest silence once the request settles", async () => {
    const seen: unknown[] = [];
    const { runtime, lines, finishRequest } = harness([1_200, 1_500, 41_500, 42_000], 42_100, { stopReason: "toolUse" });
    runtime.streamSimple(realModel as never, { messages: [] } as never, { reasoning: "medium", onProviderStreamEvent: (data) => { seen.push(data); } } as Options);
    expect(lines).toEqual([]);
    await finishRequest();

    expect(lines).toEqual([expect.objectContaining({
      sessionId: "picky", purpose: "request", provider: "openai-codex", model: "gpt-real", reasoning: "medium",
      stopReason: "toolUse", events: 4, firstEventMs: 1_200, maxGapMs: 40_000, durationMs: 42_100,
    })]);
    // Extensions listening to `provider_stream_event` still receive every event.
    expect(seen).toHaveLength(4);
  });

  it("counts a virtual model's routed request once, under the provider that streamed it", async () => {
    const { runtime, lines, finishRequest } = harness([300, 900], 1_000, { routeVirtual: true });
    runtime.streamSimple(virtualModel as never, { messages: [] } as never, {} as Options);
    await finishRequest();
    expect(lines).toEqual([expect.objectContaining({ model: "gpt-real", events: 2, firstEventMs: 300, maxGapMs: 600 })]);
  });

  it("labels cache-warming calls and reports a request that never produced an event", async () => {
    const { runtime, lines, finishRequest } = harness([], 81_000, { stopReason: "error" });
    runtime.streamSimple(realModel as never, { messages: [] } as never, { maxTokens: 1, maxRetries: 0 } as Options);
    await finishRequest();
    expect(lines).toEqual([expect.objectContaining({ purpose: "cacheWarm", stopReason: "error", events: 0, firstEventMs: undefined, maxGapMs: undefined, durationMs: 81_000 })]);
  });

  it("tells the session when a turn request starts, first answers, and settles, but not a cache warm", async () => {
    const turn = harness([1_200, 1_500], 2_000, { stopReason: "toolUse" });
    turn.runtime.streamSimple(realModel as never, { messages: [] } as never, {} as Options);
    expect(turn.phases).toEqual([{ requestId: "model#1", phase: "started" }]);
    await turn.finishRequest();
    expect(turn.phases).toEqual([
      { requestId: "model#1", phase: "started" },
      { requestId: "model#1", phase: "firstEvent", elapsedMs: 1_200 },
      { requestId: "model#1", phase: "settled", elapsedMs: 2_000, stopReason: "toolUse" },
    ]);

    const warm = harness([], 500);
    warm.runtime.streamSimple(realModel as never, { messages: [] } as never, { maxTokens: 1, maxRetries: 0 } as Options);
    await warm.finishRequest();
    expect(warm.phases).toEqual([]);
  });
});
