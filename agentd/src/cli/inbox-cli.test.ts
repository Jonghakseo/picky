import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildInboxAddCommand, inboxItemIdArgument, InboxCliInputError, inboxStateOption } from "./inbox-cli.js";

const NOW = new Date("2026-11-02T15:00:00+09:00");
const CALLER = { bindingId: "b", sessionId: "s-pay", piSessionId: "p", generation: 0 };

describe("picky inbox-add", () => {
  it("schedules with --in, resolves attachments from the working folder, and names an external caller by --source", () => {
    expect(buildInboxAddCommand("주간 리포트", { in: "1h30m", attach: ["report.csv"], key: " weekly ", source: "weekly-deps" }, { cwd: "/work", now: NOW })).toEqual({
      type: "addInboxItem", title: "주간 리포트", deliverAt: "2026-11-02T07:30:00.000Z", attachments: [resolve("/work/report.csv")], key: "weekly", sourceLabel: "weekly-deps",
    });
  });

  it("sends the caller context from inside a session and drops --source, so the session's daemon names the source", () => {
    const command = buildInboxAddCommand("팔로업", { source: "spoofed" }, { cwd: "/work", now: NOW, callerContext: CALLER });
    expect(command).toEqual({ type: "addInboxItem", title: "팔로업", callerContext: CALLER });
  });

  it("refuses both --at and --in, and a time that already passed", () => {
    expect(() => buildInboxAddCommand("x", { at: "16:00", in: "10m" }, { cwd: "/", now: NOW })).toThrow(InboxCliInputError);
    // Local wall-clock 15:00, so 09:00 has passed in any time zone.
    expect(() => buildInboxAddCommand("x", { at: "09:00" }, { cwd: "/", now: new Date(2026, 10, 2, 15, 0) })).toThrow(InboxCliInputError);
  });
});

describe("inbox arguments", () => {
  it("accepts an id, the link the app copies, the reminder link 0.20.7 copied, and one state filter", () => {
    expect(inboxItemIdArgument("picky://inbox/inbox-1")).toBe("inbox-1");
    expect(inboxItemIdArgument("picky://reminder/reminder-1")).toBe("reminder-1");
    expect(inboxItemIdArgument(" inbox-2 ")).toBe("inbox-2");
    expect(inboxStateOption({ pending: true })).toBe("pending");
    expect(() => inboxStateOption({ new: true, done: true })).toThrow(InboxCliInputError);
  });
});
