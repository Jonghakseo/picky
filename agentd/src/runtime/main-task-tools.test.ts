import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { MainTaskService } from "../application/main-task-service.js";
import { createPickleWorktree, findPickleWorktree, removePickleWorktree } from "../application/pickle-worktree.js";
import { delegationChoiceLabels, delegationDecisionIdOf, delegationQuestionId } from "../domain/pickle-delegation-question.js";
import { createMainTaskTool, createPickleDelegationTool } from "./main-task-tools.js";
import { MainTaskEvaluationContext } from "./task/picky-task-runtime.js";
import type { TaskWorker, WorkerEvents, WorkerInput, WorkerOptions } from "./task/types.js";

type ToolResult = { content: Array<{ text: string }>; details: Record<string, unknown>; isError?: boolean };
type Execute = (id: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: undefined, ctx: unknown) => Promise<ToolResult>;

const roots: string[] = [];
const services: MainTaskService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

class Worker implements TaskWorker {
  inputs: WorkerInput[] = [];
  constructor(readonly options: WorkerOptions, readonly events: WorkerEvents) {}
  async start(input: WorkerInput) { this.inputs.push(input); }
  async update(input: WorkerInput) { this.inputs.push(input); }
  async abort() {}
  async stop() { return true; }
}

type AskedForm = { questions: Array<{ id: string }> };
type Answer = unknown | ((signal: AbortSignal | undefined, request: AskedForm) => Promise<unknown>);

/** The answer a client sends for the delegation form: the choice under the form's own question id. */
const choose = (choice: "pickle" | "task") => async (_signal: AbortSignal | undefined, request: AskedForm) => ({ [request.questions[0].id]: choice });

/** A main agent on `claude-sonnet-5-5` whose registry knows and can sign in to every model, and cannot call one. */
function mainAgentEvaluation(): MainTaskEvaluationContext {
  const evaluation = new MainTaskEvaluationContext();
  evaluation.update({
    model: { provider: "anthropic", id: "claude-sonnet-5-5" },
    modelRegistry: { find: (provider: string, id: string) => ({ provider, id }), hasConfiguredAuth: () => true },
  } as unknown as Parameters<MainTaskEvaluationContext["update"]>[0]);
  return evaluation;
}

function setup(answer: Answer, worktreesRoot?: string) {
  const evaluation = mainAgentEvaluation();
  const root = mkdtempSync(path.join(os.tmpdir(), "main-task-tools-"));
  roots.push(root);
  const workers: Worker[] = [];
  const createPickle = vi.fn(async (_request: Record<string, unknown>) => ({ sessionId: "pickle-9" }));
  const service = new MainTaskService({
    directory: root,
    maxConcurrency: 2,
    createWorker: (options, events) => {
      const worker = new Worker(options, events);
      workers.push(worker);
      return worker;
    },
    evaluate: (record, snapshot, signal) => evaluation.evaluate(record, snapshot, signal),
    createPickle,
    defaultCwd: () => root,
    log: () => {},
    ...(worktreesRoot ? { worktrees: { create: (request) => createPickleWorktree(request, { worktreesRoot }), find: findPickleWorktree, remove: removePickleWorktree } } : {}),
  });
  service.attachMainAgent({ currentContext: () => undefined, turnOrigin: () => "user" });
  services.push(service);
  const asked: unknown[] = [];
  const signals: Array<AbortSignal | undefined> = [];
  const ctx = {
    hasUI: true,
    ui: {
      askUserQuestion: async (request: unknown, options?: { signal?: AbortSignal }) => {
        asked.push(request);
        signals.push(options?.signal);
        return typeof answer === "function" ? (answer as (signal: AbortSignal | undefined, request: AskedForm) => Promise<unknown>)(options?.signal, request as AskedForm) : answer;
      },
    },
    sessionManager: { getBranch: () => [] },
  };
  const delegation = createPickleDelegationTool(service).execute as unknown as Execute;
  const task = createMainTaskTool(service, evaluation).execute as unknown as Execute;
  return {
    service, workers, createPickle, asked, signals,
    delegate: (params: Record<string, unknown>) => delegation("call", params, undefined, undefined, ctx),
    delegateAs: (callId: string, params: Record<string, unknown>) => delegation(callId, params, undefined, undefined, ctx),
    task: (params: Record<string, unknown>) => task("call", params, undefined, undefined, ctx),
  };
}

const repo = mkdtempSync(path.join(os.tmpdir(), "main-task-tools-repo-"));
afterAll(() => rmSync(repo, { recursive: true, force: true }));
const ask = { action: "ask", title: "CSV 내보내기", instructions: "Add CSV export to billing", cwd: repo, question: "이 수정은 피클로 맡길까요?" };

