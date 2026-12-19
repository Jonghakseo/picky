import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScheduledJobInboxAccess } from "./application/inbox-access.js";
import { ScheduledTaskRunner } from "./application/scheduled-tasks.js";
import { runCronJob } from "./cli/cron-job-runner.js";
import { sendCommand } from "./cli/ws-client.js";
import type { InboxAgentOperation, InboxItem } from "./domain/inbox.js";
import { MockRuntime } from "./runtime/mock-runtime.js";
import { TaskInboxCalls } from "./runtime/task/inbox-calls.js";
import { createWorkerWithKey, createWorkerWithVault, MainTaskEvaluationContext } from "./runtime/task/picky-task-runtime.js";
import { ENV_TASK_INBOX_KEY, ENV_TASK_VAULT_KEY } from "./runtime/task/protocol.js";
import { TaskVaultCalls, type TaskVaultTask } from "./runtime/task/vault-calls.js";
import type { EvaluationResult, TaskReport, TaskWorker, WorkerEvents, WorkerInput, WorkerOptions } from "./runtime/task/types.js";
import { AgentdServer } from "./server.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";

/** A worker that starts and then waits to be told what to report, as a real one waits for its model. */
class FakeWorker implements TaskWorker {
  readonly inputs: WorkerInput[] = [];
  stopped = false;
  constructor(readonly options: WorkerOptions, private readonly events: WorkerEvents, readonly env: NodeJS.ProcessEnv = {}) {}
  async start(input: WorkerInput): Promise<void> { this.inputs.push(input); }
  async update(input: WorkerInput): Promise<void> { this.inputs.push(input); }
  async abort(): Promise<void> {}
  async stop(): Promise<boolean> { this.stopped = true; return true; }
  report(summary: string, status: TaskReport["status"] = "success", extra: Partial<Pick<TaskReport, "artifacts" | "verification" | "blockers">> = {}): void {
    this.events.onReport({ taskId: this.options.taskId, revision: this.inputs.at(-1)!.revision, status, summary, artifacts: [], verification: [], blockers: [], ...extra });
  }
}

const BALANCED: EvaluationResult = { tier: "balanced", selection: { provider: "test", model: "balanced", thinking: "medium" } };

