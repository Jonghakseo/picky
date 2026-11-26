import { describe, expect, it } from "vitest";
import { registerStatusCommand } from "./status-cli.js";
import { runFakeCli, session, type FakeHandler } from "./__tests__/fake-cli-deps.js";
import { PickyCliServerError } from "./ws-client.js";

const NOW = new Date(2026, 10, 20, 12, 0, 0, 0);
const local = (hours: number, minutes: number) => new Date(2026, 10, 20, hours, minutes).toISOString();

const handlers: Record<string, FakeHandler> = {
  getMainAgentStatus: () => ({ type: "mainAgentStatus", name: "Picky", working: false, tasks: [], decisions: [] }),
  listPickles: () => ({ type: "pickleSessionsSnapshot", sessions: [
    session({ id: "p-1", title: "Deploy", status: "waiting_for_input", unread: true, pendingExtensionUiRequest: { id: "r", sessionId: "p-1", method: "confirm", title: "Ship it?", createdAt: local(11, 0) } }),
    session({ id: "p-2", title: "Audit", status: "running" }),
  ] }),
  listInboxItems: () => ({ type: "inboxCommandResult", items: [] }),
  listAlarms: () => ({ type: "alarmCommandResult", alarms: [{ id: "al-1", message: "Leave", state: "scheduled", fireAt: local(18, 0), createdAt: local(9, 0) }] }),
  listMeetings: () => ({ type: "meetingCommandResult", meetings: [] }),
};

describe("picky status", () => {
  it("asks every part and prints what waits for the user", async () => {
    const result = await runFakeCli(registerStatusCommand, ["status"], handlers, { now: NOW, connection: { appVersion: "0.21.0", startedAt: local(9, 5) } });
    expect(result.frames.map((frame) => frame.type).sort()).toEqual(["getMainAgentStatus", "listAlarms", "listInboxItems", "listMeetings", "listMeetings", "listPickles"]);
    expect(result.frames).toContainEqual({ type: "listInboxItems", state: "new" });
    expect(result.frames).toContainEqual({ type: "listMeetings", upcoming: true, limit: 3 });
    expect(result.out).toBe([
      "Picky 0.21.0, running since 09:05",
      "Main agent Picky: idle",
      "Pickles: 1 running, 1 waiting for you, 1 unread, 0 failed",
      "  p-1\tasks: Ship it?\tDeploy",
      "Inbox: 0 new",
      "Next alarm: 18:00 Leave (al-1)",
      "Meetings: none now or planned",
      "",
    ].join("\n"));
  });

  it("shows a part that failed as unavailable, and fails only when every part does", async () => {
    const down = new PickyCliServerError("primaryUnavailable", "The primary daemon is not reachable.");
    const partial = await runFakeCli(registerStatusCommand, ["status", "--json"], { ...handlers, listInboxItems: () => down }, { now: NOW });
    const report = JSON.parse(partial.out);
    expect(report).toMatchObject({ schemaVersion: 1, unavailable: [{ part: "inbox", reason: "The primary daemon is not reachable." }] });
    expect(report).not.toHaveProperty("inbox");
    expect(report.pickles.needsYou).toEqual([{ id: "p-1", title: "Deploy", status: "waiting_for_input", unread: true, reason: "question", questionTitle: "Ship it?" }]);

    const all = Object.fromEntries(Object.keys(handlers).map((type) => [type, () => down]));
    const none = await runFakeCli(registerStatusCommand, ["status"], all, { now: NOW });
    expect(none.failure?.code).toBe(1);
    expect((await runFakeCli(registerStatusCommand, ["status", "--json"], handlers, { mainAgent: true })).failure?.code).toBe(64);
  });
});
