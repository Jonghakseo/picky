/**
 * What the phone's background-work footer says, case by case, against the
 * HUD's PickyBackgroundWorkFooterPresentation. No catalog is installed here,
 * so copy shows up as its catalog key.
 */
import { describe, expect, it } from "vitest";

import type { PickyAgentSession } from "@src/protocol";
import { backgroundWorkModel } from "./background-work";

const owner = { sessionId: "s1", piSessionId: "p1", runtimeInstanceId: "r1", providerId: "bash", providerInstanceId: "i1" };
const NOW = Date.parse("2026-10-05T10:00:00.000Z");

function task(taskId: string, overrides: Record<string, unknown> = {}) {
  return {
    ...owner, taskId, rootTaskId: taskId, kind: "bash", title: `task ${taskId}`,
    execution: "running", presence: "active", registration: "spawned",
    providerRevision: 1, controlGeneration: 0,
    createdAt: "2026-10-05T09:58:00.000Z", updatedAt: "2026-10-05T09:59:00.000Z",
    ...overrides,
  };
}

function session(tasks: unknown[] | undefined, summary: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): PickyAgentSession {
  return {
    status: "running",
    agentCycle: { cycleId: "c1", runtimeInstanceId: "r1", phase: "idle", controlGeneration: 0 },
    asyncWorkSummary: {
      tracking: "ready", activeRootCount: 1, pendingCompletionCount: 0, uncertainExecutionCount: 0,
      attentionCount: 0, workRevision: 1, canReleaseRuntime: false, ...summary,
    },
    ...(tasks ? { asyncTasks: tasks, completionTickets: [] } : {}),
    ...extra,
  } as unknown as PickyAgentSession;
}

