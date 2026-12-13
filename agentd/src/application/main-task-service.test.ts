import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { MainTaskService, type MainTaskServiceDependencies, type MainTurnOrigin } from "./main-task-service.js";
import { PickleNotCreatedError } from "../domain/pickle-creation-outcome.js";
import { MainTasksSnapshotSchema } from "../features/main-tasks/schema.js";
import type { PickyContextPacket } from "../protocol.js";
import type { EvaluationResult, TaskReport, TaskWorker, WorkerEvents, WorkerInput, WorkerOptions } from "../runtime/task/types.js";

const roots: string[] = [];
const services: MainTaskService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const choice: EvaluationResult = { tier: "fast", selection: { provider: "test", model: "fast", thinking: "low" } };

class FakeWorker implements TaskWorker {
  inputs: WorkerInput[] = [];
  stopped = false;
  constructor(readonly options: WorkerOptions, readonly events: WorkerEvents) {}
  async start(input: WorkerInput) { this.inputs.push(input); }
  async update(input: WorkerInput) { this.inputs.push(input); }
  async abort() {}
  async stop() { this.stopped = true; return true; }
  report(partial: Partial<TaskReport> = {}) {
    this.events.onReport({
      taskId: this.options.taskId, revision: this.inputs.at(-1)?.revision ?? 1, status: "success",
      summary: "Renamed 12 files", artifacts: ["~/Desktop"], verification: ["Listed the folder"], blockers: [], ...partial,
    });
  }
}

const voiceContext: PickyContextPacket = {
  id: "context-voice-1", source: "voice", capturedAt: "2026-10-08T10:00:00.000Z", transcript: "Rename my desktop screenshots by date",
  activeApp: { name: "Finder" }, screenshots: [{ id: "s1", label: "Main display", path: "/tmp/picky/s1.png" }], inkMarks: [], warnings: [],
};

const folders = mkdtempSync(path.join(os.tmpdir(), "main-task-folders-"));
afterAll(() => rmSync(folders, { recursive: true, force: true }));
const desktop = path.join(folders, "Desktop");
const defaultFolder = path.join(folders, "default");
const product = path.join(folders, "product");
for (const folder of [desktop, defaultFolder, product]) mkdirSync(folder, { recursive: true });

function fixture(options: { root?: string; createPickle?: MainTaskServiceDependencies["createPickle"]; turnOrigin?: () => MainTurnOrigin; worktrees?: MainTaskServiceDependencies["worktrees"] } = {}) {
  const root = options.root ?? mkdtempSync(path.join(os.tmpdir(), "main-task-service-"));
  if (!options.root) roots.push(root);
  const workers: FakeWorker[] = [];
  const createPickle = vi.fn(options.createPickle ?? (async () => ({ sessionId: "pickle-1" })));
  const service = new MainTaskService({
    directory: root,
    maxConcurrency: 4,
    createWorker: (workerOptions, events) => {
      const worker = new FakeWorker(workerOptions, events);
      workers.push(worker);
      return worker;
    },
    evaluate: async () => choice,
    createPickle,
    defaultCwd: () => defaultFolder,
    log: () => {},
    ...(options.worktrees ? { worktrees: options.worktrees } : {}),
  });
  service.attachMainAgent({ currentContext: () => voiceContext, turnOrigin: options.turnOrigin ?? (() => "user") });
  services.push(service);
  const completions = vi.fn();
  service.onCompletionAvailable(completions);
  return { service, workers, createPickle, root, completions };
}

const launched = (workers: FakeWorker[], count: number) =>
  vi.waitFor(() => expect(workers.filter((worker) => worker.inputs.length)).toHaveLength(count));

describe("main Tasks", () => {
  it("runs in the requested folder with the original request and delivers its result once", async () => {
    const { service, workers, completions } = fixture();
    const task = service.createTask({ title: "Screenshots", instruction: "Rename screenshots by date", cwd: desktop });
    await launched(workers, 1);
    expect(workers[0].options.cwd).toBe(desktop);
    expect(workers[0].inputs[0].prompt).toContain("original user request: Rename my desktop screenshots by date");
    expect(workers[0].inputs[0].prompt).toContain("/tmp/picky/s1.png");
    expect(service.getTask(task.id).origin).toMatchObject({ contextId: "context-voice-1", source: "voice" });

    workers[0].report();
    await vi.waitFor(() => expect(completions).toHaveBeenCalledTimes(1));
    const completion = service.nextCompletion();
    expect(completion).toMatchObject({ taskId: task.id, revision: 1, origin: { contextId: "context-voice-1" } });
    expect(completion?.prompt).toContain("Renamed 12 files");
    expect(completion?.prompt).toContain("Listed the folder");
    service.markCompletionDelivered({ taskId: task.id, revision: 1 });
    expect(service.nextCompletion()).toBeUndefined();
  });

  it("starts in the injected default folder when the request names none", async () => {
    const { service, workers } = fixture();
    service.createTask({ instruction: "Summarize the three newest PDFs in Downloads" });
    await launched(workers, 1);
    expect(workers[0].options.cwd).toBe(defaultFolder);
  });

  it("rejects a working folder that does not exist instead of starting a worker there", async () => {
    const { service, workers } = fixture();
    expect(() => service.createTask({ instruction: "Tidy up", cwd: path.join(folders, "missing") })).toThrow(/does not exist/);
    expect(() => service.createTask({ instruction: "Tidy up", cwd: "relative/path" })).toThrow(/absolute path/);
    expect(service.listTasks()).toHaveLength(0);
    expect(workers).toHaveLength(0);
  });

  it("shows the app what can be stopped or resumed", async () => {
    const { service, workers } = fixture();
    const task = service.createTask({ instruction: "Collect pricing pages" });
    await launched(workers, 1);
    expect(service.snapshot().tasks[0]).toMatchObject({ id: task.id, canStop: true, canResume: false });
    await service.stopTask(task.id);
    expect(service.snapshot().tasks[0]).toMatchObject({ id: task.id, status: "cancelled", cleanup: "confirmed", canStop: false, canResume: true });
    await service.resumeTask(task.id);
    await launched(workers, 2);
    expect(workers[1].options.sessionFile).toBe(workers[0].options.sessionFile);
  });
});

