/** Android's icon mark is there while a notification is, so which ones go, and which must stay, is what the user sees. */
import { signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteRoom } from "../../../src/remote/protocol";
import type { Route } from "./router";
import type { ShownNotificationData } from "./shown-notification-data";
import { startNotificationCleanup } from "./shown-notifications";
import { AppStore, type PairingState } from "./store";
import type { Transport, TransportHandlers } from "./transport";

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
  const layout = { wide: false, previewBesideRoom: false };
  const asked = { count: 0 };
  startNotificationCleanup(store, { route: () => route.value, layout: () => layout, isVisible: () => visible.value }, async () => {
    asked.count += 1;
    return { getNotifications: async () => shown };
  });
  const left = async () => {
    await new Promise((done) => setTimeout(done, 0));
    return shown.map((held) => held.data.roomId);
  };
  return { store, route, visible, layout, asked, left };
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

describe("a room list the phone reads late", () => {
  afterEach(() => void vi.useRealTimers());

  it("does not take away the notification of news that came after the gateway made the list", async () => {
    vi.useFakeTimers({ now: 1_000, toFake: ["Date"] });
    let handlers!: TransportHandlers;
    const store = new AppStore({ start: (value: TransportHandlers) => (handlers = value), stop: () => {}, send: () => {} } as unknown as Transport);
    let shown = true;
    const notification = { data: { roomId: "a", unread: true, shownAt: 2_000 }, close: () => void (shown = false) };
    startNotificationCleanup(
      store,
      { route: () => LIST, layout: () => ({ wide: false, previewBesideRoom: false }), isVisible: () => true },
      async () => ({ getNotifications: async () => [notification] }),
    );
    const settle = () => new Promise((done) => setTimeout(done, 0));
    store.start();
    handlers.status("connecting");
    handlers.status("open");
    // The list from before the news is read only after the push showed its notification.
    vi.setSystemTime(3_000);
    handlers.message({ type: "rooms", rooms: [room("a", false)], groups: [], folders: { pinned: [], recent: [] } });
    await settle();
    expect(shown).toBe(true);
    handlers.message({ type: "rooms.update", rooms: [room("a", true)] });
    handlers.message({ type: "pong", t: 3_000 });
    await settle();
    expect(shown).toBe(true);
    handlers.message({ type: "rooms.update", rooms: [room("a", false)] });
    await settle();
    expect(shown).toBe(false);
  });
});

describe("notifications whose screen is open", () => {
  it("go in the wide layout too, where the list and the room stay beside other screens", async () => {
    const { store, route, layout, left } = phone({ roomId: "main", open: "rooms", shownAt: SHOWN_AT }, { roomId: "blocked", shownAt: SHOWN_AT });
    route.value = { name: "preview", roomId: "blocked", path: "/tmp/a.md" };
    store.roomsLiveAt.value = SHOWN_AT;
    expect(await left()).toHaveLength(2);
    layout.wide = true;
    // The Home Screen guide fills the window, list and all.
    route.value = { name: "install" };
    store.roomsLiveAt.value = SHOWN_AT + 0.5;
    expect(await left()).toHaveLength(2);
    route.value = { name: "preview", roomId: "blocked", path: "/tmp/a.md" };
    store.roomsLiveAt.value = SHOWN_AT + 1;
    expect(await left()).toEqual(["blocked"]);
    layout.previewBesideRoom = true;
    store.roomsLiveAt.value = SHOWN_AT + 2;
    expect(await left()).toEqual([]);
  });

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

it("does not list the notifications again for a list change that leaves what was read as it was", async () => {
  const { store, asked, left } = phone(unreadPush("a"));
  store.rooms.value = [room("a", true)];
  store.roomsLiveAt.value = SHOWN_AT;
  await left();
  const before = asked.count;
  store.rooms.value = [{ ...room("a", true), updatedAt: "2026-12-25T00:00:01Z" }];
  store.rooms.value = [{ ...room("a", true), updatedAt: "2026-12-25T00:00:02Z" }];
  expect(asked.count).toBe(before);
});
