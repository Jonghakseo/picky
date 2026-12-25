import { describe, expect, it } from "vitest";
import type { SessionStatus } from "../protocol.js";
import { ASYNC_RESTART_SUMMARY } from "./session-supervisor-projection-policy.js";
import { unreadAfterCommit } from "./session-unread.js";

const state = (status: SessionStatus, unread?: true, archived?: boolean) => ({ status, unread, archived });

const summary = (finalizedCycleId?: string, outcome?: "completed") => ({
  tracking: "ready" as const, activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0,
  attentionCount: 0, workRevision: 1, canReleaseRuntime: false,
  episode: { id: "episode-1", settled: finalizedCycleId !== undefined, ...(finalizedCycleId ? { finalizedCycleId, outcome } : {}) },
});
const restartPlaceholder = (unread?: true) => ({
  status: "blocked" as const, unread, lastSummary: ASYNC_RESTART_SUMMARY, asyncWorkSummary: summary("cycle-1", "completed"),
});

describe("unreadAfterCommit", () => {
  it.each(["completed", "failed", "waiting_for_input"] as const)("marks a session unread when it moves into %s", (status) => {
    expect(unreadAfterCommit(state("running"), state(status))).toBe(true);
  });

  // parity: P23-031
  it("does not mark a completion the user muted, but still marks a failure or a question", () => {
    const muted = (status: SessionStatus) => ({ ...state(status), muteCompletionUnread: true });
    expect(unreadAfterCommit(state("running"), muted("completed"))).toBeUndefined();
    expect(unreadAfterCommit(state("running"), muted("failed"))).toBe(true);
    expect(unreadAfterCommit(state("running"), muted("waiting_for_input"))).toBe(true);
  });

  it("marks a move between two attention statuses, such as an answered question that then fails", () => {
    expect(unreadAfterCommit(state("waiting_for_input"), state("failed"))).toBe(true);
  });

  it("keeps a session read when an unrelated field changes while it stays settled", () => {
    expect(unreadAfterCommit(state("completed"), state("completed"))).toBeUndefined();
  });

  it("keeps the unread mark across commits that do not change the status", () => {
    expect(unreadAfterCommit(state("completed", true), state("completed", true))).toBe(true);
  });

  it("does not set the mark on a commit that stays running, even when the proposal carries one", () => {
    expect(unreadAfterCommit(state("running"), state("running", true))).toBeUndefined();
  });

  it("clears the mark when the session goes back to work", () => {
    expect(unreadAfterCommit(state("completed", true), state("running", true))).toBeUndefined();
    expect(unreadAfterCommit(state("waiting_for_input", true), state("queued", true))).toBeUndefined();
  });

  it("does not mark statuses the user is not asked to look at", () => {
    for (const status of ["queued", "running", "blocked", "cancelled"] as const) {
      expect(unreadAfterCommit(state("running"), state(status))).toBeUndefined();
    }
  });

  it("never leaves an archived session unread, even on the commit that settles it", () => {
    expect(unreadAfterCommit(state("completed", true), state("completed", true, true))).toBeUndefined();
    expect(unreadAfterCommit(state("running"), state("completed", undefined, true))).toBeUndefined();
  });

  it("lets a read mark stay cleared after the user reads a settled session", () => {
    expect(unreadAfterCommit(state("completed", true), state("completed"))).toBeUndefined();
  });

  describe("after a daemon restart", () => {
    it("keeps the saved mark when the restart placeholder resolves to the outcome of the same finished cycle", () => {
      const proposed = { status: "completed" as const, lastSummary: "done", asyncWorkSummary: summary("cycle-1", "completed") };
      expect(unreadAfterCommit(restartPlaceholder(), { ...proposed, unread: undefined })).toBeUndefined();
      expect(unreadAfterCommit(restartPlaceholder(true), { ...proposed, unread: true })).toBe(true);
    });

    it("marks a question that arrives after the restart as a new result", () => {
      const proposed = { status: "waiting_for_input" as const, lastSummary: "ask", asyncWorkSummary: summary("cycle-1", "completed") };
      expect(unreadAfterCommit(restartPlaceholder(), proposed)).toBe(true);
    });

    it("marks a failure when the placeholder had no finished cycle", () => {
      const placeholder = { status: "blocked" as const, lastSummary: ASYNC_RESTART_SUMMARY, asyncWorkSummary: summary() };
      const proposed = { status: "failed" as const, lastSummary: "boom", asyncWorkSummary: summary() };
      expect(unreadAfterCommit(placeholder, proposed)).toBe(true);
    });

    describe("when the episode never recorded the finished cycle", () => {
      // A session saved before the episode carried `finalizedCycleId` still holds the settled cycle.
      const cycle = (cycleId: string) => ({ cycleId, runtimeInstanceId: "runtime-1", phase: "settled" as const, outcome: "completed" as const, controlGeneration: 1 });
      const placeholder = (unread?: true) => ({ status: "blocked" as const, unread, lastSummary: ASYNC_RESTART_SUMMARY, agentCycle: cycle("cycle-1"), asyncWorkSummary: summary() });
      const returned = (patch: object) => ({ status: "completed" as const, lastSummary: "done", agentCycle: cycle("cycle-1"), asyncWorkSummary: summary("cycle-1", "completed"), ...patch });

      it("keeps the saved mark when the placeholder resolves to the same settled cycle's outcome", () => {
        expect(unreadAfterCommit(placeholder(), returned({ unread: undefined }))).toBeUndefined();
        expect(unreadAfterCommit(placeholder(true), returned({ unread: true }))).toBe(true);
      });

      it("still marks a cycle that finished after the restart, a question, and a failure", () => {
        expect(unreadAfterCommit(placeholder(), returned({ agentCycle: cycle("cycle-2"), asyncWorkSummary: summary("cycle-2", "completed") }))).toBe(true);
        expect(unreadAfterCommit(placeholder(), returned({ status: "waiting_for_input" }))).toBe(true);
        expect(unreadAfterCommit(placeholder(), returned({ status: "failed" }))).toBe(true);
      });

      it("marks the session when a placeholder with no finished cycle at all resolves to an answer", () => {
        const bare = { status: "blocked" as const, lastSummary: ASYNC_RESTART_SUMMARY, asyncWorkSummary: summary() };
        expect(unreadAfterCommit(bare, returned({}))).toBe(true);
      });
    });

    it("marks the session unread when the placeholder resolves with a newly finished cycle", () => {
      const proposed = { status: "completed" as const, lastSummary: "done", asyncWorkSummary: summary("cycle-2", "completed") };
      expect(unreadAfterCommit(restartPlaceholder(), proposed)).toBe(true);
    });
  });
});
