/**
 * Notification copy (ko/en), chosen from the device locale in `hello`.
 *
 * Reviewed against `.agents/skills/picky-ux-writing/SKILL.md`: 해요체, no
 * exclamation marks, and the body says what happened rather than instructing
 * the user. The title is the room title so a glance at the lock screen already
 * says which Pickle it was. An inbox item shows its title only and an alarm its
 * one line, the same lines Telegram gets (`messenger/copy.ts`).
 */
import { shownPickleTitle } from "../../domain/pickle-placeholder-title.js";
import { MAIN_ROOM_ID } from "../../remote/constants.js";
import { forComputer } from "../computer-copy.js";
import type { RemotePushPayload, RemoteRoomKind } from "../../remote/protocol.js";

export type PushKind = RemotePushPayload["kind"];
export type RoomPushKind = Exclude<PushKind, "inbox" | "alarm" | "remoteLocked">;
export type PushLocale = "ko" | "en";

/** What one push says, before the device's language is known. */
export type PushNotification =
  | { kind: RoomPushKind; roomId: string; roomTitle: string; roomKind?: RemoteRoomKind; badge: number }
  /** An inbox item: its title only, never its body or files. */
  | { kind: "inbox"; itemId: string; title: string; badge: number }
  /** A ringing alarm: its line as the Mac's card shows it (`label: message`). */
  | { kind: "alarm"; alarmId: string; text: string; badge: number }
  /** Someone locked the phone and web channel; the one push that still goes out once it is locked. Says nothing about who. */
  | { kind: "remoteLocked"; badge: number };

const ROOM_COPY: Record<PushLocale, Record<RoomPushKind, string>> = {
  ko: {
    question: "답을 기다리고 있어요",
    completed: "작업을 마쳤어요",
    failed: "작업을 끝내지 못했어요",
    reply: "답장이 도착했어요",
  },
  en: {
    question: "Waiting for your answer",
    completed: "Finished the task",
    failed: "Couldn't finish the task",
    reply: "Replied to you",
  },
};

const OTHER_COPY: Record<PushLocale, { inboxBody: string; alarmTitle: string; lockedTitle: string; lockedBody: string }> = {
  ko: {
    inboxBody: "Picky 수신함에 왔어요. Picky에게 읽어 달라고 할 수 있어요.",
    alarmTitle: "알람이 울리고 있어요",
    lockedTitle: "원격 접속이 잠겼어요",
    lockedBody: "Mac에서 다시 켤 때까지 폰과 웹에서 Picky를 쓸 수 없어요.",
  },
  en: {
    inboxBody: "It's in Picky's inbox. Ask Picky to read it to you.",
    alarmTitle: "Alarm ringing",
    lockedTitle: "Remote access is locked",
    lockedBody: "You can't use Picky from your phone or the web until it's turned back on from your Mac.",
  },
};

/** "New Pickle" as the Mac (`pickle.placeholderTitle`) and the phone (`remote.roomList.newPickle`) translate it. */
const NEW_PICKLE: Record<PushLocale, string> = { ko: "새 피클", en: "New Pickle" };

/**
 * A room's title in the device's language. A Pickle nobody has named yet is stored as "New Pickle · <folder>"; the
 * phone's room list swaps that word for its own (`withShownTitle` in web/phone/src/app/store.ts), and a push or a Telegram
 * line about the same room says it the same way.
 */
export function shownRoomTitle(title: string, roomKind: RemoteRoomKind | undefined, locale: PushLocale): string {
  return roomKind === "pickle" ? shownPickleTitle(title, NEW_PICKLE[locale]) : title;
}

export function pushLocaleOf(locale: string | undefined): PushLocale {
  return locale?.toLowerCase().startsWith("ko") ? "ko" : "en";
}

export function pushBody(kind: RoomPushKind, locale: PushLocale): string {
  return ROOM_COPY[locale][kind];
}

export function buildPushPayload(notification: PushNotification, locale: PushLocale, computer?: "Mac" | "PC"): RemotePushPayload {
  switch (notification.kind) {
    case "inbox":
      // The Picky room opens: the phone has no inbox screen, and Picky can read the item there.
      return { title: notification.title, body: OTHER_COPY[locale].inboxBody, roomId: MAIN_ROOM_ID, kind: "inbox", badge: notification.badge, tag: `inbox:${notification.itemId}` };
    case "alarm":
      // An older service worker opens `roomId`: the Picky room is the closest place to the list it does not know.
      return { title: OTHER_COPY[locale].alarmTitle, body: notification.text, roomId: MAIN_ROOM_ID, kind: "alarm", badge: notification.badge, tag: `alarm:${notification.alarmId}`, open: "rooms" };
    case "remoteLocked":
      return { title: OTHER_COPY[locale].lockedTitle, body: forComputer(OTHER_COPY[locale], computer).lockedBody, roomId: MAIN_ROOM_ID, kind: "remoteLocked", badge: notification.badge, tag: "remoteLocked", open: "rooms" };
    case "question":
    case "completed":
    case "failed":
    case "reply":
      return { title: shownRoomTitle(notification.roomTitle, notification.roomKind, locale), body: pushBody(notification.kind, locale), roomId: notification.roomId, kind: notification.kind, badge: notification.badge };
  }
}

/** The room a push is about, for a device's muted rooms. Inbox items, alarms and the lock notice belong to no room. */
export function pushRoomId(notification: PushNotification): string | undefined {
  return notification.kind === "inbox" || notification.kind === "alarm" || notification.kind === "remoteLocked" ? undefined : notification.roomId;
}
