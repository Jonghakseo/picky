import { describe, expect, it } from "vitest";
import { meetingNotesModel } from "./model.js";

const settings = (model: string) => ({ snapshot: () => ({ settings: { "meetingNotes.model": model } }) }) as never;
const tasks = (fast: { provider: string; model: string; thinking?: "low" | "high" } | undefined) =>
  ({ evaluation: { fastSelection: () => fast } }) as never;

describe("meetingNotesModel", () => {
  const fast = { provider: "openai", model: "gpt-fast", thinking: "high" as const };

  // parity: P20-026
  it("follows the Task fast model and thinking level until a model is chosen", () => {
    expect(meetingNotesModel(settings(""), tasks(fast))).toEqual({ pattern: "openai/gpt-fast", thinking: "high" });
    expect(meetingNotesModel(settings("   "), tasks(fast))).toEqual({ pattern: "openai/gpt-fast", thinking: "high" });
    expect(meetingNotesModel(undefined, tasks(fast))).toEqual({ pattern: "openai/gpt-fast", thinking: "high" });
  });

  it("uses the chosen model with the Task fast level's thinking", () => {
    expect(meetingNotesModel(settings(" anthropic/claude-x "), tasks(fast))).toEqual({ pattern: "anthropic/claude-x", thinking: "high" });
  });

  it("still runs the chosen model before the main agent is ready, but cannot guess the fast one", () => {
    expect(meetingNotesModel(settings("anthropic/claude-x"), tasks(undefined))).toEqual({ pattern: "anthropic/claude-x" });
    expect(() => meetingNotesModel(settings(""), tasks(undefined))).toThrow("main model is not ready");
  });
});
