/**
 * Where the Picky room shows its Tasks and "hand this to a Pickle?" questions.
 *
 * The rules that matter here are product rules, not layout: a block sits in the
 * turn it started in, right after what Picky said about it; a question the user
 * never answered stays on screen (docs/picky-task-routing-plan.md 3); an
 * answered one stays as a record; a new conversation does not inherit old
 * results. The Mac checks the same cases in PickyTests/PickyMainTaskTests.swift.
 */
import { describe, expect, it } from "vitest";

import type { RemoteMainDelegation, RemoteMainMessage, RemoteMainState, RemoteMainTask } from "@src/remote/protocol";
import {
  mainTimeline,
  taskDetailNoteKey,
  taskDetailSections,
  taskElapsedSince,
  taskElapsedText,
  taskNoteKey,
  taskStatusKey,
  taskTone,
  waitingDecision,
} from "./main-tasks";

const START = Date.parse("2026-10-08T10:00:00.000Z");
const at = (seconds: number): string => new Date(START + seconds * 1000).toISOString();

function task(id: string, createdAt: string, overrides: Partial<RemoteMainTask> = {}): RemoteMainTask {
  return {
    id,
    title: id,
    status: "running",
    readonly: false,
    createdAt,
    updatedAt: createdAt,
    canStop: true,
    canResume: false,
    ...overrides,
  };
}

