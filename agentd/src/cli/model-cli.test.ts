import type { Command } from "commander";
import { describe, expect, it } from "vitest";
import type { PickyMainAgentModelOption } from "../protocol.js";
import type { CliDeps } from "./cli-deps.js";
import { ModelChoiceError, registerModelCommands, resolveModelName } from "./model-cli.js";
import { PickyCliExitError, runPickleCreate, type PickleCreateOptions } from "./pickle-create-cli.js";
import { runFakeCli, session, sessionHandlers, type FakeHandler } from "./__tests__/fake-cli-deps.js";
import { PickyCliServerError } from "./ws-client.js";

const sonnet: PickyMainAgentModelOption = { provider: "anthropic", modelId: "claude-sonnet-4-5", displayName: "Claude Sonnet 4.5", pattern: "anthropic/claude-sonnet-4-5" };
const haiku: PickyMainAgentModelOption = { provider: "anthropic", modelId: "claude-haiku-4-5", displayName: "Claude Haiku 4.5", pattern: "anthropic/claude-haiku-4-5" };
const opus: PickyMainAgentModelOption = { provider: "anthropic", modelId: "claude-opus-4-1", displayName: "Claude Opus 4.1", pattern: "anthropic/claude-opus-4-1", fastModeSupported: true };
const gpt: PickyMainAgentModelOption = { provider: "openai-codex", modelId: "gpt-5", displayName: "GPT-5", pattern: "openai-codex/gpt-5" };

describe("resolveModelName", () => {
  it("matches the pattern, provider/model id, model id, or display name, ignoring case", () => {
    for (const name of ["anthropic/claude-opus-4-1", "CLAUDE-OPUS-4-1", "claude opus 4.1"]) expect(resolveModelName(name, [sonnet, opus])).toBe(opus);
  });

  it("looks in every model only when the scoped ones have no match, and refuses a name it cannot pin down", () => {
    expect(resolveModelName("gpt-5", [sonnet], [sonnet, gpt])).toBe(gpt);
    expect(() => resolveModelName("gemini", [sonnet], [gpt])).toThrow(/No model matches "gemini"[\s\S]*openai-codex\/gpt-5/);
    const twin = { ...sonnet, provider: "bedrock", pattern: "bedrock/claude-sonnet-4-5" };
    expect(() => resolveModelName("claude-sonnet-4-5", [sonnet, twin])).toThrow(ModelChoiceError);
  });
});

describe("picky model-list and pickle-model", () => {
  const target = session({ id: "p-1", currentAssistantRun: { model: "anthropic/claude-sonnet-4-5", thinkingLevel: "medium" } });
  const handlers: Record<string, FakeHandler> = {
    ...sessionHandlers([target]),
    listMainAgentModels: () => ({ type: "mainAgentModelsSnapshot", models: [sonnet, opus] }),
    listSessionRuntimeOptions: (frame) => ({ type: "sessionRuntimeOptionsSnapshot", sessionId: frame.sessionId, models: [sonnet, opus], allModels: [sonnet, opus, haiku], thinkingLevels: ["off", "low", "high"] }),
    setSessionModel: () => ({ type: "ack" }),
    setSessionThinkingLevel: () => ({ type: "ack" }),
    setSessionFastMode: () => ({ type: "ack" }),
  };

  it("lists one model per line with its pattern first", async () => {
    const result = await runFakeCli(registerModelCommands, ["model-list"], handlers);
    expect(result.out).toBe("anthropic/claude-sonnet-4-5\tClaude Sonnet 4.5\nanthropic/claude-opus-4-1\tClaude Opus 4.1\tfast\n");
  });

  it("changes the model, then the thinking level, then fast mode, and reports what the Pickle now runs with", async () => {
    const result = await runFakeCli(registerModelCommands, ["pickle-model", "p-1", "--model", "Claude Opus 4.1", "--thinking", "high", "--fast", "on", "--json"], handlers);
    expect(result.frames.filter((frame) => frame.type.startsWith("setSession"))).toEqual([
      { type: "setSessionModel", sessionId: "p-1", provider: "anthropic", modelId: "claude-opus-4-1" },
      { type: "setSessionThinkingLevel", sessionId: "p-1", thinkingLevel: "high" },
      { type: "setSessionFastMode", sessionId: "p-1", enabled: true },
    ]);
    expect(JSON.parse(result.out)).toMatchObject({ schemaVersion: 1, id: "p-1", model: "anthropic/claude-opus-4-1", thinkingLevel: "high", changed: ["model", "thinkingLevel", "fastMode"] });
  });

  it("refuses a model that is signed in but not enabled for Pickles, and lists the ones that are", async () => {
    const result = await runFakeCli(registerModelCommands, ["pickle-model", "p-1", "--model", "claude-haiku-4-5"], handlers);
    expect(result.failure).toEqual({ code: 64, message: "\"claude-haiku-4-5\" is not one of the models enabled for Pickles in Picky's settings. Models:\nanthropic/claude-sonnet-4-5\tClaude Sonnet 4.5\nanthropic/claude-opus-4-1\tClaude Opus 4.1\tfast" });
    expect(result.frames.some((frame) => frame.type.startsWith("setSession"))).toBe(false);
  });

  it("refuses a level the Pickle does not offer, and fast mode for the main agent, before changing anything", async () => {
    const level = await runFakeCli(registerModelCommands, ["pickle-model", "p-1", "--thinking", "max"], handlers);
    expect(level.failure?.code).toBe(64);
    const fast = await runFakeCli(registerModelCommands, ["pickle-model", "p-1", "--fast", "on"], handlers, { mainAgent: true });
    expect(fast.failure?.code).toBe(64);
    expect([...level.frames, ...fast.frames].some((frame) => frame.type.startsWith("setSession"))).toBe(false);
  });
});