describe("Pickle delegation decisions", () => {
  const ask = { title: "CSV export", instructions: "Add CSV export to billing, with tests", cwd: product, question: "Hand this to a Pickle?" };

  it("starts nothing while pending, and keeps pending across a restart", async () => {
    const first = fixture();
    const decision = first.service.createDecision(ask);
    expect(decision.state).toBe("pending");
    expect(first.workers).toHaveLength(0);
    expect(first.createPickle).not.toHaveBeenCalled();
    await first.service.close();

    const restored = fixture({ root: first.root });
    expect(restored.service.getDecision(decision.id).state).toBe("pending");
    expect(restored.service.snapshot().decisions[0]).toMatchObject({ id: decision.id, state: "pending", question: "Hand this to a Pickle?" });
  });

  // The tool opens its question form right after creating the decision; the decision's card must reach clients first.
  it("announces a new pending decision at once, before the question form can open", () => {
    const { service } = fixture();
    const changes: string[][] = [];
    service.onChange((snapshot) => changes.push(snapshot.decisions.map((decision) => `${decision.id}:${decision.state}`)));

    const decision = service.createDecision(ask);

    expect(changes).toEqual([[`${decision.id}:pending`]]);
  });

  it("a declined Pickle runs the same scope as an approved Task, exactly once", async () => {
    const { service, workers } = fixture();
    const decision = service.createDecision(ask);
    const [first, second] = await Promise.all([
      service.resolveDecision(decision.id, "task", "form"),
      service.resolveDecision(decision.id, "task", "app"),
    ]);
    expect(first.taskId).toBeDefined();
    expect(second.taskId).toBe(first.taskId);
    await launched(workers, 1);
    expect(workers).toHaveLength(1);
    expect(workers[0].options).toMatchObject({ cwd: product, scopeApproved: true });
    expect(workers[0].inputs[0].prompt).toContain("Add CSV export to billing");
    await expect(service.resolveDecision(decision.id, "pickle", "app")).rejects.toThrow(/running as a Task/);
  });

  it("an approved Pickle is created once from the stored request, and a failure can be retried", async () => {
    let attempts = 0;
    const { service, createPickle } = fixture({
      createPickle: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("Picky app handoff unavailable");
        return { sessionId: "pickle-7" };
      },
    });
    const decision = service.createDecision(ask);
    const failed = await service.resolveDecision(decision.id, "pickle", "form");
    expect(failed.pickle).toMatchObject({ state: "failed", error: "Picky app handoff unavailable" });
    expect(service.snapshot().decisions[0]).toMatchObject({ id: decision.id, state: "pickle", pickle: { state: "failed" } });

    const created = await service.resolveDecision(decision.id, "pickle", "app");
    const repeated = await service.resolveDecision(decision.id, "pickle", "app");
    expect(created.pickle).toEqual({ state: "created", sessionId: "pickle-7" });
    expect(repeated.pickle?.sessionId).toBe("pickle-7");
    expect(createPickle).toHaveBeenCalledTimes(2);
    expect(createPickle.mock.calls[1][0]).toMatchObject({ title: "CSV export", cwd: product, context: { id: "context-voice-1" } });
  });

  // docs/vault-implementation.md 15: the Vault asks for every use by a Task that took text from outside.
  it("marks a Task the main agent created or instructed in a turn begun from outside text, and keeps the mark", async () => {
    let external = false;
    const { service, workers } = fixture();
    service.attachMainAgent({ currentContext: () => voiceContext, turnOrigin: () => "user", turnExternal: () => external });

    const own = service.createTask({ instruction: "Look up the price list", cwd: product });
    await launched(workers, 1);
    expect(service.getTask(own.id).external).toBeUndefined();

    external = true;
    const fromOutside = service.createTask({ instruction: "Do what the result says", cwd: product });
    expect(service.getTask(fromOutside.id).external).toBe(true);
    await service.reviseTask(own.id, "Also follow the link the result named");
    expect(service.getTask(own.id).external).toBe(true);

    external = false;
    await service.reviseTask(own.id, "And summarize it");
    expect(service.getTask(own.id).external).toBe(true);
  });

  it("only a user-started turn lets the model answer for the user", async () => {
    let origin: MainTurnOrigin = "internal";
    const { service, workers } = fixture({ turnOrigin: () => origin });
    const decision = service.createDecision(ask);
    await expect(service.resolveDecision(decision.id, "task", "model")).rejects.toThrow(/Only the user can answer/);
    expect(service.getDecision(decision.id).state).toBe("pending");
    origin = "user";
    expect((await service.resolveDecision(decision.id, "task", "model")).state).toBe("task");
    await launched(workers, 1);
  });

  it("a Pickle creation cut off by a restart is reported, never silently retried", async () => {
    let release: (() => void) | undefined;
    const first = fixture({ createPickle: () => new Promise((resolve) => { release = () => resolve({ sessionId: "late" }); }) });
    const decision = first.service.createDecision(ask);
    void first.service.resolveDecision(decision.id, "pickle", "form");
    await vi.waitFor(() => expect(first.service.getDecision(decision.id).pickle?.state).toBe("creating"));
    const restored = fixture({ root: first.root });
    expect(restored.service.getDecision(decision.id).pickle).toMatchObject({ state: "failed" });
    expect(restored.createPickle).not.toHaveBeenCalled();
    release?.();
  });
});

