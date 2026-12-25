/** Android's icon mark is there while a notification is, so which ones go, and which must stay, is what the user sees. */
import { signal } from "@preact/signals";
import { describe, expect, it } from "vitest";
import type { RemoteRoom } from "../../../src/remote/protocol";
import type { Route } from "./router";
import type { ShownNotificationData } from "./shown-notification-data";
import { startNotificationCleanup } from "./shown-notifications";
import type { PairingState } from "./store";

const SHOWN_AT = 1_000;
const LIST: Route = { name: "rooms" };

function room(id: string, unread: boolean): RemoteRoom {
  return { id, kind: "pickle", title: id, status: "completed", unread, pinned: false, archived: false, groupIds: [], pendingQuestion: false, backgroundTasks: 0 };
}

function phone(...notifications: ShownNotificationData[]) {
  let shown = notifications.map((data) => ({ data, close: () => void (shown = shown.filter((held) => held.data !== data)) }));
  const store = {
    rooms: signal<RemoteRoom[]>([]),
    roomsLiveAt: signal<number | undefined>(undefined),
    pairing: signal<PairingState>("paired"),
  };
  const route = signal<Route>(LIST);
  const visible = { value: true };
  startNotificationCleanup(store, { route: () => route.value, isVisible: () => visible.value }, async () => ({ getNotifications: async () => shown }));
  const left = async () => {
    await new Promise((done) => setTimeout(done, 0));
    return shown.map((held) => held.data.roomId);
  };
  return { store, route, visible, left };
}

const unreadPush = (roomId: string): ShownNotificationData => ({ roomId, unread: true, shownAt: SHOWN_AT });

describe("notifications of Pickles that were read", () => {
  it("go when the Pickle was read elsewhere, and stay for the ones still unread", async () => {
    const { store, visible, left } = phone(unreadPush("read"), unreadPush("unread"));
    visible.value = false;
    store.rooms.value = [room("read", false), room("unread", true)];
    store.roomsLiveAt.value = SHOWN_AT + 1;
    expect(await left()).toEqual(["unread"]);
  });

  it("stay while the list is from before the notification", async () => {
    const { store, left } = phone(unreadPush("a"));
    store.rooms.value = [room("a", false)];
    store.roomsLiveAt.value = SHOWN_AT - 1;
    expect(await left()).toEqual(["a"]);
    // The news reaches the list, then the user reads it.
    store.rooms.value = [room("a", true)];
    store.roomsLiveAt.value = SHOWN_AT + 1;
    expect(await left()).toEqual(["a"]);
    store.rooms.value = [room("a", false)];
    expect(await left()).toEqual([]);
  });

  it("stay for a Pickle that never was unread, such as a blocked one, until it is opened here", async () => {
    const { store, route, left } = phone({ roomId: "blocked", shownAt: SHOWN_AT });
    store.rooms.value = [room("blocked", false)];
    store.roomsLiveAt.value = SHOWN_AT + 1;
    expect(await left()).toEqual(["blocked"]);
    route.value = { name: "room", roomId: "blocked" };
    expect(await left()).toEqual([]);
  });
});

describe("notifications whose screen is open", () => {
  it("go for the Picky room and its inbox items when that room is opened, not while the app is in the background", async () => {
    const { store, route, visible, left } = phone({ roomId: "main", shownAt: SHOWN_AT }, { roomId: "main", shownAt: SHOWN_AT }, { roomId: "main", open: "rooms", shownAt: SHOWN_AT });
    visible.value = false;
    route.value = { name: "room", roomId: "main" };
    store.roomsLiveAt.value = SHOWN_AT + 1;
    expect(await left()).toHaveLength(3);
    visible.value = true;
    store.roomsLiveAt.value = SHOWN_AT + 2;
    // The alarm opens the room list, so it waits for that.
    expect(await left()).toHaveLength(1);
    route.value = LIST;
    expect(await left()).toEqual([]);
  });

  it("go for one an older service worker showed, which says neither when nor whether it was unread", async () => {
    const { store, route, left } = phone({ roomId: "a" });
    store.rooms.value = [room("a", false)];
    store.roomsLiveAt.value = SHOWN_AT;
    expect(await left()).toEqual(["a"]);
    route.value = { name: "room", roomId: "a" };
    expect(await left()).toEqual([]);
  });
});

it("a phone disconnected on the Mac keeps no notification", async () => {
  const { store, left } = phone(unreadPush("a"), { roomId: "main", open: "rooms", shownAt: SHOWN_AT });
  expect(await left()).toHaveLength(2);
  store.pairing.value = "revoked";
  expect(await left()).toEqual([]);
});
