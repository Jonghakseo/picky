/**
 * How the store folds what the gateway streams while Pickles work. A Mac with a
 * few busy Pickles sends several room list updates every second, so an update
 * must replace only the rooms it names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteRoom } from "../../../src/remote/protocol";
import { AppStore } from "./store";
import type { Transport, TransportHandlers } from "./transport";

const folders = { pinned: [], recent: [] };

function room(id: string, status: RemoteRoom["status"] = "completed"): RemoteRoom {
  return { id, kind: "pickle", title: id, status, unread: false, pinned: false, archived: false, groupIds: [], pendingQuestion: false, backgroundTasks: 0 };
}

function phone() {
  let handlers!: TransportHandlers;
  const transport = { start: (value: TransportHandlers) => void (handlers = value), stop: vi.fn(), send: vi.fn() } as unknown as Transport;
  const store = new AppStore(transport);
  store.start();
  return { store, receive: (value: Parameters<TransportHandlers["message"]>[0]) => handlers.message(value) };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});

afterEach(() => vi.unstubAllGlobals());

describe("room list updates", () => {
  it("replaces the rooms an update names and keeps every other room as it was", () => {
    const { store, receive } = phone();
    receive({ type: "rooms", rooms: [room("p1"), room("p2")], groups: [], folders });
    const untouched = store.rooms.value[0];

    receive({ type: "rooms.update", rooms: [room("p2", "running")] });

    expect(store.rooms.value.map((entry) => [entry.id, entry.status])).toEqual([["p1", "completed"], ["p2", "running"]]);
    // The same object, so the list row that shows it does not draw again.
    expect(store.rooms.value[0]).toBe(untouched);
  });

  it("leaves a saved copy on screen alone until the live list arrives", () => {
    const { store, receive } = phone();
    store.showSavedCopy({ rooms: { savedAt: 1_000, rooms: [room("p1")], groups: [], folders } });

    receive({ type: "rooms.update", rooms: [room("p1", "running")] });

    expect(store.rooms.value.map((entry) => entry.status)).toEqual(["completed"]);
    expect(store.savedCopyAt.value).toBe(1_000);
  });
});
