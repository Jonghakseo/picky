/**
 * Status presentation shared by the gateway (push badge) and the PWA (room list,
 * group headers, home screen badge).
 *
 * TypeScript port of `Picky/HUD/PickySessionStatusPresentation.swift` and the
 * dock rules in `Picky/HUD/Dock/PickyHUDDockListViews.swift`
 * (`PickyHUDDockRowStatusPresentation`). Keep them in step: the tests pin the
 * same tables the Swift code encodes, so a change on one side fails until the
 * other follows.
 */
import type { SessionStatus } from "../protocol.js";
import type { RemoteRoom, RemoteRoomStatus } from "./protocol.js";

/** `blocked` is its own tone since 2026-10-10: held up by something outside the work, not a failure. */
export type HudStatusTone = "inProgress" | "error" | "blocked" | "completed" | "other";

export function hudStatusTone(status: RemoteRoomStatus): HudStatusTone {
  switch (status) {
    case "running":
      return "inProgress";
    case "blocked":
      return "blocked";
    case "failed":
      return "error";
    case "completed":
      return "completed";
    case "queued":
    case "waiting_for_input":
    case "cancelled":
    case "idle":
      return "other";
  }
}

export function isTerminalStatus(status: RemoteRoomStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

/** Lower sorts first. Matches `PickySessionStatus.hudPriority`; `idle` (main room only) sorts last. */
export function hudStatusPriority(status: RemoteRoomStatus): number {
  const priorities: Record<SessionStatus, number> = {
    waiting_for_input: 0,
    running: 1,
    queued: 2,
    blocked: 3,
    failed: 4,
    completed: 5,
    cancelled: 6,
  };
  return status === "idle" ? 7 : priorities[status];
}

/**
 * States that ask the user for something. `PickyHUDDockRowStatusPresentation.needsResponse`.
 * `idle` (the Picky room between turns) asks for nothing.
 */
export function needsResponse(status: RemoteRoomStatus): boolean {
  return status === "waiting_for_input" || status === "blocked" || status === "failed";
}

type DockMember = Pick<RemoteRoom, "status" | "unread">;

/**
 * Members a collapsed group header marks: Pickles the user has not opened since they finished, plus anything
 * still waiting on the user (input, blocked, failed) even after it was read.
 * `PickyHUDDockRowStatusPresentation.groupUnreadCount`.
 */
export function groupUnreadCount(members: readonly DockMember[]): number {
  return members.filter((member) => member.unread || needsResponse(member.status)).length;
}

/** Members a collapsed group marks as running. `PickyHUDDockRowStatusPresentation.groupRunningCount`. */
export function groupRunningCount(members: readonly Pick<RemoteRoom, "status">[]): number {
  return members.filter((member) => member.status === "running").length;
}

/**
 * The count on the Mac's minimized dock: Pickles the user has not opened since they completed, failed, or
 * started waiting for input. The Picky room is no dock entry and an archived Pickle never shows a dot, so
 * neither counts. `PickyHUDDockMinimizedUnreadBadge` over `unreadSessionIDs`; the phone's home screen badge
 * and the push payload's `badge` use the same number.
 */
export function dockUnreadBadgeCount(rooms: readonly Pick<RemoteRoom, "kind" | "unread" | "archived">[]): number {
  return rooms.filter((room) => room.kind === "pickle" && room.unread && !room.archived).length;
}
