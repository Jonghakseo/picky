/** The main agent's models, name and Task refusals as the Hub reads them (`PickyMainAgentConversationStoreTests`, `PickyMainAgentIdentityStoreTests`). */
import { signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandFailure, CommandName, CommandOutcome } from "../../../client-core/src/page/protocol";
import { RecordedSource } from "../page/source";
import type { HubHost } from "./host";
import { taskFailureText } from "./shared/home";
import { identityActions, identityOf } from "./shared/identity";
import { hasNoUsableModel, models } from "./shared/models";

const failure = (code: string, part: Partial<CommandFailure> = {}): CommandOutcome => ({ ok: false, error: { code, message: "no", uncertain: false, ...part } });
const done = (value: unknown = null) => ({ ok: true, value }) as CommandOutcome;

describe("the models", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const opus = { provider: "p", modelId: "opus", displayName: "Opus", pattern: "p/opus", fastModeSupported: true };
  const selection = (model: string) => ({ provider: "p", model, thinking: "low" });
  const automatic = { fast: selection("f"), balanced: selection("b"), powerful: selection("s") };

  function world() {
    const source = new RecordedSource({});
    const isConnected = signal(true);
    const waiting: Array<(outcome: CommandOutcome) => void> = [];
    const presets = { current: null as object | null };
    source.answer = (name) => (name === "main.taskModels" ? done({ automatic: presets.current }) : new Promise((resolve) => waiting.push(resolve)));
    const held = models({ source, isConnected } as unknown as HubHost);
    const asked = () => source.sent.filter(({ name }) => name === "main.models").length;
    const answer = async (outcome: CommandOutcome) => { waiting.shift()!(outcome); await vi.advanceTimersByTimeAsync(0); };
    return { held, isConnected, asked, answer, presets, state: () => held.state.value };
  }

  // parity: P23-092
  it("are loading until they are listed; silence for 15 s and a refusal say so, and can be tried again", async () => {
    const { held, answer, state } = world();
    held.refresh();
    expect(state()).toMatchObject({ isLoading: true, hasLoaded: false });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(state().isLoading).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(state()).toMatchObject({ isLoading: false, error: "onboarding.model.checkFailed" });
    held.refresh();
    expect(state()).toMatchObject({ isLoading: true });
    expect(state().error).toBeUndefined();
    await answer(failure("noAnswer", { noAnswer: "timeout" }));
    expect(state().isLoading).toBe(true);
    await answer(failure("failed", { message: "The daemon refused." }));
    expect(state()).toMatchObject({ isLoading: false, error: "The daemon refused." });
    held.refresh();
    await answer(done({ models: [opus] }));
    expect(state()).toMatchObject({ isLoading: false, hasLoaded: true, options: [{ pattern: "p/opus", name: "Opus", supportsFastMode: true }] });
    expect(state().error).toBeUndefined();
  });

  // parity: P23-093
  it("wait without an error while the connection is gone, ask again after it, and stay once they were listed", async () => {
    const { held, isConnected, asked, answer, state } = world();
    held.refresh();
    // The refusal is here before the news that the connection is gone.
    await answer(failure("notConnected"));
    expect(state()).toEqual({ options: [], isLoading: true, hasLoaded: false });
    isConnected.value = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state()).toEqual({ options: [], isLoading: true, hasLoaded: false });
    isConnected.value = true;
    expect(asked()).toBe(2);
    await answer(done({ models: [opus] }));
    isConnected.value = false;
    expect(state()).toMatchObject({ isLoading: false, hasLoaded: true, options: [{ name: "Opus" }] });
  });

  // parity: P23-094
  it("say that no account is connected only once an empty list was the answer", async () => {
    const { held, answer, state } = world();
    held.refresh();
    expect(hasNoUsableModel(state())).toBe(false);
    await answer(done({ models: [] }));
    expect(hasNoUsableModel(state())).toBe(true);
  });

  // parity: P23-095
  it("name what each Task level uses by itself, and keep it while the daemon cannot say", async () => {
    const { held, presets, state } = world();
    presets.current = automatic;
    held.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(state().automatic).toEqual({ fast: { model: "p/f", thinking: "low" }, balanced: { model: "p/b", thinking: "low" }, powerful: { model: "p/s", thinking: "low" } });
    presets.current = null;
    held.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(state().automatic?.fast?.model).toBe("p/f");
  });
});

describe("the main agent's name", () => {
  const settings = (name: unknown, part: { file?: "saved" | "unreadable"; isNamed?: boolean } = {}) => ({
    core: { revision: 1, values: {}, unsetKeys: [] }, app: { revision: 1, file: part.file ?? "saved", values: { mainAgentNameSetupCompleted: part.isNamed ?? true }, secrets: {} }, values: { "mainAgent.displayName": name },
  }) as never;

  // parity: P23-098, P23-102
  it("is Picky by default and in place of one that breaks the rules; Pickle is a name like any other", () => {
    expect([undefined, "", "a\nb", "x".repeat(25), "Pickle", " Lumi "].map((name) => identityOf(settings(name)).name)).toEqual(["Picky", "Picky", "Picky", "Picky", "Pickle", "Lumi"]);
  });

  // parity: P23-103, P23-104
  it("is asked for until one was confirmed, but not over settings that cannot be read: there the last one stays", () => {
    expect([identityOf(settings("Picky", { isNamed: false })).needsSetup, identityOf(settings("Picky")).needsSetup]).toEqual([true, false]);
    expect(identityOf({ ...(settings("Lumi", { file: "unreadable", isNamed: false }) as object) } as never)).toMatchObject({ name: "Lumi", canEdit: false, loadFailed: true });
  });

  // parity: P23-105
  it("is saved together with the end of naming, in one request", async () => {
    const source = new RecordedSource({});
    source.answer = () => done();
    expect(await identityActions(source).save("Picky")).toEqual({ ok: true });
    expect(source.sent).toEqual([{ name: "settings.change" satisfies CommandName, args: { changes: [{ path: ["mainAgent.displayName"], value: "Picky" }, { path: ["mainAgentNameSetupCompleted"], value: true }] } }]);
  });
});

// parity: P23-129
it("a Task's refusal is the daemon's own words, and a command that did not get there one sentence", () => {
  const error = (outcome: CommandOutcome) => (outcome.ok ? "" : taskFailureText(outcome.error));
  expect([error(failure("taskNotRunning", { message: "It has already ended." })), error(failure("notConnected")), error(failure("noAnswer", { uncertain: true }))]).toEqual(["It has already ended.", "hub.tasks.error.commandFailed", "hub.tasks.error.commandFailed"]);
});
