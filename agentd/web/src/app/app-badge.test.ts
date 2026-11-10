import { batch, signal } from "@preact/signals";
import { describe, expect, it, vi } from "vitest";
import type { RemoteRoom } from "../../../src/remote/protocol";
import { setAppBadge, startAppBadge } from "./app-badge";
import type { PairingState } from "./store";

function room(id: string, overrides: Partial<RemoteRoom> = {}): RemoteRoom {
  return { id, kind: "pickle", title: id, status: "completed", unread: false, pinned: false, archived: false, groupIds: [], pendingQuestion: false, backgroundTasks: 0, ...overrides };
}

function fixture() {
  const store = {
    rooms: signal<RemoteRoom[]>([]),
    roomsLoaded: signal(false),
    savedCopyAt: signal<number | undefined>(undefined),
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
