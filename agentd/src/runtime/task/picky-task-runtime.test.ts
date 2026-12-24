import path from "node:path";
import { describe, expect, it } from "vitest";
import { createWorkerWithVault, MainTaskEvaluationContext, taskWorkerCommandEnvironment, taskWorkerEnvironment, taskWorkerExtensionArgs, taskWorkerProcessEnvironment } from "./picky-task-runtime.js";
import type { TaskRecord, TaskWorker, WorkerEvents } from "./types.js";

describe("taskWorkerEnvironment", () => {
  it("keeps provider credentials, drops the daemon token and Picky pointers, and puts the internal picky CLI first on PATH once", () => {
    const bin = path.resolve("/Users/me/Library/Application Support/Picky/bin");
    const env = taskWorkerEnvironment({
      HOME: "/Users/me",
      OPENAI_API_KEY: "sk-test",
      PI_CODING_AGENT_DIR: "/Users/me/.pi/agent",
      PICKY_AGENTD_TOKEN: "secret-token",
      PICKY_APP_SUPPORT_DIR: "/Users/me/Library/Application Support/Picky",
      PATH: [bin, "/opt/homebrew/bin", `${bin}/`, "/usr/bin"].join(path.delimiter),
    }, bin);
    expect(env).toEqual({
      HOME: "/Users/me",
      OPENAI_API_KEY: "sk-test",
      PI_CODING_AGENT_DIR: "/Users/me/.pi/agent",
      PATH: [bin, "/opt/homebrew/bin", "/usr/bin"].join(path.delimiter),
    });
  });

  it("adds the internal picky CLI even when the parent PATH lacks it or is unset", () => {
    const bin = path.resolve("/Users/me/Library/Application Support/Picky/bin");
    expect(taskWorkerEnvironment({ PATH: "/usr/bin" }, bin).PATH).toBe([bin, "/usr/bin"].join(path.delimiter));
    expect(taskWorkerEnvironment({}, bin).PATH).toBe(bin);
  });
});

// docs/vault-implementation.md 15
describe("a worker's Vault", () => {
  const events = (exits: Array<string | undefined>): WorkerEvents => ({ onReport: () => {}, onActivity: () => {}, onError: () => {}, onExit: (error) => { exits.push(error); } });
  const worker = (): TaskWorker => ({ start: async () => {}, update: async () => {}, abort: async () => {}, stop: async () => true });
  function vault() {
    const state = { opened: [] as string[], closed: 0 };
    return { state, open: (taskId: string) => { state.opened.push(taskId); return { key: `key-${state.opened.length}`, close: () => { state.closed += 1; } }; } };
  }

  it("gives the worker process its key and ends the key when the process ends by itself", () => {
    const { state, open } = vault();
    const exits: Array<string | undefined> = [];
    let given: NodeJS.ProcessEnv = {};
    let processEvents!: WorkerEvents;
    createWorkerWithVault({ open }, "task-1", events(exits), (vaultEnv, workerEvents) => { given = vaultEnv; processEvents = workerEvents; return worker(); });
    expect(state.opened).toEqual(["task-1"]);
    expect(given).toEqual({ PICKY_TASK_VAULT_KEY: "key-1" });

    processEvents.onExit("crashed");
    expect(state.closed).toBe(1);
    expect(exits).toEqual(["crashed"]);
  });

  it("ends the key when the manager stops the worker, also when the stop fails", async () => {
    const { state, open } = vault();
    const stopped = createWorkerWithVault({ open }, "task-1", events([]), () => worker());
    await expect(stopped.stop()).resolves.toBe(true);
    expect(state.closed).toBe(1);

    const failing = createWorkerWithVault({ open }, "task-2", events([]), () => ({ ...worker(), stop: async () => { throw new Error("no exit"); } }));
    await expect(failing.stop()).rejects.toThrow("no exit");
    expect(state.closed).toBe(2);
  });

  it("starts a worker without a Vault (a meeting's Task) with no key at all", () => {
    let given: NodeJS.ProcessEnv | undefined;
    createWorkerWithVault(undefined, "task-1", events([]), (vaultEnv) => { given = vaultEnv; return worker(); });
    expect(given).toEqual({});
  });

  it("loads the Vault tools' extension in every worker, and runs a worker's command with the worker's environment", () => {
    expect(taskWorkerExtensionArgs().some((arg) => /worker-vault\.(ts|js)$/.test(arg))).toBe(true);
    const bin = path.resolve("/Users/me/Library/Application Support/Picky/bin");
    expect(taskWorkerCommandEnvironment({ HOME: "/Users/me", PICKY_AGENTD_TOKEN: "secret-token", PATH: "/usr/bin" }, bin)).toEqual({
      HOME: "/Users/me",
      PATH: [bin, "/usr/bin"].join(path.delimiter),
      PICKY_TASK_WORKER: "1",
    });
  });
});

