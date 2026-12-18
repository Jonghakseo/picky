/**
 * Opening a room the phone already holds, in memory or on the device: the opening names what is held (`have`, `known`),
 * the gateway answers with only the rest (`session.resumed`, or a snapshot with `kept`), and the room ends exactly as a
 * whole snapshot would leave it. Driven through the store's own message path, as the gateway's messages arrive.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickyAgentSession, PickySessionMessage } from "../../../src/protocol";
import { knownOf, snapshotAgainst } from "../../../src/remote/room-digest";
import type { RemoteServerMessage } from "../../../src/remote/protocol";
import { AppStore, OPENING_READ_WAIT_MS, SAVED_READ_WAIT_MS, type SavedSession } from "./store";
import type { Transport, TransportHandlers } from "./transport";

type Incoming = Parameters<TransportHandlers["message"]>[0];

function message(id: string, text: string): PickySessionMessage {
  return { id, kind: "agent_text", text, createdAt: "2026-12-17T10:05:00Z" } as PickySessionMessage;
}

function session(id: string, count: number, extra: Partial<PickyAgentSession> = {}): PickyAgentSession {
  return {
    id,
    title: id,
    status: "running",
    cwd: "/Users/you/project",
    createdAt: "2026-12-17T10:00:00Z",
    updatedAt: "2026-12-17T10:10:00Z",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    subagentRuns: [],
    messages: Array.from({ length: count }, (_, index) => message(`${id}-m${index}`, `reply ${index}`)),
    revision: 1,
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...extra,
  } as PickyAgentSession;
}

function snapshot(projection: PickyAgentSession, revision = 1, extra: Partial<Extract<RemoteServerMessage, { type: "session.snapshot" }>> = {}): Incoming {
  return { type: "session.snapshot", sessionId: projection.id, epoch: "e1", revision, complete: true, omittedFields: [], projection, base: "g.1", ...extra } as Incoming;
}

/** The room a phone shows: a whole snapshot of `mac` at `revision` from scratch, for comparing. */
function shownFrom(mac: PickyAgentSession, revision = 1): PickyAgentSession | undefined {
  const fresh = phone();
  fresh.store.openRoom(mac.id);
  fresh.receive(snapshot(mac, revision));
  return fresh.store.runtime(mac.id).value.session;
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
    receive: (value: Incoming) => handlers.message(value),
    status: (value: Parameters<TransportHandlers["status"]>[0]) => handlers.status(value),
    opens: () => send.mock.calls.map(([sent]) => sent as { type: string; roomId?: string; have?: unknown; known?: unknown }).filter((sent) => sent.type === "room.open"),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a room this phone holds in memory", () => {
  function heldAndClosed(count = 3) {
    const opened = phone();
    opened.store.openRoom("p1");
    opened.receive(snapshot(session("p1", count)));
    opened.store.closeRoom("p1");
    opened.send.mockClear();
    return opened;
  }

  it("is named with its place and its content, and the catch-up brings it up to date without a snapshot", () => {
    const { store, send, receive, opens } = heldAndClosed();

    store.openRoom("p1");
    expect(opens()).toEqual([{ type: "room.open", roomId: "p1", have: { epoch: "e1", revision: 1, base: "g.1" }, known: knownOf(store.runtime("p1").value.session!) }]);
    expect(store.runtime("p1").value.awaitingLive).toBe(true);

    receive({ type: "session.resumed", sessionId: "p1", epoch: "e1", base: "g.1", baseRevision: 1, revision: 7, mutations: [{ type: "messageAppend", message: message("p1-new", "Second reply") }] } as Incoming);
    const held = store.runtime("p1").value;
    expect(held.session?.messages.map((entry) => entry.text)).toEqual(["reply 0", "reply 1", "reply 2", "Second reply"]);
    expect(held.revision).toBe(7);
    expect(held.awaitingLive).toBeUndefined();

    // Live frames continue from the caught-up revision.
    receive({ type: "session.transaction", sessionId: "p1", epoch: "e1", baseRevision: 7, revision: 8, mutations: [{ type: "messageAppend", message: message("p1-next", "Third") }] } as Incoming);
    expect(store.runtime("p1").value.session?.messages).toHaveLength(5);
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "room.resync" }));
  });

  it("is named again when the socket comes back, once per connection", () => {
    const { store, status, opens, send, receive } = phone();
    store.openRoom("p1");
    receive(snapshot(session("p1", 2)));
    send.mockClear();
    status("offline");
    status("open");
    // The room screen drawing again opens nothing more on the same connection.
    store.openRoom("p1");
    expect(opens()).toEqual([{ type: "room.open", roomId: "p1", have: { epoch: "e1", revision: 1, base: "g.1" }, known: knownOf(store.runtime("p1").value.session!) }]);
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
    const resumed = { type: "session.resumed", sessionId: "p1", epoch: "e1", base: "g.1", baseRevision: 1, revision: 2, mutations: [{ type: "metaPatch", patch: { lastSummary: "Working" } }] } as Incoming;
    receive(resumed);
    receive(resumed);
    expect(store.runtime("p1").value).toMatchObject({ revision: 2, awaitingLive: undefined });
    expect(store.runtime("p1").value.session?.lastSummary).toBe("Working");
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "room.resync" }));
  });

  it("names no place for a room an older gateway sent without a base, only its content", () => {
    const { store, send, receive, opens } = phone();
    store.openRoom("p1");
    receive(snapshot(session("p1", 2), 1, { base: undefined }));
    store.closeRoom("p1");
    send.mockClear();
    store.openRoom("p1");
    expect(opens()[0]).not.toHaveProperty("have");
    expect(opens()[0]).toHaveProperty("known");
  });

  it("takes a snapshot of only the rest and ends as a whole snapshot would leave it", () => {
    const { store, send, receive } = heldAndClosed(70);
    const mac = { ...session("p1", 70), messages: [...session("p1", 70).messages!, message("p1-new", "after a restart")], lastSummary: "New epoch" };
    store.openRoom("p1");
    const { projection, kept } = snapshotAgainst(mac, knownOf(store.runtime("p1").value.session!));
    expect(projection.messages).toHaveLength(1);

    receive({ type: "session.snapshot", sessionId: "p1", epoch: "e2", revision: 1, complete: true, omittedFields: [], projection, kept, base: "g.2" } as Incoming);
    const held = store.runtime("p1").value;
    expect(held.session).toEqual(shownFrom(mac));
    expect(held).toMatchObject({ epoch: "e2", base: "g.2" });
    expect(held.awaitingLive).toBeUndefined();
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "room.resync" }));
  });

  it("asks for all of it when the snapshot assumed what it no longer holds", () => {
    // The phone holds a room whose first reply differs from what the gateway compared against.
    const { store, send, receive } = phone();
    store.openRoom("p1");
    receive(snapshot(session("p1", 40, { messages: session("p1", 40).messages!.map((entry, index) => (index === 0 ? { ...entry, text: "edited elsewhere" } : entry)) })));
    store.closeRoom("p1");
    send.mockClear();
    const mac = session("p1", 41);
    const { projection, kept } = snapshotAgainst(mac, knownOf(session("p1", 40)));
    expect(kept?.messages.count).toBe(40);
    store.openRoom("p1");
    receive({ type: "session.snapshot", sessionId: "p1", epoch: "e2", revision: 1, complete: true, omittedFields: [], projection, kept, base: "g.2" } as Incoming);
    expect(send).toHaveBeenCalledWith({ type: "room.resync", roomId: "p1" });
    expect(store.runtime("p1").value).toMatchObject({ awaitingSnapshot: true, epoch: "e1" });
    expect(store.runtime("p1").value.session?.messages).toHaveLength(40);

    // A second one while that resync is on its way asks nothing more.
    send.mockClear();
    receive({ type: "session.snapshot", sessionId: "p1", epoch: "e2", revision: 1, complete: true, omittedFields: [], projection, kept, base: "g.2" } as Incoming);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("a room this phone kept on the device", () => {
  const cursor = { epoch: "e1", revision: 4, base: "g.1" };

  function withCopy(saved: SavedSession | undefined, delayMs = 0) {
    const opened = phone();
    const load = vi.fn(() => new Promise<SavedSession | undefined>((resolve) => setTimeout(() => resolve(saved), delayMs)));
    opened.store.showSavedCopy({ loadSession: load });
    return { ...opened, load };
  }

  it("is on screen at once and named in the opening, which waits for it to be read", async () => {
    vi.useFakeTimers();
    const saved = session("p1", 50, { revision: 4 });
    const { store, status, opens, receive, send } = withCopy({ savedAt: 1_000, session: saved, complete: true, cursor }, 30);
    status("open");
    store.openRoom("p1");
    expect(opens()).toEqual([]);

    await vi.advanceTimersByTimeAsync(30);
    const held = store.runtime("p1").value;
    expect(held).toMatchObject({ savedAt: 1_000, awaitingLive: true, epoch: "e1", revision: 4, base: "g.1", loading: false });
    expect(held.session?.messages).toHaveLength(50);
    expect(opens()).toEqual([{ type: "room.open", roomId: "p1", have: cursor, known: knownOf(held.session!) }]);

    const saves = vi.fn();
    store.onLiveSession = saves;
    receive({ type: "session.resumed", sessionId: "p1", epoch: "e1", base: "g.1", baseRevision: 4, revision: 6, mutations: [{ type: "messageAppend", message: message("p1-new", "while away") }] } as Incoming);
    const live = store.runtime("p1").value;
    expect(live.savedAt).toBeUndefined();
    expect(live.awaitingLive).toBeUndefined();
    expect(live.session?.messages.at(-1)?.text).toBe("while away");
    // The device's copy moves on with the room it was resumed from.
    expect(saves).toHaveBeenCalledWith("p1", live.session, { epoch: "e1", revision: 6, base: "g.1" });
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "room.resync" }));
  });

  it("is only shown, never named, when it was cut to its newest messages", async () => {
    vi.useFakeTimers();
    const { store, status, opens } = withCopy({ savedAt: 1_000, session: session("p1", 5), complete: false });
    status("open");
    store.openRoom("p1");
    await vi.advanceTimersByTimeAsync(0);
    expect(store.runtime("p1").value).toMatchObject({ savedAt: 1_000 });
    expect(store.runtime("p1").value.projection).toBeUndefined();
    expect(opens()).toEqual([{ type: "room.open", roomId: "p1" }]);
  });

  it("does not hold the opening back when reading it takes long", async () => {
    vi.useFakeTimers();
    const { store, status, opens } = withCopy({ savedAt: 1_000, session: session("p1", 5), complete: true, cursor }, 5_000);
    status("open");
    store.openRoom("p1");
    await vi.advanceTimersByTimeAsync(SAVED_READ_WAIT_MS);
    expect(opens()).toEqual([{ type: "room.open", roomId: "p1" }]);
    // The late copy does not open the room a second time.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(opens()).toHaveLength(1);
  });

  it("is named once when the socket opens while it is being read", async () => {
    vi.useFakeTimers();
    const { store, status, opens } = withCopy({ savedAt: 1_000, session: session("p1", 5), complete: true, cursor }, 50);
    store.openRoom("p1");
    status("open");
    await vi.advanceTimersByTimeAsync(50);
    expect(opens()).toHaveLength(1);
    expect(opens()[0]).toMatchObject({ have: cursor });
  });

  it("gives way to a snapshot that arrives before it was read", async () => {
    vi.useFakeTimers();
    const { store, status, receive } = withCopy({ savedAt: 1_000, session: session("p1", 5), complete: true, cursor }, 50);
    status("open");
    store.openRoom("p1");
    await vi.advanceTimersByTimeAsync(SAVED_READ_WAIT_MS);
    receive(snapshot(session("p1", 8), 9, { epoch: "e9" }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.runtime("p1").value).toMatchObject({ epoch: "e9", revision: 9 });
    expect(store.runtime("p1").value.savedAt).toBeUndefined();
    expect(store.runtime("p1").value.session?.messages).toHaveLength(8);
  });

  it("ends as a whole snapshot would leave it when the gateway answers with only the rest", async () => {
    const saved = session("p1", 64, { revision: 4 });
    const { store, status, receive, send } = withCopy({ savedAt: 1_000, session: saved, complete: true }, 0);
    status("open");
    store.openRoom("p1");
    await flush();
    await flush();
    const mac = { ...saved, messages: [...saved.messages!, message("p1-new", "new")] };
    const { projection, kept } = snapshotAgainst(mac, knownOf(store.runtime("p1").value.session!));
    receive({ type: "session.snapshot", sessionId: "p1", epoch: "e2", revision: 2, complete: true, omittedFields: [], projection, kept, base: "g.9" } as Incoming);
    expect(store.runtime("p1").value.session).toEqual(shownFrom(mac, 2));
    expect(store.runtime("p1").value.savedAt).toBeUndefined();
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "room.resync" }));
  });
});

