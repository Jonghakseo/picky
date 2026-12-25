import { batch, signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteRoom } from "../../../src/remote/protocol";
import { setAppBadge, startAppBadge } from "./app-badge";
import { AppStore, type PairingState } from "./store";
import type { Transport, TransportHandlers } from "./transport";

function room(id: string, overrides: Partial<RemoteRoom> = {}): RemoteRoom {
  return { id, kind: "pickle", title: id, status: "completed", unread: false, pinned: false, archived: false, groupIds: [], pendingQuestion: false, backgroundTasks: 0, ...overrides };
}

function fixture() {
  const store = {
    rooms: signal<RemoteRoom[]>([]),
    roomsLoaded: signal(false),
    savedCopyAt: signal<number | undefined>(undefined),
    roomsLiveAt: signal<number | undefined>(undefined),
    pairing: signal<PairingState>("paired"),
  };
  const nav = { setAppBadge: vi.fn(async () => {}), clearAppBadge: vi.fn(async () => {}) };
  return { store, nav, stop: startAppBadge(store, nav) };
}

describe("home screen badge while the app is open", () => {
  it("follows the unread Pickles of the live room list, with no push involved", () => {
    const { store, nav } = fixture();
    batch(() => {
      store.rooms.value = [room("a", { unread: true }), room("b"), room("c", { unread: true, status: "failed" })];
      store.roomsLoaded.value = true;
    });
    expect(nav.setAppBadge).toHaveBeenLastCalledWith(2);

    // Opening a room reads it; the list says so and the badge drops.
    store.rooms.value = [room("a"), room("b"), room("c", { unread: true, status: "failed" })];
    expect(nav.setAppBadge).toHaveBeenLastCalledWith(1);

    store.rooms.value = [room("a"), room("b"), room("c")];
    expect(nav.clearAppBadge).toHaveBeenCalledTimes(1);
  });

  it("does not call the badge again for a list change that leaves the number as it was", () => {
    const { store, nav } = fixture();
    batch(() => {
      store.rooms.value = [room("a", { unread: true })];
      store.roomsLoaded.value = true;
    });
    store.rooms.value = [room("a", { unread: true }), room("b")];
    store.rooms.value = [room("a", { unread: true, title: "renamed" }), room("b")];
    expect(nav.setAppBadge).toHaveBeenCalledTimes(1);
  });

  it("waits for a live list: neither nothing loaded yet nor a saved copy changes the icon", () => {
    const { store, nav } = fixture();
    store.rooms.value = [room("a", { unread: true })];
    expect(nav.setAppBadge).not.toHaveBeenCalled();
    expect(nav.clearAppBadge).not.toHaveBeenCalled();

    batch(() => {
      store.roomsLoaded.value = true;
      store.savedCopyAt.value = Date.now();
    });
    store.rooms.value = [room("a", { unread: true }), room("b", { unread: true })];
    expect(nav.setAppBadge).not.toHaveBeenCalled();

    store.savedCopyAt.value = undefined;
    expect(nav.setAppBadge).toHaveBeenLastCalledWith(2);
  });

  it("clears the icon once this phone is no longer paired", () => {
    const { store, nav } = fixture();
    batch(() => {
      store.rooms.value = [room("a", { unread: true })];
      store.roomsLoaded.value = true;
    });
    store.pairing.value = "revoked";
    expect(nav.clearAppBadge).toHaveBeenCalledTimes(1);
  });

  it("is quiet where the Badging API does not exist or refuses", async () => {
    await expect(setAppBadge(undefined, 3)).resolves.toBeUndefined();
    await expect(setAppBadge({ setAppBadge: () => Promise.reject(new Error("denied")) }, 3)).resolves.toBeUndefined();
  });
});

/** The page's real store on a socket the test speaks for, and an icon both the page and a push can change. */
function phone() {
  let handlers!: TransportHandlers;
  const store = new AppStore({ start: (value: TransportHandlers) => (handlers = value), stop: () => {}, send: () => {} } as unknown as Transport);
  const icon = { badge: 0 };
  startAppBadge(store, { setAppBadge: async (count = 0) => void (icon.badge = count), clearAppBadge: async () => void (icon.badge = 0) });
  store.start();
  return {
    icon,
    connect: (...rooms: RemoteRoom[]) => {
      handlers.status("connecting");
      handlers.status("open");
      handlers.message({ type: "rooms", rooms, groups: [], folders: { pinned: [], recent: [] } });
    },
    reopenOnly: () => {
      handlers.status("connecting");
      handlers.status("open");
    },
    drop: () => handlers.status("offline"),
    pong: (t: number) => handlers.message({ type: "pong", t }),
    push: (badge: number) => void (icon.badge = badge),
  };
}

describe("a number a push left on the icon while the app was away", () => {
  afterEach(() => void vi.useRealTimers());

  it("goes when the app reconnects and the Pickle was read on the Mac since", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { icon, connect, drop, push } = phone();
    connect(room("a"));
    drop();
    push(1);
    vi.setSystemTime(1_060_000);
    connect(room("a"));
    expect(icon.badge).toBe(0);
  });

  it("goes with the first answered ping when the socket survived and the list never changed", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { icon, connect, push, pong } = phone();
    connect(room("a"));
    push(1);
    vi.setSystemTime(1_005_000);
    pong(1_005_000);
    expect(icon.badge).toBe(0);
  });

  it("stays while the list on this phone may be older than the push", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { icon, connect, drop, reopenOnly, push, pong } = phone();
    connect(room("a"));
    push(1);
    // An answer from before the page was suspended.
    vi.setSystemTime(1_060_000);
    pong(1_000_500);
    expect(icon.badge).toBe(1);
    // A new connection answers a ping before its list arrives.
    drop();
    reopenOnly();
    pong(1_060_000);
    expect(icon.badge).toBe(1);
    connect(room("a", { unread: true }));
    expect(icon.badge).toBe(1);
  });
});
