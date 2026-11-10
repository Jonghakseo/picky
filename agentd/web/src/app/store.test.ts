import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteRoom } from "../../../src/remote/protocol";
import { AppStore } from "./store";
import type { Transport, TransportHandlers } from "./transport";

afterEach(() => vi.unstubAllGlobals());

describe("main-agent display name", () => {
  it("updates the title from room events without losing the open room, draft, or ongoing conversation", () => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
    let handlers!: TransportHandlers;
    const transport: Transport = {
      start: (value) => { handlers = value; },
      stop: vi.fn(), send: vi.fn(), me: vi.fn(), pair: vi.fn(), unpair: vi.fn(),
      upload: vi.fn(), uploadUrl: vi.fn(), dictate: vi.fn(),
      fileMeta: vi.fn(), fileUrl: vi.fn(), pushSubscribe: vi.fn(),
      pushUnsubscribe: vi.fn(), pushTest: vi.fn(),
    };
    const store = new AppStore(transport);
    store.start();
    const room: RemoteRoom = {
      id: "main", kind: "main", title: "Picky", status: "running",
      unread: true, pinned: true, archived: false, groupIds: [],
      pendingQuestion: true, backgroundTasks: 1,
    };
    const conversation = {
      messages: [{ id: "reply-1", role: "assistant" as const, text: "Working on it", createdAt: "2026-10-15T12:00:00Z" }],
      busy: true, tasks: [], decisions: [],
    };
    handlers.message({ type: "rooms", rooms: [room], groups: [], folders: { pinned: [], recent: [] } });
    handlers.message({ type: "main.state", state: conversation });
    store.openRoom("main");
    store.saveDraft("main", "Keep this unsent follow-up");

    handlers.message({
      type: "rooms", rooms: [{ ...room, title: "루미 🌿" }],
      groups: [], folders: { pinned: [], recent: [] },
    });

    // RoomScreen and the room list both read this same projection.
    expect(store.room("main")).toEqual({ ...room, title: "루미 🌿" });
    expect(store.loadDraft("main")).toBe("Keep this unsent follow-up");
    expect(store.main.value).toEqual(conversation);
    expect(store.runtime("main").value.loading).toBe(false);
    expect(transport.send).toHaveBeenCalledTimes(1);
    expect(transport.send).toHaveBeenCalledWith({ type: "room.open", roomId: "main" });

    // Reconnection still subscribes by the stable identifier, never by the name.
    handlers.status("offline");
    handlers.status("open");
    expect(transport.send).toHaveBeenLastCalledWith({ type: "room.open", roomId: "main" });
    expect(store.loadDraft("main")).toBe("Keep this unsent follow-up");
    store.stop();
  });
});

describe("retry state of an open Pickle room", () => {
  function connectedStore() {
    let handlers!: TransportHandlers;
    const transport: Transport = {
      start: (value) => { handlers = value; },
      stop: vi.fn(), send: vi.fn(), me: vi.fn(), pair: vi.fn(), unpair: vi.fn(),
      upload: vi.fn(), uploadUrl: vi.fn(), dictate: vi.fn(),
      fileMeta: vi.fn(), fileUrl: vi.fn(), pushSubscribe: vi.fn(),
      pushUnsubscribe: vi.fn(), pushTest: vi.fn(),
    };
    const store = new AppStore(transport);
    store.start();
    return { store, handlers: () => handlers };
  }
  const retry = { attempt: 1, maxAttempts: 3, errorMessage: "overloaded" };

  it("is held until the gateway says it ended, and survives a snapshot", () => {
    const { store, handlers } = connectedStore();
    handlers().message({ type: "session.autoRetry", sessionId: "s1", retry });
    expect(store.runtime("s1").value.autoRetry).toEqual(retry);

    handlers().message({
      type: "session.snapshot", sessionId: "s1", epoch: "e", revision: 1, complete: true, omittedFields: [],
      projection: { id: "s1", title: "s1", status: "running", messages: [], logs: [] } as never,
    });
    expect(store.runtime("s1").value.autoRetry).toEqual(retry);
    expect(store.runtime("s1").value.session?.id).toBe("s1");

    handlers().message({ type: "session.autoRetry", sessionId: "s1" });
    expect(store.runtime("s1").value.autoRetry).toBeUndefined();
  });

  it("is dropped on reconnect, because an end announced while the socket was down is never heard", () => {
    const { store, handlers } = connectedStore();
    handlers().message({ type: "session.autoRetry", sessionId: "s1", retry });

    handlers().status("offline");
    handlers().status("open");

    expect(store.runtime("s1").value.autoRetry).toBeUndefined();
  });
});
