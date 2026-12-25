import { describe, expect, it } from "vitest";
import { virtualMeetingModel } from "./model.js";

const settings = (model: string) => ({ snapshot: () => ({ settings: { "virtualMeeting.model": model } }) }) as never;
const tasks = (fast: { provider: string; model: string; thinking?: "low" | "high" } | undefined) =>
  ({ evaluation: { fastSelection: () => fast } }) as never;

describe("virtualMeetingModel", () => {
  // The bundles' fast tier thinks hard ("high"). A spoken reply has 800 tokens; thinking first delays the first word, and a model
  // that counts reasoning in its output budget can end with no words at all.
  const fast = { provider: "openai-codex", model: "gpt-fast", thinking: "high" as const };

  // parity: P20-026
  it("talks with the Task fast model with thinking off, whatever the fast tier's level is", () => {
    expect(virtualMeetingModel(settings(""), tasks(fast))).toEqual({ pattern: "openai-codex/gpt-fast", thinking: "off" });
    expect(virtualMeetingModel(undefined, tasks(fast))).toEqual({ pattern: "openai-codex/gpt-fast", thinking: "off" });
  });

  it("uses the chosen model with thinking off too, also before the main agent is ready", () => {
    expect(virtualMeetingModel(settings(" anthropic/claude-x "), tasks(fast))).toEqual({ pattern: "anthropic/claude-x", thinking: "off" });
    expect(virtualMeetingModel(settings("anthropic/claude-x"), tasks(undefined))).toEqual({ pattern: "anthropic/claude-x", thinking: "off" });
    expect(() => virtualMeetingModel(settings(""), tasks(undefined))).toThrow("main model is not ready");
  });
});
