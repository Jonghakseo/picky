import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EvaluationResult, TaskReport, TaskWorker, WorkerEvents, WorkerInput, WorkerOptions } from "../runtime/task/types.js";
import { MEETING_TASK_RETENTION_MS, MeetingTaskRunner, type MeetingTaskRequest } from "./meeting-tasks.js";

/** A worker that starts and then waits to be told what to report, as a real one waits for its model. */
class FakeWorker implements TaskWorker {
  readonly inputs: WorkerInput[] = [];
  stopped = false;
  constructor(readonly options: WorkerOptions, private readonly events: WorkerEvents) {}
  async start(input: WorkerInput): Promise<void> { this.inputs.push(input); }
  async update(input: WorkerInput): Promise<void> { this.inputs.push(input); }
  async abort(): Promise<void> {}
  async stop(): Promise<boolean> { this.stopped = true; return true; }
  report(summary: string, status: TaskReport["status"] = "success", extra: { blockers?: string[]; artifacts?: string[] } = {}): void {
    this.events.onReport({
      taskId: this.options.taskId, revision: this.inputs.at(-1)!.revision, status, summary, artifacts: extra.artifacts ?? [], verification: [], blockers: extra.blockers ?? [],
    });
  }
}

const FAST: EvaluationResult = { tier: "fast", selection: { provider: "test", model: "fast", thinking: "low" } };
const BRIEFING: MeetingTaskRequest = {
  key: "m_1",
  title: "가격 검토",
  material: "Meeting title: 가격 검토\n\nThe user's memo on this meeting (written by the user):\n- https://www.notion.so/price-plan",
  instruction: "Gather, then write the briefing.",
  revisionInstruction: "The material was updated. Write the briefing again.",
};

const roots: string[] = [];
const runners: MeetingTaskRunner[] = [];
afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.close()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(options: { root?: string; now?: () => number; preserved?: string[][] } = {}) {
  const root = options.root ?? mkdtempSync(path.join(os.tmpdir(), "meeting-tasks-"));
  if (!options.root) roots.push(root);
  const workers: FakeWorker[] = [];
  const tiers: Array<string | undefined> = [];
  const runner = new MeetingTaskRunner({
    directory: root,
    createWorker: (workerOptions, events) => {
      const worker = new FakeWorker(workerOptions, events);
      workers.push(worker);
      return worker;
    },
    evaluate: async (record) => {
      tiers.push(record.tier);
      return FAST;
    },
    ...(options.now ? { now: options.now } : {}),
    ...(options.preserved ? { preservePurgedUsage: async (files: readonly string[]) => { options.preserved!.push([...files]); } } : {}),
    log: () => {},
  });
  runners.push(runner);
  /** The worker whose latest start was for `revision`, once it has been started. */
  const started = async (revision: number, index = -1): Promise<FakeWorker> => {
    await expect.poll(() => workers.at(index)?.inputs.at(-1)?.revision).toBe(revision);
    return workers.at(index)!;
  };
  return { root, runner, workers, tiers, started };
}

