/**
 * The card the Picky room shows for a Pickle it handed work to. It reads the Pickle's room-list entry and says it
 * cannot tell when the list does not have the room (`PickyHubPickleCardModel`).
 */
import { describe, expect, it } from "vitest";

import type { RemoteMainDelegation, RemoteRoom } from "../../../../src/remote/protocol";
import { pickleCardModel, pickleCardOpensPrimary, pickleCardSessionId } from "./pickle-card";

function room(overrides: Partial<RemoteRoom> = {}): RemoteRoom {
  return {
    id: "s1",
    kind: "pickle",
    title: "CSV 내보내기",
    status: "running",
    unread: false,
    pinned: false,
    archived: false,
    groupIds: [],
    pendingQuestion: false,
    backgroundTasks: 0,
    ...overrides,
  };
}

describe("Pickle card", () => {
  it("says it cannot tell while the room list has no such Pickle, and offers no way in", () => {
    expect(pickleCardModel(undefined, "청구 페이지에 CSV 내보내기 추가")).toEqual({
      phase: "unavailable",
      title: "청구 페이지에 CSV 내보내기 추가",
      canOpen: false,
    });
  });

  it("follows the Pickle's own status", () => {
    const phases = (["queued", "running", "waiting_for_input", "blocked", "completed", "failed", "cancelled"] as const)
      .map((status) => pickleCardModel(room({ status }), "x").phase);
    expect(phases).toEqual(["queued", "running", "waiting", "blocked", "completed", "failed", "cancelled"]);
  });

  it("shows the newest line only for ended or stuck work", () => {
    const preview = "CSV 내보내기를 추가하고 테스트를 통과했어요.";
    expect(pickleCardModel(room({ status: "completed", preview }), "x").summary).toBe(preview);
    expect(pickleCardModel(room({ status: "failed", preview }), "x").summary).toBe(preview);
    expect(pickleCardModel(room({ status: "blocked", preview }), "x").summary).toBe(preview);
    expect(pickleCardModel(room({ status: "running", preview }), "x").summary).toBeUndefined();
    expect(pickleCardModel(room({ status: "waiting_for_input", preview }), "x").summary).toBeUndefined();
  });

  it("keeps the question's title when the Pickle has no name yet", () => {
    expect(pickleCardModel(room({ title: "  " }), "청구 페이지").title).toBe("청구 페이지");
    expect(pickleCardModel(room(), "청구 페이지").title).toBe("CSV 내보내기");
  });

  it("only draws a card for a Pickle that was actually created", () => {
    const answered = (overrides: Partial<RemoteMainDelegation>): RemoteMainDelegation => ({
      id: "d", state: "pickle", title: "t", instructions: "i", createdAt: "2026-10-08T10:00:00Z", updatedAt: "2026-10-08T10:00:00Z", ...overrides,
    });
    expect(pickleCardSessionId(answered({ pickle: { state: "created", sessionId: "s1" } }))).toBe("s1");
    expect(pickleCardSessionId(answered({ pickle: { state: "creating" } }))).toBeUndefined();
    expect(pickleCardSessionId(answered({ state: "task", pickle: { state: "created", sessionId: "s1" } }))).toBeUndefined();
  });

  it("makes the way in primary when there is a result or a question to look at", () => {
    expect(pickleCardOpensPrimary("completed")).toBe(true);
    expect(pickleCardOpensPrimary("waiting")).toBe(true);
    expect(pickleCardOpensPrimary("running")).toBe(false);
  });
});
