/**
 * What an open room says about the other rooms (docs/remote-pwa-plan.md "폰에서 바뀌는 것").
 *
 * On a phone the room fills the screen, so the room list's unread dots and the "waiting" rows are out of sight. Two things
 * bring them back without leaving the room:
 *
 * - the count beside the back button: the home screen badge's number (`dockUnreadBadgeCount`, the Mac's minimized dock)
 *   without the open room, so the button and the icon never disagree about the other rooms;
 * - a short notice at the top when another room starts waiting for an answer. A push does not help here: the gateway skips
 *   the room on screen only, but a system notification for another room may not show while the app is in front.
 *
 * The notice follows the push rules where they apply: only a room that starts waiting (a room seen for the first time is
 * history, not news, as in `diffRoomPushEvents`), one per room per `REMOTE_ROOM_NOTICE_THROTTLE_MS`, never for a room whose
 * notifications this device turned off. The wide layout shows the list beside the room, so it gets no notice.
 */
import { REMOTE_ROOM_NOTICE_THROTTLE_MS } from "../../../src/remote/constants";
import type { RemoteRoom } from "../../../src/remote/protocol";
import { dockUnreadBadgeCount } from "../../../src/remote/status-presentation";

/** A question waits for the user in this room (the gateway's `pendingQuestion`, what a question push announces). */
export function waitsForAnswer(room: Pick<RemoteRoom, "pendingQuestion" | "archived">): boolean {
  return room.pendingQuestion && !room.archived;
}

/** The number beside the back button: the app badge's count for every room but the open one. */
export function otherRoomsUnreadCount(rooms: readonly RemoteRoom[], openRoomId: string): number {
  return dockUnreadBadgeCount(rooms, openRoomId);
}

export interface AttentionContext {
  /** The room on screen; no notice without one (the list itself shows every room). */
  openRoomId: string | undefined;
  /** The list is beside the room (`isWideLayout`). */
  wide: boolean;
  /** Rooms whose notifications this device turned off (`push.mute`). */
  muted: ReadonlySet<string>;
  nowMs: number;
}

/** How long the notice stays on screen. */
export const ATTENTION_NOTICE_MS = 5_000;

/**
 * Watches the live room list and names the room to announce, if one just started waiting. Feed it every live list, in or
 * out of a room, so "started waiting" is measured against what the phone last saw rather than against the moment a room
 * opened.
 */
export class RoomAttentionWatcher {
  private previous: Map<string, boolean> | undefined;
  private readonly lastShownMs = new Map<string, number>();

  observe(rooms: readonly RemoteRoom[], context: AttentionContext): RemoteRoom | undefined {
    const previous = this.previous;
    this.previous = new Map(rooms.map((room) => [room.id, waitsForAnswer(room)]));
    if (!previous || context.wide || context.openRoomId === undefined) return undefined;
    for (const room of rooms) {
      // Only a room that was there and not waiting; `undefined` is a room seen for the first time.
      if (!waitsForAnswer(room) || previous.get(room.id) !== false) continue;
      if (room.id === context.openRoomId || context.muted.has(room.id)) continue;
      const last = this.lastShownMs.get(room.id);
      if (last !== undefined && context.nowMs - last < REMOTE_ROOM_NOTICE_THROTTLE_MS) continue;
      this.lastShownMs.set(room.id, context.nowMs);
      return room;
    }
    return undefined;
  }

  /** The list on screen stopped being live (a saved copy): the next live list is a fresh start, not a change. */
  forget(): void {
    this.previous = undefined;
  }
}
