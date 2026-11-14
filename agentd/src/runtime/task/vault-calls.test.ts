/**
 * The primary's side of a Task worker's Vault tools (docs/vault-implementation.md 15): who may call, that the real tool runs as the
 * main agent with the Task named, that the user is asked in the main conversation, and that everything stops with the worker.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { VAULT_MAIN_SESSION_ID, type VaultAccess, type VaultBeginInput, type VaultDecision, type VaultOutcome } from "../../domain/vault.js";
import type { PickyExtensionUiRequest } from "../../protocol.js";
import type { VaultCommandRun } from "../vault-command-runner.js";
import { TaskVaultCalls, TaskVaultRefused, type TaskVaultTask } from "./vault-calls.js";

const TOKEN = "el_live_3f9a7c21d4";
const TASK: TaskVaultTask = { title: "나레이션 만들기", cwd: "/work/narration", external: false };
const DONE: VaultOutcome = { status: "done", response: { status: 200, statusText: "OK", headers: {}, body: '[{"slug":"web"}]', truncated: false } };
const PROMPT = {
  itemName: "Sentry API",
  requester: { kind: "main" as const, sessionId: "picky", label: "Picky", task: TASK.title },
  target: "GET sentry.io/api/0/projects/",
  scopes: ["once" as const, "always" as const],
};
const request = { item: "Sentry API", method: "GET", url: "https://sentry.io/api/0/projects/" };

class FakeVault implements VaultAccess {
  begins: Array<[string, VaultBeginInput]> = [];
  resolves: Array<[string, string, VaultDecision]> = [];
  cancels: Array<[string, string]> = [];
  beginOutcome: VaultOutcome | Promise<VaultOutcome> = DONE;
  resolveOutcome: VaultOutcome = DONE;
  async list() { return [{ name: "Sentry API", kind: "token" as const, hosts: ["sentry.io"], approval: "ask" as const }]; }
  async begin(sessionId: string, input: VaultBeginInput) { this.begins.push([sessionId, input]); return this.beginOutcome; }
  async resolve(sessionId: string, ticketId: string, decision: VaultDecision) { this.resolves.push([sessionId, ticketId, decision]); return this.resolveOutcome; }
  async cancel(sessionId: string, callId: string) { this.cancels.push([sessionId, callId]); }
}

function setup(options: { task?: TaskVaultTask | undefined; answer?: (request: PickyExtensionUiRequest, signal?: AbortSignal) => Promise<unknown> } = {}) {
  const vault = new FakeVault();
  const served: TaskVaultTask[] = [];
  const asked: PickyExtensionUiRequest[] = [];
  const runs: VaultCommandRun[] = [];
  const calls = new TaskVaultCalls({
    task: (taskId) => (taskId === "task-1" ? ("task" in options ? options.task : TASK) : undefined),
    access: (task) => { served.push(task); return vault; },
    ask: async (build, signal) => {
      const shown = build();
      asked.push(shown);
      return (options.answer ?? (async () => ({ value: { scope: "once" } })))(shown, signal);
    },
    commandEnvironment: () => ({ PATH: "/worker/bin", PICKY_TASK_WORKER: "1" }),
    questionSessionId: "picky",
    runCommand: async (run) => { runs.push(run); return { exitCode: 0, output: "wrote narration.mp3\n", truncated: false }; },
    now: () => new Date("2026-11-15T06:00:00.000Z"),
  });
  const worker = calls.open("task-1");
  const call = (tool: string, params: unknown = {}, signal?: AbortSignal, key = worker.key) => calls.call({ taskId: "task-1", key, callId: "toolu_1", tool, params }, signal);
  return { calls, vault, served, asked, runs, worker, call };
}

afterEach(() => { vi.useRealTimers(); });

describe("who may call", () => {
  it("refuses a wrong key, a Task this daemon does not have, and a worker that has ended, without reaching the Vault", async () => {
    const { calls, vault, worker, call } = setup();
    await expect(call("vault_list", {}, undefined, "not-the-key")).rejects.toBeInstanceOf(TaskVaultRefused);
    await expect(calls.call({ taskId: "task-2", key: worker.key, callId: "c", tool: "vault_list", params: {} })).rejects.toBeInstanceOf(TaskVaultRefused);
    await expect(call("vault_list")).resolves.toContain("Sentry API");

    worker.close();
    await expect(call("vault_list")).rejects.toBeInstanceOf(TaskVaultRefused);
    expect(vault.begins).toEqual([]);
  });

  it("refuses when the Task is gone though its worker still holds a key", async () => {
    const { call } = setup({ task: undefined });
    await expect(call("vault_list")).rejects.toBeInstanceOf(TaskVaultRefused);
  });

  it("gives a new worker process of the same Task a new key, and the old key stops working", async () => {
    const { calls, worker, call } = setup();
    const next = calls.open("task-1");
    expect(next.key).not.toBe(worker.key);
    await expect(call("vault_list")).rejects.toBeInstanceOf(TaskVaultRefused);
    await expect(call("vault_list", {}, undefined, next.key)).resolves.toContain("Sentry API");
    // The first process ending late does not take the second one's key away.
    worker.close();
    await expect(call("vault_list", {}, undefined, next.key)).resolves.toContain("Sentry API");
  });

  it("runs only the three tools a Task has, with arguments that fit them", async () => {
    const { vault, call } = setup();
    await expect(call("vault_browser_fill", { item: "GitHub", pageId: 1, password: "uid-1" })).rejects.toThrow(/not available inside a Task/);
    await expect(call("vault_otp_enroll", { item: "GitHub", pageId: 1 })).rejects.toThrow(/not available inside a Task/);
    await expect(call("vault_http_request", { item: "Sentry API" })).rejects.toThrow(/do not match/);
    await expect(call("vault_run_command", { item: "ElevenLabs", env: 7, command: "env" })).rejects.toThrow(/do not match/);
    expect(vault.begins).toEqual([]);
  });
});

describe("a request", () => {
  it("is made as the main agent for this Task, under a call id of its own, and answers the response text", async () => {
    const { vault, served, call } = setup();
    const text = await call("vault_http_request", request);

    expect(served).toEqual([TASK]);
    expect(vault.begins).toEqual([[VAULT_MAIN_SESSION_ID, { hasUI: true, action: { route: "http", callId: "task-1:toolu_1", ...request } }]]);
    expect(text).toContain('[{"slug":"web"}]');
  });

  it("asks the user in the main conversation, naming the Task, and goes on with the answer", async () => {
    const { vault, asked, call } = setup();
    vault.beginOutcome = { status: "needsApproval", ticketId: "ticket-1", prompt: PROMPT };
    await expect(call("vault_http_request", request)).resolves.toContain('[{"slug":"web"}]');

    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      sessionId: "picky",
      method: "askUserQuestion",
      title: 'Let Picky\'s Task "나레이션 만들기" use "Sentry API"?',
      createdAt: "2026-11-15T06:00:00.000Z",
      presentation: { code: "vaultUseApproval", params: { item: "Sentry API", requesterKind: "main", requesterLabel: "Picky", requesterTask: "나레이션 만들기", scopes: ["once", "always"] } },
      questions: [{ id: "scope", type: "radio", options: [{ value: "once" }, { value: "always" }] }],
    });
    expect(vault.resolves).toEqual([[VAULT_MAIN_SESSION_ID, "ticket-1", "once"]]);
  });

  it("takes a person's no, and a question nobody answered in the item's time, as no answer", async () => {
    const said = setup({ answer: async () => ({ cancelled: true }) });
    said.vault.beginOutcome = { status: "needsApproval", ticketId: "ticket-1", prompt: PROMPT };
    said.vault.resolveOutcome = { status: "denied", reason: "user" };
    await expect(said.call("vault_http_request", request)).resolves.toMatch(/did not allow/);
    expect(said.vault.resolves).toEqual([[VAULT_MAIN_SESSION_ID, "ticket-1", "dismissed"]]);

    vi.useFakeTimers();
    const silent = setup({ answer: (_request, signal) => new Promise((resolve) => { signal!.addEventListener("abort", () => resolve({ cancelled: true })); }) });
    silent.vault.beginOutcome = { status: "needsApproval", ticketId: "ticket-2", prompt: { ...PROMPT, timeoutSeconds: 30 } };
    silent.vault.resolveOutcome = { status: "denied", reason: "timeout" };
    const pending = silent.call("vault_http_request", request);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(silent.vault.resolves).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(pending).resolves.toMatch(/did not answer|not allow/);
    expect(silent.vault.resolves).toEqual([[VAULT_MAIN_SESSION_ID, "ticket-2", "dismissed"]]);
  });

  it("carries that the Task took outside text, so the Host asks for every use", async () => {
    const { served, call } = setup({ task: { ...TASK, external: true } });
    await call("vault_http_request", request);
    expect(served).toEqual([{ ...TASK, external: true }]);
  });
});

describe("a command", () => {
  const params = { item: "ElevenLabs", env: "ELEVENLABS_API_KEY", command: "python3 narrate.py" };

  it("is run by the primary in the Task's folder with the worker's environment, and the worker gets the output and no value", async () => {
    const { vault, runs, call } = setup();
    vault.beginOutcome = { status: "done", command: { env: "ELEVENLABS_API_KEY", value: TOKEN } };
    const text = await call("vault_run_command", params);

    expect(vault.begins).toEqual([[VAULT_MAIN_SESSION_ID, { hasUI: true, action: { route: "command", callId: "task-1:toolu_1", ...params } }]]);
    expect(runs).toMatchObject([{ command: "python3 narrate.py", cwd: "/work/narration", env: { name: "ELEVENLABS_API_KEY", value: TOKEN }, baseEnv: { PATH: "/worker/bin", PICKY_TASK_WORKER: "1" } }]);
    expect(text).toContain("Exit code 0.");
    expect(text).toContain("wrote narration.mp3");
    expect(text).not.toContain(TOKEN);
  });
});

describe("stopping", () => {
  const waiting = (): { outcome: Promise<VaultOutcome>; finish: (outcome: VaultOutcome) => void } => {
    let finish!: (outcome: VaultOutcome) => void;
    const outcome = new Promise<VaultOutcome>((resolve) => { finish = resolve; });
    return { outcome, finish };
  };

  it("tells the Host to stop a use in flight when the worker gave up on the call", async () => {
    const { vault, call } = setup();
    const hold = waiting();
    vault.beginOutcome = hold.outcome;
    const gaveUp = new AbortController();
    const pending = call("vault_http_request", request, gaveUp.signal);
    await vi.waitFor(() => expect(vault.begins).toHaveLength(1));

    gaveUp.abort();
    await vi.waitFor(() => expect(vault.cancels).toEqual([[VAULT_MAIN_SESSION_ID, "task-1:toolu_1"]]));
    hold.finish({ status: "denied", reason: "cancelled" });
    await expect(pending).resolves.toBeDefined();
  });

  it("stops every use in flight when the worker process ends, and takes its question off the screen", async () => {
    let questionSignal: AbortSignal | undefined;
    const { vault, worker, call } = setup({ answer: (_request, signal) => { questionSignal = signal; return new Promise((resolve) => { signal!.addEventListener("abort", () => resolve({ cancelled: true })); }); } });
    vault.beginOutcome = { status: "needsApproval", ticketId: "ticket-1", prompt: PROMPT };
    vault.resolveOutcome = { status: "denied", reason: "cancelled" };
    const pending = call("vault_http_request", request);
    await vi.waitFor(() => expect(questionSignal).toBeDefined());

    worker.close();
    await pending;
    expect(questionSignal!.aborted).toBe(true);
    expect(vault.cancels).toEqual([[VAULT_MAIN_SESSION_ID, "task-1:toolu_1"]]);
    expect(vault.resolves).toEqual([[VAULT_MAIN_SESSION_ID, "ticket-1", "dismissed"]]);
  });
});
