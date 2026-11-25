import { describe, expect, it } from "vitest";
import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";
import { trackPromptCacheLifetime, type PromptCacheWrite } from "./prompt-cache-lifetime.js";

type ModelRuntime = AgentSessionServices["modelRuntime"];
type StreamSimple = ModelRuntime["streamSimple"];
type Options = NonNullable<Parameters<StreamSimple>[2]>;

const claude = { provider: "anthropic", api: "anthropic-messages", id: "claude", promptCache: { short: 300, long: 3_600 } };
const virtualModel = { provider: "picky", api: "virtual", id: "auto" };

function harness(stopReason = "stop") {
  let clock = 1_000_000;
  const writes: PromptCacheWrite[] = [];
  const runtime = {
    streamSimple(model: unknown, context: unknown, options?: Options): ReturnType<StreamSimple> {
      if (model === virtualModel) return runtime.streamSimple(claude as never, context as never, options);
      clock += 40_000; // the answer takes a while; the lifetime counts from the request
      return { result: async () => ({ stopReason }) } as unknown as ReturnType<StreamSimple>;
    },
  } as unknown as ModelRuntime;
  trackPromptCacheLifetime(runtime, (write) => writes.push(write), () => clock);
  const send = async (model: unknown, options: Partial<Options> = {}) => {
    await runtime.streamSimple(model as never, { messages: [] } as never, options as Options).result();
  };
  return { writes, send };
}

describe("prompt cache lifetime", () => {
  it("reports when the entry a request wrote lapses, for the retention the request used", async () => {
    const { writes, send } = harness();
    await send(claude);
    await send(claude, { cacheRetention: "long" });
    // A cache warm (one token, no retries) writes an entry like a turn.
    await send(claude, { maxTokens: 1, maxRetries: 0 });

    expect(writes).toEqual([
      { usedAt: 1_000_000, expiresAt: 1_300_000, provider: "anthropic" },
      { usedAt: 1_040_000, expiresAt: 1_040_000 + 3_600_000, provider: "anthropic" },
      { usedAt: 1_080_000, expiresAt: 1_380_000, provider: "anthropic" },
    ]);
  });

  it("reports nothing for uncached requests, models without a lifetime, or requests that did not finish", async () => {
    const uncached = harness();
    await uncached.send(claude, { cacheRetention: "none" });
    await uncached.send({ provider: "local", api: "openai-completions", id: "llama" });
    expect(uncached.writes).toEqual([]);

    for (const stopReason of ["error", "aborted"]) {
      const failed = harness(stopReason);
      await failed.send(claude);
      expect(failed.writes).toEqual([]);
    }
  });

  it("counts a virtual model's request once, under the model that answered", async () => {
    const { writes, send } = harness();
    await send(virtualModel);
    expect(writes).toEqual([{ usedAt: 1_000_000, expiresAt: 1_300_000, provider: "anthropic" }]);
  });
});
