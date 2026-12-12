import { afterEach, describe, expect, it, vi } from "vitest";

import { ReadPositionStore } from "./read-positions";
import { AppStore } from "./store";
import type { Transport, TransportHandlers } from "./transport";
import type { RemoteRoom } from "../../../src/remote/protocol";

afterEach(() => vi.unstubAllGlobals());

function memoryStorage() {
  const saved = new Map<string, string>();
  return {
    saved,
    writes: 0,
    getItem(key: string) {
      return saved.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      this.writes += 1;
      saved.set(key, value);
    },
    removeItem(key: string) {
      saved.delete(key);
    },
  };
}

describe("reading positions on this device (PickyConversationReadPositionStore)", () => {
  // userDefaultsStorePersistsAcrossInstancesAndPrunesUnknownSessions
  it("survive a reload and drop rooms the Mac no longer lists", () => {
    const storage = memoryStorage();
    const store = new ReadPositionStore(storage);
    store.setLastReadMessageId("session-1", "message-3");
    store.setLastReadMessageId("session-2", "message-9");
    store.setLastReadMessageId("session-1", "message-4");

    const reloaded = new ReadPositionStore(storage);
    expect(reloaded.lastReadMessageId("session-1")).toBe("message-4");
    expect(reloaded.lastReadMessageId("session-2")).toBe("message-9");
    expect(reloaded.lastReadMessageId("session-unknown")).toBeUndefined();

    reloaded.prune(new Set(["session-2"]));
    expect(reloaded.lastReadMessageId("session-1")).toBeUndefined();
    expect(reloaded.lastReadMessageId("session-2")).toBe("message-9");
  });

  it("does not write an unchanged position", () => {
    const storage = memoryStorage();
    const store = new ReadPositionStore(storage);
    store.setLastReadMessageId("session-1", "m1");
    store.setLastReadMessageId("session-1", "m1");
    expect(storage.writes).toBe(1);
  });

  it("keeps at most the limit, forgetting the rooms read longest ago", () => {
    let clock = 0;
    const store = new ReadPositionStore(memoryStorage(), () => (clock += 1), 3);
    store.setLastReadMessageId("a", "m");
    store.setLastReadMessageId("b", "m");
    store.setLastReadMessageId("c", "m");
    store.setLastReadMessageId("a", "m2");
    store.setLastReadMessageId("d", "m");
    expect(store.lastReadMessageId("b")).toBeUndefined();
    expect(["a", "c", "d"].map((id) => store.lastReadMessageId(id))).toEqual(["m2", "m", "m"]);
  });

  it("reads a damaged entry as nothing stored", () => {
    const storage = memoryStorage();
    storage.saved.set("picky.readPositions", "{not json");
    expect(new ReadPositionStore(storage).lastReadMessageId("a")).toBeUndefined();
  });
});

describe("the app's reading positions and the room list", () => {
  function pickle(id: string, archived = false): RemoteRoom {
    return { id, kind: "pickle", title: id, status: "completed", unread: false, pinned: false, archived, groupIds: [], pendingQuestion: false, backgroundTasks: 0 };
  }

  it("forget a deleted Pickle, keep archived ones, and ignore a list that has not heard from the Mac yet", () => {
    vi.stubGlobal("localStorage", memoryStorage());
    let handlers!: TransportHandlers;
    const transport = {
      start: (value: TransportHandlers) => {
        handlers = value;
      },
      stop: vi.fn(),
      send: vi.fn(),
    } as unknown as Transport;
    const store = new AppStore(transport);
    store.start();
    store.readPositions.setLastReadMessageId("kept", "m1");
    store.readPositions.setLastReadMessageId("archived", "m2");
    store.readPositions.setLastReadMessageId("deleted", "m3");
    const folders = { pinned: [], recent: [] };
    const main: RemoteRoom = { ...pickle("main"), kind: "main" };

    handlers.message({ type: "rooms", rooms: [main], groups: [], folders });
    expect(store.readPositions.lastReadMessageId("deleted")).toBe("m3");

    handlers.message({ type: "rooms", rooms: [main, pickle("kept"), pickle("archived", true)], groups: [], folders });
    expect(store.readPositions.lastReadMessageId("kept")).toBe("m1");
    expect(store.readPositions.lastReadMessageId("archived")).toBe("m2");
    expect(store.readPositions.lastReadMessageId("deleted")).toBeUndefined();
  });
});
