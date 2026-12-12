/**
 * The dock rules the phone borrows from the Mac (`PickyHUDDockRowStatusPresentation`,
 * `PickyHUDDockMinimizedUnreadBadge`): what a collapsed group header counts, and the number
 * on the home screen badge.
 */
import { describe, expect, it } from "vitest";
import type { RemoteRoom } from "./protocol.js";
import { dockUnreadBadgeCount, groupRunningCount, groupUnreadCount, needsResponse } from "./status-presentation.js";

function room(overrides: Partial<RemoteRoom>): RemoteRoom {
  return {
    id: "r",
    kind: "pickle",
    title: "r",
    status: "completed",
    unread: false,
    pinned: false,
    archived: false,
    groupIds: [],
    pendingQuestion: false,
    backgroundTasks: 0,
    ...overrides,
  };
}

describe("collapsed group header", () => {
  it("counts a member that still waits on the user after it was read", () => {
    const members = [
      room({ status: "waiting_for_input" }),
      room({ status: "blocked" }),
      room({ status: "failed" }),
      room({ status: "completed" }),
      room({ status: "running" }),
    ];
    expect(groupUnreadCount(members)).toBe(3);
  });

  it("counts an unread finished member once, even when it also needs an answer", () => {
    expect(groupUnreadCount([room({ status: "completed", unread: true }), room({ status: "failed", unread: true })])).toBe(2);
  });

  it("counts only running members for the running badge", () => {
    expect(groupRunningCount([room({ status: "running" }), room({ status: "running" }), room({ status: "queued" }), room({ status: "waiting_for_input" })])).toBe(2);
  });

  it("does not ask for anything from an idle Picky room", () => {
    expect(needsResponse("idle")).toBe(false);
  });
});

describe("home screen badge", () => {
  it("counts unread Pickles, not questions the user already looked at", () => {
    const rooms = [
      room({ id: "a", unread: true, status: "completed" }),
      room({ id: "b", unread: false, status: "waiting_for_input", pendingQuestion: true }),
      room({ id: "c", unread: true, status: "failed" }),
    ];
    expect(dockUnreadBadgeCount(rooms)).toBe(2);
  });

  it("leaves out archived Pickles and the Picky room, as the Mac dock does", () => {
    const rooms = [
      room({ id: "a", unread: true, archived: true }),
      room({ id: "main", kind: "main", unread: true, status: "idle" }),
      room({ id: "b", unread: true }),
    ];
    expect(dockUnreadBadgeCount(rooms)).toBe(1);
  });

  it("counts the other rooms for the back button of an open room, by the same rule", () => {
    const rooms = [
      room({ id: "open", unread: true, status: "waiting_for_input", pendingQuestion: true }),
      room({ id: "b", unread: true, status: "completed" }),
      room({ id: "c", unread: true, archived: true }),
      room({ id: "main", kind: "main", unread: true, status: "idle" }),
    ];
    expect(dockUnreadBadgeCount(rooms)).toBe(2);
    expect(dockUnreadBadgeCount(rooms, "open")).toBe(1);
    expect(dockUnreadBadgeCount(rooms, "b")).toBe(1);
    expect(dockUnreadBadgeCount(rooms, "main")).toBe(2);
  });
});