describe("a launch into a room this phone kept on the device", () => {
  const cursor = { epoch: "e1", revision: 4, base: "g.1" };

  /** A store that opens `p1` with its copy read in `readMs`, then connects, as main.tsx launches. */
  function launching(readMs: number) {
    let handlers: TransportHandlers | undefined;
    const send = vi.fn();
    const start = vi.fn((value: TransportHandlers) => void (handlers = value));
    const store = new AppStore({ start, stop: vi.fn(), send } as unknown as Transport);
    const saved = session("p1", 50, { revision: 4 });
    store.showSavedCopy({ loadSession: () => new Promise((resolve) => setTimeout(() => resolve({ savedAt: 1_000, session: saved, complete: true, cursor }), readMs)) });
    store.openRoom("p1");
    store.start();
    return { store, start, send, handlers: () => handlers! };
  }

  it("connects once the room is read, and the socket's address names what it holds", async () => {
    vi.useFakeTimers();
    const { store, start, send, handlers } = launching(30);
    expect(start).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30);
    expect(start).toHaveBeenCalledTimes(1);
    const held = store.runtime("p1").value;
    expect(handlers().opening?.()).toEqual([{ type: "room.open", roomId: "p1", have: cursor, known: knownOf(held.session!) }]);
    // The gateway read the address: the room is not opened a second time on the socket (before it opened, the
    // transport drops what is sent).
    const sentBefore = send.mock.calls.length;
    handlers().status("open", undefined, ["p1"]);
    await vi.advanceTimersByTimeAsync(SAVED_READ_WAIT_MS);
    expect(send.mock.calls.slice(sentBefore)).toEqual([]);
  });

  it("does not hold the socket back for a slow read, and opens the room on the socket once read", async () => {
    vi.useFakeTimers();
    const { start, send, handlers } = launching(OPENING_READ_WAIT_MS + 100);
    await vi.advanceTimersByTimeAsync(OPENING_READ_WAIT_MS);
    expect(start).toHaveBeenCalledTimes(1);
    expect(handlers().opening?.()).toEqual([]);
    handlers().status("open", undefined, []);
    await vi.advanceTimersByTimeAsync(100);
    expect(send.mock.calls.map(([sent]) => sent)).toEqual([expect.objectContaining({ type: "room.open", roomId: "p1", have: cursor })]);
  });

  it("carries the opening of a room with no copy on the device once the read finds none", async () => {
    vi.useFakeTimers();
    let handlers: TransportHandlers | undefined;
    const start = vi.fn((value: TransportHandlers) => void (handlers = value));
    const store = new AppStore({ start, stop: vi.fn(), send: vi.fn() } as unknown as Transport);
    store.showSavedCopy({ loadSession: () => new Promise((resolve) => setTimeout(() => resolve(undefined), 30)) });
    store.openRoom("p-new");
    store.start();
    await vi.advanceTimersByTimeAsync(30);
    expect(start).toHaveBeenCalledTimes(1);
    expect(handlers?.opening?.()).toEqual([{ type: "room.open", roomId: "p-new" }]);
  });

  it("does not connect once stopped while it waited", async () => {
    vi.useFakeTimers();
    const { store, start } = launching(30);
    store.stop();
    await vi.advanceTimersByTimeAsync(OPENING_READ_WAIT_MS);
    expect(start).not.toHaveBeenCalled();
  });
});
