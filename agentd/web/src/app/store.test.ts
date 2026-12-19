import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteRoom } from "../../../src/remote/protocol";
import { captureCleanupOnSuccess, captureRequestKey, loadCaptureDraft, saveCaptureDraft } from "./quick-capture";
import { AppStore } from "./store";
import type { Transport, TransportHandlers } from "./transport";

afterEach(() => vi.unstubAllGlobals());

describe("drafts belong to a pairing", () => {
  function tab() {
    let handlers!: TransportHandlers;
    const store = new AppStore({
      start: (h) => { handlers = h; }, send: vi.fn(), stop: vi.fn(),
      me: vi.fn(), pair: vi.fn(), unpair: vi.fn(), upload: vi.fn(), uploadUrl: vi.fn(), dictate: vi.fn(),
      fileMeta: vi.fn(), fileUrl: vi.fn(), pushSubscribe: vi.fn(), pushUnsubscribe: vi.fn(), pushTest: vi.fn(),
    });
    store.start();
    return { store, handlers };
  }

  it("can start and pair when the browser refuses storage reads", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new DOMException("Blocked", "SecurityError"); } });
    const { store } = tab();
    store.beginPairing();
    expect(store.loadDraft("main")).toBe("");
  });

  function sharedStorage(saved = new Map<string, string>()) {
    vi.stubGlobal("localStorage", {
      get length() { return saved.size; }, key: (i: number) => [...saved.keys()][i] ?? null,
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
  }

  function welcome(handlers: TransportHandlers, id: string) {
    handlers.message({ type: "welcome", protocolVersion: 1, device: { id, name: "Phone" }, mac: { connected: true, dictation: { available: true } }, serverTime: "2026-12-12T00:00:00Z" });
  }

  it.each(["D1", "D2", undefined])("rejoins the new owner's saved drafts and retry key on welcome (previous: %s)", (previous) => {
    sharedStorage();
    const { store, handlers } = tab();
    if (previous) welcome(handlers, previous);
    const old = store.drafts;
    const revision = store.draftRevision.value;
    handlers.status("offline");
    const other = tab();
    other.store.beginPairing();
    welcome(other.handlers, "D2");
    other.store.saveDraft("main", "saved by D2");
    const capture = { title: "remember", body: "notes" };
    saveCaptureDraft(other.store.drafts, capture);
    const content = { ...capture, files: [], when: "now" };
    captureRequestKey(other.store.drafts, content, () => "pending");

    handlers.status("open");
    welcome(handlers, "D2");
    expect(store.loadDraft("main")).toBe("saved by D2");
    expect(store.draftRevision.value).toBeGreaterThan(revision);
    expect(loadCaptureDraft(store.drafts)).toEqual(capture);
    expect(captureRequestKey(store.drafts, content, () => "duplicate")).toBe("pending");
    store.saveDraft("main", "edited after reconnect");
    store.saveDraft("main", "late old send", old);
    saveCaptureDraft(old, { title: "", body: "" });
    expect(other.store.loadDraft("main")).toBe("edited after reconnect");
    expect(loadCaptureDraft(other.store.drafts)).toEqual(capture);
    expect(captureCleanupOnSuccess(store.drafts)()).toBe(true);
    expect(loadCaptureDraft(other.store.drafts).title).toBe("");
  });

  it("ignores a stale device welcome and revoke instead of joining or wiping a different owner", () => {
    sharedStorage();
    const old = tab();
    welcome(old.handlers, "D1");
    const current = tab();
    current.store.bindDraftDevice("D2", "D1");
    current.store.saveDraft("main", "private D2");
    welcome(old.handlers, "D1");
    expect(old.store.loadDraft("main")).toBe("");
    old.store.saveDraft("main", "late D1");
    old.handlers.message({ type: "revoked" });
    expect(current.store.loadDraft("main")).toBe("private D2");
  });

  it("removes legacy room and capture data on revocation, not on a drop, lock or reload", () => {
    const saved = new Map([["picky.captureDraft", "private"], ["picky.captureRequest", "key"], ["picky.draft.closed", "other"], ["pref", "keep"]]);
    sharedStorage(saved);
    const { store, handlers } = tab();
    store.saveDraft("main", "unsent");
    handlers.status("offline");
    handlers.message({ type: "remoteLocked" });
    const other = tab();
    expect(other.store.loadDraft("main")).toBe("unsent");
    expect(saved.get("picky.captureDraft")).toBe("private");
    const oldDrafts = other.store.drafts;
    const cleanup = captureCleanupOnSuccess(oldDrafts);
    other.store.pendingCapture = { title: "old", body: "", files: [] };
    other.store.offerSharedFiles("main", [new File([], "old.png")]);
    other.handlers.message({ type: "revoked" });
    expect(other.store.pendingCapture).toBeUndefined();
    expect(other.store.takeSharedFiles("main")).toEqual([]);
    expect(tab().store.loadDraft("main")).toBe("");
    expect(saved.has("picky.captureDraft")).toBe(false);
    expect(saved.has("picky.captureRequest")).toBe(false);
    expect(saved.has("picky.draft.closed")).toBe(false);
    expect(saved.get("pref")).toBe("keep");

    const checkingWhileDisconnected = tab();
    other.store.beginPairing();
    other.store.bindDraftDevice("new-device");
    other.store.saveDraft("main", "new");
    saveCaptureDraft(other.store.drafts, { title: "new capture", body: "" });
    // A late failed send, a stale tab and an old capture completion must all be harmless.
    other.store.saveDraft("main", "late", oldDrafts);
    store.saveDraft("main", "stale");
    saveCaptureDraft(store.drafts, { title: "late", body: "" });
    cleanup();
    handlers.message({ type: "revoked" });
    checkingWhileDisconnected.store.bindDraftDevice("other-device", "old-device");
    checkingWhileDisconnected.store.forgetDrafts();
    const reopened = tab();
    // Another tab already saved under the new cookie while IndexedDB still identifies the old device.
    reopened.store.bindDraftDevice("new-device", "old-device");
    expect(reopened.store.loadDraft("main")).toBe("new");
    expect(loadCaptureDraft(reopened.store.drafts).title).toBe("new capture");
    reopened.handlers.message({ type: "revoked" });
    expect([...saved.values()]).not.toContain("new");
    expect([...saved.values()]).not.toContain(JSON.stringify({ title: "new capture", body: "" }));
  });
});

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

  it("counts the time left from when it arrives, so the phone's own clock does not matter", () => {
    const { store, handlers } = connectedStore();
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    handlers().message({ type: "session.autoRetry", sessionId: "s1", retry: { ...retry, retryInMs: 12_000 } });
    vi.mocked(Date.now).mockRestore();

    expect(store.runtime("s1").value.autoRetry).toEqual({ ...retry, retryAt: 17_000 });
  });

  it("is dropped on reconnect, because an end announced while the socket was down is never heard", () => {
    const { store, handlers } = connectedStore();
    handlers().message({ type: "session.autoRetry", sessionId: "s1", retry });

    handlers().status("offline");
    handlers().status("open");

    expect(store.runtime("s1").value.autoRetry).toBeUndefined();
  });
});