describe("taskWorkerProcessEnvironment", () => {
  it("tells the worker's Google tools where this Picky is under a name of its own, and still drops the daemon's pointer", () => {
    const support = path.resolve("/Users/me/Library/Application Support/Picky");
    const parent = { HOME: "/Users/me", PICKY_APP_SUPPORT_DIR: support, PICKY_AGENTD_TOKEN: "secret-token", PATH: "/usr/bin" };
    expect(taskWorkerProcessEnvironment(parent, { internalBinDir: `${support}/bin`, appSupportDir: support })).toEqual({
      HOME: "/Users/me",
      PATH: [path.join(support, "bin"), "/usr/bin"].join(path.delimiter),
      PICKY_TASK_APP_SUPPORT_DIR: support,
    });
    expect(taskWorkerProcessEnvironment(parent, { internalBinDir: `${support}/bin` })).not.toHaveProperty("PICKY_TASK_APP_SUPPORT_DIR");
  });

  it("marks only a scheduled job's worker as one, so only it offers Gmail's reading tools, and loads the inbox tools' extension in every worker", () => {
    const support = path.resolve("/Users/me/Library/Application Support/Picky");
    expect(taskWorkerProcessEnvironment({ PATH: "/usr/bin" }, { internalBinDir: `${support}/bin`, scheduled: {} })).toMatchObject({ PICKY_TASK_SCHEDULED_RUN: "1" });
    expect(taskWorkerProcessEnvironment({ PATH: "/usr/bin", PICKY_TASK_SCHEDULED_RUN: "1" }, { internalBinDir: `${support}/bin` })).not.toHaveProperty("PICKY_TASK_SCHEDULED_RUN");
    expect(taskWorkerExtensionArgs().some((arg) => /worker-inbox\.(ts|js)$/.test(arg))).toBe(true);
  });
});

