import { describe, expect, it } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { compareByRecentActivity, pickleListSummary, pickleSummaryWithConversation } from "./pickle-list-summary.js";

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

  it("adds the last lines of the conversation on request: what was said, asked, and failed, without activity or thinking", () => {
    const line = (id: string, kind: string) => ({ id, kind, text: id, createdAt: "2026-05-01T00:00:00.000Z" });
    const messages = [
      line("u1", "user_text"), line("t1", "agent_thinking"), line("a1", "agent_activity"), line("r1", "agent_text"),
      line("s1", "system"), line("q1", "agent_question"), line("c1", "command_receipt"), line("e1", "agent_error"), line("u2", "user_text"),
    ] as unknown as PickyAgentSession["messages"];

    const tail = pickleSummaryWithConversation(session({ messages }), 3);
    expect(tail.messages?.map((message) => message.id)).toEqual(["q1", "e1", "u2"]);
    expect(tail.messageJournalAvailable).toBe(true);
    expect(tail).toMatchObject({ logs: [], tools: [], finalAnswer: "answer" });
    expect(pickleSummaryWithConversation(session({ messages }), 200).messages?.map((message) => message.id)).toEqual(["u1", "r1", "q1", "e1", "u2"]);

    // A session kept without its journal has no lines to give, and says so.
    const unavailable = pickleSummaryWithConversation(session({ messages, messageJournalAvailable: false }), 3);
    expect(unavailable).toMatchObject({ messages: [], messageJournalAvailable: false });
  });

  it("orders by recent activity, newest first", () => {
    const sessions = [session({ id: "a", updatedAt: "2026-05-01T00:00:00.000Z" }), session({ id: "b", updatedAt: "2026-05-03T00:00:00.000Z" }), session({ id: "c", updatedAt: "2026-05-02T00:00:00.000Z" })];
    expect(sessions.sort(compareByRecentActivity).map((entry) => entry.id)).toEqual(["b", "c", "a"]);
  });
});