describe("pickle_delegation", () => {
  it("offers only Hand to Pickle or Don't hand off, and starts nothing when the form is closed", async () => {
    const { service, workers, createPickle, asked, delegate } = setup(undefined);
    const outcome = await delegate(ask);
    // "Task" is an internal term: the choices are fixed product copy, whatever the model writes.
    expect(asked[0]).toMatchObject({
      questions: [{ type: "radio", prompt: "이 수정은 피클로 맡길까요?", allowOther: false, options: [{ value: "pickle", label: "피클로 맡기기" }, { value: "task", label: "맡기지 않기" }] }],
    });
    // The form names its decision, so a client that draws the decision's card can leave the form out.
    const form = { method: "askUserQuestion", ...(asked[0] as AskedForm) };
    expect(delegationDecisionIdOf(form)).toBe(outcome.details.decisionId);
    expect(form.questions[0].id).toBe(delegationQuestionId(String(outcome.details.decisionId)));
    expect(outcome.details.state).toBe("pending");
    expect(outcome.content[0].text).toContain("stays pending");
    expect(service.listDecisions()).toHaveLength(1);
    expect(createPickle).not.toHaveBeenCalled();
    expect(workers).toHaveLength(0);
  });

  it("creates the Pickle when the user picks it in the form", async () => {
    const { createPickle, delegate } = setup(choose("pickle"));
    const outcome = await delegate(ask);
    expect(outcome.details.state).toBe("pickle");
    expect(outcome.content[0].text).toContain("pickle-9");
    expect(createPickle).toHaveBeenCalledTimes(1);
  });

  it("makes the worktree only after the user picks a Pickle, then starts the Pickle in it", async () => {
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), "main-task-tools-wt-")));
    roots.push(home);
    const gitRepo = path.join(home, "billing");
    execFileSync("git", ["init", "-q", "-b", "main", gitRepo]);
    execFileSync("git", ["-C", gitRepo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
    const worktreesRoot = path.join(home, "worktrees");
    const worktreePath = path.join(worktreesRoot, "billing", "csv");
    let existedWhileAsking: boolean | undefined;
    const { createPickle, delegate } = setup(async (signal: AbortSignal | undefined, request: AskedForm) => {
      existedWhileAsking = existsSync(worktreePath);
      return choose("pickle")(signal, request);
    }, worktreesRoot);

    const outcome = await delegate({ ...ask, cwd: undefined, worktree: { repo: gitRepo, branch: "feat/csv" } });

    expect(existedWhileAsking).toBe(false);
    expect(createPickle.mock.calls[0][0]).toMatchObject({ cwd: worktreePath });
    expect(outcome.content[0].text).toContain(`new worktree ${worktreePath} on branch feat/csv`);
    expect(execFileSync("git", ["-C", worktreePath, "branch", "--show-current"], { encoding: "utf8" }).trim()).toBe("feat/csv");
  });

  it("runs the scope as an approved Task when the user declines the Pickle", async () => {
    const { workers, createPickle, delegate } = setup(choose("task"));
    const outcome = await delegate(ask);
    expect(outcome.details.state).toBe("task");
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    expect(workers[0].options).toMatchObject({ cwd: repo, scopeApproved: true });
    expect(createPickle).not.toHaveBeenCalled();
  });
  // The same question is also a block in Picky's conversation and on a paired phone. An answer
  // there must close the open form; otherwise the form stays up and the main turn waits forever.
  it("closes its open question when the user answers it elsewhere, and reports that answer", async () => {
    const answeredOnlyByClosing = (signal: AbortSignal | undefined) =>
      new Promise((resolve) => signal?.addEventListener("abort", () => resolve(undefined), { once: true }));
    const { service, workers, createPickle, signals, delegate } = setup(answeredOnlyByClosing);
    const outcome = delegate(ask);
    await vi.waitFor(() => expect(service.listDecisions()).toHaveLength(1));

    await service.resolveDecision(service.listDecisions()[0].id, "task", "app");
    const result = await outcome;

    expect(signals[0]?.aborted).toBe(true);
    expect(result.details.state).toBe("task");
    expect(result.content[0].text).toContain("the user chose a Task");
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    expect(createPickle).not.toHaveBeenCalled();
  });
});

