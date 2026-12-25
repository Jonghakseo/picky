/**
 * When a push is worth sending (docs/remote-pwa-implementation.md 2.8).
 *
 * Pure transitions, not level checks: a room that is already failed must not
 * re-notify on every unrelated projection update. The throttle is the second
 * guard, for a session that flaps between states inside ten seconds.
 */
import type { RemoteRoom, RemoteRoomKind, RemoteRoomStatus } from "../../remote/protocol.js";
import { REMOTE_ROOM_NOTICE_THROTTLE_MS } from "../../remote/constants.js";
import { dockUnreadBadgeCount } from "../../remote/status-presentation.js";
import type { RoomPushKind } from "./push-copy.js";

/** The phone's in-app "waiting for your answer" notice uses the same interval (web/src/app/room-attention.ts). */
export const PUSH_THROTTLE_MS = REMOTE_ROOM_NOTICE_THROTTLE_MS;
/** A main reply only notifies when the user asked recently from that device. */
export const MAIN_REPLY_WINDOW_MS = 30 * 60 * 1000;

export interface RoomPushState {
  id: string;
  title: string;
  status: RemoteRoomStatus;
  pendingQuestion: boolean;
  /** What the home screen badge counts (see `badgeCount`). */
  kind: RemoteRoomKind;
  unread: boolean;
  archived: boolean;
}

export interface PushEvent {
  roomId: string;
  /** As stored: a Pickle nobody has named yet is "New Pickle · <folder>" in English (`shownRoomTitle` translates it). */
  roomTitle: string;
  /** Which kind of room, so the title can be put in the reader's language. */
  roomKind?: RemoteRoomKind;
  kind: RoomPushKind;
  /** The Pickle is unread now; a blocked one, or one whose completion mark is off, is not. */
  unread?: true;
}

export function roomPushState(room: RemoteRoom): RoomPushState {
  return {
    id: room.id,
    title: room.title,
    status: room.status,
    pendingQuestion: room.pendingQuestion,
    kind: room.kind,
    unread: room.unread,
    archived: room.archived,
  };
}

export function diffRoomPushEvents(
  previous: ReadonlyMap<string, RoomPushState>,
  next: readonly RoomPushState[],
): PushEvent[] {
  const events: PushEvent[] = [];
  const event = (room: RoomPushState, kind: RoomPushKind): PushEvent => ({
    roomId: room.id,
    roomTitle: room.title,
    roomKind: room.kind,
    kind,
    ...(room.kind === "pickle" && room.unread ? { unread: true as const } : {}),
  });
  for (const room of next) {
    const before = previous.get(room.id);
    if (!before) continue; // A room the gateway is seeing for the first time is history, not news.
    if (room.pendingQuestion && !before.pendingQuestion) {
      events.push(event(room, "question"));
      continue;
    }
    if (room.status === before.status) continue;
    if (room.status === "completed") events.push(event(room, "completed"));
    else if (room.status === "failed" || room.status === "blocked") events.push(event(room, "failed"));
  }
  return events;
}

/**
 * The home screen badge: the number on the Mac's minimized dock, Pickles not opened since they completed,
 * failed, or started waiting (`dockUnreadBadgeCount`). The phone sets the same number itself while the app
 * is open (`web/src/app/app-badge.ts`).
 */
export function badgeCount(rooms: readonly RoomPushState[]): number {
  return dockUnreadBadgeCount(rooms);
}

/** One notification per room per 10 s, shared by every device. */
export class PushThrottle {
  private readonly lastSentMs = new Map<string, number>();

  allow(roomId: string, nowMs = Date.now()): boolean {
    const last = this.lastSentMs.get(roomId);
    if (last !== undefined && nowMs - last < PUSH_THROTTLE_MS) return false;
    this.lastSentMs.set(roomId, nowMs);
    return true;
  }
}

/**
 * A device that is looking at the room already sees the change, so pushing to
 * it would only duplicate what is on screen.
 */
export function shouldNotifyDevice(options: {
  viewingRoomId?: string;
  visible: boolean;
  roomId: string;
}): boolean {
  return !(options.visible && options.viewingRoomId === options.roomId);
}

export function isWithinMainReplyWindow(lastMainSendAtMs: number | undefined, nowMs = Date.now()): boolean {
  return lastMainSendAtMs !== undefined && nowMs - lastMainSendAtMs <= MAIN_REPLY_WINDOW_MS;
}

/**
 * Input this recent on an unlocked Mac means someone is using it. Two minutes
 * covers reading a long answer without touching anything; a push skipped in
 * that window is not sent later, so a longer window would drop more pushes for
 * someone who just walked away.
 */
export const MAC_IN_USE_IDLE_SECONDS = 120;

export interface MacPresence {
  idleSeconds: number;
  locked: boolean;
}

/** Unknown (the Mac did not answer, or Picky is not running there) counts as not in use, so the push goes out. */
export function isMacInUse(presence: MacPresence | undefined): boolean {
  return presence !== undefined && !presence.locked && presence.idleSeconds < MAC_IN_USE_IDLE_SECONDS;
}

/**
 * Pickle pushes skip a device that left "also while using the Mac" off while
 * someone uses the Mac, which shows the same Pickle in its dock. Replies to a
 * request sent from the phone are not Pickle pushes and always go.
 */
export function shouldNotifyWhileMacInUse(options: { pushWhileMacInUse?: boolean; macInUse: boolean }): boolean {
  return !options.macInUse || options.pushWhileMacInUse === true;
}