describe("MainTaskEvaluationContext", () => {
  const record = (overrides: Partial<TaskRecord> = {}): TaskRecord => ({
    id: "task-1", revision: 2, title: "Resume", cwd: "/tmp", instructions: ["Do it", "Continue"], readonly: false,
    status: "queued", createdAt: "2026-10-08T00:00:00.000Z", updatedAt: "2026-10-08T00:00:00.000Z",
    sessionFile: "/tmp/s.jsonl", contextFile: "/tmp/c.json", ...overrides,
  });
  const signal = new AbortController().signal;

  it("resumes on the model the Task already used while the main model is not ready yet", async () => {
    const selection = { provider: "anthropic", model: "claude-sonnet-5-5", thinking: "medium" as const };
    await expect(new MainTaskEvaluationContext().evaluate(record({ tier: "balanced", selection }), { brief: "", entries: [] }, signal))
      .resolves.toEqual({ tier: "balanced", selection });
  });

  it("fails visibly instead of guessing a model for a new Task before the main model is ready", async () => {
    await expect(new MainTaskEvaluationContext().evaluate(record(), { brief: "", entries: [] }, signal)).rejects.toThrow(/main model is not ready/);
  });

  /** A main context whose catalog knows every model, minus `signedOut`'s credentials. It has no way to call a model. */
  function mainContext(main = { provider: "openai-codex", id: "gpt-6-sol" }, signedOut: string[] = []) {
    return {
      model: main,
      modelRegistry: {
        find: (provider: string, id: string) => ({ provider, id }),
        hasConfiguredAuth: (model: { provider: string; id: string }) => !signedOut.includes(`${model.provider}/${model.id}`),
      },
    } as unknown as Parameters<MainTaskEvaluationContext["update"]>[0];
  }

  it("runs a new revision on the model the user chose for its level", async () => {
    const evaluation = new MainTaskEvaluationContext();
    evaluation.update(mainContext());
    evaluation.setPresetOverrides({ fast: { model: { provider: "anthropic", id: "claude-haiku-5-5" }, thinking: "minimal" } });
    await expect(evaluation.evaluate(record({ tier: "fast" }), { brief: "", entries: [] }, signal)).resolves.toEqual({
      tier: "fast",
      selection: { provider: "anthropic", model: "claude-haiku-5-5", thinking: "minimal" },
    });

    // Back on automatic, the same level follows the main model's provider again.
    evaluation.setPresetOverrides({});
    await expect(evaluation.evaluate(record({ tier: "fast" }), { brief: "", entries: [] }, signal)).resolves.toMatchObject({
      selection: { provider: "openai-codex", model: "gpt-6-luna", thinking: "low" },
    });
  });

  it("runs a Task the main agent gave no tier on the balanced model", async () => {
    const evaluation = new MainTaskEvaluationContext();
    evaluation.update(mainContext());
    await expect(evaluation.evaluate(record(), { brief: "", entries: [] }, signal)).resolves.toEqual({
      tier: "balanced",
      selection: { provider: "openai-codex", model: "gpt-6.3-astra", thinking: "medium" },
    });
  });

  it("names the level to fix when its model is signed out, instead of running on another model", async () => {
    const evaluation = new MainTaskEvaluationContext();
    evaluation.update(mainContext(undefined, ["openai-codex/gpt-6.3-astra"]));
    await expect(evaluation.evaluate(record({ tier: "powerful" }), { brief: "", entries: [] }, signal)).rejects.toThrow(
      /tier "powerful".*no configured credentials/s,
    );
  });

  it("reads a model named outside the levels the way `pi --model` does, and refuses one before the main agent starts", () => {
    const evaluation = new MainTaskEvaluationContext();
    expect(() => evaluation.selectionForModel("claude-haiku-5-5")).toThrow(/main model is not ready/);
    const models = [{ provider: "anthropic", id: "claude-opus-5-6", name: "Claude Opus 5.6" }, { provider: "anthropic", id: "claude-haiku-5-5", name: "Claude Haiku 5.5" }];
    evaluation.update({
      model: models[0],
      modelRegistry: {
        getAll: () => [...models],
        find: (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id),
        hasConfiguredAuth: () => true,
        getProviderAuthStatus: () => ({ configured: true }),
      },
    } as unknown as Parameters<MainTaskEvaluationContext["update"]>[0]);

    // A bare or partial id names the model; without a thinking suffix the run thinks at Pi's default level.
    expect(evaluation.selectionForModel("claude-haiku-5-5")).toEqual({ provider: "anthropic", model: "claude-haiku-5-5", thinking: "medium" });
    expect(evaluation.selectionForModel("haiku:high")).toEqual({ provider: "anthropic", model: "claude-haiku-5-5", thinking: "high" });
  });

  it("describes automatic for the current main model, and nothing before the main agent starts", () => {
    const evaluation = new MainTaskEvaluationContext();
    expect(evaluation.automaticPresets()).toBeUndefined();
    evaluation.update(mainContext({ provider: "anthropic", id: "claude-opus-5-6" }));
    // Settings show what automatic would run, not the user's own choices.
    evaluation.setPresetOverrides({ balanced: { thinking: "max" } });
    expect(evaluation.automaticPresets()).toEqual({
      fast: { provider: "anthropic", model: "claude-haiku-5-5", thinking: "low" },
      balanced: { provider: "anthropic", model: "claude-sonnet-5-6", thinking: "medium" },
      powerful: { provider: "anthropic", model: "claude-opus-5-6", thinking: "high" },
    });
  });
});