describe("pickle_delegation create", () => {
  const request = { action: "create", title: "Sentry 조사", instructions: "Group last week's Sentry errors", cwd: repo, group: "Research" };
  const context = { id: "context-1", source: "voice", capturedAt: "2026-10-08T10:00:00.000Z", transcript: "피클로 만들어줘", screenshots: [], inkMarks: [], warnings: [] };

  it("creates the Pickle for an explicit request without showing a question, and reports its session", async () => {
    const { asked, createPickle, service, delegate } = setup(undefined);
    const outcome = await delegate(request);

    expect(asked).toEqual([]);
    expect(outcome.isError).toBeUndefined();
    expect(outcome.content[0].text).toContain("Created Pickle pickle-9");
    expect(outcome.details).toMatchObject({ state: "pickle", sessionId: "pickle-9" });
    expect(createPickle).toHaveBeenCalledWith(expect.objectContaining({ title: "Sentry 조사", cwd: repo, group: "Research", instructions: "Group last week's Sentry errors" }));
    expect(service.snapshot().decisions[0]).toMatchObject({ state: "pickle", pickle: { state: "created", sessionId: "pickle-9" } });
  });

  it("creates a blank Pickle that runs nothing, and a context-free one without the desktop context", async () => {
    const { createPickle, service, delegate } = setup(undefined);
    service.attachMainAgent({ currentContext: () => context as never, turnOrigin: () => "user" });

    await delegate({ action: "create", empty: true, cwd: repo });
    await delegate({ ...request, context: "none" });

    expect(createPickle.mock.calls[0][0]).toEqual({ empty: true, cwd: repo });
    expect(createPickle.mock.calls[1][0]).not.toHaveProperty("context");
  });

  it("a model retry with a new call ID after a lost response returns the same Pickle", async () => {
    const { createPickle, service, delegateAs } = setup(undefined);
    service.attachMainAgent({ currentContext: () => context as never, turnOrigin: () => "user" });

    const first = await delegateAs("call-1", request);
    const retry = await delegateAs("call-2", request);

    expect(retry.details.decisionId).toBe(first.details.decisionId);
    expect(retry.content[0].text).toContain("Do not create it again");
    expect(createPickle).toHaveBeenCalledTimes(1);
  });

  it("refuses to create from an automatic turn and tells the model to ask instead", async () => {
    const { createPickle, service, delegate } = setup(undefined);
    service.attachMainAgent({ currentContext: () => undefined, turnOrigin: () => "internal" });

    const outcome = await delegate(request);

    expect(outcome.isError).toBe(true);
    expect(outcome.content[0].text).toContain("user's own request");
    expect(createPickle).not.toHaveBeenCalled();
  });

  it("tells the model a failed creation is the user's to retry", async () => {
    const { createPickle, delegate } = setup(undefined);
    createPickle.mockRejectedValueOnce(new Error("Picky app handoff unavailable"));

    const outcome = await delegate(request);

    expect(outcome.details.state).toBe("pickle");
    expect(outcome.content[0].text).toContain("Picky app handoff unavailable");
    expect(outcome.content[0].text).toContain("Do not call create again");
  });
});

describe("delegationChoiceLabels", () => {
  it("uses English choices when the question is not Korean", () => {
    expect(delegationChoiceLabels({ title: "CSV export", question: "Hand this fix to a Pickle?" })).toEqual({ question: "Hand this to a Pickle?", pickle: "Hand to Pickle", task: "Don't hand off" });
    expect(delegationChoiceLabels({ title: "CSV 내보내기" }).task).toBe("맡기지 않기");
  });
});

describe("Task tool", () => {
  it("returns a Task ID at once and reports missing input as a tool error", async () => {
    const { workers, task } = setup(undefined);
    const created = await task({ title: "Pricing", task: "Compare three pricing pages", readonly: true });
    expect(created.isError).toBeUndefined();
    expect(created.details.taskId).toMatch(/^task-/);
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    expect(workers[0].options.readonly).toBe(true);
    expect((await task({ action: "revise", taskId: created.details.taskId })).isError).toBe(true);
    expect((await task({})).isError).toBe(true);
  });

  it("runs the worker on the tier the main agent chose, balanced when it chose none, with no model call to pick it", async () => {
    const { workers, task } = setup(undefined);
    const chosen = await task({ task: "Rename the screenshots by date", tier: "fast" });
    await vi.waitFor(() => expect(workers[0]?.inputs).toHaveLength(1));
    expect(workers[0].inputs[0].selection).toEqual({ provider: "anthropic", model: "claude-haiku-5-5", thinking: "low" });

    await task({ task: "Find why login retries twice" });
    await vi.waitFor(() => expect(workers[1]?.inputs).toHaveLength(1));
    expect(workers[1].inputs[0].selection.model).toBe("claude-sonnet-5-5");

    // A new tier on revise applies to that revision and the ones after it.
    await task({ action: "revise", taskId: chosen.details.taskId, task: "Also dedupe the files", tier: "powerful" });
    await vi.waitFor(() => expect(workers[0].inputs).toHaveLength(2));
    await task({ action: "revise", taskId: chosen.details.taskId, task: "Keep the originals" });
    await vi.waitFor(() => expect(workers[0].inputs).toHaveLength(3));
    expect(workers[0].inputs.slice(1).map((input) => input.selection.model)).toEqual(["claude-opus-5-5", "claude-opus-5-5"]);
  });
});