describe("alarms, muted rooms and what the gateway offers", () => {
  function connect(): { store: AppStore; handlers: TransportHandlers; sent: unknown[] } {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    let handlers!: TransportHandlers;
    const sent: unknown[] = [];
    const transport: Transport = {
      start: (value) => { handlers = value; },
      stop: vi.fn(), send: (message) => { sent.push(message); }, me: vi.fn(), pair: vi.fn(), unpair: vi.fn(),
      upload: vi.fn(), uploadUrl: vi.fn(), dictate: vi.fn(),
      fileMeta: vi.fn(), fileUrl: vi.fn(), pushSubscribe: vi.fn(),
      pushUnsubscribe: vi.fn(), pushTest: vi.fn(),
    };
    const store = new AppStore(transport);
    store.start();
    handlers.status("open");
    return { store, handlers, sent };
  }

  const welcome = { type: "welcome", protocolVersion: 1, device: { id: "d1", name: "Phone" }, mac: { connected: true, dictation: { available: true } }, serverTime: "2026-12-12T00:00:00Z" } as const;

  it("offers nothing new on an older gateway, which names no features and sends no alarms", () => {
    const { store, handlers } = connect();
    handlers.message(welcome);
    expect(store.features.value.size).toBe(0);
    expect(store.alarms.value).toEqual([]);
    expect(store.mutedRooms.value.size).toBe(0);
  });

  it("shows the ringing alarms and this phone's muted rooms the gateway sends, and drops them on the next connection", () => {
    const { store, handlers } = connect();
    handlers.message({ ...welcome, features: ["main.new", "alarms", "push.mute"] });
    handlers.message({ type: "alarms", alarms: [{ id: "a1", message: "Leave", firedAt: "2026-12-12T00:00:00Z" }] });
    handlers.message({ type: "push.muted", roomIds: ["s1"] });
    expect([...store.features.value]).toEqual(["main.new", "alarms", "push.mute"]);
    expect(store.alarms.value.map((alarm) => alarm.id)).toEqual(["a1"]);
    expect([...store.mutedRooms.value]).toEqual(["s1"]);

    // A reconnect to a gateway that no longer has them must not keep showing what the last one sent.
    handlers.message(welcome);
    expect(store.alarms.value).toEqual([]);
    expect(store.mutedRooms.value.size).toBe(0);
  });

  it("marks a room muted at once and takes the mark back when the gateway refuses", async () => {
    const { store, handlers, sent } = connect();
    handlers.message({ ...welcome, features: ["push.mute"] });
    const muting = store.setRoomMuted("s1", true);
    expect(store.mutedRooms.value.has("s1")).toBe(true);
    const command = sent.at(-1) as { commandId: string; command: unknown };
    expect(command.command).toEqual({ type: "push.mute", roomId: "s1", muted: true });
    handlers.message({ type: "command.result", commandId: command.commandId, ok: false, error: { code: "unsupported", message: "no" } });
    expect((await muting).ok).toBe(false);
    expect(store.mutedRooms.value.has("s1")).toBe(false);
  });
});
