/**
 * Picking a room for a share: the room's composer gets the text after its own draft and the files as chips to come, and
 * nothing is sent. The list offers the Picky room and the Pickles not archived, by the room list's search.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RemoteRoom } from "../../../src/remote/protocol";
import { AppStore } from "../app/store";
import type { Transport } from "../app/transport";
import { placeShare, shareTargetRooms } from "./ShareScreen";

afterEach(() => vi.unstubAllGlobals());

function room(id: string, title: string, extra: Partial<RemoteRoom> = {}): RemoteRoom {
  return {
    id, kind: id === "main" ? "main" : "pickle", title, status: "idle", unread: false, pinned: id === "main",
    archived: false, groupIds: [], pendingQuestion: false, backgroundTasks: 0, ...extra,
  };
}

describe("a share placed in a room", () => {
  it("fills the composer and hands it the files, sending nothing", () => {
    const saved = new Map<string, string>([["picky.draft.s-1", "my own note"]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
    const send = vi.fn();
    const upload = vi.fn();
    const transport = { start: vi.fn(), stop: vi.fn(), send, upload } as unknown as Transport;
    const store = new AppStore(transport);
    const photo = new File([new Uint8Array([1])], "photo.jpg", { type: "image/jpeg" });

    placeShare(store, "s-1", { title: "Article", text: "Read this", url: "https://a.example/x" }, [photo]);

    expect(store.loadDraft("s-1")).toBe("my own note\nArticle\nRead this\nhttps://a.example/x");
    expect(store.takeSharedFiles("s-1")).toEqual([photo]);
    // Taken once: reopening the room does not attach them again.
    expect(store.takeSharedFiles("s-1")).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });
});

describe("the rooms a share can go to", () => {
  const rooms = [room("s-a", "Release notes"), room("main", "Picky"), room("s-b", "Old release", { archived: true }), room("s-c", "Docs")];

  it("starts with the Picky room and leaves archived Pickles out", () => {
    expect(shareTargetRooms(rooms, [], "").map((entry) => entry.id)).toEqual(["main", "s-a", "s-c"]);
  });

  it("finds by the list's search, still without archived Pickles", () => {
    expect(shareTargetRooms(rooms, [], "release").map((entry) => entry.id)).toEqual(["s-a"]);
  });
});
