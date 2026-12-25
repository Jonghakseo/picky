import { describe, expect, it } from "vitest";
import type { HostFailure } from "../../../client-core/src/page/protocol";
import { dockMail, firstAlarm, serviceNotice, vaultNotice } from "./notices";
import { insideArea, resizedFrame } from "./Windows";
import { dockMeeting } from "./meetings";
import { MEETING, MEETING_DONE } from "../testing/panels";

const failed = (cause: HostFailure["cause"], more: Partial<HostFailure> = {}) => serviceNotice({ status: "failed", failure: { cause, message: "m", restartAttempts: 2, ...more } });

describe("the service card", () => {
  // parity: P05-193
  it("comes with the second restart, and names the cause and the way out of a failure", () => {
    const restarting = (attempt: number) => serviceNotice({ status: "restarting", attempt, delayMs: 1 })?.kind;
    expect([restarting(1), restarting(2), serviceNotice({ status: "running", pid: 1, port: 2 }), serviceNotice(undefined)]).toEqual([undefined, "restarting", undefined, undefined]);
    expect(failed("portInUse", { port: 17631 })).toMatchObject({ kind: "failed", title: "daemonHealth.portInUse.title", actions: ["retry", "viewLogs"] });
    expect(failed("filesMissing")!.actions[0]).toBe("openDownloadPage");
    // Another app's own Host ends with that app: stopping it here would only have it started again.
    expect([failed("otherHostRunning", { holder: { lifetime: "app" } })!.actions[0], failed("otherHostRunning", { holder: { lifetime: "background" } })!.actions[0]]).toEqual(["retry", "stopOtherHostAndStart"]);
  });
});

describe("rows of the dock", () => {
  // parity: P04-136, P04-141
  it("show the oldest alarm that rings or was missed, and the newest mail", () => {
    const alarm = (id: string, state: string, fireAt: string) => ({ id, message: id, state, fireAt, createdAt: fireAt }) as never;
    expect(firstAlarm({ alarms: [alarm("later", "scheduled", "2026-01-01T00:00:00Z"), alarm("b", "ringing", "2026-01-03T00:00:00Z"), alarm("a", "missed", "2026-01-02T00:00:00Z")] })).toMatchObject({ id: "a", isRinging: false, others: 1 });
    const item = (id: string) => ({ id, title: id, source: { kind: "cli" } }) as never;
    expect(dockMail({ loaded: true, newCount: 5, arrivals: [item("a"), item("b")] }, "Picky")).toMatchObject({ itemId: "b", others: 1 });
    expect(dockMail({ loaded: true, newCount: 5, arrivals: [] }, "Picky")).toBeUndefined();
  });

  // parity: P04-144, P04-147, P04-148, P04-153
  it("say where the meeting is", () => {
    expect(dockMeeting(MEETING)).toMatchObject({ tone: "recording", timer: "23:41", keepsEnd: true, detail: "오늘 안에 보내 드릴게요" });
    const live = MEETING.phase as Extract<typeof MEETING.phase, { kind: "live" }>;
    const tone = (more: Partial<typeof live>) => dockMeeting({ ...MEETING, phase: { ...live, ...more } }).tone;
    expect([tone({ isPaused: true }), tone({ health: "stalled" }), tone({ health: "silent" }), dockMeeting(MEETING_DONE).tone]).toEqual(["neutral", "caution", "warning", "success"]);
  });
});

it("a credential's notice names who asks and what for", () => {
  const use = { id: "v", itemId: "i", itemName: "GitHub", target: "github.com/login", startedAt: "", firesAt: "" };
  expect(vaultNotice({ ...use, requester: { kind: "pickle", sessionId: "s", label: "Fix" }, route: "browser", secrets: ["password"] }).detail).toBe("vault.notice.detail.browser");
  expect(vaultNotice({ ...use, requester: { kind: "main", sessionId: "s" }, route: "browser" }).detail).toBe("vault.notice.detail");
});

describe("a window's frame", () => {
  const area = { width: 1000, height: 700 };
  const from = { x: 100, y: 100, width: 700, height: 500 };
  // parity: P05-199
  it("comes back into a smaller screen", () => {
    expect(insideArea({ x: 900, y: -40, width: 700, height: 900 }, area)).toEqual({ x: 300, y: 0, width: 700, height: 700 });
  });
  it("keeps the edge across from the one that is dragged, also at its smallest", () => {
    const minimum = { width: 620, height: 420 };
    expect(resizedFrame(from, "nw", { x: 200, y: 50 }, minimum, area)).toEqual({ x: 180, y: 150, width: 620, height: 450 });
    expect(resizedFrame(from, "se", { x: 900, y: 900 }, minimum, area)).toEqual({ x: 100, y: 100, width: 900, height: 600 });
  });
});