/** The main agent's model catalog as Task routing sees it: two Anthropic models with credentials, and a signed-out OpenAI one. */
function mainModels(): MainTaskEvaluationContext {
  const models = [
    { provider: "anthropic", id: "claude-opus-5-5", name: "Claude Opus 5.5" },
    { provider: "anthropic", id: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
    { provider: "openai", id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
  ];
  const signedIn = (provider: string): boolean => provider === "anthropic";
  const evaluation = new MainTaskEvaluationContext();
  evaluation.update({
    model: models[0],
    modelRegistry: {
      getAll: () => [...models],
      find: (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id),
      hasConfiguredAuth: (model: { provider: string }) => signedIn(model.provider),
      getProviderAuthStatus: (provider: string) => ({ configured: signedIn(provider) }),
    },
  } as unknown as Parameters<MainTaskEvaluationContext["update"]>[0]);
  return evaluation;
}

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/**
 * The Cron daemon's side and Picky's side, joined by a real socket: the job runner as the daemon starts it (the arguments, the
 * job's folder, a stop signal) against a primary daemon whose Task workers are fakes the test reports through.
 */
async function fixture(options: { primary?: "tasks" | "noTasks" | "notReady" | "down" } = {}) {
  const root = await mkdtemp(join(tmpdir(), "picky-scheduled-runs-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const primary = options.primary ?? "tasks";
  const workers: FakeWorker[] = [];
  const tiers: Array<string | undefined> = [];
  // The Host's side of the inbox link, as the primary's requests reach it.
  const inboxRequests: Array<[string, InboxAgentOperation]> = [];
  const runnerRef: { current?: ScheduledTaskRunner } = {};
  const models = mainModels();
  const taskInbox = new TaskInboxCalls({
    scheduledJob: (taskId) => runnerRef.current?.jobOfRun(taskId),
    access: (jobId) => new ScheduledJobInboxAccess(jobId, async (sessionId, operation) => {
      inboxRequests.push([sessionId, operation]);
      if (operation.op === "post") return { item: inboxItem({ id: "inbox-9", title: operation.title, source: { kind: "cron", cronJobId: operation.cronJobId!, label: operation.cronJobId! } }), replaced: false };
      return { items: [
        inboxItem({ id: "inbox-1", title: "메일 특이사항 2건", source: { kind: "cron", cronJobId: jobId, label: jobId } }),
        inboxItem({ id: "inbox-2", title: "다른 잡", source: { kind: "cron", cronJobId: "other-job", label: "other-job" } }),
        inboxItem({ id: "inbox-3", title: "Pickle 결과", source: { kind: "pickle", sessionId: "s1" } }),
      ] };
    }),
  });
  // The Vault as the primary serves a worker: the Task it acts for, and the items the main agent may use.
  const vaultServed: TaskVaultTask[] = [];
  const taskVault = new TaskVaultCalls({
    task: (taskId) => {
      const run = runnerRef.current?.runOf(taskId);
      return run ? { title: run.title, cwd: run.cwd, external: false } : undefined;
    },
    access: (task) => {
      vaultServed.push(task);
      return {
        list: async () => [{ name: "Groq API", kind: "token" as const, hosts: ["api.groq.com"], approval: "direct" as const }],
        begin: async () => { throw new Error("not used"); },
        resolve: async () => { throw new Error("not used"); },
        cancel: async () => {},
      };
    },
    ask: async () => ({ cancelled: true }),
    commandEnvironment: () => ({}),
    questionSessionId: "picky",
  });
  const runner = new ScheduledTaskRunner({
    directory: join(root, "scheduled-tasks"),
    // As the daemon makes them: each worker process gets its own Vault and inbox keys.
    createWorker: (workerOptions, events) => createWorkerWithVault(taskVault, workerOptions.taskId, events, (vaultEnv, vaultEvents) =>
      createWorkerWithKey(taskInbox, ENV_TASK_INBOX_KEY, workerOptions.taskId, vaultEvents, (inboxEnv, workerEvents) => {
        const worker = new FakeWorker(workerOptions, workerEvents, { ...vaultEnv, ...inboxEnv });
        workers.push(worker);
        return worker;
      })),
    evaluate: async (record) => { tiers.push(record.tier); return BALANCED; },
    resolveModel: (model) => models.selectionForModel(model),
    ready: () => primary !== "notReady",
    log: () => {},
  });
  runnerRef.current = runner;
  cleanups.push(() => runner.close());
  const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(join(root, "sessions")));
  await supervisor.load();
  const server = new AgentdServer({ port: 0, token: "test-token", supervisor, ...(primary === "noTasks" ? {} : { scheduledTasks: runner, taskInbox, taskVault }) });
  const port = await server.start();
  cleanups.push(() => server.stop());

  /** Starts the runner the way the daemon does for one run of `jobId`, with `--model` for a job the user gave a model. */
  const start = async (jobId: string, prompt = "Back up yesterday's Slack messages.", model?: string) => {
    const runDir = join(root, "agent", "cron", "runs", jobId);
    await mkdir(runDir, { recursive: true });
    const promptFile = join(runDir, `${workers.length}-${Date.now()}.prompt.md`);
    await writeFile(promptFile, prompt);
    const args = ["-p", "--session", join(runDir, "2026-11-16T01-31-50-943Z.session.jsonl"), ...(model ? ["--model", model] : []), `@${promptFile}`];
    const out: string[] = [];
    const err: string[] = [];
    const headless: string[][] = [];
    const stop = new AbortController();
    const exit = runCronJob(args, {
      cwd: join(root, "job-folder"),
      env: {},
      stdout: (text) => { out.push(text); },
      stderr: (text) => { err.push(text); },
      loadConnection: async () => {
        if (primary === "down") throw new Error("no connection file");
        return { url: `ws://127.0.0.1:${port}`, token: "test-token", port, appSupportDir: root };
      },
      send: sendCommand,
      runHeadless: async (headlessArgs) => { headless.push([...headlessArgs]); return 0; },
      signal: stop.signal,
    });
    return { exit, args, out, err, headless, stop: () => stop.abort() };
  };
  /** The worker of the `index`th run (the first one unless named), once it has been started. */
  const started = async (index = 0): Promise<FakeWorker> => {
    await expect.poll(() => workers.at(index)?.inputs.length ?? 0).toBeGreaterThan(0);
    return workers.at(index)!;
  };
  /** A worker's inbox tool call, as `worker-inbox` sends it on the session endpoint. */
  const callInbox = async (worker: FakeWorker, tool: string, params: unknown, key = worker.env[ENV_TASK_INBOX_KEY] ?? "") => {
    const connection = { url: `ws://127.0.0.1:${port}`, token: "test-token", port, appSupportDir: root };
    return await sendCommand(connection, { type: "runTaskInboxTool", taskId: worker.options.taskId, key, callId: "call-1", tool, params }, {
      matchEvent: (candidate, commandId) => (candidate.type === "taskInboxToolResult" && candidate.commandId === commandId ? candidate : null),
      timeoutMs: 5_000,
    });
  };
  /** A worker's Vault tool call, as `worker-vault` sends it on the session endpoint. */
  const callVault = async (worker: FakeWorker, tool: string, params: unknown) => {
    const connection = { url: `ws://127.0.0.1:${port}`, token: "test-token", port, appSupportDir: root };
    return await sendCommand(connection, { type: "runTaskVaultTool", taskId: worker.options.taskId, key: worker.env[ENV_TASK_VAULT_KEY] ?? "", callId: "call-1", tool, params }, {
      matchEvent: (candidate, commandId) => (candidate.type === "taskVaultToolResult" && candidate.commandId === commandId ? candidate : null),
      timeoutMs: 5_000,
    });
  };
  return { root, start, started, workers, tiers, inboxRequests, callInbox, callVault, vaultServed };
}

function inboxItem(overrides: Partial<InboxItem> & Pick<InboxItem, "id" | "title" | "source">): InboxItem {
  return { state: "new", createdAt: "2026-12-05T00:01:00.000Z", updatedAt: "2026-12-05T00:01:00.000Z", deliveredAt: "2026-12-05T00:01:00.000Z", attachmentCount: 0, updates: 0, body: "", attachments: [], ...overrides };
}

describe("a scheduled job run by the Cron daemon", () => {
  it("runs the prompt in a Task worker in the job's folder, prints the report, and exits 0 on success", async () => {
    const { root, start, started, tiers } = await fixture();
    const run = await start("daily-slack-backup", "Back up yesterday's Slack messages.");

    const worker = await started();
    expect(worker.options).toMatchObject({ cwd: join(root, "job-folder"), readonly: false, scopeApproved: true });
    expect(worker.inputs[0]!.prompt).toContain("Back up yesterday's Slack messages.");
    expect(worker.inputs[0]!.prompt).toContain("daily-slack-backup");
    // No tier is named, so the run uses the user's balanced model.
    expect(tiers).toEqual([undefined]);

    worker.report("42 messages saved.", "success", { artifacts: ["backup/2026-11-15.md"], verification: ["counted the saved file"] });
    expect(await run.exit).toBe(0);
    const stdout = run.out.join("");
    expect(stdout).toContain("reported success");
    expect(stdout).toContain("42 messages saved.");
    expect(stdout).toContain("- backup/2026-11-15.md");
    expect(stdout).toContain("- counted the saved file");
    expect(run.headless).toEqual([]);
    await expect.poll(() => worker.stopped).toBe(true);
  });

  it("exits non-zero with the worker's reason when the report is failed or blocked, and never runs the job a second time", async () => {
    const { start, started } = await fixture();

    const failed = await start("download-stats");
    (await started()).report("The stats API answered 503.", "failed", { blockers: ["stats API unavailable"] });
    expect(await failed.exit).toBe(1);
    expect(failed.out.join("")).toContain("The stats API answered 503.");
    expect(failed.out.join("")).toContain("- stats API unavailable");

    const blocked = await start("download-stats");
    (await started(1)).report("Which channel should this go to?", "blocked", { blockers: ["channel not named"] });
    expect(await blocked.exit).toBe(2);
    expect([...failed.headless, ...blocked.headless]).toEqual([]);
  });

  it("stops the worker when the daemon stops the run, and reports no success", async () => {
    const { start, started } = await fixture();
    const run = await start("weekly-review");
    const worker = await started();

    run.stop();

    expect(await run.exit).not.toBe(0);
    await expect.poll(() => worker.stopped).toBe(true);
    expect(run.headless).toEqual([]);
  });

  it("refuses a second run of a job that is still running, and leaves the first one going", async () => {
    const { start, started, workers } = await fixture();
    const first = await start("daily-slack-backup");
    const worker = await started();

    const second = await start("daily-slack-backup");
    expect(await second.exit).toBe(1);
    expect(second.err.join("")).toContain("busy");
    expect(second.headless).toEqual([]);
    expect(workers).toHaveLength(1);

    worker.report("Saved.");
    expect(await first.exit).toBe(0);
  });

  it("runs two different jobs side by side", async () => {
    const { start, started, workers } = await fixture();
    const backup = await start("daily-slack-backup");
    await started(0);
    const stats = await start("download-stats");
    await started(1);

    workers[1]!.report("Stats written.");
    workers[0]!.report("Backup written.");
    expect(await stats.exit).toBe(0);
    expect(await backup.exit).toBe(0);
    expect(stats.out.join("")).toContain("Stats written.");
    expect(backup.out.join("")).toContain("Backup written.");
  });

  it("runs a job that names its own model on that model and thinking level, not on a level's model", async () => {
    const { start, started, tiers } = await fixture();
    const run = await start("nightly-digest", "Summarize the day.", "anthropic/claude-haiku-5-5:low");

    const worker = await started();
    expect(worker.inputs[0]!.selection).toEqual({ provider: "anthropic", model: "claude-haiku-5-5", thinking: "low" });
    expect(tiers).toEqual([]);

    worker.report("Digest written.");
    expect(await run.exit).toBe(0);
    expect(run.out.join("")).toContain("Digest written.");
    expect(run.headless).toEqual([]);
  });

  it.each([
    ["is not in the catalog", "mistral/le-chat-9", /not one Picky can use/],
    ["names an id its provider does not have", "anthropic/claude-sonnet-9", /not in Picky's model catalog/],
    ["is signed out", "openai/gpt-6.2-sol", /no configured credentials/],
  ])("fails a job whose model %s with the reason in the run log, and runs it on no other model", async (_name, model, reason) => {
    const { start, workers, tiers } = await fixture();
    const run = await start("nightly-digest", "Summarize the day.", model);

    expect(await run.exit).toBe(1);
    const stderr = run.err.join("");
    expect(stderr).toMatch(reason);
    expect(stderr).toContain(model);
    expect(stderr).toContain("cron update nightly-digest --model");
    expect(workers).toEqual([]);
    expect(tiers).toEqual([]);
    expect(run.headless).toEqual([]);
  });

  it.each([
    ["Picky is not running", "down" as const],
    ["the daemon has no Task workers", "noTasks" as const],
    ["the main agent has not reported its model yet", "notReady" as const],
  ])("runs the job as a headless Pi with the same arguments, its model included, when %s, since no Task was started", async (_name, primary) => {
    const { start, workers } = await fixture({ primary });
    const run = await start("daily-slack-backup");
    const withModel = await start("nightly-digest", "Summarize the day.", "anthropic/claude-haiku-5-5:low");

    expect(await run.exit).toBe(0);
    expect(run.headless).toEqual([run.args]);
    expect(run.err.join("")).toContain("headless Pi");
    expect(await withModel.exit).toBe(0);
    expect(withModel.headless).toEqual([withModel.args]);
    expect(withModel.args).toContain("--model");
    expect(workers).toEqual([]);
  });

  it("lets the run post to the inbox as the job, and read only the job's own items, while the run is in flight", async () => {
    const { start, started, inboxRequests, callInbox } = await fixture();
    const run = await start("mail-watch", "Gmail에서 특이사항을 찾아 있으면 inbox_post로 알린다.");
    const worker = await started();

    const listed = await callInbox(worker, "inbox", { action: "list" });
    expect(listed).toMatchObject({ ok: true });
    expect(listed.text).toContain("inbox-1");
    expect(listed.text).not.toContain("inbox-2");
    expect(listed.text).not.toContain("inbox-3");

    const posted = await callInbox(worker, "inbox_post", { title: "메일 특이사항 1건: Google Play 조치 요청", body: "- 기한: 12월 10일", key: "mail-watch" });
    expect(posted).toMatchObject({ ok: true, text: expect.stringContaining("inbox-9") });
    expect(inboxRequests.at(-1)).toEqual(["picky", { op: "post", title: "메일 특이사항 1건: Google Play 조치 요청", body: "- 기한: 12월 10일", key: "mail-watch", cronJobId: "mail-watch" }]);

    // Marking handled is the user's; another key is not this worker's.
    expect(await callInbox(worker, "inbox", { action: "markDone", itemId: "inbox-1" })).toMatchObject({ ok: false });
    expect(await callInbox(worker, "inbox_post", { title: "x" }, "someone-elses-key")).toMatchObject({ ok: false });
    const requestsBefore = inboxRequests.length;

    worker.report("1건 알림.");
    expect(await run.exit).toBe(0);
    // The run is over: its worker no longer speaks for the job.
    expect(await callInbox(worker, "inbox_post", { title: "늦은 알림" })).toMatchObject({ ok: false });
    expect(inboxRequests).toHaveLength(requestsBefore);
  });

  it("lets the run use the Vault as the main agent's Task named after the job, under each item's own rules, until the run ends", async () => {
    const { root, start, started, callVault, vaultServed } = await fixture();
    const run = await start("groq-digest", "Summarize yesterday's notes with Groq.");
    const worker = await started();

    const listed = await callVault(worker, "vault_list", {});
    expect(listed).toMatchObject({ ok: true, text: expect.stringContaining("Groq API") });
    // Never marked as outside text: an item set to direct or notify runs without a question, as the user set it.
    expect(vaultServed).toEqual([{ title: "groq-digest", cwd: join(root, "job-folder"), external: false }]);

    worker.report("Digest saved.");
    expect(await run.exit).toBe(0);
    expect(await callVault(worker, "vault_list", {})).toMatchObject({ ok: false });
  });

  it("leaves any other Pi call alone", async () => {
    const { workers } = await fixture();
    const headless: string[][] = [];
    const exit = await runCronJob(["--mode", "rpc", "--session", "/agent/sessions/a.jsonl"], {
      cwd: "/", env: {}, stdout: () => {}, stderr: () => {},
      loadConnection: async () => { throw new Error("not asked"); },
      send: sendCommand,
      runHeadless: async (args) => { headless.push([...args]); return 7; },
      signal: new AbortController().signal,
    });
    expect(exit).toBe(7);
    expect(headless).toEqual([["--mode", "rpc", "--session", "/agent/sessions/a.jsonl"]]);
    expect(workers).toEqual([]);
  });
});

describe("ScheduledTaskRunner", () => {
  it("stops a run that takes longer than its bound and frees the job for its next run", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-scheduled-tasks-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const workers: FakeWorker[] = [];
    const runner = new ScheduledTaskRunner({
      directory: root,
      createWorker: (workerOptions, events) => { const worker = new FakeWorker(workerOptions, events); workers.push(worker); return worker; },
      evaluate: async () => BALANCED,
      log: () => {},
    });
    cleanups.push(() => runner.close());

    await expect(runner.run({ jobId: "slow-job", prompt: "Work.", cwd: root, timeoutMs: 30 })).rejects.toThrow("did not finish in time");
    await expect.poll(() => workers[0]?.stopped).toBe(true);

    const next = runner.run({ jobId: "slow-job", prompt: "Work.", cwd: root });
    await expect.poll(() => workers[1]?.inputs.length ?? 0).toBe(1);
    workers[1]!.report("Done.");
    expect(await next).toMatchObject({ status: "success", summary: "Done." });
  });
});
