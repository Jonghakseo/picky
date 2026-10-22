import { describe, expect, it } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { compareByRecentActivity, pickleListSummary } from "./pickle-list-summary.js";

const session = (extra: Partial<PickyAgentSession> = {}): PickyAgentSession => ({
  id: "s1", title: "Title", status: "completed", cwd: "/tmp", createdAt: "2026-05-01T00:00:00.000Z", updatedAt: "2026-05-02T00:00:00.000Z",
  lastSummary: "summary", finalAnswer: "answer", archived: true, archivedAt: "2026-05-03T00:00:00.000Z",
  logs: ["a log"], tools: [{ toolCallId: "t1", name: "bash", status: "succeeded" }], artifacts: [], changedFiles: [],
  messages: [{ id: "m1", kind: "user_text", text: "hi", createdAt: "2026-05-01T00:00:00.000Z" }] as unknown as PickyAgentSession["messages"],
  ...extra,
});

describe("a Pickle as the CLI sees it", () => {
  it("drops the journals and says the empty message list is not a journal, and keeps what the CLI prints", () => {
    const summary = pickleListSummary(session());

    expect(summary).toMatchObject({ id: "s1", title: "Title", status: "completed", cwd: "/tmp", lastSummary: "summary", finalAnswer: "answer", archived: true, archivedAt: "2026-05-03T00:00:00.000Z" });
    expect(summary.messages).toEqual([]);
    expect(summary.logs).toEqual([]);
    expect(summary.tools).toEqual([]);
    expect(summary.messageJournalAvailable).toBe(false);
    expect(summary.asyncTasks).toBeUndefined();
  });

  it("orders by recent activity, newest first", () => {
    const sessions = [session({ id: "a", updatedAt: "2026-05-01T00:00:00.000Z" }), session({ id: "b", updatedAt: "2026-05-03T00:00:00.000Z" }), session({ id: "c", updatedAt: "2026-05-02T00:00:00.000Z" })];
    expect(sessions.sort(compareByRecentActivity).map((entry) => entry.id)).toEqual(["b", "c", "a"]);
  });
});
