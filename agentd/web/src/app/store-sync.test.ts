/**
 * How the store folds what the gateway streams while Pickles work: room list
 * updates and projection frames. A Mac with a few busy Pickles sends several of
 * each every second, so a frame that changes nothing on screen must leave the
 * store's objects alone, and one that does must replace only what it changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickyAgentSession, PickySessionMessage } from "../../../src/protocol";
import type { RemoteRoom } from "../../../src/remote/protocol";
import { setLocale } from "./i18n";
import { AppStore } from "./store";
import type { Transport, TransportHandlers } from "./transport";

const folders = { pinned: [], recent: [] };

function room(id: string, status: RemoteRoom["status"] = "completed"): RemoteRoom {
  return { id, kind: "pickle", title: id, status, unread: false, pinned: false, archived: false, groupIds: [], pendingQuestion: false, backgroundTasks: 0 };
}

function message(id: string, text: string): PickySessionMessage {
  return { id, kind: "agent_text", text, createdAt: "2026-11-09T00:05:00Z" } as PickySessionMessage;
}

function session(id: string): PickyAgentSession {
  return {
    id,
    title: id,
    status: "running",
    cwd: "/Users/you/project",
    createdAt: "2026-11-09T00:00:00Z",
    updatedAt: "2026-11-09T00:10:00Z",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    messages: [message(`${id}-m1`, "First reply")],
    revision: 1,
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
  } as PickyAgentSession;
}

function phone() {
  let handlers!: TransportHandlers;
  const send = vi.fn();
  const transport = { start: (value: TransportHandlers) => void (handlers = value), stop: vi.fn(), send } as unknown as Transport;
  const store = new AppStore(transport);
  store.start();
  return {
    store,
    send,
    receive: (value: Parameters<TransportHandlers["message"]>[0]) => handlers.message(value),
    status: (value: Parameters<TransportHandlers["status"]>[0]) => handlers.status(value),
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});

afterEach(() => vi.unstubAllGlobals());

describe("room list updates", () => {
  it("shows a Pickle nobody has named yet in this phone's language, in the list and in later updates", () => {
    // The build inlines the strings; a test run has none, so this gives the two the store asks for.
    vi.stubGlobal("__STRINGS__", { ko: { "remote.roomList.newPickle": "새 피클" }, en: { "remote.roomList.newPickle": "New Pickle" } });
    setLocale("ko");
    try {
      const { store, receive } = phone();
      receive({ type: "rooms", rooms: [{ ...room("p1"), title: "New Pickle · picky" }, { ...room("p2"), title: "Fix login" }], groups: [], folders });
      expect(store.rooms.value.map((entry) => entry.title)).toEqual(["새 피클 · picky", "Fix login"]);

      receive({ type: "rooms.update", rooms: [{ ...room("p2", "running"), title: "New Pickle" }] });
      expect(store.room("p2")?.title).toBe("새 피클");
    } finally {
      setLocale("en");
    }
  });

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

describe("projection frames for an open room", () => {
  it("keeps the session for a frame the gateway emptied, and the next frame still applies", () => {
    const { store, send, receive } = phone();
    const saved = vi.fn();
    store.onLiveSession = saved;
    store.openRoom("p1");
    receive({ type: "session.snapshot", sessionId: "p1", epoch: "e1", revision: 1, complete: true, omittedFields: [], projection: session("p1") });
    const before = store.runtime("p1").value.session;
    saved.mockClear();

    // A log line: the gateway strips it and forwards the empty frame to keep the revision chain.
    receive({ type: "session.transaction", sessionId: "p1", epoch: "e1", baseRevision: 1, revision: 2, mutations: [] });
    expect(store.runtime("p1").value.session).toBe(before);
    expect(saved).not.toHaveBeenCalled();

    // A tool update changes the session but not its conversation: the message list is the same one.
    receive({
      type: "session.transaction", sessionId: "p1", epoch: "e1", baseRevision: 2, revision: 3,
      mutations: [{ type: "toolUpsert", tool: { toolCallId: "t1", toolName: "bash", status: "running", startedAt: "2026-11-09T00:11:00Z" } }],
    } as Parameters<TransportHandlers["message"]>[0]);
    const withTool = store.runtime("p1").value.session;
    expect(withTool).not.toBe(before);
    expect(withTool?.tools.map((tool) => tool.toolCallId)).toEqual(["t1"]);
    expect(withTool?.messages).toBe(before?.messages);

    receive({
      type: "session.transaction", sessionId: "p1", epoch: "e1", baseRevision: 3, revision: 4,
      mutations: [{ type: "messageAppend", message: message("p1-m2", "Second reply") }],
    } as Parameters<TransportHandlers["message"]>[0]);
    expect(store.runtime("p1").value.session?.messages.map((entry) => entry.text)).toEqual(["First reply", "Second reply"]);
    expect(saved).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "room.resync" }));
  });
});

describe("opening a room this phone still holds", () => {
  type Incoming = Parameters<TransportHandlers["message"]>[0];
  const snapshot = { type: "session.snapshot", sessionId: "p1", epoch: "e1", revision: 1, complete: true, omittedFields: [], projection: session("p1"), base: "g.1" } as Incoming;

  function heldAndClosed() {
    const opened = phone();
    opened.store.openRoom("p1");
    opened.receive(snapshot);
    opened.store.closeRoom("p1");
    opened.send.mockClear();
    return opened;
  }

  it("names what it holds, and the catch-up brings it up to date without a snapshot", () => {
    const { store, send, receive } = heldAndClosed();

    store.openRoom("p1");
    expect(send).toHaveBeenCalledWith({ type: "room.open", roomId: "p1", have: { epoch: "e1", revision: 1, base: "g.1" } });
    expect(store.runtime("p1").value.awaitingLive).toBe(true);

    receive({
      type: "session.resumed", sessionId: "p1", epoch: "e1", base: "g.1", baseRevision: 1, revision: 7,
      mutations: [{ type: "messageAppend", message: message("p1-m2", "Second reply") }],
    } as Incoming);
    const held = store.runtime("p1").value;
    expect(held.session?.messages.map((entry) => entry.text)).toEqual(["First reply", "Second reply"]);
    expect(held.revision).toBe(7);
    expect(held.awaitingLive).toBeUndefined();

    // Live frames continue from the caught-up revision.
    receive({ type: "session.transaction", sessionId: "p1", epoch: "e1", baseRevision: 7, revision: 8, mutations: [{ type: "messageAppend", message: message("p1-m3", "Third") }] } as Incoming);
    expect(store.runtime("p1").value.session?.messages).toHaveLength(3);
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "room.resync" }));
  });

  it("names it again when the socket comes back", () => {
    const { store, send, receive, status } = phone();
    store.openRoom("p1");
    receive(snapshot);
    send.mockClear();

    status("offline");
    status("open");
    expect(send).toHaveBeenCalledWith({ type: "room.open", roomId: "p1", have: { epoch: "e1", revision: 1, base: "g.1" } });
  });

  it("asks for a snapshot when the catch-up does not start where it is", () => {
    const { store, send, receive } = heldAndClosed();
    store.openRoom("p1");
    receive({ type: "session.resumed", sessionId: "p1", epoch: "e1", base: "g.2", baseRevision: 1, revision: 3, mutations: [] } as Incoming);
    expect(send).toHaveBeenCalledWith({ type: "room.resync", roomId: "p1" });
    expect(store.runtime("p1").value.awaitingSnapshot).toBe(true);
  });

  it("only stops waiting on a second answer it already caught up with", () => {
    const { store, send, receive } = heldAndClosed();
    store.openRoom("p1");
    store.openRoom("p1");
    const resumed = { type: "session.resumed", sessionId: "p1", epoch: "e1", base: "g.1", baseRevision: 1, revision: 2, mutations: [{ type: "metaPatch", patch: { lastSummary: "Working" } }] } as Incoming;
    receive(resumed);
    receive(resumed);
    expect(store.runtime("p1").value).toMatchObject({ revision: 2, awaitingLive: undefined });
    expect(store.runtime("p1").value.session?.lastSummary).toBe("Working");
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "room.resync" }));
  });

  it("names nothing for a room an older gateway sent without a base", () => {
    const { store, send, receive } = phone();
    store.openRoom("p1");
    receive({ ...snapshot, base: undefined } as Incoming);
    store.closeRoom("p1");
    send.mockClear();
    store.openRoom("p1");
    expect(send).toHaveBeenCalledWith({ type: "room.open", roomId: "p1" });
  });
});
