/**
 * Dock rules shared by the gateway (push badge) and the PWA (room list, group
 * headers, home screen badge): which statuses ask for the user, and the unread
 * and running counts.
 *
 * TypeScript port of the dock rules in `Picky/HUD/Dock/PickyHUDDockListViews.swift`
 * (`PickyHUDDockRowStatusPresentation`). Keep them in step: the tests pin the
 * same tables the Swift code encodes, so a change on one side fails until the
 * other follows.
 */
import type { RemoteRoom, RemoteRoomStatus } from "./protocol.js";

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
export function dockUnreadBadgeCount(
  rooms: readonly Pick<RemoteRoom, "id" | "kind" | "unread" | "archived">[],
  exceptRoomId?: string,
): number {
  // `exceptRoomId`: the room the phone has open, for the count beside its back button. Opening a room marks it read, but
  // the room list says so only a moment later, and the room on screen is not news either way.
  return rooms.filter((room) => room.kind === "pickle" && room.unread && !room.archived && room.id !== exceptRoomId).length;
}
