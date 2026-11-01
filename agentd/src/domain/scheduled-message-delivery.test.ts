import { describe, expect, it } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { deliversScheduledMessageAsUserInput } from "./scheduled-message-delivery.js";

const scheduled = { id: "delay-1", text: "Continue the scheduled work", dueAt: "2026-11-01T06:43:06.000Z", createdAt: "2026-11-01T05:43:06.000Z" };

function session(overrides: Partial<PickyAgentSession> = {}): PickyAgentSession {
  return {
    id: "pickle-1", revision: 0, title: "Pickle", status: "cancelled", cwd: "/tmp/project",
    createdAt: "2026-11-01T05:00:00.000Z", updatedAt: "2026-11-01T05:43:06.000Z",
    logs: [], tools: [], artifacts: [], changedFiles: [], activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    scheduledMessages: [scheduled],
    asyncControl: { controlGeneration: 1, admissionState: "closed", operations: [{ requestId: "stop", operationId: "op-1", outcome: "settled", controlGeneration: 0 }] },
    asyncWorkSummary: { tracking: "ready", activeRootCount: 0, uncertainExecutionCount: 0, pendingCompletionCount: 0, attentionCount: 0, canReleaseRuntime: true, workRevision: 3,
      episode: { id: "cycle-1", settled: true, finalizedCycleId: "cycle-1", outcome: "cancelled" } },
    ...overrides,
  } as PickyAgentSession;
}

describe("which extension prompts Picky delivers as the user's input", () => {
  it.each(["cancelled", "failed"] as const)("delivers a %s Pickle's own scheduled message", (status) => {
    expect(deliversScheduledMessageAsUserInput(session({ status }), scheduled.text)).toBe(true);
  });

  it("delivers it for a Pickle without async tracking fields as well", () => {
    expect(deliversScheduledMessageAsUserInput(session({ asyncControl: undefined, asyncWorkSummary: undefined }), scheduled.text)).toBe(true);
  });

  it.each([
    ["a prompt that is not one of its scheduled messages", session(), "Keep going on your own"],
    ["a Pickle with nothing scheduled", session({ scheduledMessages: [] }), scheduled.text],
    ["a completed Pickle, whose idle admission reopens on its own", session({ status: "completed" }), scheduled.text],
    ["a waiting Pickle", session({ status: "waiting_for_input" }), scheduled.text],
    ["a running Pickle", session({ status: "running" }), scheduled.text],
    ["a blocked Pickle with work it cannot account for", session({ status: "blocked" }), scheduled.text],
    ["an archived Pickle", session({ archived: true }), scheduled.text],
    ["a Pickle whose stop or archive is still settling", session({ asyncControl: { controlGeneration: 1, admissionState: "closing", operations: [{ requestId: "stop", operationId: "op-2", outcome: "accepted", controlGeneration: 1 }] } }), scheduled.text],
    ["a Pickle whose work episode has not settled", session({ asyncWorkSummary: { ...session().asyncWorkSummary!, episode: { id: "cycle-2", settled: false } } }), scheduled.text],
  ])("leaves %s on Pi's path", (_name, candidate, text) => {
    expect(deliversScheduledMessageAsUserInput(candidate, text)).toBe(false);
  });
});
