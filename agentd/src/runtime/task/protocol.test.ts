import { describe, expect, it } from "vitest";
import {
  buildTaskReport,
  buildWorkerInstructions,
  isRecursiveToolName,
  parseTaskReportDetails,
  parseWorkerControl,
  TASK_REPORT_TOOL,
} from "./protocol.js";

const report = { revision: 2, status: "success", summary: "Did the thing", verification: ["ran the tests"] };

describe("buildTaskReport", () => {
  it("normalizes optional lists and keeps the injected task id", () => {
    expect(buildTaskReport("task-1", report)).toEqual({
      taskId: "task-1",
      revision: 2,
      status: "success",
      summary: "Did the thing",
      artifacts: [],
      verification: ["ran the tests"],
      blockers: [],
    });
  });

  it("rejects a report that cannot be acted on", () => {
    expect(() => buildTaskReport("task-1", { ...report, revision: 0 })).toThrow(/revision/);
    expect(() => buildTaskReport("task-1", { ...report, status: "done" })).toThrow(/status/);
    expect(() => buildTaskReport("task-1", { ...report, summary: "  " })).toThrow(/summary/);
    expect(() => buildTaskReport("task-1", { ...report, blockers: [1] })).toThrow(/blockers/);
  });

  it("accepts a production-code escalation only as a block, so unapproved work cannot be reported as done", () => {
    expect(buildTaskReport("task-1", { ...report, status: "blocked", escalation: "production_code" }).escalation).toBe("production_code");
    expect(() => buildTaskReport("task-1", { ...report, escalation: "production_code" })).toThrow(/requires status blocked/);
    expect(() => buildTaskReport("task-1", { ...report, status: "blocked", escalation: "anything" })).toThrow(/escalation/);
  });
});

describe("parseTaskReportDetails", () => {
  it("accepts only a well-formed report for this task", () => {
    const details = { taskReport: { ...report, taskId: "task-1" } };
    expect(parseTaskReportDetails(details, "task-1")?.revision).toBe(2);
    expect(parseTaskReportDetails(details, "task-2")).toBeUndefined();
  });

  it("ignores anything that is not a report", () => {
    expect(parseTaskReportDetails(undefined, "task-1")).toBeUndefined();
    expect(parseTaskReportDetails({ taskReport: "success" }, "task-1")).toBeUndefined();
    expect(parseTaskReportDetails({ status: "success" }, "task-1")).toBeUndefined();
    expect(parseTaskReportDetails({ taskReport: { taskId: "task-1", revision: 2 } }, "task-1")).toBeUndefined();
  });
});

describe("parseWorkerControl", () => {
  it("reads an activate message", () => {
    expect(parseWorkerControl(' {"op":"activate","revision":4} ')).toEqual({ op: "activate", revision: 4 });
  });

  it("refuses anything else the channel might receive", () => {
    expect(() => parseWorkerControl("not json")).toThrow(/JSON/);
    expect(() => parseWorkerControl('"activate"')).toThrow(/object/);
    expect(() => parseWorkerControl('{"op":"shutdown","revision":1}')).toThrow(/op/);
    expect(() => parseWorkerControl('{"op":"activate","revision":"2"}')).toThrow(/revision/);
  });
});

describe("isRecursiveToolName", () => {
  it("matches delegation tools regardless of case", () => {
    expect(isRecursiveToolName("Task")).toBe(true);
    expect(isRecursiveToolName(" subagent ")).toBe(true);
    expect(isRecursiveToolName("pickle_delegation")).toBe(true);
  });

  it("leaves the worker's own tools alone", () => {
    expect(isRecursiveToolName(TASK_REPORT_TOOL)).toBe(false);
    expect(isRecursiveToolName("task_context")).toBe(false);
    expect(isRecursiveToolName("bash_async")).toBe(false);
  });
});

describe("buildWorkerInstructions", () => {
  it("names the active revision and the report protocol", () => {
    const text = buildWorkerInstructions({ taskId: "task-1", revision: 7, readonly: false });
    expect(text).toContain("revision is 7");
    expect(text).toContain(TASK_REPORT_TOOL);
    expect(text).toContain("Background jobs");
    expect(text).not.toContain("This Task is readonly");
  });

  it("tells the worker which picky CLI commands it may use and that Pickles answer the main assistant", () => {
    const text = buildWorkerInstructions({ taskId: "task-1", revision: 1, readonly: false });
    expect(text).toContain("pickle-followup");
    expect(text).toContain("reports to the main assistant, not to you");
  });

  it("tells the worker to wait for its own background job by ending the turn, not by reporting", () => {
    // Reporting shuts the worker down and stops its jobs, so an early blocked report kills the work.
    const text = buildWorkerInstructions({ taskId: "task-1", revision: 1, readonly: false });
    expect(text).toContain("end your turn with a short status and without calling task_report");
    expect(text).toContain("never report blocked only because it has not finished");
  });

  it("adds the readonly instruction only when the Task is readonly", () => {
    expect(buildWorkerInstructions({ taskId: "task-1", revision: 1, readonly: true })).toContain("not a sandbox");
  });

  it("asks for a production-code escalation unless the user approved the scope as a Task", () => {
    expect(buildWorkerInstructions({ taskId: "task-1", revision: 1, readonly: false })).toContain("escalation production_code");
    const approved = buildWorkerInstructions({ taskId: "task-1", revision: 1, readonly: false, scopeApproved: true });
    expect(approved).toContain("do not stop to ask about a Pickle again");
    expect(approved).not.toContain("escalation production_code");
  });
});