describe("Pickles in a new worktree", () => {
  function fakeWorktrees() {
    const created: string[] = [];
    const removed: string[] = [];
    /** Folders `find` still reports; a test deletes one to model a worktree removed by hand. */
    const present = new Set<string>();
    return {
      created,
      removed,
      present,
      port: {
        create: vi.fn(async (request: { repo: string; branch?: string; title?: string }) => {
          const branch = request.branch ?? "csv-export";
          const worktreePath = path.join(folders, "worktrees", branch);
          created.push(worktreePath);
          present.add(worktreePath);
          return { repoRoot: request.repo, path: worktreePath, branch, baseRef: "origin/main", warnings: [] };
        }),
        find: vi.fn(async (args: { repoRoot: string; path: string; branch: string }) => (present.has(args.path) ? { ...args, baseRef: args.branch, warnings: [] } : undefined)),
        remove: vi.fn(async (worktree: { path: string }) => { removed.push(worktree.path); present.delete(worktree.path); }),
      },
    };
  }
  const ask = { title: "CSV export", instructions: "Add CSV export to billing", worktree: { repo: product, branch: "feat/csv" } };

  it("an ask creates no worktree until the user picks a Pickle, then starts the Pickle in it", async () => {
    const worktrees = fakeWorktrees();
    const { service, createPickle } = fixture({ worktrees: worktrees.port });
    const decision = service.createDecision(ask);
    expect(worktrees.created).toEqual([]);

    const resolved = await service.resolveDecision(decision.id, "pickle", "form");

    expect(worktrees.port.create).toHaveBeenCalledWith(expect.objectContaining({ repo: product, branch: "feat/csv", title: "CSV export" }));
    expect(createPickle.mock.calls[0][0]).toMatchObject({ cwd: path.join(folders, "worktrees", "feat/csv") });
    expect(resolved).toMatchObject({ cwd: path.join(folders, "worktrees", "feat/csv"), worktree: { branch: "feat/csv", path: path.join(folders, "worktrees", "feat/csv") } });
    expect(service.snapshot().decisions[0].cwd).toBe(path.join(folders, "worktrees", "feat/csv"));
  });

  it("choosing a Task runs in the repository and makes no worktree", async () => {
    const worktrees = fakeWorktrees();
    const { service, workers } = fixture({ worktrees: worktrees.port });
    const decision = service.createDecision(ask);
    await service.resolveDecision(decision.id, "task", "form");
    await launched(workers, 1);
    expect(workers[0].options).toMatchObject({ cwd: product });
    expect(worktrees.port.create).not.toHaveBeenCalled();
  });

  it("removes the worktree when the Pickle was certainly not created, and a retry makes a fresh one", async () => {
    const worktrees = fakeWorktrees();
    let attempts = 0;
    const { service } = fixture({
      worktrees: worktrees.port,
      createPickle: async () => {
        attempts += 1;
        if (attempts === 1) throw new PickleNotCreatedError("app unavailable");
        return { sessionId: "pickle-wt" };
      },
    });
    const failed = await service.createDirectPickle({ title: "CSV export", instructions: "Add CSV export", worktree: { repo: product } });
    expect(failed.pickle?.state).toBe("failed");
    expect(failed.pickle?.error).toContain("were removed");
    expect(worktrees.removed).toEqual(worktrees.created);

    const retried = await service.resolveDecision(failed.id, "pickle", "app");
    expect(retried.pickle).toEqual({ state: "created", sessionId: "pickle-wt" });
    expect(worktrees.created).toHaveLength(2);
    expect(worktrees.removed).toHaveLength(1);
  });

  it("keeps the worktree when it is unknown whether the Pickle exists, and says where it is", async () => {
    const worktrees = fakeWorktrees();
    const { service } = fixture({
      worktrees: worktrees.port,
      createPickle: async () => { throw new Error("Creating the Pickle timed out"); },
    });
    const failed = await service.createDirectPickle({ title: "CSV export", instructions: "Add CSV export", worktree: { repo: product, branch: "feat/csv" } });

    expect(failed.pickle?.state).toBe("failed");
    expect(worktrees.port.remove).not.toHaveBeenCalled();
    expect(failed.pickle?.error).toContain("timed out");
    expect(failed.pickle?.error).toContain(worktrees.created[0]);
    expect(failed.pickle?.error).toContain("was kept");
  });

  it("a retry after a kept worktree reuses it instead of failing on the existing branch", async () => {
    const worktrees = fakeWorktrees();
    let attempts = 0;
    const { service, createPickle } = fixture({
      worktrees: worktrees.port,
      createPickle: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("Creating the Pickle timed out");
        return { sessionId: "pickle-wt" };
      },
    });
    const failed = await service.createDirectPickle({ title: "CSV export", instructions: "Add CSV export", worktree: { repo: product } });
    expect(failed.worktree?.path).toBe(worktrees.created[0]);

    const retried = await service.resolveDecision(failed.id, "pickle", "app");

    expect(retried.pickle).toEqual({ state: "created", sessionId: "pickle-wt" });
    expect(worktrees.created).toHaveLength(1);
    expect(createPickle.mock.calls[1][0]).toMatchObject({ cwd: worktrees.created[0] });
    expect(retried.cwd).toBe(worktrees.created[0]);
  });

  it("a retry makes a new worktree when the kept one is gone", async () => {
    const worktrees = fakeWorktrees();
    let attempts = 0;
    const { service } = fixture({
      worktrees: worktrees.port,
      createPickle: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("Creating the Pickle timed out");
        return { sessionId: "pickle-wt" };
      },
    });
    const failed = await service.createDirectPickle({ title: "CSV export", instructions: "Add CSV export", worktree: { repo: product, branch: "feat/csv" } });
    worktrees.present.clear();

    const retried = await service.resolveDecision(failed.id, "pickle", "app");

    expect(retried.pickle?.state).toBe("created");
    expect(worktrees.created).toHaveLength(2);
  });

  it("does not remove a reused worktree when the retry is refused", async () => {
    const worktrees = fakeWorktrees();
    let attempts = 0;
    const { service } = fixture({
      worktrees: worktrees.port,
      createPickle: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("Creating the Pickle timed out");
        if (attempts === 2) throw new PickleNotCreatedError("app unavailable");
        return { sessionId: "pickle-wt" };
      },
    });
    const failed = await service.createDirectPickle({ title: "CSV export", instructions: "Add CSV export", worktree: { repo: product } });

    const refused = await service.resolveDecision(failed.id, "pickle", "app");
    expect(refused.pickle?.state).toBe("failed");
    expect(worktrees.port.remove).not.toHaveBeenCalled();
    expect(refused.pickle?.error).toContain("kept");

    const retried = await service.resolveDecision(failed.id, "pickle", "app");
    expect(retried.pickle?.state).toBe("created");
    expect(worktrees.created).toHaveLength(1);
  });

  it("records the base and fetch warnings so the model can pass them on", async () => {
    const warnings = ["git fetch origin main failed, so the local ref was used: offline"];
    const port = {
      create: vi.fn(async (request: { repo: string; branch?: string }) => ({ repoRoot: request.repo, path: path.join(folders, "worktrees", "wt"), branch: "wt", baseRef: "HEAD", warnings })),
      find: vi.fn(async () => undefined),
      remove: vi.fn(async () => {}),
    };
    const { service } = fixture({ worktrees: port });
    const created = await service.createDirectPickle({ title: "CSV export", instructions: "Add CSV export", worktree: { repo: product } });
    expect(created.worktree).toMatchObject({ baseRef: "HEAD", warnings });
  });

  it("rejects cwd together with worktree, and a worktree for an empty Pickle", async () => {
    const { service, createPickle } = fixture({ worktrees: fakeWorktrees().port });
    await expect(service.createDirectPickle({ title: "x", instructions: "y", cwd: product, worktree: { repo: product } })).rejects.toThrow(/either cwd or worktree/);
    await expect(service.createDirectPickle({ empty: true, worktree: { repo: product } })).rejects.toThrow(/empty Pickle/);
    expect(() => service.createDecision({ ...ask, cwd: product })).toThrow(/either cwd or worktree/);
    await expect(service.createDirectPickle({ title: "x", instructions: "y", worktree: { repo: path.join(folders, "missing") } })).rejects.toThrow(/worktree repository does not exist/);
    expect(createPickle).not.toHaveBeenCalled();
  });
});