describe("background work footer", () => {
  // parity: P02-093, P03-183
  it("names a running command with the time since it actually started", () => {
    const model = backgroundWorkModel(session([task("t1", { title: "pnpm test", details: { startedAt: "2026-10-05T09:59:30.000Z" } })]), NOW);
    expect(model?.status).toEqual({ text: "hud.asyncTasks.execution.running.short", state: "running" });
    expect(model?.groups).toMatchObject([{ title: "pnpm test", state: "running", children: [], timing: { kind: "elapsed" } }]);
    // Created two minutes ago but started thirty seconds ago: queue wait is not run time.
    expect(model?.groups[0]?.timing).toEqual({ kind: "elapsed", since: Date.parse("2026-10-05T09:59:30.000Z") });
  });

  // parity: P02-091
  it("lists subagents by agent name, never by the instruction they were given", () => {
    const root = task("g1", { kind: "subagent", title: "group", invocationId: "inv-1", providerId: "subagent" });
    const child = (id: string, runId: number, execution: string) =>
      task(id, { kind: "subagent", rootTaskId: "g1", parentTaskId: "g1", providerId: "subagent", title: "secret delegation prompt", execution, details: { runId } });
    const model = backgroundWorkModel(session(
      [root, child("a", 1, "running"), child("b", 2, "succeeded")],
      {},
      { subagentRuns: [{ runId: 1, agent: "reviewer", task: "x", status: "running", invocationId: "inv-1" }] },
    ), NOW);
    expect(model?.groups[0]?.title).toBe("hud.backgroundWork.subagentGroup");
    expect(model?.groups[0]?.children.map((row) => [row.title, row.state])).toEqual([
      ["reviewer", "running"],
      ["hud.backgroundWork.unnamedAgent", "completed"],
    ]);
  });

  // parity: P23-181
  it("names each state of a task by itself, so none reads as another", () => {
    const states = ["queued", "running", "cancelling", "succeeded", "failed", "cancelled", "interrupted"] as const;
    // Its root still works, so the finished ones are listed too.
    const tasks = [task("root", { title: "Root" }), ...states.map((execution) => task(execution, { rootTaskId: "root", parentTaskId: "root", execution, title: `Title ${execution}` }))];
    const [group] = backgroundWorkModel(session(tasks), NOW)!.groups;
    expect(group!.children.map(({ title, state }) => [title, state])).toEqual([["Title queued", "queued"], ["Title running", "running"], ["Title cancelling", "stopping"], ["Title succeeded", "completed"], ["Title failed", "failed"], ["Title cancelled", "cancelled"], ["Title interrupted", "interrupted"]]);
  });

  // parity: P23-184
  it("tells from the counts alone what runs, what waits to be read, what is uncertain and what needs a look", () => {
    const said = (summary: object) => backgroundWorkModel(session(undefined, { activeRootCount: 0, ...summary }), NOW)?.status.text;
    expect([said({ activeRootCount: 2 }), said({ pendingCompletionCount: 1 }), said({ uncertainExecutionCount: 1 }), said({ attentionCount: 1 }), said({})]).toEqual([
      "hud.asyncTasks.execution.running.short", "hud.asyncTasks.result.pending", "hud.backgroundWork.statusUnknown", "hud.backgroundWork.needsAttention", undefined,
    ]);
  });

  // parity: P02-088
  it("still reports work from the counts when the task list was not sent", () => {
    expect(backgroundWorkModel(session(undefined), NOW)).toEqual({
      groups: [],
      status: { text: "hud.asyncTasks.execution.running.short", state: "running" },
      note: "detailUnavailable",
    });
  });

  // parity: P02-085
  it("shows nothing once all work is settled and delivered", () => {
    const settled = task("t1", { execution: "succeeded", presence: "settled" });
    expect(backgroundWorkModel(session([settled], { activeRootCount: 0 }), NOW)).toBeNull();
  });

  // parity: P02-086
  it("calls out a failed command ahead of the ones still running", () => {
    const model = backgroundWorkModel(session([
      task("t1", { execution: "failed", presence: "active" }),
      task("t2", { createdAt: "2026-10-05T09:57:00.000Z" }),
    ], { attentionCount: 1 }), NOW);
    expect(model?.status).toEqual({ text: "hud.backgroundWork.needsAttention · hud.asyncTasks.execution.running.short", state: "failed" });
  });

  describe("after an interrupted response left a result for a follow-up", () => {
    const delivered = (state: string) => ({ ...owner, completionId: `k-${state}`, rootTaskId: "t1", target: "model", controlGeneration: 0, cycleId: "cycle", state });
    const resumeSession = (state: string, summary: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, tasks: unknown[] | undefined = [task("t1", { execution: "succeeded", presence: "settled" })]) =>
      session(tasks, { activeRootCount: 0, pendingCompletionCount: 1, episode: { id: "episode", finalizedCycleId: "cycle", outcome: "cancelled", settled: false }, ...summary }, {
        status: "waiting_for_input",
        ...(tasks ? { completionTickets: [delivered(state)] } : {}),
        ...extra,
      });

    // parity: P02-095
    it.each(["pending", "submitted", "observed"])("says a %s result awaits resume instead of delivery", (state) => {
      const model = backgroundWorkModel(resumeSession(state), NOW);
      expect(model?.status).toEqual({ text: "hud.asyncTasks.result.awaitingResume", state: "queued" });
      expect(model?.groups[0]?.result).toBe("awaitingResume");
    });

    it("says the same when the task list was omitted", () => {
      expect(backgroundWorkModel(resumeSession("pending", {}, { asyncTasks: undefined, completionTickets: undefined }), NOW)).toEqual({
        groups: [],
        status: { text: "hud.asyncTasks.result.awaitingResume", state: "queued" },
        note: "detailUnavailable",
      });
    });

    it.each([
      ["a follow-up already responding", { status: "running" }, {}],
      ["an open question", { pendingExtensionUiRequest: { id: "q1" } }, {}],
      ["a normally finished response", {}, { episode: { outcome: "completed", settled: false } }],
      ["running work", {}, { activeRootCount: 1 }],
      ["canonical attention", {}, { attentionCount: 1 }],
      ["an uncertain execution", {}, { uncertainExecutionCount: 1 }],
    ] as const)("keeps the ordinary pending label with %s", (_name, extra, summary) => {
      const model = backgroundWorkModel(resumeSession("pending", summary, extra), NOW);
      expect(model?.groups[0]?.result).toBe("pending");
      expect(model?.status.text).not.toContain("awaitingResume");
    });

    it("keeps processing and failed deliveries ahead of the resume wait", () => {
      expect(backgroundWorkModel(resumeSession("processing"), NOW)?.status).toEqual({ text: "hud.asyncTasks.result.processing", state: "running" });
      const failed = backgroundWorkModel(resumeSession("failed", { attentionCount: 1 }), NOW);
      expect(failed?.groups[0]?.result).toBe("failed");
      expect(failed?.status.state).toBe("failed");
    });
  });
});