describe("picky pickle-create --model", () => {
  function registerCreate(program: Command, deps: CliDeps): void {
    program
      .command("pickle-create [title]")
      .option("--instructions <text>")
      .option("--model <name>")
      .option("--thinking <level>")
      .option("--empty")
      .option("--wait")
      .option("--json")
      .action(async (title: string | undefined, options: PickleCreateOptions) => {
        try {
          await runPickleCreate(title, options, { isMainAgent: false, deps });
        } catch (error) {
          if (error instanceof PickyCliExitError) deps.fail(error.message, error.exitCode);
          throw error;
        }
      });
  }
  const created = session({ id: "p-new", status: "completed" });
  const handlers = (overrides: Record<string, FakeHandler> = {}): Record<string, FakeHandler> => ({
    listMainAgentModels: () => ({ type: "mainAgentModelsSnapshot", models: [sonnet, opus] }),
    createPickleFromExternal: () => ({ type: "externalEntryAck", kind: "createPickle", sessionId: "p-new", contextId: "ctx" }),
    listSessionRuntimeOptions: (frame) => ({ type: "sessionRuntimeOptionsSnapshot", sessionId: frame.sessionId, models: [sonnet, opus], allModels: [sonnet, opus, haiku], thinkingLevels: ["off", "low", "high"] }),
    setSessionModel: () => ({ type: "ack" }),
    setSessionThinkingLevel: () => ({ type: "ack" }),
    renamePickle: (frame) => ({ type: "pickleSessionUpdated", session: { ...created, title: String(frame.title), titleOrigin: "user" } }),
    controlPickle: () => ({ type: "pickleSessionUpdated", session: { ...created, status: "running" } }),
    ...overrides,
  });

  it("creates the Pickle empty without desktop context, names it, sets the model and level, then sends the instructions", async () => {
    const result = await runFakeCli(registerCreate, ["pickle-create", "Refactor", "--instructions", "Split the file", "--model", "Claude Opus 4.1", "--thinking", "high"], handlers());
    expect(result.frames.map((frame) => frame.type)).toEqual(["listMainAgentModels", "createPickleFromExternal", "renamePickle", "listSessionRuntimeOptions", "setSessionModel", "setSessionThinkingLevel", "controlPickle"]);
    // A blank Pickle: the daemon starts no turn for it, so the first request it makes already uses the chosen model.
    expect(result.frames[1]).toMatchObject({ empty: true, captureContext: false });
    expect(result.frames[2]).toEqual({ type: "renamePickle", sessionId: "p-new", title: "Refactor" });
    expect(result.frames.at(-1)).toEqual({ type: "controlPickle", pickleAction: "followUp", sessionId: "p-new", text: "Split the file" });
    expect(result.out).toBe("Created Pickle (session=p-new)\nModel: anthropic/claude-opus-4-1  Thinking: high\n");
  });

  it("refuses an unknown model or level, or --empty, before anything is created", async () => {
    for (const argv of [
      ["pickle-create", "T", "--instructions", "I", "--model", "nope"],
      ["pickle-create", "T", "--instructions", "I", "--thinking", "huge"],
      ["pickle-create", "--empty", "--model", "Claude Opus 4.1"],
    ]) {
      const result = await runFakeCli(registerCreate, argv, handlers());
      expect(result.failure?.code, argv.join(" ")).toBe(64);
      expect(result.frames.map((frame) => frame.type)).not.toContain("createPickleFromExternal");
    }
  });

  it("leaves a named Pickle when a later step fails, and says what to run instead of creating it again", async () => {
    const result = await runFakeCli(registerCreate, ["pickle-create", "T", "--instructions", "I", "--model", "Claude Opus 4.1", "--thinking", "high"], handlers({
      setSessionModel: () => new PickyCliServerError("runtime", "The model is not available"),
    }));
    expect(result.failure?.code).toBe(1);
    expect(result.failure?.message).toBe("Created Pickle p-new, but setting the model and thinking level failed: The model is not available. The instructions were not sent. Instead of creating it again, run `picky pickle-model p-new --model anthropic/claude-opus-4-1 --thinking high`, then send the instructions with `picky pickle-followup p-new --stdin`.");
    expect(result.frames.map((frame) => frame.type)).toContain("renamePickle");
    expect(result.frames.map((frame) => frame.type)).not.toContain("controlPickle");

    // Signed in, so it passes the check before the Pickle exists, but the new Pickle's own session does not offer it.
    const outside = await runFakeCli(registerCreate, ["pickle-create", "T", "--instructions", "I", "--model", "claude-haiku-4-5"], handlers({
      listMainAgentModels: () => ({ type: "mainAgentModelsSnapshot", models: [sonnet, opus, haiku] }),
    }));
    expect(outside.failure?.message).toBe("Created Pickle p-new, but setting the model failed: \"anthropic/claude-haiku-4-5\" is not one of the models enabled for Pickles in Picky's settings. Models:\nanthropic/claude-sonnet-4-5\tClaude Sonnet 4.5\nanthropic/claude-opus-4-1\tClaude Opus 4.1\tfast\nThe instructions were not sent. Instead of creating it again, choose one of those models with `picky pickle-model p-new --model <name>`, then send the instructions with `picky pickle-followup p-new --stdin`.");
    expect(outside.frames.map((frame) => frame.type)).not.toContain("setSessionModel");

    const unnamed = await runFakeCli(registerCreate, ["pickle-create", "Bob's fix", "--instructions", "I", "--thinking", "high"], handlers({
      renamePickle: () => new PickyCliServerError("runtime", "busy"),
    }));
    expect(unnamed.failure?.message).toContain("name it with `picky pickle-rename p-new 'Bob'\\''s fix'`");
  });
});
