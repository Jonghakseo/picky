import { describe, expect, it } from "vitest";
import { applyFastModeToPayload, isFastModeSupported } from "./fast-mode-policy.js";

describe("fast mode policy", () => {
  it("supports only OpenAI Codex subscription models", () => {
    const supported = [
      ["openai-codex", "gpt-5.4"], ["openai-codex", "gpt-5.5"], ["openai-codex", "gpt-5.6-sol"], ["openai-codex", "gpt-6-astra"], ["openai-codex", "gpt-6.1-sol"], ["openai-codex", "gpt-6.3-astra"],
    ];
    const unsupported = [
      ["openai-codex", "gpt-5.3-codex-spark"], ["openai-codex", "gpt-5.1"], ["openai", "gpt-5.5"], ["azure", "gpt-6-sol"], ["openrouter", "gpt-5.5"],
      ["anthropic", "claude-opus-5-6"], ["anthropic", "claude-opus-5-5"], ["anthropic", "claude-opus-4-8"], ["amazon-bedrock", "claude-opus-5-5"],
    ];
    for (const [provider, id] of supported) expect(isFastModeSupported({ provider: provider!, id: id! }), `${provider}/${id}`).toBe(true);
    for (const [provider, id] of unsupported) expect(isFastModeSupported({ provider: provider!, id: id! }), `${provider}/${id}`).toBe(false);
    expect(isFastModeSupported(undefined)).toBe(false);
  });

  it("requests the priority service tier from OpenAI Codex", () => {
    const payload = { model: "gpt-5.5", input: [], text: { verbosity: "low" } };
    expect(applyFastModeToPayload(payload, { provider: "openai-codex", id: "gpt-5.5" })).toEqual({ ...payload, service_tier: "priority" });
  });

  // parity: P20-021
  it("leaves unsupported models and non-object payloads unchanged", () => {
    const payload = { model: "claude-opus-5-5", messages: [] };
    expect(applyFastModeToPayload(payload, { provider: "anthropic", id: "claude-opus-5-5" })).toBe(payload);
    expect(applyFastModeToPayload("raw", { provider: "openai-codex", id: "gpt-5.5" })).toBe("raw");
  });
});