function decision(id: string, createdAt: string, overrides: Partial<RemoteMainDelegation> = {}): RemoteMainDelegation {
  return {
    id,
    state: "pending",
    title: id,
    instructions: `handle ${id}`,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

function message(id: string, role: RemoteMainMessage["role"], createdAt: string): RemoteMainMessage {
  return { id, role, text: id, createdAt };
}

function keys(main: Partial<RemoteMainState>): string[] {
  return mainTimeline({ messages: [], tasks: [], decisions: [], ...main }).map((entry) => entry.key);
}

describe("Tasks and questions in the Picky room", () => {
  // parity: P23-120
  it("puts a Task right after the reply that announced it", () => {
    expect(keys({
      messages: [message("request", "user", at(0)), message("announcement", "assistant", at(8)), message("result", "assistant", at(300))],
      tasks: [task("report", at(5), { status: "completed", canStop: false })],
    })).toEqual(["request", "announcement", "task-report", "result"]);
  });

  // parity: P23-120
  it("puts a question after what Picky said right before asking", () => {
    expect(keys({
      messages: [
        message("request", "user", at(0)),
        message("announcement", "assistant", at(8)),
        message("explanation", "assistant", at(40)),
        message("after-answer", "assistant", at(60)),
      ],
      tasks: [task("check", at(5), { status: "blocked", canStop: false })],
      decisions: [decision("fix", at(40.1), { state: "pickle", pickle: { state: "created", sessionId: "s1" } })],
    })).toEqual(["request", "announcement", "task-check", "explanation", "decision-fix", "after-answer"]);
  });

  // parity: P23-122
  it("keeps blocks that started in the same moment in the order of their ids", () => {
    const tasks = [task("b", at(5)), task("c", at(5)), task("a", at(5))];
    expect(keys({ messages: [message("request", "user", at(0))], tasks, decisions: [decision("z", at(5))] })).toEqual(["request", "decision-z", "task-a", "task-b", "task-c"]);
  });

  // parity: P23-120
  it("closes the turn while Picky has not replied yet", () => {
    const tasks = [task("rename", at(2))];
    expect(keys({ messages: [message("request", "user", at(0))], tasks })).toEqual(["request", "task-rename"]);
    expect(keys({ messages: [message("request", "user", at(0)), message("next", "user", at(10))], tasks }))
      .toEqual(["request", "task-rename", "next"]);
  });

  // parity: P23-121, P23-123
  it("keeps only open work and waiting questions older than the transcript, at the top", () => {
    expect(keys({
      messages: [message("hello", "user", at(100))],
      tasks: [task("old-done", at(10), { status: "completed", canStop: false }), task("old-running", at(20))],
      decisions: [decision("old-question", at(30)), decision("old-answer", at(40), { state: "task", taskId: "t" })],
    })).toEqual(["task-old-running", "decision-old-question", "hello"]);
  });

  // parity: P23-121
  it("starts a new conversation without earlier results", () => {
    expect(keys({
      tasks: [task("done", at(10), { status: "completed", canStop: false }), task("running", at(20))],
      decisions: [decision("answered", at(30), { state: "cancelled" })],
    })).toEqual(["task-running"]);
  });

  it("points the pinned bar at the newest question still waiting", () => {
    expect(waitingDecision({
      decisions: [
        decision("older", at(10)),
        decision("newer", at(20)),
        decision("answered", at(30), { state: "task", taskId: "t" }),
      ],
    })?.id).toBe("newer");
    expect(waitingDecision({ decisions: [decision("failed", at(5), { state: "pickle", pickle: { state: "failed" } })] })).toBeUndefined();
  });

  it("separates work still going from work that needs a look", () => {
    expect(taskTone(task("t", at(0), { status: "stopping" }))).toBe("running");
    expect(taskTone(task("t", at(0), { status: "blocked" }))).toBe("attention");
    expect(taskTone(task("t", at(0), { status: "interrupted" }))).toBe("attention");
    expect(taskTone(task("t", at(0), { status: "cancelled" }))).toBe("done");
    expect(taskTone(task("t", at(0), { status: "completed" }))).toBe("done");
  });
});

describe("how a Task reads on its block", () => {
  // parity: P23-114, P23-117
  it("shows a blocked Task a Pickle took over as handed off, not as needing input", () => {
    const blocked = task("t", at(0), { status: "blocked", canStop: false });
    expect(taskStatusKey(blocked)).toBe("hub.tasks.status.blocked");
    expect(taskTone(blocked)).toBe("attention");

    const handedOff = { ...blocked, handoffStarted: true as const, handoffSessionId: "s1" };
    expect(taskStatusKey(handedOff)).toBe("hub.tasks.status.handedOff");
    expect(taskTone(handedOff)).toBe("done");
    expect(taskDetailNoteKey(handedOff)).toBe("hub.tasks.note.handoff");
  });

  it("keeps a Task whose Pickle is still being made blocked, and silent about production code", () => {
    const creating = task("t", at(0), {
      status: "blocked",
      canStop: false,
      handoffStarted: true,
      report: { status: "blocked", summary: "", artifacts: [], verification: [], blockers: [], escalation: "production_code" },
    });
    expect(taskStatusKey(creating)).toBe("hub.tasks.status.blocked");
    expect(taskNoteKey(creating)).toBeNull();
  });

  // parity: P23-116
  it("runs the elapsed clock only while the Task works", () => {
    const startedAt = at(0);
    const since = Date.parse(startedAt);
    expect(taskElapsedSince(task("t", at(0), { status: "running", revisionStartedAt: startedAt }))).toBe(since);
    expect(taskElapsedSince(task("t", at(0), { status: "evaluating", revisionStartedAt: startedAt }))).toBe(since);
    expect(taskElapsedSince(task("t", at(0), { status: "waiting", revisionStartedAt: startedAt }))).toBe(since);
    expect(taskElapsedSince(task("t", at(0), { status: "queued", revisionStartedAt: startedAt }))).toBeNull();
    expect(taskElapsedSince(task("t", at(0), { status: "stopping", revisionStartedAt: startedAt }))).toBeNull();
    expect(taskElapsedSince(task("t", at(0), { status: "completed", revisionStartedAt: startedAt }))).toBeNull();
    expect(taskElapsedSince(task("t", at(0), { status: "running" }))).toBeNull();
  });

  // parity: P23-116
  it("writes elapsed time as m:ss, then h:mm:ss from an hour", () => {
    expect(taskElapsedText(START, START + 7_000)).toBe("0:07");
    expect(taskElapsedText(START, START + 65_000)).toBe("1:05");
    expect(taskElapsedText(START, START + 3_599_000)).toBe("59:59");
    expect(taskElapsedText(START, START + 3_661_000)).toBe("1:01:01");
    // A clock behind the daemon's never shows a negative time.
    expect(taskElapsedText(START + 5_000, START)).toBe("0:00");
  });

  // parity: P23-117
  it("adds the one caution line the state word would hide", () => {
    expect(taskNoteKey(task("t", at(0), { status: "cancelled", cleanup: "uncertain" }))).toBe("hub.tasks.note.cleanupUncertain");
    expect(taskNoteKey(task("t", at(0), { status: "cancelled", cleanup: "confirmed" }))).toBeNull();
    expect(taskNoteKey(task("t", at(0), { status: "interrupted" }))).toBe("hub.tasks.note.interrupted");
    expect(taskNoteKey(task("t", at(0), {
      status: "blocked",
      report: { status: "blocked", summary: "", artifacts: [], verification: [], blockers: [], escalation: "production_code" },
    }))).toBe("hub.tasks.note.productionCode");
    expect(taskNoteKey(task("t", at(0), { status: "running" }))).toBeNull();
  });

  // parity: P23-119
  it("lists the details in the Mac's order and says when a report has no artifacts or checks", () => {
    const finished = task("t", at(0), {
      status: "completed",
      cwd: "/work",
      instructions: "정리해 줘",
      report: { status: "success", summary: "끝났어요", artifacts: [], verification: [], blockers: ["남은 일"] },
      error: "경고",
    });
    const sections = taskDetailSections(finished);
    expect(sections.map((section) => section.labelKey)).toEqual([
      "hub.tasks.detail.instructions",
      "hub.tasks.detail.summary",
      "hub.tasks.detail.artifacts",
      "hub.tasks.detail.verification",
      "hub.tasks.detail.blockers",
      "hub.tasks.detail.error",
      "hub.tasks.detail.cwd",
    ]);
    // Nothing run must not read as passed.
    expect(sections.filter((section) => section.lines.length === 0).map((section) => section.emptyKey)).toEqual([
      "hub.tasks.detail.artifacts.none",
      "hub.tasks.detail.verification.none",
    ]);
    expect(sections.at(-1)).toMatchObject({ lines: ["/work"], monospaced: true });
  });

  // parity: P23-118
  it("shows only what a Task still running has: its instruction and folder", () => {
    expect(taskDetailSections(task("t", at(0), { cwd: "/work", instructions: "정리해 줘" })).map((section) => section.labelKey))
      .toEqual(["hub.tasks.detail.instructions", "hub.tasks.detail.cwd"]);
  });
});
