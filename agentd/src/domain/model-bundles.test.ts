import { describe, expect, it } from "vitest";
import { firstAccountModelBundle, MODEL_BUNDLES } from "./model-bundles.js";

const automatic = { "mainAgent.model": "", "pickleAgent.model": "", "mainAgent.taskModelPresets": {} };

describe("first account model bundle", () => {
  it("gives a new user the bundle of the account they connected", () => {
    expect(firstAccountModelBundle({ providerId: "anthropic", hadUsableModels: false, settings: automatic })).toBe(MODEL_BUNDLES.claudeSubscription);
    expect(firstAccountModelBundle({ providerId: "openai-codex", hadUsableModels: false, settings: automatic })).toBe(MODEL_BUNDLES.openAISubscription);
  });

  it.each([
    { name: "a model already usable", hadUsableModels: true, settings: automatic },
    { name: "a chosen main model", hadUsableModels: false, settings: { ...automatic, "mainAgent.model": "openai/gpt-5.5" } },
    { name: "a chosen Pickle model", hadUsableModels: false, settings: { ...automatic, "pickleAgent.model": "openai/gpt-5.5" } },
    { name: "a chosen Task level", hadUsableModels: false, settings: { ...automatic, "mainAgent.taskModelPresets": { fast: { thinking: "low" } } } },
  ])("leaves settings alone for a user with $name", ({ hadUsableModels, settings }) => {
    expect(firstAccountModelBundle({ providerId: "anthropic", hadUsableModels, settings })).toBeUndefined();
  });

  it("has no bundle for an account Picky does not sign in to", () => {
    expect(firstAccountModelBundle({ providerId: "github-copilot", hadUsableModels: false, settings: automatic })).toBeUndefined();
  });
});
