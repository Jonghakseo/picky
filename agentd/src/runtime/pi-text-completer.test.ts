import { describe, expect, it, vi } from "vitest";
import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";
import { clampThinkingLevel, getModel } from "@earendil-works/pi-ai/compat";
import { lowCostAuthenticatedModelFromServices, PiTextCompleter, selectLowCostAuthenticatedModel } from "./pi-text-completer.js";

const resolveNoScopedModels = async () => [];

const models = [
  {
    provider: "anthropic",
    id: "expensive-default",
    input: ["text"],
    cost: { input: 15, output: 75, cacheRead: 1, cacheWrite: 2 },
  },
  {
    provider: "openai",
    id: "unconfigured-cheap",
    input: ["text"],
    cost: { input: 0.1, output: 0.4, cacheRead: 0.01, cacheWrite: 0.02 },
  },
  {
    provider: "anthropic",
    id: "authenticated-low-cost",
    input: ["text"],
    cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 0.6 },
  },
  {
    provider: "anthropic",
    id: "image-only",
    input: ["image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
] as const;

describe("PiTextCompleter model selection", () => {
  it("does not broaden a nonempty enabledModels scope when no model resolves", async () => {
    const getAvailable = vi.fn().mockResolvedValue(models);
    const services = {
      settingsManager: { getEnabledModels: () => ["excluded-provider/unavailable-model"] },
      modelRuntime: { getAvailable, hasConfiguredAuth: () => true },
    } as unknown as AgentSessionServices;

    expect(await lowCostAuthenticatedModelFromServices(services, resolveNoScopedModels)).toBeUndefined();
    expect(getAvailable).not.toHaveBeenCalled();
  });

  it("uses the authenticated catalogue only when no effective model scope is configured", async () => {
    const getAvailable = vi.fn().mockResolvedValue(models);
    const services = {
      settingsManager: { getEnabledModels: () => undefined },
      modelRuntime: { getAvailable, hasConfiguredAuth: (provider: string) => provider === "anthropic" },
    } as unknown as AgentSessionServices;

    expect((await lowCostAuthenticatedModelFromServices(services, resolveNoScopedModels))?.id).toBe("authenticated-low-cost");
    expect(getAvailable).toHaveBeenCalledOnce();
  });

  it("returns no model when no text-capable candidate has configured authentication", () => {
    expect(selectLowCostAuthenticatedModel(models, () => false)).toBeUndefined();
  });
});

describe("PiTextCompleter with a model Picky chose", () => {
  function services(completeSimple: ReturnType<typeof vi.fn>) {
    return {
      settingsManager: { getDefaultModel: () => "anthropic/expensive-default", getEnabledModels: () => undefined },
      modelRuntime: {
        getAvailable: vi.fn().mockResolvedValue(models),
        hasConfiguredAuth: (provider: string) => provider === "anthropic",
        completeSimple,
      },
    } as unknown as AgentSessionServices;
  }

  it("calls the chosen model with its thinking level", async () => {
    const completeSimple = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
    const completer = new PiTextCompleter({
      createServices: async () => services(completeSimple),
      agentDir: "/tmp/agent",
      modelSelection: () => ({ pattern: "anthropic/authenticated-low-cost", thinking: "low" }),
      maxTokensCap: 8_000,
    });

    expect(await completer.complete({ system: "s", prompt: "p", maxTokens: 8_000 })).toBe("ok");
    expect(completeSimple.mock.calls[0]?.[0]).toMatchObject({ provider: "anthropic", id: "authenticated-low-cost" });
    expect(completeSimple.mock.calls[0]?.[2]).toMatchObject({ maxTokens: 8_000, reasoning: "low" });
  });

  it("asks a model that cannot turn thinking off for its lowest level instead of leaving it to the provider's default", async () => {
    // GPT-6.3 Astra rejects reasoning effort none and minimal (Pi 1.10.0): leaving reasoning out gets the server's default.
    const astra = getModel("openai-codex", "gpt-6.3-astra");
    expect(astra.thinkingLevelMap?.off).toBeNull();
    const reasoningOf = async (thinking: "off" | undefined) => {
      const completeSimple = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }], stopReason: "stop" });
      const completer = new PiTextCompleter({
        createServices: async () => ({
          settingsManager: { getEnabledModels: () => undefined },
          modelRuntime: { getAvailable: vi.fn().mockResolvedValue([astra, ...models]), hasConfiguredAuth: () => true, completeSimple },
        }) as unknown as AgentSessionServices,
        agentDir: "/tmp/agent",
        modelSelection: () => ({ pattern: "openai-codex/gpt-6.3-astra", ...(thinking ? { thinking } : {}) }),
      });
      await completer.complete({ system: "s", prompt: "p" });
      return completeSimple.mock.calls[0]?.[2]?.reasoning;
    };
    expect(await reasoningOf("off")).toBe("minimal");
    expect(await reasoningOf(undefined)).toBe("minimal");
    expect(clampThinkingLevel(astra, "minimal")).not.toBe("off");
  });

  it("reports the tokens of a reply, including one that failed", async () => {
    const usage = { input: 11, output: 22, cacheRead: 33, cacheWrite: 44 };
    const completeSimple = vi.fn()
      .mockResolvedValueOnce({ content: [{ type: "text", text: "ok" }], stopReason: "stop", usage })
      .mockResolvedValueOnce({ content: [], stopReason: "error", errorMessage: "overloaded", usage });
    const onUsage = vi.fn();
    const completer = new PiTextCompleter({
      createServices: async () => services(completeSimple),
      agentDir: "/tmp/agent",
      modelSelection: () => ({ pattern: "anthropic/authenticated-low-cost" }),
      maxTokensCap: 8_000,
      onUsage,
    });

    await completer.complete({ system: "s", prompt: "p" });
    await expect(completer.complete({ system: "s", prompt: "p" })).rejects.toThrow("overloaded");

    expect(onUsage).toHaveBeenCalledTimes(2);
    expect(onUsage.mock.calls[0]?.[0]).toMatchObject({
      provider: "anthropic", model: "authenticated-low-cost", inputTokens: 11, outputTokens: 22, cacheReadTokens: 33, cacheWriteTokens: 44,
    });
  });

  it("does not let a failing usage callback break the completion", async () => {
    const completeSimple = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }], stopReason: "stop", usage: { input: 1, output: 1 } });
    const completer = new PiTextCompleter({
      createServices: async () => services(completeSimple),
      agentDir: "/tmp/agent",
      modelSelection: () => ({ pattern: "anthropic/authenticated-low-cost" }),
      onUsage: () => { throw new Error("disk full"); },
    });

    expect(await completer.complete({ system: "s", prompt: "p" })).toBe("ok");
  });

  it("offers only the given tool, unforced and strict, and returns its call's arguments", async () => {
    const completeSimple = vi.fn().mockResolvedValue({
      content: [{ type: "thinking", thinking: "..." }, { type: "toolCall", id: "t1", name: "submit", arguments: { changes: [] } }],
      stopReason: "toolUse",
    });
    const completer = new PiTextCompleter({
      createServices: async () => services(completeSimple),
      agentDir: "/tmp/agent",
      modelSelection: () => ({ pattern: "anthropic/authenticated-low-cost", thinking: "high" }),
      maxTokensCap: 32_000,
    });
    const tool = { name: "submit", description: "Submit", parameters: { type: "object", properties: {}, required: [], additionalProperties: false } };

    expect(await completer.complete({ system: "s", prompt: "p", tool })).toBe("{\"changes\":[]}");
    const [, context, options] = completeSimple.mock.calls[0]!;
    expect(context.tools).toEqual([expect.objectContaining({ name: "submit", constrainedSampling: { type: "json_schema", strict: "prefer" } })]);
    // Forcing the call would be rejected by some Claude models and would skip thinking on others.
    expect(options).toMatchObject({ toolChoice: "auto", reasoning: "high" });
  });

  it("fails when the model answers in text instead of calling the tool", async () => {
    const completeSimple = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "{\"changes\": []}" }], stopReason: "stop" });
    const completer = new PiTextCompleter({
      createServices: async () => services(completeSimple),
      agentDir: "/tmp/agent",
      modelSelection: () => ({ pattern: "anthropic/authenticated-low-cost" }),
    });
    const tool = { name: "submit", description: "Submit", parameters: { type: "object" } };

    await expect(completer.complete({ system: "s", prompt: "p", tool })).rejects.toThrow("answered without calling submit");
  });

  it("asks for the model's own output maximum when Picky sets no ceiling", async () => {
    const completeSimple = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }], stopReason: "stop" });
    const catalogue = models.map((model) => ({ ...model, maxTokens: 128_000 }));
    const completer = new PiTextCompleter({
      createServices: async () => ({
        settingsManager: { getEnabledModels: () => undefined },
        modelRuntime: { getAvailable: vi.fn().mockResolvedValue(catalogue), hasConfiguredAuth: () => true, completeSimple },
      }) as unknown as AgentSessionServices,
      agentDir: "/tmp/agent",
      modelSelection: () => ({ pattern: "anthropic/authenticated-low-cost" }),
      maxTokensCap: "model",
    });

    await completer.complete({ system: "s", prompt: "p" });
    expect(completeSimple.mock.calls[0]?.[2]).toMatchObject({ maxTokens: 128_000 });
  });

  it("reports a reply cut off at the output limit instead of returning its partial text", async () => {
    const completeSimple = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "{\"changes\": [" }], stopReason: "length" });
    const completer = new PiTextCompleter({
      createServices: async () => services(completeSimple),
      agentDir: "/tmp/agent",
      modelSelection: () => ({ pattern: "anthropic/authenticated-low-cost" }),
      maxTokensCap: 8_000,
    });

    await expect(completer.complete({ system: "s", prompt: "p", maxTokens: 8_000 })).rejects.toThrow("8000-token output limit");
  });

  it("fails instead of falling back to Pi's default model when the chosen one is unavailable", async () => {
    const completeSimple = vi.fn();
    const completer = new PiTextCompleter({
      createServices: async () => services(completeSimple),
      agentDir: "/tmp/agent",
      modelSelection: () => ({ pattern: "openai/unconfigured-cheap" }),
    });

    await expect(completer.complete({ system: "s", prompt: "p" })).rejects.toThrow("openai/unconfigured-cheap is not available");
    expect(completeSimple).not.toHaveBeenCalled();
  });
});
