import { describe, expect, it } from "vitest";
import type { Alarm } from "../features/alarms/schema.js";
import type { MeetingSummary } from "../domain/meeting.js";
import type { PickyExtensionUiRequest } from "../protocol.js";
import { STATUS_PICKLES_SHOWN, summarizeAlarms, summarizeMain, summarizeMeetings, summarizePickles } from "./status-summary.js";
import { session } from "./__tests__/fake-cli-deps.js";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 20, 9, minute)).toISOString();
const question = (id: string): PickyExtensionUiRequest => ({ id: `req-${id}`, sessionId: id, method: "confirm", title: `Deploy ${id}?`, createdAt: at(0) });

describe("summarizePickles", () => {
  it("counts Pickles that are not archived and lists those that need the user: questions, then unseen failures, then other unread", () => {
    const summary = summarizePickles([
      session({ id: "unread-old", status: "completed", unread: true, updatedAt: at(1) }),
      session({ id: "failed-seen", status: "failed", updatedAt: at(2) }),
      session({ id: "failed-new", status: "failed", unread: true, updatedAt: at(3) }),
      session({ id: "asks", status: "waiting_for_input", unread: true, pendingExtensionUiRequest: question("asks"), updatedAt: at(4) }),
      session({ id: "waiting-no-request", status: "waiting_for_input", updatedAt: at(5) }),
      session({ id: "unread-new", status: "completed", unread: true, updatedAt: at(6) }),
      session({ id: "busy", status: "running", updatedAt: at(7) }),
      session({ id: "hidden", status: "failed", unread: true, archived: true, updatedAt: at(8) }),
    ]);
    expect(summary).toMatchObject({ running: 1, waitingForYou: 1, unread: 4, failed: 2 });
    expect(summary.needsYou.map((pickle) => [pickle.id, pickle.reason])).toEqual([
      ["asks", "question"],
      ["failed-new", "failed"],
      ["unread-new", "unread"],
      ["unread-old", "unread"],
    ]);
    expect(summary.needsYou[0]).toMatchObject({ questionTitle: "Deploy asks?" });
  });

  it("shows at most ten", () => {
    const many = Array.from({ length: 14 }, (_, index) => session({ id: `p-${index}`, status: "completed", unread: true, updatedAt: at(index) }));
    expect(summarizePickles(many).needsYou).toHaveLength(STATUS_PICKLES_SHOWN);
  });
});

describe("summarizeMain, summarizeAlarms, and summarizeMeetings", () => {
  it("counts the main agent's running or waiting Tasks and pending hand-off decisions", () => {
    const task = (status: string) => ({ status }) as never;
    const main = summarizeMain({ name: "Picky", working: true, pendingQuestion: { requestId: "r", method: "select", prompt: "Which one?", askedAt: at(0) }, tasks: ["running", "waiting", "succeeded", "queued"].map(task), decisions: [{ state: "pending" }, { state: "pickle" }] as never });
    expect(main).toEqual({ name: "Picky", working: true, question: "Which one?", activeTasks: 3, pendingDecisions: 1 });
  });

  it("keeps ringing and missed alarms and the soonest scheduled one", () => {
    const alarm = (id: string, state: Alarm["state"], minute: number): Alarm => ({ id, message: id, state, fireAt: at(minute), createdAt: at(0) });
    const summary = summarizeAlarms([alarm("later", "scheduled", 30), alarm("rang", "ringing", 1), alarm("soon", "scheduled", 10), alarm("slept", "missed", 2)]);
    expect(summary.attention.map((item) => item.id)).toEqual(["rang", "slept"]);
    expect(summary.next?.id).toBe("soon");
  });

  it("names the meeting that records now and the next planned one that has not ended", () => {
    const meeting = (id: string, status: MeetingSummary["status"], start?: string, end?: string) => ({ id, title: id, status, ...(start ? { event: { title: id, start, ...(end ? { end } : {}), attendees: [], origin: "manual" } } : {}) }) as MeetingSummary;
    const now = new Date(at(20));
    const summary = summarizeMeetings([meeting("done", "ready"), meeting("live", "paused")], [meeting("past", "planned", at(0), at(10)), meeting("next", "planned", at(40)), meeting("soon", "planned", at(30))], now);
    expect(summary).toEqual({ current: { id: "live", title: "live", status: "paused" }, nextPlanned: { id: "soon", title: "soon", status: "planned", start: at(30) } });
  });
});
