/**
 * The phone's saved copy (docs/remote-pwa-plan.md decision 12): what a phone
 * shows while the Mac is out of reach, what replaces it, what gets saved, and
 * when it is removed. Driven through the store's own message path.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickyAgentSession, PickySessionMessage } from "../../../src/protocol";
import type { RemoteRoom } from "../../../src/remote/protocol";
import { roomsToDrop, sessionForCache, type CachedMain, type CachedRoomList, type CachedSession, type OfflineCache } from "./offline-cache";
import { OfflineCopy, SAVE_INTERVAL_MS } from "./offline-copy";
import { AppStore } from "./store";
import type { Transport, TransportHandlers } from "./transport";

const folders = { pinned: [], recent: [] };

function pickleRoom(id: string, title: string): RemoteRoom {
  return { id, kind: "pickle", title, status: "completed", unread: false, pinned: false, archived: false, groupIds: [], pendingQuestion: false, backgroundTasks: 0 };
}

function session(id: string, texts: string[]): PickyAgentSession {
  return {
    id,
    title: id,
    status: "completed",
    cwd: "/Users/you/project",
    createdAt: "2026-11-09T00:00:00Z",
    updatedAt: "2026-11-09T00:10:00Z",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    messages: texts.map((text, index): PickySessionMessage => ({ id: `${id}-m${index}`, kind: "assistant", text, createdAt: "2026-11-09T00:05:00Z" }) as PickySessionMessage),
    revision: 1,
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
  } as PickyAgentSession;
}

function memoryCache() {
  const state: { rooms?: CachedRoomList; main?: CachedMain; sessions: Map<string, CachedSession>; cleared: number } = { sessions: new Map(), cleared: 0 };
  const cache: OfflineCache = {
    loadRoomList: async () => state.rooms,
    loadMain: async () => state.main,
    loadSession: async (roomId) => state.sessions.get(roomId),
    saveRoomList: async (entry) => void (state.rooms = entry),
    saveMain: async (entry) => void (state.main = entry),
    saveSession: async (entry) => void state.sessions.set(entry.roomId, entry),
    clear: async () => {
      state.rooms = undefined;
      state.main = undefined;
      state.sessions.clear();
      state.cleared += 1;
    },
  };
  return { state, cache };
}

function phone() {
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
  return { store, handlers: () => handlers };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a phone that cannot reach the Mac", () => {
  it("shows the saved room list and an opened room, then live data replaces both", async () => {
    const { state, cache } = memoryCache();
    state.rooms = { deviceId: "dev_1", savedAt: 1_000, rooms: [pickleRoom("p1", "Release notes")], groups: [], folders };
    state.sessions.set("p1", { roomId: "p1", deviceId: "dev_1", savedAt: 900, session: session("p1", ["Saved answer"]) });
    const { store, handlers } = phone();
    const copy = new OfflineCopy(store, cache);

    expect(await copy.restore()).toBe("dev_1");
    expect(store.rooms.value.map((room) => room.title)).toEqual(["Release notes"]);
    expect(store.savedCopyAt.value).toBe(1_000);

    store.openRoom("p1");
    await flush();
    const saved = store.runtime("p1").value;
    expect(saved.loading).toBe(false);
    expect(saved.savedAt).toBe(900);
    expect(saved.session?.messages.map((message) => message.text)).toEqual(["Saved answer"]);

    handlers().status("open");
    handlers().message({ type: "rooms", rooms: [pickleRoom("p1", "Release notes v2")], groups: [], folders });
    expect(store.savedCopyAt.value).toBeUndefined();
    expect(store.rooms.value.map((room) => room.title)).toEqual(["Release notes v2"]);

    handlers().message({ type: "session.snapshot", sessionId: "p1", epoch: "e1", revision: 2, complete: true, omittedFields: [], projection: session("p1", ["Saved answer", "Live answer"]) });
    const live = store.runtime("p1").value;
    expect(live.savedAt).toBeUndefined();
    expect(live.session?.messages.map((message) => message.text)).toEqual(["Saved answer", "Live answer"]);
  });

  it("never covers live data with a copy read after the gateway answered", async () => {
    const { state, cache } = memoryCache();
    state.rooms = { deviceId: "dev_1", savedAt: 1_000, rooms: [pickleRoom("p1", "Old title")], groups: [], folders };
    const { store, handlers } = phone();
    handlers().message({ type: "rooms", rooms: [pickleRoom("p1", "Live title")], groups: [], folders });

    await new OfflineCopy(store, cache).restore();
    expect(store.rooms.value.map((room) => room.title)).toEqual(["Live title"]);
    expect(store.savedCopyAt.value).toBeUndefined();
  });

  it("does not show another device's copy", async () => {
    const { state, cache } = memoryCache();
    state.rooms = { deviceId: "dev_old", savedAt: 1_000, rooms: [pickleRoom("p1", "Someone else's")], groups: [], folders };
    const { store } = phone();
    store.device.value = { id: "dev_new", name: "iPhone" };

    expect(await new OfflineCopy(store, cache).restore()).toBeUndefined();
    expect(store.rooms.value).toEqual([]);
  });
});

describe("saving and forgetting", () => {
  it("saves live data only, and the newest state of a streaming room", async () => {
    vi.useFakeTimers();
    const { state, cache } = memoryCache();
    state.rooms = { deviceId: "dev_1", savedAt: 1_000, rooms: [pickleRoom("p1", "Saved")], groups: [], folders };
    const { store, handlers } = phone();
    const copy = new OfflineCopy(store, cache);
    copy.start();
    await copy.restore();
    store.device.value = { id: "dev_1", name: "iPhone" };
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);
    // Showing the copy did not write it back as if it were new.
    expect(state.rooms?.savedAt).toBe(1_000);

    handlers().status("open");
    handlers().message({ type: "rooms", rooms: [pickleRoom("p1", "Live")], groups: [], folders });
    handlers().message({ type: "session.snapshot", sessionId: "p1", epoch: "e1", revision: 1, complete: true, omittedFields: [], projection: session("p1", ["one"]) });
    handlers().message({ type: "session.snapshot", sessionId: "p1", epoch: "e2", revision: 1, complete: true, omittedFields: [], projection: session("p1", ["one", "two"]) });
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);

    expect(state.rooms?.rooms.map((room) => room.title)).toEqual(["Live"]);
    expect(state.sessions.get("p1")?.session.messages.map((message) => message.text)).toEqual(["one", "two"]);
    expect(state.sessions.get("p1")?.deviceId).toBe("dev_1");
  });

  it("saves nothing of a tool history the room asked for", async () => {
    vi.useFakeTimers();
    const { state, cache } = memoryCache();
    const { store, handlers } = phone();
    const copy = new OfflineCopy(store, cache);
    copy.start();
    store.device.value = { id: "dev_1", name: "iPhone" };
    handlers().status("open");
    handlers().message({ type: "rooms", rooms: [pickleRoom("p1", "Live")], groups: [], folders });
    handlers().message({ type: "session.snapshot", sessionId: "p1", epoch: "e1", revision: 1, complete: true, omittedFields: [], projection: session("p1", ["one"]) });

    const output = "<script>alert('tool output')</script>";
    const list = store.query({ type: "session.toolHistory", sessionId: "p1" });
    const detail = store.query({ type: "session.toolDetail", sessionId: "p1", toolCallId: "t1", part: "result" });
    handlers().message({ type: "query.result", queryId: "q_1", ok: true, data: { entries: [{ toolCallId: "t1", name: "bash", status: "succeeded", argsPreview: output, resultPreview: output }] } });
    handlers().message({ type: "query.result", queryId: "q_2", ok: true, data: { status: "ready", text: output } });
    expect(await list).toMatchObject({ ok: true });
    expect(await detail).toEqual({ ok: true, data: { status: "ready", text: output } });
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);

    expect(state.sessions.get("p1")?.session.messages.map((message) => message.text)).toEqual(["one"]);
    expect(JSON.stringify([...state.sessions.values(), state.rooms, state.main])).not.toContain("tool output");
  });

  it("removes the copy from the phone and the screen when the phone is no longer paired", async () => {
    const { state, cache } = memoryCache();
    state.rooms = { deviceId: "dev_1", savedAt: 1_000, rooms: [pickleRoom("p1", "Saved")], groups: [], folders };
    const { store } = phone();
    const copy = new OfflineCopy(store, cache);
    copy.start();
    await copy.restore();

    store.markRevoked();
    await flush();
    expect(state.cleared).toBe(1);
    expect(state.rooms).toBeUndefined();
    expect(store.rooms.value).toEqual([]);
    expect(store.savedCopyAt.value).toBeUndefined();
  });
});

describe("how much is kept", () => {
  it("keeps a room's newest messages", () => {
    const saved = sessionForCache(session("p1", ["a", "b", "c", "d"]), 2);
    expect(saved.messages.map((message) => message.text)).toEqual(["c", "d"]);
  });

  it("keeps a tool call's name and times but never what it read or wrote", () => {
    const secret = "<script>TOKEN=demo-not-a-secret</script>";
    const room = {
      ...session("p1", ["a"]),
      tools: [
        { toolCallId: "t1", name: "bash", status: "running" as const, preview: secret, argsPreview: secret, resultPreview: secret, resultJSONPreview: secret, startedAt: "2026-11-09T00:05:00Z" },
      ],
    };
    const saved = sessionForCache(room);
    expect(saved.tools).toEqual([{ toolCallId: "t1", name: "bash", status: "running", startedAt: "2026-11-09T00:05:00Z" }]);
    expect(JSON.stringify(saved)).not.toContain("TOKEN");
  });

  it("drops the rooms saved longest ago", () => {
    const saved = [
      { roomId: "new", savedAt: 30 },
      { roomId: "oldest", savedAt: 10 },
      { roomId: "middle", savedAt: 20 },
    ];
    expect(roomsToDrop(saved, 2)).toEqual(["oldest"]);
    expect(roomsToDrop(saved, 3)).toEqual([]);
  });
});
