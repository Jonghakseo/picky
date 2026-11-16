import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScheduledTaskRunner } from "./application/scheduled-tasks.js";
import { runCronJob } from "./cli/cron-job-runner.js";
import { sendCommand } from "./cli/ws-client.js";
import { MockRuntime } from "./runtime/mock-runtime.js";
import type { EvaluationResult, TaskReport, TaskWorker, WorkerEvents, WorkerInput, WorkerOptions } from "./runtime/task/types.js";
import { AgentdServer } from "./server.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";

/** A worker that starts and then waits to be told what to report, as a real one waits for its model. */
class FakeWorker implements TaskWorker {
  readonly inputs: WorkerInput[] = [];
  stopped = false;
  constructor(readonly options: WorkerOptions, private readonly events: WorkerEvents) {}
  async start(input: WorkerInput): Promise<void> { this.inputs.push(input); }
  async update(input: WorkerInput): Promise<void> { this.inputs.push(input); }
  async abort(): Promise<void> {}
  async stop(): Promise<boolean> { this.stopped = true; return true; }
  report(summary: string, status: TaskReport["status"] = "success", extra: Partial<Pick<TaskReport, "artifacts" | "verification" | "blockers">> = {}): void {
    this.events.onReport({ taskId: this.options.taskId, revision: this.inputs.at(-1)!.revision, status, summary, artifacts: [], verification: [], blockers: [], ...extra });
  }
}

const BALANCED: EvaluationResult = { tier: "balanced", selection: { provider: "test", model: "balanced", thinking: "medium" } };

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
  const runner = new ScheduledTaskRunner({
    directory: join(root, "scheduled-tasks"),
    createWorker: (workerOptions, events) => {
      const worker = new FakeWorker(workerOptions, events);
      workers.push(worker);
      return worker;
    },
    evaluate: async (record) => { tiers.push(record.tier); return BALANCED; },
    ready: () => primary !== "notReady",
    log: () => {},
  });
  cleanups.push(() => runner.close());
  const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(join(root, "sessions")));
  await supervisor.load();
  const server = new AgentdServer({ port: 0, token: "test-token", supervisor, ...(primary === "noTasks" ? {} : { scheduledTasks: runner }) });
  const port = await server.start();
  cleanups.push(() => server.stop());

  /** Starts the runner the way the daemon does for one run of `jobId`. */
  const start = async (jobId: string, prompt = "Back up yesterday's Slack messages.") => {
    const runDir = join(root, "agent", "cron", "runs", jobId);
    await mkdir(runDir, { recursive: true });
    const promptFile = join(runDir, `${workers.length}-${Date.now()}.prompt.md`);
    await writeFile(promptFile, prompt);
    const args = ["-p", "--session", join(runDir, "2026-11-16T01-31-50-943Z.session.jsonl"), `@${promptFile}`];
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
  return { root, start, started, workers, tiers };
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

  it.each([
    ["Picky is not running", "down" as const],
    ["the daemon has no Task workers", "noTasks" as const],
    ["the main agent has not reported its model yet", "notReady" as const],
  ])("runs the job as a headless Pi with the same arguments when %s, since no Task was started", async (_name, primary) => {
    const { start, workers } = await fixture({ primary });
    const run = await start("daily-slack-backup");

    expect(await run.exit).toBe(0);
    expect(run.headless).toEqual([run.args]);
    expect(run.err.join("")).toContain("headless Pi");
    expect(workers).toEqual([]);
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
