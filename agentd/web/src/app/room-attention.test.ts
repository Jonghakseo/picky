import { describe, expect, it } from "vitest";

import { REMOTE_ROOM_NOTICE_THROTTLE_MS } from "../../../src/remote/constants";
import type { RemoteRoom } from "../../../src/remote/protocol";
import { dockUnreadBadgeCount } from "../../../src/remote/status-presentation";
import { RoomAttentionWatcher, otherRoomsAttentionCount, type AttentionContext } from "./room-attention";

function room(id: string, overrides: Partial<RemoteRoom> = {}): RemoteRoom {
  return {
    id,
    kind: "pickle",
    title: `피클 ${id}`,
    status: "running",
    unread: false,
    pinned: false,
    archived: false,
    groupIds: [],
    pendingQuestion: false,
    backgroundTasks: 0,
    ...overrides,
  };
}

const waiting = { status: "waiting_for_input", pendingQuestion: true, unread: true } as const;

function context(overrides: Partial<AttentionContext> = {}): AttentionContext {
  return { openRoomId: "open", wide: false, muted: new Set(), nowMs: 1_000_000, ...overrides };
}

describe("the back button's count", () => {
  it("counts the other rooms that are unread or wait for an answer, each once", () => {
    const rooms = [
      room("open", waiting),
      room("a", { unread: true, status: "completed" }),
      room("b", { unread: true, status: "failed" }),
      // Already looked at, still waiting: the app badge leaves it out, the back button does not.
      room("asked-and-read", { status: "waiting_for_input", pendingQuestion: true }),
      // Unread and waiting: one room, counted once.
      room("both", waiting),
      room("archived", { unread: true, archived: true, pendingQuestion: true }),
      room("main", { kind: "main", unread: true, status: "idle" }),
      room("main-asking", { kind: "main", status: "waiting_for_input", pendingQuestion: true }),
    ];
    expect(otherRoomsAttentionCount(rooms, "open")).toBe(5);
    expect(otherRoomsAttentionCount(rooms, "a")).toBe(5);
    expect(otherRoomsAttentionCount(rooms, "main")).toBe(6);
    // The home screen badge is unchanged: unread Pickles only.
    expect(dockUnreadBadgeCount(rooms)).toBe(4);
  });
});

describe("the notice that another room waits for an answer", () => {
  it("names a room that starts waiting while another room is open", () => {
    const watcher = new RoomAttentionWatcher();
    expect(watcher.observe([room("open"), room("a")], context())).toBeUndefined();
    expect(watcher.observe([room("open"), room("a", waiting)], context())?.id).toBe("a");
  });

  it("says nothing for rooms already waiting, or seen for the first time", () => {
    const watcher = new RoomAttentionWatcher();
    // The first list is history: what waits there waited before the phone looked.
    expect(watcher.observe([room("open"), room("a", waiting)], context())).toBeUndefined();
    expect(watcher.observe([room("open"), room("a", waiting)], context())).toBeUndefined();
    // A Pickle created already asking is not a change either.
    expect(watcher.observe([room("open"), room("a", waiting), room("new", waiting)], context())).toBeUndefined();
  });

  it("leaves out the open room, muted rooms, archived rooms, the wide layout and the room list", () => {
    const cases: Array<[string, Partial<AttentionContext>, Partial<RemoteRoom>]> = [
      ["open", {}, {}],
      ["a", { muted: new Set(["a"]) }, {}],
      ["a", {}, { archived: true }],
      ["a", { wide: true }, {}],
      ["a", { openRoomId: undefined }, {}],
    ];
    for (const [id, overrides, roomOverrides] of cases) {
      const watcher = new RoomAttentionWatcher();
      watcher.observe([room("open"), room("a")], context(overrides));
      expect(watcher.observe([room("open", id === "open" ? waiting : {}), room("a", { ...(id === "a" ? waiting : {}), ...roomOverrides })], context(overrides))).toBeUndefined();
    }
  });

  it("tells one room at most once per ten seconds, as the push does", () => {
    const watcher = new RoomAttentionWatcher();
    const quiet = [room("open"), room("a")];
    const asking = [room("open"), room("a", waiting)];
    const start = 5_000_000;
    watcher.observe(quiet, context({ nowMs: start }));
    expect(watcher.observe(asking, context({ nowMs: start }))?.id).toBe("a");
    watcher.observe(quiet, context({ nowMs: start + 1_000 }));
    expect(watcher.observe(asking, context({ nowMs: start + REMOTE_ROOM_NOTICE_THROTTLE_MS - 1 }))).toBeUndefined();
    watcher.observe(quiet, context({ nowMs: start + REMOTE_ROOM_NOTICE_THROTTLE_MS }));
    expect(watcher.observe(asking, context({ nowMs: start + REMOTE_ROOM_NOTICE_THROTTLE_MS }))?.id).toBe("a");
  });

  it("keeps watching while no notice can show, so opening a room later does not replay old news", () => {
    const watcher = new RoomAttentionWatcher();
    watcher.observe([room("open"), room("a")], context({ openRoomId: undefined }));
    // "a" starts waiting while the list is on screen; the list shows it.
    expect(watcher.observe([room("open"), room("a", waiting)], context({ openRoomId: undefined }))).toBeUndefined();
    expect(watcher.observe([room("open"), room("a", waiting)], context())).toBeUndefined();
  });

  it("starts over after a saved copy", () => {
    const watcher = new RoomAttentionWatcher();
    watcher.observe([room("open"), room("a")], context());
    watcher.forget();
    expect(watcher.observe([room("open"), room("a", waiting)], context())).toBeUndefined();
  });
});
