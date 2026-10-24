import { describe, expect, it } from "vitest";
import type { AsyncTask } from "../domain/async-task-contract.js";
import { SubagentInvocationTracker } from "./subagent-invocation-tracker.js";

const root: AsyncTask = {
  sessionId: "session", piSessionId: "pi", runtimeInstanceId: "runtime", providerId: "subagent", providerInstanceId: "provider",
  taskId: "root", rootTaskId: "root", invocationId: "call", kind: "subagent", title: "Worker", execution: "succeeded", presence: "unknown",
  registration: "spawned", grantId: "grant", providerRevision: 3, controlGeneration: 0,
  createdAt: "2026-09-25T00:00:00.000Z", updatedAt: "2026-09-25T00:00:00.000Z",
};
const start = { type: "tool_execution_start", toolCallId: "call", toolName: "subagent", args: { command: "subagent run worker -- Inspect" } };
const end = { type: "tool_execution_end", toolCallId: "call", toolName: "subagent", result: { content: [{ type: "text", text: "Accepted" }] } };

describe("subagent invocation ownership", () => {
  it("keeps a tracked invocation open after tool return and result completion until actual root settlement", () => {
    const tracker = new SubagentInvocationTracker();
    expect(tracker.captureLaunchIntent(start)).toMatchObject({ invocationId: "call" });
    expect(tracker.applyTrackedTasks([root])).toEqual([]);
    expect(tracker.closeInvocationIfSettled(end)).toBeUndefined();
    expect(tracker.applyTrackedTasks([{ ...root, presence: "active" }])).toEqual([]);
    expect(tracker.applyTrackedTasks([{ ...root, presence: "settled" }])).toMatchObject([{ invocationId: "call", completed: true }]);
    expect(tracker.applyTrackedTasks([{ ...root, presence: "settled" }])).toEqual([]);
  });
  it("retains the legacy synchronous tool completion contract when no task claims the invocation", () => {
    const tracker = new SubagentInvocationTracker();
    tracker.captureLaunchIntent(start);
    expect(tracker.closeInvocationIfSettled(end)).toMatchObject({ invocationId: "call", completed: true });
  });

  // The runner kills a child that lingers after it already finished (print mode keeps the process alive), then settles
  // the run with the real exit code. That kill is not an abort, and a run it hit must still end as what it was.
  const diagnostic = (data: Record<string, unknown>) => ({ type: "entry_appended", entry: { type: "custom", customType: "subagent-runner-diagnostic",
    data: { schemaVersion: 1, recordedAt: "2026-09-25T00:10:00.000Z", runId: 4, agent: "worker", ...data } } });

  it.each(["agent_end_fallback_timeout", "terminal_message_fallback_timeout", "session_terminal_message_fallback"])(
    "ends a run the runner killed for lingering (%s) as done when it settled with exit code 0",
    (cause) => {
      const tracker = new SubagentInvocationTracker();
      tracker.captureLaunchIntent(start);
      const updates = [
        diagnostic({ event: "spawn" }),
        diagnostic({ event: "kill_result", cause, signal: "SIGTERM", killSent: true }),
        diagnostic({ event: "settled", code: 0, recordedAt: "2026-09-25T00:10:30.000Z" }),
      ].flatMap((event) => tracker.diagnosticRunUpdateFromPiEvent(event) ?? []);

      expect(updates.map((run) => run.status)).toEqual(["running", "done"]);
      expect(updates.at(-1)).toMatchObject({ status: "done", elapsedMs: 30_000 });
      expect(updates.at(-1)?.errorClass).toBeUndefined();
    },
  );

  it.each(["abort_signal", "context_guard"])("still records a run the runner killed on purpose (%s) as aborted", (cause) => {
    const tracker = new SubagentInvocationTracker();
    tracker.captureLaunchIntent(start);
    tracker.diagnosticRunUpdateFromPiEvent(diagnostic({ event: "spawn" }));
    expect(tracker.diagnosticRunUpdateFromPiEvent(diagnostic({ event: "kill_result", cause, signal: "SIGTERM", killSent: true })))
      .toMatchObject({ status: "error", errorClass: "aborted" });
  });
});