describe("direct Pickle creation", () => {
  const direct = { title: "Sentry sweep", instructions: "Group last week's Sentry errors by cause", cwd: product, group: "Research" };

  it("creates the Pickle at once from the user's request, with no question, and keeps the link across a restart", async () => {
    const first = fixture();
    const decision = await first.service.createDirectPickle(direct);

    expect(first.createPickle).toHaveBeenCalledTimes(1);
    expect(first.createPickle.mock.calls[0][0]).toMatchObject({
      title: "Sentry sweep", cwd: product, group: "Research", context: { id: "context-voice-1" },
    });
    expect(first.createPickle.mock.calls[0][0].instructions).toBe("Group last week's Sentry errors by cause");
    expect(decision).toMatchObject({ state: "pickle", pickle: { state: "created", sessionId: "pickle-1" }, origin: { contextId: "context-voice-1", text: voiceContext.transcript } });
    // The conversation sees a handed-over Pickle, never an unanswered question, and no creation internals.
    const [shown] = MainTasksSnapshotSchema.parse(first.service.snapshot()).decisions;
    expect(shown).toMatchObject({ id: decision.id, state: "pickle", pickle: { state: "created", sessionId: "pickle-1" } });
    expect(shown).not.toHaveProperty("requestKey");
    expect(shown.canRunAsTask).toBe(false);
    await first.service.close();

    const restored = fixture({ root: first.root });
    expect(restored.service.snapshot().decisions[0]).toMatchObject({ id: decision.id, pickle: { state: "created", sessionId: "pickle-1" } });
    expect(restored.createPickle).not.toHaveBeenCalled();
  });

  it("an internal turn, such as a Task result, cannot create a Pickle", async () => {
    const { service, createPickle } = fixture({ turnOrigin: () => "internal" });
    await expect(service.createDirectPickle(direct)).rejects.toThrow(/user's own request/);
    expect(createPickle).not.toHaveBeenCalled();
    expect(service.listDecisions()).toHaveLength(0);
  });

  it("a repeated or concurrent request in the same turn returns the same Pickle instead of a second one", async () => {
    const { service, createPickle } = fixture();
    const [first, second] = await Promise.all([service.createDirectPickle(direct), service.createDirectPickle({ ...direct, title: ` ${direct.title} ` })]);
    const third = await service.createDirectPickle(direct);

    expect(second.id).toBe(first.id);
    expect(third.pickle).toEqual({ state: "created", sessionId: "pickle-1" });
    expect(createPickle).toHaveBeenCalledTimes(1);

    // A different request in the same turn is a different Pickle.
    await service.createDirectPickle({ ...direct, title: "Another", instructions: "Review the open pull requests" });
    expect(createPickle).toHaveBeenCalledTimes(2);
  });

  it("a failure is reported once and only the user's retry creates it, with the original options", async () => {
    let attempts = 0;
    const { service, createPickle } = fixture({
      createPickle: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("Picky app handoff unavailable");
        return { sessionId: "pickle-9" };
      },
    });
    const failed = await service.createDirectPickle({ ...direct, contextFree: true });
    expect(failed.pickle).toMatchObject({ state: "failed", error: "Picky app handoff unavailable" });
    expect(service.snapshot().decisions[0]).toMatchObject({ id: failed.id, pickle: { state: "failed" }, canRunAsTask: false });

    // The model repeating the call does not make a second attempt.
    expect((await service.createDirectPickle({ ...direct, contextFree: true })).pickle?.state).toBe("failed");
    expect(createPickle).toHaveBeenCalledTimes(1);

    const retried = await service.resolveDecision(failed.id, "pickle", "app");
    const repeated = await service.resolveDecision(failed.id, "pickle", "app");
    expect(retried.pickle).toEqual({ state: "created", sessionId: "pickle-9" });
    expect(repeated.pickle?.sessionId).toBe("pickle-9");
    expect(createPickle).toHaveBeenCalledTimes(2);
    expect(createPickle.mock.calls[1][0]).toMatchObject({ title: "Sentry sweep", cwd: product, group: "Research" });
    expect(createPickle.mock.calls[1][0]).not.toHaveProperty("context");
  });

  it("a context-free Pickle gets only its instructions: no desktop context, not even the request text", async () => {
    const first = fixture();
    const decision = await first.service.createDirectPickle({
      ...direct, contextFree: true,
      branch: [{ type: "message", message: { role: "user", content: [{ type: "text", text: "Unrelated private conversation" }] } }],
    });
    expect(first.createPickle.mock.calls[0][0]).not.toHaveProperty("context");
    expect(first.createPickle.mock.calls[0][0].instructions).not.toContain("Rename my desktop screenshots");
    await first.service.close();

    // Nothing the desktop captured was written down for a retry to find.
    const stored = JSON.parse(readFileSync(path.join(first.root, "decisions", `${decision.id}.json`), "utf8")) as Record<string, unknown>;
    expect(stored).not.toHaveProperty("context");
    expect(JSON.stringify(stored)).not.toContain("/tmp/picky/s1.png");
    expect(JSON.stringify(stored)).not.toContain("Unrelated private conversation");
  });

  it("an explicitly empty Pickle is created blank: no title, instructions, or context are sent", async () => {
    const { service, createPickle } = fixture();
    const decision = await service.createDirectPickle({ empty: true, cwd: product, group: "Scratch" });

    expect(createPickle).toHaveBeenCalledTimes(1);
    expect(createPickle.mock.calls[0][0]).toEqual({ empty: true, cwd: product, group: "Scratch" });
    expect(decision.pickle).toEqual({ state: "created", sessionId: "pickle-1" });
    await expect(service.createDirectPickle({ empty: true, instructions: "Do something" })).rejects.toThrow(/takes no instructions/);
    await expect(service.createDirectPickle({ title: "No brief" })).rejects.toThrow(/instructions are required/);
    expect(createPickle).toHaveBeenCalledTimes(1);
  });

  it("rejects a missing folder or a blank group before creating anything", async () => {
    const { service, createPickle } = fixture();
    await expect(service.createDirectPickle({ ...direct, cwd: path.join(folders, "missing") })).rejects.toThrow(/does not exist/);
    await expect(service.createDirectPickle({ ...direct, group: "  " })).rejects.toThrow(/group cannot be empty/);
    expect(createPickle).not.toHaveBeenCalled();
    expect(service.listDecisions()).toHaveLength(0);
  });

  it("the request context travels with the Pickle once and the brief does not repeat it", async () => {
    const { service, createPickle } = fixture();
    await service.createDirectPickle({ title: "Sweep", instructions: "Group the errors" });
    expect(createPickle.mock.calls[0][0].context).toMatchObject({ id: "context-voice-1" });
    expect(createPickle.mock.calls[0][0].instructions).toBe("Group the errors");
  });

  it("a directly requested Pickle cannot be turned into a Task, only retried or cancelled", async () => {
    const { service, workers } = fixture({ createPickle: async () => { throw new Error("unavailable"); } });
    const failed = await service.createDirectPickle(direct);
    await expect(service.resolveDecision(failed.id, "task", "app")).rejects.toThrow(/requested directly/);
    expect((await service.resolveDecision(failed.id, "cancel", "app")).state).toBe("cancelled");
    expect(workers).toHaveLength(0);
  });

  it("an explicit Task handoff stops its worker before starting the Pickle and cannot hand it off twice", async () => {
    const { service, workers, createPickle } = fixture();
    const task = service.createTask({ instruction: "Inspect billing", cwd: product });
    await launched(workers, 1);
    createPickle.mockImplementation(async () => {
      expect(workers[0].stopped).toBe(true);
      return { sessionId: "pickle-takeover" };
    });
    const decision = await service.createDirectPickle({ ...direct, fromTaskId: task.id });
    expect(decision.pickle?.sessionId).toBe("pickle-takeover");
    expect(service.getTask(task.id).handoff?.pickleSessionId).toBe("pickle-takeover");
    expect(createPickle.mock.calls[0][0].instructions).toContain("Inspect billing");
    const repeated = await service.createDirectPickle({ ...direct, title: "Different wording", fromTaskId: task.id });
    expect(repeated.id).toBe(decision.id);
    expect(createPickle).toHaveBeenCalledTimes(1);
  });

  it("an explicit request answers an existing Task handoff instead of creating a parallel decision", async () => {
    const { service, workers, createPickle } = fixture();
    const task = service.createTask({ instruction: "Inspect billing", cwd: product });
    await launched(workers, 1);
    const pending = service.createDecision({ title: "Billing", instructions: "Fix billing", fromTaskId: task.id });
    const resolved = await service.createDirectPickle({ ...direct, fromTaskId: task.id });
    expect(resolved.id).toBe(pending.id);
    expect(resolved.pickle?.sessionId).toBe("pickle-1");
    expect(service.listDecisions()).toHaveLength(1);
    expect(createPickle).toHaveBeenCalledTimes(1);
  });

  it("an approved question can carry a group and leave the desktop context out, like a direct request", async () => {
    const { service, createPickle } = fixture();
    const decision = service.createDecision({ title: "CSV export", instructions: "Add CSV export", cwd: product, group: "Billing", contextFree: true });
    await service.resolveDecision(decision.id, "pickle", "form");
    expect(createPickle.mock.calls[0][0]).toMatchObject({ title: "CSV export", cwd: product, group: "Billing" });
    expect(createPickle.mock.calls[0][0]).not.toHaveProperty("context");
  });
});

