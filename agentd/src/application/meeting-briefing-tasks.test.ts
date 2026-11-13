import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EvaluationResult, TaskReport, TaskWorker, WorkerEvents, WorkerInput, WorkerOptions } from "../runtime/task/types.js";
import { BRIEFING_TASK_RETENTION_MS, MeetingBriefingTasks, type MeetingBriefingResearch } from "./meeting-briefing-tasks.js";

/** A worker that starts and then waits to be told what to report, as a real one waits for its model. */
class FakeWorker implements TaskWorker {
  readonly inputs: WorkerInput[] = [];
  stopped = false;
  constructor(readonly options: WorkerOptions, private readonly events: WorkerEvents) {}
  async start(input: WorkerInput): Promise<void> { this.inputs.push(input); }
  async update(input: WorkerInput): Promise<void> { this.inputs.push(input); }
  async abort(): Promise<void> {}
  async stop(): Promise<boolean> { this.stopped = true; return true; }
  report(summary: string, status: TaskReport["status"] = "success", blockers: string[] = []): void {
    this.events.onReport({ taskId: this.options.taskId, revision: this.inputs.at(-1)!.revision, status, summary, artifacts: [], verification: [], blockers });
  }
}

const FAST: EvaluationResult = { tier: "fast", selection: { provider: "test", model: "fast", thinking: "low" } };
const REQUEST: MeetingBriefingResearch = {
  meetingId: "m_1",
  title: "가격 검토",
  material: "Meeting title: 가격 검토\n\nThe user's memo on this meeting (written by the user):\n- https://www.notion.so/price-plan",
  instruction: "Gather, then write the briefing.",
  revisionInstruction: "The material was updated. Write the briefing again.",
};

const roots: string[] = [];
const services: MeetingBriefingTasks[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(options: { root?: string; timeoutMs?: number; now?: () => number; preserved?: string[][] } = {}) {
  const root = options.root ?? mkdtempSync(path.join(os.tmpdir(), "meeting-briefing-tasks-"));
  if (!options.root) roots.push(root);
  const workers: FakeWorker[] = [];
  const tiers: Array<string | undefined> = [];
  const service = new MeetingBriefingTasks({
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
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.preserved ? { preservePurgedUsage: async (files: readonly string[]) => { options.preserved!.push([...files]); } } : {}),
    log: () => {},
  });
  services.push(service);
  /** The worker of the run that is waiting for its model, once it has been started with `revision`. */
  const started = async (revision: number): Promise<FakeWorker> => {
    await expect.poll(() => workers.at(-1)?.inputs.at(-1)?.revision).toBe(revision);
    return workers.at(-1)!;
  };
  return { root, service, workers, tiers, started };
}

describe("MeetingBriefingTasks", () => {
  it("runs one read-only Task on the fast tier with the meeting's material, and resolves to the briefing the worker reported", async () => {
    const { root, service, tiers, started } = fixture();
    const briefing = service.research(REQUEST);

    const worker = await started(1);
    expect(worker.options).toMatchObject({ readonly: true, cwd: path.join(root, "workspace") });
    expect(tiers).toEqual(["fast"]);
    const prompt = worker.inputs[0]!.prompt;
    expect(prompt).toContain("Gather, then write the briefing.");
    expect(prompt).toContain("https://www.notion.so/price-plan");

    worker.report("  **읽은 자료에서**\n인상 폭 5% (가격 인상안)  ");
    expect(await briefing).toBe("**읽은 자료에서**\n인상 폭 5% (가격 인상안)");
    await expect.poll(() => worker.stopped).toBe(true);
  });

  it("runs a later request for the same meeting as a new revision of its Task, on the same session with the new material", async () => {
    const { service, workers, started } = fixture();
    const first = service.research(REQUEST);
    (await started(1)).report("첫 브리핑");
    await first;

    const second = service.research({ ...REQUEST, material: `${REQUEST.material}\n- https://example.slack.com/archives/C1/p1` });
    const worker = await started(2);
    expect(workers).toHaveLength(2);
    expect(worker.options.sessionFile).toBe(workers[0]!.options.sessionFile);
    expect(worker.inputs[0]!.prompt).toContain("The material was updated. Write the briefing again.");
    expect(worker.inputs[0]!.prompt).toContain("https://example.slack.com/archives/C1/p1");
    worker.report("둘째 브리핑");
    expect(await second).toBe("둘째 브리핑");

    // Another meeting is a Task of its own.
    const other = service.research({ ...REQUEST, meetingId: "m_2" });
    const otherWorker = await started(1);
    expect(otherWorker.options.sessionFile).not.toBe(worker.options.sessionFile);
    otherWorker.report("다른 회의");
    await other;
  });

  it("rejects when the worker fails or reports nothing usable, with the worker's reason", async () => {
    const { service, started } = fixture();
    const failed = service.research(REQUEST);
    (await started(1)).report("Notion에 로그인되어 있지 않아요.", "blocked", ["Notion sign-in expired."]);
    await expect(failed).rejects.toThrow("Notion sign-in expired.");
  });

  it("stops the worker and rejects when the run takes too long or the request is cancelled", async () => {
    const slow = fixture({ timeoutMs: 20 });
    // The bound is shorter than the poll below, so the expectation is in place before the worker is looked for.
    const late = expect(slow.service.research(REQUEST)).rejects.toThrow("did not finish in time");
    const lateWorker = await slow.started(1);
    await late;
    await expect.poll(() => lateWorker.stopped).toBe(true);

    const { service, started } = fixture();
    const abort = new AbortController();
    const cancelled = service.research(REQUEST, abort.signal);
    const worker = await started(1);
    abort.abort();
    await expect(cancelled).rejects.toThrow("cancelled");
    await expect.poll(() => worker.stopped).toBe(true);
  });

  it("forgets a meeting's Task three days after its last run, after its usage is recorded", async () => {
    let now = Date.parse("2026-11-10T00:00:00Z");
    const first = fixture({ now: () => now });
    const briefing = first.service.research(REQUEST);
    (await first.started(1)).report("브리핑");
    await briefing;
    const sessionFile = first.workers[0]!.options.sessionFile;
    await first.service.close();

    now += BRIEFING_TASK_RETENTION_MS + 1;
    const preserved: string[][] = [];
    const later = fixture({ root: first.root, now: () => now, preserved });
    await expect.poll(() => preserved).toEqual([[sessionFile]]);

    // The meeting's next briefing starts over with a new Task.
    const again = later.service.research(REQUEST);
    const worker = await later.started(1);
    expect(worker.options.sessionFile).not.toBe(sessionFile);
    worker.report("새 브리핑");
    await again;
  });
});