describe("MeetingTaskRunner", () => {
  it("runs one read-only Task on the fast tier with the material, and resolves with what the worker reported", async () => {
    const { root, runner, tiers, started } = fixture();
    const run = runner.run(BRIEFING);

    const worker = await started(1);
    expect(worker.options).toMatchObject({ readonly: true, cwd: path.join(root, "workspace") });
    expect(tiers).toEqual(["fast"]);
    const prompt = worker.inputs[0]!.prompt;
    expect(prompt).toContain("Gather, then write the briefing.");
    expect(prompt).toContain("https://www.notion.so/price-plan");

    worker.report("**읽은 자료에서**\n인상 폭 5%", "success", { artifacts: ['{"url":"https://www.notion.so/faq","title":"FAQ","summary":"30일 전 공지"}'] });
    expect(await run).toEqual({ status: "success", summary: "**읽은 자료에서**\n인상 폭 5%", artifacts: ['{"url":"https://www.notion.so/faq","title":"FAQ","summary":"30일 전 공지"}'], blockers: [] });
    await expect.poll(() => worker.stopped).toBe(true);
  });

  it("resolves with a failed or blocked report too, so the caller reads the worker's reason", async () => {
    const { runner, started } = fixture();
    const run = runner.run({ title: "Read a link", material: "Link: https://docs.google.com/document/d/1Qx/edit", instruction: "Read it." });
    (await started(1)).report("Could not open it.", "failed", { blockers: ["no_access: sign-in needed"] });
    expect(await run).toMatchObject({ status: "failed", blockers: ["no_access: sign-in needed"] });
  });

  it("runs a later request with the same key as a new revision of its Task, on the same session with the new material", async () => {
    const { runner, workers, started } = fixture();
    const first = runner.run(BRIEFING);
    (await started(1)).report("첫 브리핑");
    await first;

    const second = runner.run({ ...BRIEFING, material: `${BRIEFING.material}\n- https://example.slack.com/archives/C1/p1` });
    const worker = await started(2);
    expect(workers).toHaveLength(2);
    expect(worker.options.sessionFile).toBe(workers[0]!.options.sessionFile);
    expect(worker.inputs[0]!.prompt).toContain("The material was updated. Write the briefing again.");
    expect(worker.inputs[0]!.prompt).toContain("https://example.slack.com/archives/C1/p1");
    worker.report("둘째 브리핑");
    expect((await second).summary).toBe("둘째 브리핑");
  });

  it("gives every run without a key, and every other key, a Task of its own, side by side", async () => {
    const { runner, workers, started } = fixture();
    const read = { title: "Read a link", material: "Link: https://a.example.com", instruction: "Read it." };
    const one = runner.run(read);
    const two = runner.run(read);
    const other = runner.run({ ...BRIEFING, key: "m_2" });
    await expect.poll(() => workers.length).toBe(3);
    expect(new Set(workers.map((worker) => worker.options.sessionFile)).size).toBe(3);
    for (const [index, worker] of workers.entries()) (await started(1, index)).report(`answer ${workers.indexOf(worker)}`);
    expect((await Promise.all([one, two, other])).map((outcome) => outcome.summary)).toEqual(["answer 0", "answer 1", "answer 2"]);
  });

  it("stops the worker and rejects when the run takes too long, with an error that says so by name, or when it is cancelled", async () => {
    const slow = fixture();
    // The bound is shorter than the poll below, so the expectation is in place before the worker is looked for.
    const late = expect(slow.runner.run({ ...BRIEFING, timeoutMs: 20 })).rejects.toMatchObject({ name: "MeetingTaskTimeoutError" });
    const lateWorker = await slow.started(1);
    await late;
    await expect.poll(() => lateWorker.stopped).toBe(true);

    const { runner, started } = fixture();
    const abort = new AbortController();
    const cancelled = runner.run(BRIEFING, abort.signal);
    const worker = await started(1);
    abort.abort();
    await expect(cancelled).rejects.toThrow("cancelled");
    await expect.poll(() => worker.stopped).toBe(true);
  });

  it("forgets a Task three days after its last run, after its usage is recorded", async () => {
    let now = Date.parse("2026-11-10T00:00:00Z");
    const first = fixture({ now: () => now });
    const run = first.runner.run(BRIEFING);
    (await first.started(1)).report("브리핑");
    await run;
    const sessionFile = first.workers[0]!.options.sessionFile;
    await first.runner.close();

    now += MEETING_TASK_RETENTION_MS + 1;
    const preserved: string[][] = [];
    const later = fixture({ root: first.root, now: () => now, preserved });
    await expect.poll(() => preserved).toEqual([[sessionFile]]);

    // The same key starts over with a new Task.
    const again = later.runner.run(BRIEFING);
    const worker = await later.started(1);
    expect(worker.options.sessionFile).not.toBe(sessionFile);
    worker.report("새 브리핑");
    await again;
  });
});
