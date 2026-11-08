import { describe, expect, it } from "vitest";
import type { InboxAgentOperation, InboxAgentResult } from "../domain/inbox.js";
import { DaemonInboxAccess, InboxRequestError } from "./inbox-access.js";

const ITEM = { id: "inbox-1", title: "t", source: { kind: "main" as const }, state: "new" as const, createdAt: "2026-11-02T06:00:00.000Z", updatedAt: "2026-11-02T06:00:00.000Z", attachmentCount: 0, updates: 0, body: "", attachments: [] };

function access(tasks: Record<string, string> = {}) {
  const sent: Array<[string, InboxAgentOperation]> = [];
  const inbox = new DaemonInboxAccess({
    request: async (sessionId, operation): Promise<InboxAgentResult> => { sent.push([sessionId, operation]); return { item: ITEM, replaced: false }; },
    sessionLabel: (sessionId) => (sessionId === "picky" ? "Picky" : `Pickle ${sessionId}`),
    taskLabel: (taskId) => { const title = tasks[taskId]; if (!title) throw new Error("missing"); return title; },
  });
  return { inbox, sent };
}

describe("DaemonInboxAccess", () => {
  it("adds the session's name, and for the main agent the title of the Task it names", async () => {
    const { inbox, sent } = access({ "task-7": "가격 조사" });

    await inbox.post("s-pay", { title: "follow-up" });
    await inbox.post("picky", { title: "result", taskId: "task-7" });

    expect(sent).toEqual([
      ["s-pay", { op: "post", title: "follow-up", sessionLabel: "Pickle s-pay" }],
      ["picky", { op: "post", title: "result", sessionLabel: "Picky", taskId: "task-7", taskLabel: "가격 조사" }],
    ]);
  });

  it("refuses a Task from a Pickle, and a Task the main agent does not have, before asking the Host", async () => {
    const { inbox, sent } = access({ "task-7": "가격 조사" });

    await expect(inbox.post("s-pay", { title: "x", taskId: "task-7" })).rejects.toBeInstanceOf(InboxRequestError);
    await expect(inbox.post("picky", { title: "x", taskId: "task-404" })).rejects.toMatchObject({ code: "reminderInvalid" });
    expect(sent).toEqual([]);
  });
});
