/** PickyTests/PickyHUDNoticePanelsTests.swift. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  alarmCard, alarmCardDisplays, alarmTime, cardDisplay, cornerStack, isSameServiceNotice, noticeDisplays, serviceButtons, toastDuration, ToastSlot, toastText, vaultCountdown, visibleServiceNotice,
  type HudToast, type ServiceNotice,
} from "./notices";

describe("the display of a notice", () => {
  const shown = (...ids: number[]) => (id: number) => ids.includes(id);
  // parity: P08-184
  it("is every one with a dock, and never none", () => {
    expect(noticeDisplays([1, 2, 3], shown(1, 3), 2)).toEqual([1, 3]);
    expect([noticeDisplays([1, 2], shown(), 2), noticeDisplays([1, 2], shown(), 9), noticeDisplays([], shown(), 1)]).toEqual([[2], [1], []]);
  });

  // parity: P08-185
  it("of a card stays while that display carries notices", () => {
    expect([cardDisplay([1, 2], 2), cardDisplay([1, 2], 2, 1), cardDisplay([2], 2, 1), cardDisplay([1, 2], 9), cardDisplay([], 1)]).toEqual([2, 1, 2, 1, undefined]);
  });

  // parity: P08-197, P08-199
  it("of an alarm is one only while no display shows a dock", () => {
    expect([alarmCardDisplays([1, 2], shown(2), [2]), alarmCardDisplays([1, 2], shown(), [1])]).toEqual([[], [1]]);
  });
});

// parity: P08-187
it("the corner stacks service, alarm, Chrome and Vault cards from the top", () => {
  const area = { x: 0, y: 0, width: 1000, height: 800 };
  expect(cornerStack(area, { alarm: 100, chrome: 80, vault: 60 })).toEqual({ alarm: { x: 710, y: 18, width: 272, height: 100 }, chrome: { x: 710, y: 134, width: 272, height: 80 }, vault: { x: 710, y: 230, width: 272, height: 60 } });
  // With a service notice the Mac's math leaves no gap above Chrome's card, and the service card sits 34 points in.
  expect(cornerStack(area, { service: 90, chrome: 80 })).toMatchObject({ service: { x: 694, y: 34 }, chrome: { x: 710, y: 124 } });
  expect(cornerStack({ ...area, height: 120 }, { alarm: 110 }).alarm!.y).toBe(10);
});

describe("toasts", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const archived = (id: string, sessionId = "s"): HudToast => ({ id, kind: "archived", sessionId, pickleTitle: "로그인" });
  const error: HudToast = { id: "e", kind: "error", title: "Couldn't rename", reason: "offline" };

  // parity: P08-189, P08-210, P05-187
  it("replace each other and leave after six seconds", () => {
    const seen: (string | undefined)[] = [];
    const slot = new ToastSlot((toast) => seen.push(toast?.id));
    slot.show(archived("a"));
    vi.advanceTimersByTime(5_000);
    slot.show(error);
    vi.advanceTimersByTime(5_999);
    expect(slot.toast?.id).toBe("e");
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["a", "e", undefined]);
  });

  // parity: P08-213, P05-190
  it("go with their Pickle, and a late undo finds nothing", () => {
    const slot = new ToastSlot(() => undefined);
    slot.show(archived("a"));
    slot.gone(new Set(["other"]));
    expect(slot.toast?.id).toBe("a");
    slot.gone(new Set(["s"]));
    expect([slot.toast, slot.act("a")]).toEqual([undefined, undefined]);
  });

  it("hand their button over once", () => {
    const slot = new ToastSlot(() => undefined);
    slot.show(archived("a"));
    expect([slot.act("b"), slot.act("a")?.id, slot.act("a")]).toEqual([undefined, "a", undefined]);
  });

  // parity: P08-188, P08-211, P08-212
  it("say what happened, with an undo where there is one", () => {
    expect(toastText({ id: "u", kind: "pullRequestUnlinked", sessionId: "s", repo: "a/b", number: 3 })).toMatchObject({ tone: "neutral", action: "hud.archiveToast.undo", canDismiss: false });
    const refused = toastText({ id: "r", kind: "relinkFailed", sessionId: "s", number: 3, reason: " no access " });
    expect(refused).toMatchObject({ tone: "error", detail: "no access", detailLines: 2 });
    expect(refused.action).toBeUndefined();
    expect(toastText(error)).toMatchObject({ tone: "error", detail: "offline", detailLines: 2, canDismiss: true });
    expect([toastDuration(error), toastDuration({ ...error, kind: "fixable", actionTitle: "Fix" })]).toEqual([6_000, 12_000]);
  });
});

describe("the service card", () => {
  const waiting = (detail: string, title = "Finishing"): ServiceNotice => ({ kind: "switchingVersion", title, detail, actions: ["switchNow"] });
  const failed: ServiceNotice = { kind: "failed", title: "Stopped", detail: "Port in use", actions: ["retry", "viewLogs"] };

  // parity: P08-195, P08-196
  it("stays closed while only the count of work left changes", () => {
    expect([isSameServiceNotice(waiting("3 left"), waiting("2 left")), isSameServiceNotice(waiting("3 left"), waiting("3 left", "Starting"))]).toEqual([true, false]);
    expect(visibleServiceNotice(waiting("1 left"), waiting("3 left"))).toBeUndefined();
    expect(visibleServiceNotice({ ...failed, detail: "Crashed" }, failed)?.detail).toBe("Crashed");
  });

  // parity: P08-193, P08-194, P08-195
  it("offers details first and one recovery, in the accent only when nothing runs", () => {
    const buttons = (notice: ServiceNotice) => serviceButtons(notice).map(({ id, isProminent }) => [id, isProminent === true]);
    expect(buttons({ ...failed, kind: "restarting" })).toEqual([]);
    expect(buttons(failed)).toEqual([["details", false], ["retry", true]]);
    expect(buttons(waiting("3 left"))).toEqual([["details", false], ["switchNow", false]]);
  });
});

describe("the alarm card", () => {
  const now = new Date(2026, 11, 6, 10, 0);
  const alarm = (id: string, hour: number, state: string) => ({ id, message: id, fireAt: new Date(2026, 11, 6, hour).toISOString(), state });
  // parity: P08-198
  it("shows the oldest and counts the others", () => {
    expect(alarmCard([alarm("b", 9, "ringing"), alarm("later", 12, "scheduled"), alarm("a", 8, "missed")])).toMatchObject({ id: "a", isRinging: false, others: 1 });
    expect(alarmCard([alarm("later", 12, "scheduled")])).toBeUndefined();
  });

  // parity: P08-197, P08-198
  it("has the date when it is not today's", () => {
    const at = new Date(2026, 11, 6, 9, 5).toISOString();
    expect(alarmTime({ fireAt: at, isRinging: true }, "en", now).replace(/\s/g, " ")).toBe("9:05 AM");
    expect(alarmTime({ fireAt: at, isRinging: false }, "en", new Date(2026, 11, 7)).replace(/\s/g, " ")).toBe("alarm.card.missed \u00b7 Dec 6, 9:05 AM");
  });
});

// parity: P08-205
it("a waiting credential counts whole seconds down and empties its bar", () => {
  const notice = { id: "v", itemName: "GitHub", detail: "", startedAt: new Date(0).toISOString(), firesAt: new Date(10_000).toISOString() };
  expect([vaultCountdown(notice, 0), vaultCountdown(notice, 7_500), vaultCountdown(notice, 99_000)]).toEqual([{ seconds: 10, fractionLeft: 1 }, { seconds: 3, fractionLeft: 0.25 }, { seconds: 0, fractionLeft: 0 }]);
});