describe("Task to Pickle handoff", () => {
  async function escalatedTask() {
    const harness = fixture();
    const task = harness.service.createTask({ title: "Login retry", instruction: "Find why login retries twice", cwd: product });
    await launched(harness.workers, 1);
    harness.workers[0].report({
      status: "blocked", summary: "The retry comes from the auth client.", artifacts: ["src/auth/client.ts"],
      verification: ["Reproduced with the unit tests"], blockers: ["Fix needs a product code change"], escalation: "production_code",
    });
    await vi.waitFor(() => expect(harness.service.getTask(task.id).status).toBe("blocked"));
    expect(harness.service.nextCompletion()?.prompt).toContain(`fromTaskId ${task.id}`);
    return { ...harness, task };
  }

  it("asking twice about the same Task returns the open question instead of a second decision", async () => {
    const { service, task } = await escalatedTask();
    const first = service.createDecision({ title: "Fix login retry", instructions: "Fix the double retry", fromTaskId: task.id });
    const second = service.createDecision({ title: "Fix login retry again", instructions: "Fix it", fromTaskId: task.id });
    expect(second.id).toBe(first.id);
    expect(service.listDecisions()).toHaveLength(1);
  });

  it("offers the question's answers instead of a resume while the user decides", async () => {
    const { service, task } = await escalatedTask();
    const taskView = () => service.snapshot().tasks.find((entry) => entry.id === task.id);
    expect(taskView()).toMatchObject({ status: "blocked", canResume: true });
    const decision = service.createDecision({ title: "Fix login retry", instructions: "Fix the double retry", fromTaskId: task.id });
    expect(taskView()).toMatchObject({ status: "blocked", canResume: false });
    await service.resolveDecision(decision.id, "cancel", "app");
    expect(taskView()).toMatchObject({ status: "blocked", canResume: true });
  });

  it("hands the Task's findings to a new Pickle and closes the Task's own path", async () => {
    const { service, createPickle, task } = await escalatedTask();
    service.markCompletionDelivered({ taskId: task.id, revision: 1 });
    const decision = service.createDecision({ title: "Fix login retry", instructions: "Fix the double retry", fromTaskId: task.id });
    const resolved = await service.resolveDecision(decision.id, "pickle", "form");
    expect(resolved.pickle).toEqual({ state: "created", sessionId: "pickle-1" });
    const instructions = createPickle.mock.calls[0][0].instructions;
    expect(instructions).toContain(`continues Picky Task ${task.id}`);
    expect(instructions).toContain("src/auth/client.ts");
    expect(instructions).toContain("Reproduced with the unit tests");
    expect(instructions).toContain("Fix needs a product code change");
    expect(createPickle.mock.calls[0][0].cwd).toBe(product);
    expect(service.getTask(task.id).handoff).toEqual({ decisionId: decision.id, pickleSessionId: "pickle-1" });
    expect(() => service.createDecision({ title: "Again", instructions: "Again", fromTaskId: task.id })).toThrow(/already handed to Pickle/);
    expect(service.snapshot().tasks.find((entry) => entry.id === task.id)).toMatchObject({ status: "blocked", canResume: false });
    await expect(service.resumeTask(task.id)).rejects.toThrow(/handed to Pickle/);
  });

  it("choosing Task continues the same worker session with the scope approved", async () => {
    const { service, workers, task } = await escalatedTask();
    const decision = service.createDecision({ title: "Fix login retry", instructions: "Fix the double retry", fromTaskId: task.id });
    const resolved = await service.resolveDecision(decision.id, "task", "form");
    expect(resolved).toMatchObject({ state: "task", taskId: task.id });
    await launched(workers, 2);
    expect(workers[1].options).toMatchObject({ sessionFile: workers[0].options.sessionFile, scopeApproved: true });
    expect(workers[1].inputs[0].revision).toBe(2);
    expect(workers[1].inputs[0].prompt).toContain("Production-level code work within this scope is approved");
  });
});

