import { afterEach, describe, expect, it, vi } from "vitest";

import { PRUNE_GRACE_MS, ReadPositionStore } from "./read-positions";
import { AppStore } from "./store";
import type { Transport, TransportHandlers } from "./transport";
import type { RemoteRoom } from "../../../src/remote/protocol";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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
    let clock = 1_000;
    const store = new ReadPositionStore(storage, () => clock);
    store.setLastReadMessageId("session-1", "message-3");
    store.setLastReadMessageId("session-2", "message-9");
    store.setLastReadMessageId("session-1", "message-4");

    const reloaded = new ReadPositionStore(storage, () => clock);
    expect(reloaded.lastReadMessageId("session-1")).toBe("message-4");
    expect(reloaded.lastReadMessageId("session-2")).toBe("message-9");
    expect(reloaded.lastReadMessageId("session-unknown")).toBeUndefined();

    // Missing from one list is not gone yet: a gateway that just started lists Pickles as each daemon reports in.
    reloaded.prune(new Set(["session-2"]));
    expect(reloaded.lastReadMessageId("session-1")).toBe("message-4");
    clock += PRUNE_GRACE_MS;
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
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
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

    const listed = { type: "rooms" as const, rooms: [main, pickle("kept"), pickle("archived", true)], groups: [], folders };
    handlers.message(listed);
    // A list still filling in after a gateway restart looks the same at first.
    expect(store.readPositions.lastReadMessageId("deleted")).toBe("m3");
    // Back in the list in time: kept.
    handlers.message({ ...listed, rooms: [...listed.rooms, pickle("deleted")] });
    vi.setSystemTime(1_000_000 + PRUNE_GRACE_MS);
    handlers.message(listed);
    expect(store.readPositions.lastReadMessageId("deleted")).toBe("m3");
    vi.setSystemTime(1_000_000 + 2 * PRUNE_GRACE_MS);
    handlers.message(listed);
    expect(store.readPositions.lastReadMessageId("deleted")).toBeUndefined();
    expect(store.readPositions.lastReadMessageId("kept")).toBe("m1");
    expect(store.readPositions.lastReadMessageId("archived")).toBe("m2");
    expect(store.readPositions.lastReadMessageId("deleted")).toBeUndefined();
  });
});

describe("a room's reading position waits for the Mac's current snapshot", () => {
  it("marks a reopened room as not current until this opening's snapshot arrives, even one with nothing new", () => {
    vi.stubGlobal("localStorage", memoryStorage());
    let handlers!: TransportHandlers;
    const transport = { start: (value: TransportHandlers) => (handlers = value), stop: vi.fn(), send: vi.fn() } as unknown as Transport;
    const store = new AppStore(transport);
    store.start();
    const snapshot = {
      type: "session.snapshot" as const,
      sessionId: "s1",
      epoch: "e1",
      revision: 3,
      complete: true,
      omittedFields: [],
      projection: { id: "s1", title: "s1", status: "completed", cwd: "/tmp", createdAt: "2026-12-12T09:00:00.000Z", updatedAt: "2026-12-12T09:00:00.000Z", messages: [], revision: 3 },
    } as unknown as Parameters<TransportHandlers["message"]>[0];

    store.openRoom("s1");
    expect(store.runtime("s1").value.awaitingLive).toBe(true);
    handlers.message(snapshot);
    expect(store.runtime("s1").value.awaitingLive).toBeUndefined();
    expect(store.runtime("s1").value.session).toBeDefined();

    // Closed: the session held gets no frames from here, so it is marked before the room can open again (the room's first
    // render comes before the opening's effect).
    store.closeRoom("s1");
    expect(store.runtime("s1").value.awaitingLive).toBe(true);
    store.openRoom("s1");
    expect(store.runtime("s1").value.awaitingLive).toBe(true);
    // The gateway's snapshot has the same revision: what was held is current after all.
    handlers.message(snapshot);
    expect(store.runtime("s1").value.awaitingLive).toBeUndefined();
  });
});

describe("a cold start's saved copy", () => {
  it("is shown as not current until the room's snapshot arrives", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    const transport = { start: vi.fn(), stop: vi.fn(), send: vi.fn() } as unknown as Transport;
    const store = new AppStore(transport);
    store.openRoom("s1");
    const session = { id: "s1", title: "s1", status: "completed", cwd: "/tmp", createdAt: "2026-12-12T09:00:00.000Z", updatedAt: "2026-12-12T09:00:00.000Z", messages: [] };
    store.showSavedCopy({ loadSession: async () => ({ savedAt: 1, session: session as never }) });
    await Promise.resolve();
    await Promise.resolve();
    expect(store.runtime("s1").value.session).toBeDefined();
    expect(store.runtime("s1").value.awaitingLive).toBe(true);
  });
});