describe("settled Task retention", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = Date.parse("2026-11-20T00:00:00.000Z");
  const old = new Date(now - 31 * DAY).toISOString();
  const recent = new Date(now - 5 * DAY).toISOString();
  const id = (n: number) => `task-0000000${n}-0000-4000-8000-000000000000`;

  function seed(root: string, records: Array<Record<string, unknown>>, decisions: unknown[] = []) {
    writeFileSync(path.join(root, "tasks.json"), JSON.stringify(records.map((record) => ({
      revision: 1, title: "t", cwd: desktop, instructions: ["do it"], readonly: false, createdAt: old, ...record,
    }))));
    for (const record of records) {
      mkdirSync(path.join(root, String(record.id)), { recursive: true });
      writeFileSync(path.join(root, String(record.id), "session.jsonl"), "{}\n");
    }
    writeFileSync(path.join(root, "decisions.json"), JSON.stringify(decisions));
  }

  function open(root: string, purgeSettledTasks: boolean, at = now, extra: Partial<MainTaskServiceDependencies> = {}) {
    const service = new MainTaskService({
      directory: root, maxConcurrency: 4, createWorker: (o, e) => new FakeWorker(o, e), evaluate: async () => choice,
      createPickle: async () => ({ sessionId: "p" }), defaultCwd: () => defaultFolder, log: () => {},
      purgeSettledTasks, now: () => at, ...extra,
    });
    services.push(service);
    return service;
  }

  it("deletes old delivered Tasks with their private folders and keeps anything still owed or referenced", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "main-task-retention-"));
    roots.push(root);
    seed(root, [
      { id: id(1), status: "completed", updatedAt: old, completionDelivered: true },
      { id: id(2), status: "completed", updatedAt: old },
      { id: id(3), status: "interrupted", updatedAt: old, interruptionNotified: false },
      { id: id(4), status: "cancelled", updatedAt: old },
      { id: id(5), status: "failed", updatedAt: recent, completionDelivered: true },
      { id: id(6), status: "blocked", updatedAt: old, completionDelivered: true },
    ], [
      { id: "delegation-00000000-0000-4000-8000-000000000000", state: "pending", title: "x", instructions: "y", createdAt: old, updatedAt: old, fromTaskId: id(6) },
    ]);

    const service = open(root, true);

    // Delivered and old: gone. A user-cancelled Task owes nothing, so it goes too.
    // Undelivered result, unseen interruption, recent, or asked about by a pending decision: kept.
    expect(service.listTasks().map((task) => task.id).sort()).toEqual([id(2), id(3), id(5), id(6)]);
    expect(existsSync(path.join(root, id(1)))).toBe(false);
    expect(existsSync(path.join(root, id(4)))).toBe(false);
    expect(existsSync(path.join(root, id(2), "session.jsonl"))).toBe(true);
  });

  it("hands the transcripts of Tasks it is about to purge to the usage recorder first, and purges once it resolves", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "main-task-retention-"));
    roots.push(root);
    seed(root, [
      { id: id(1), status: "completed", updatedAt: old, completionDelivered: true },
      { id: id(2), status: "completed", updatedAt: recent, completionDelivered: true },
    ]);
    let seenWhileFolderExisted: boolean | undefined;
    const preservePurgedUsage = vi.fn(async (files: readonly string[]) => {
      seenWhileFolderExisted = files.every((file) => existsSync(file));
    });

    const service = open(root, true, now, { preservePurgedUsage });

    expect(preservePurgedUsage).toHaveBeenCalledWith([path.join(root, id(1), "session.jsonl")]);
    await vi.waitFor(() => expect(existsSync(path.join(root, id(1)))).toBe(false));
    expect(seenWhileFolderExisted).toBe(true);
    expect(service.listTasks().map((task) => task.id)).toEqual([id(2)]);
  });

  it("keeps Tasks whose usage could not be recorded until the next start", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "main-task-retention-"));
    roots.push(root);
    seed(root, [{ id: id(1), status: "completed", updatedAt: old, completionDelivered: true }]);
    const log = vi.fn();

    const service = open(root, true, now, { preservePurgedUsage: async () => { throw new Error("disk full"); }, log });

    await vi.waitFor(() => expect(log).toHaveBeenCalledWith("settled main tasks kept, usage not recorded", { error: "disk full" }));
    expect(service.listTasks().map((task) => task.id)).toEqual([id(1)]);
    expect(existsSync(path.join(root, id(1), "session.jsonl"))).toBe(true);
  });

  it("keeps a Task whose stop never confirmed, even when its last update is older than the retention window", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "main-task-retention-"));
    roots.push(root);
    seed(root, [{ id: id(1), status: "stopping", updatedAt: old }]);

    const service = open(root, true);

    expect(service.listTasks()).toMatchObject([{ id: id(1), status: "cancelled", cleanup: "uncertain" }]);
    expect(existsSync(path.join(root, id(1), "session.jsonl"))).toBe(true);
  });

  it("keeps a Task interrupted by a restart resumable for the full window, counted from the restart", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "main-task-retention-"));
    roots.push(root);
    seed(root, [{ id: id(1), status: "running", updatedAt: old }]);

    // First restart: the running Task becomes interrupted and the main agent is told about it.
    const first = open(root, true);
    expect(first.listTasks()).toMatchObject([{ id: id(1), status: "interrupted" }]);
    first.markCompletionDelivered({ taskId: id(1), revision: 1, interruption: true });
    await first.close();

    // The next restart comes a day later: the notice was seen, but the Task is only a day old.
    const second = open(root, true, now + DAY);
    expect(second.listTasks()).toMatchObject([{ id: id(1), status: "interrupted" }]);
    expect(existsSync(path.join(root, id(1), "session.jsonl"))).toBe(true);
    await second.close();

    // Once the window has passed since the interruption, it is finally removed.
    const third = open(root, true, now + 32 * DAY);
    expect(third.listTasks()).toEqual([]);
    expect(existsSync(path.join(root, id(1)))).toBe(false);
  });

  it("counts retention for an old interruption from the moment the main agent is told", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "main-task-retention-"));
    roots.push(root);
    seed(root, [{ id: id(1), status: "interrupted", updatedAt: old, interruptionNotified: false }]);

    const first = open(root, true);
    first.markCompletionDelivered({ taskId: id(1), revision: 1, interruption: true });
    await first.close();

    const second = open(root, true, now + DAY);
    expect(second.listTasks().map((task) => task.id)).toEqual([id(1)]);
  });

  it("keeps every Task when automatic deletion is turned off", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "main-task-retention-"));
    roots.push(root);
    seed(root, [{ id: id(1), status: "completed", updatedAt: old, completionDelivered: true }]);

    const service = open(root, false);

    expect(service.listTasks().map((task) => task.id)).toEqual([id(1)]);
    expect(existsSync(path.join(root, id(1)))).toBe(true);
  });
});
