/**
 * The rooms a phone keeps on the device (IndexedDB, here `fake-indexeddb`): kept whole with their place in the gateway's
 * lineage so an opening can name them, written a message at a time, never holding a tool's input or output, moved over
 * from what an earlier version saved, and pruned with their messages.
 */
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickyAgentSession, PickySessionMessage } from "../../../src/protocol";
import { CACHED_MESSAGES_LIMIT, CACHED_ROOMS_LIMIT, openOfflineCache, type OfflineCache } from "./offline-cache";

const cursor = { epoch: "e1", revision: 12, base: "g.4" };

function message(id: string, text: string): PickySessionMessage {
  return { id, kind: "agent_text", text, createdAt: "2026-12-17T10:05:00Z" } as PickySessionMessage;
}

function room(id: string, count: number, extra: Partial<PickyAgentSession> = {}): PickyAgentSession {
  return {
    id,
    title: id,
    status: "running",
    createdAt: "2026-12-17T10:00:00Z",
    updatedAt: "2026-12-17T10:10:00Z",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    subagentRuns: [{ id: "r1", agent: "worker", status: "completed", result: "kept on the device" } as never],
    messages: Array.from({ length: count }, (_, index) => message(`${id}-m${index}`, `reply ${index}`)),
    ...extra,
  } as PickyAgentSession;
}

let factory: IDBFactory;
let cache: OfflineCache;

beforeEach(() => {
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  factory = new IDBFactory();
  cache = openOfflineCache(factory as unknown as globalThis.IDBFactory)!;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Every message record written while `run` runs. */
async function messagePuts(run: () => Promise<void>): Promise<string[]> {
  const put = vi.spyOn(IDBObjectStore.prototype, "put");
  await run();
  const ids = put.mock.calls.map(([value]) => value as { id?: string; roomId: string }).filter((value) => value.id !== undefined).map((value) => value.id!);
  put.mockRestore();
  return ids;
}

/** Every record in a store, as the device holds it. */
async function everything(store: string): Promise<unknown[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = (factory as unknown as globalThis.IDBFactory).open("picky-rooms");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const rows = await new Promise<unknown[]>((resolve) => {
    const request = db.transaction(store, "readonly").objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result as unknown[]);
  });
  db.close();
  return rows;
}

describe("a room kept on the device", () => {
  it("is read back whole, with its place in the gateway's lineage", async () => {
    const saved = room("p1", 120);
    await cache.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 1_000, session: saved, cursor });
    const read = await openOfflineCache(factory as unknown as globalThis.IDBFactory)!.loadSession("p1");
    expect(read).toEqual({ roomId: "p1", deviceId: "dev_1", savedAt: 1_000, session: saved, complete: true, cursor });
  });

  it("writes only the messages that changed when a room is saved again", async () => {
    const first = room("p1", 300);
    await cache.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 1, session: first, cursor });

    // The store keeps a message's object while it is unchanged: one edited, one new, one removed.
    const messages = [...first.messages!];
    messages[150] = { ...messages[150], text: "edited" };
    messages.splice(10, 1);
    messages.push(message("p1-new", "new"));
    const second = { ...first, messages };
    const written = await messagePuts(() => cache.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 2, session: second, cursor: { ...cursor, revision: 13 } }));
    expect(written.sort()).toEqual(["p1-m150", "p1-new"]);

    const read = await openOfflineCache(factory as unknown as globalThis.IDBFactory)!.loadSession("p1");
    expect(read?.session.messages).toEqual(messages);
    expect(read?.cursor).toEqual({ ...cursor, revision: 13 });
  });

  it("writes nothing but the room when only its place moved", async () => {
    const saved = room("p1", 50);
    await cache.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 1, session: saved, cursor });
    expect(await messagePuts(() => cache.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 2, session: saved, cursor: { ...cursor, revision: 20 } }))).toEqual([]);
  });

  it("goes on from what it read, writing only what changed since", async () => {
    await cache.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 1, session: room("p1", 40), cursor });
    const later = openOfflineCache(factory as unknown as globalThis.IDBFactory)!;
    const read = (await later.loadSession("p1"))!;
    const next = { ...read.session, messages: [...read.session.messages!, message("p1-new", "new")] };
    expect(await messagePuts(() => later.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 2, session: next, cursor }))).toEqual(["p1-new"]);
  });

  it("leaves nothing of an older copy behind when a page that never read it saves the room", async () => {
    await cache.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 1, session: room("p1", 40), cursor });
    const other = openOfflineCache(factory as unknown as globalThis.IDBFactory)!;
    const rewound = room("p1", 25);
    await other.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 2, session: rewound, cursor });
    expect((await cache.loadSession("p1"))?.session.messages).toEqual(rewound.messages);
    expect(await everything("messages")).toHaveLength(25);
  });

  it("never holds what a tool call read or wrote", async () => {
    const secret = "TOKEN=demo-not-a-secret";
    const saved = room("p1", 3, { tools: [{ toolCallId: "t1", name: "bash", status: "running", startedAt: "2026-12-17T10:06:00Z", argsPreview: secret, resultPreview: secret, preview: secret } as never] });
    await cache.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 1, session: saved, cursor });
    expect(JSON.stringify([await everything("rooms"), await everything("messages")])).not.toContain(secret);
    expect((await cache.loadSession("p1"))?.session.tools).toEqual([{ toolCallId: "t1", name: "bash", status: "running", startedAt: "2026-12-17T10:06:00Z" }]);
  });

  it("is kept cut to its newest messages past the limit, and then not named to the gateway", async () => {
    await cache.saveSession({ roomId: "long", deviceId: "dev_1", savedAt: 1, session: room("long", CACHED_MESSAGES_LIMIT + 5), cursor });
    const read = await openOfflineCache(factory as unknown as globalThis.IDBFactory)!.loadSession("long");
    expect(read?.complete).toBe(false);
    expect(read?.cursor).toBeUndefined();
    expect(read?.session.messages).toHaveLength(CACHED_MESSAGES_LIMIT);
    expect(read?.session.messages?.[0]?.id).toBe("long-m5");
  });

  it("is shown but not named when one of its message records is missing", async () => {
    await cache.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 1, session: room("p1", 10), cursor });
    const db = await new Promise<IDBDatabase>((resolve) => {
      const open = (factory as unknown as globalThis.IDBFactory).open("picky-rooms");
      open.onsuccess = () => resolve(open.result);
    });
    await new Promise<void>((resolve) => {
      const tx = db.transaction("messages", "readwrite");
      tx.objectStore("messages").delete(["p1", "p1-m4"]);
      tx.oncomplete = () => resolve();
    });
    db.close();
    const read = await openOfflineCache(factory as unknown as globalThis.IDBFactory)!.loadSession("p1");
    expect(read?.session.messages).toHaveLength(9);
    expect(read?.complete).toBe(false);
    expect(read?.cursor).toBeUndefined();
  });

  it("drops the rooms saved longest ago together with their messages", async () => {
    for (let index = 0; index <= CACHED_ROOMS_LIMIT; index += 1) {
      await cache.saveSession({ roomId: `r${index}`, deviceId: "dev_1", savedAt: 1_000 + index, session: room(`r${index}`, 2), cursor });
    }
    expect(await cache.loadSession("r0")).toBeUndefined();
    expect(await cache.loadSession(`r${CACHED_ROOMS_LIMIT}`)).toBeDefined();
    expect((await everything("messages")).some((row) => (row as { roomId: string }).roomId === "r0")).toBe(false);
    expect(await everything("rooms")).toHaveLength(CACHED_ROOMS_LIMIT);
  });

  it("is gone with everything else when the copy is cleared, and saved whole after that", async () => {
    await cache.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 1, session: room("p1", 5), cursor });
    await cache.clear();
    expect(await cache.loadSession("p1")).toBeUndefined();
    expect(await everything("messages")).toEqual([]);
    await cache.saveSession({ roomId: "p1", deviceId: "dev_1", savedAt: 2, session: room("p1", 5), cursor });
    expect((await cache.loadSession("p1"))?.session.messages).toHaveLength(5);
  });
});

describe("rooms an earlier version saved", () => {
  /** A version 3 database: one record per room, with its messages and its tool previews. */
  async function version3(rooms: Array<{ roomId: string; session: PickyAgentSession }>): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const open = (factory as unknown as globalThis.IDBFactory).open("picky-offline", 3);
      open.onupgradeneeded = () => {
        const db = open.result;
        db.createObjectStore("state");
        db.createObjectStore("sessions", { keyPath: "roomId" }).createIndex("savedAt", "savedAt");
      };
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("sessions", "readwrite");
        for (const entry of rooms) tx.objectStore("sessions").put({ ...entry, deviceId: "dev_1", savedAt: 5 });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      open.onerror = () => reject(open.error);
    });
  }

  it("are moved over without their tool previews, and named to the gateway only when they were whole", async () => {
    await version3([
      { roomId: "short", session: room("short", 12, { tools: [{ toolCallId: "t1", name: "bash", status: "succeeded", argsPreview: "old-secret" } as never] }) },
      { roomId: "cut", session: room("cut", 200) },
    ]);
    const short = await cache.loadSession("short");
    expect(short?.session.messages).toHaveLength(12);
    expect(short?.complete).toBe(true);
    expect(short?.cursor).toBeUndefined();
    expect(JSON.stringify(short)).not.toContain("old-secret");
    expect((await cache.loadSession("cut"))?.complete).toBe(false);

    expect(await databases()).toEqual(["picky-rooms"]);
  });

  it("leave a database a build from before can open again, and clear what it left there", async () => {
    await version3([{ roomId: "old", session: room("old", 3) }]);
    expect(await cache.loadSession("old")).toBeDefined();
    // A Picky rolled back: its page opens the earlier database at version 3 and saves a room there.
    await version3([{ roomId: "rolled-back", session: room("rolled-back", 2) }]);
    expect(await databases()).toEqual(["picky-offline", "picky-rooms"]);
    // Forward again, and the phone unpaired: nothing of either build is left.
    await openOfflineCache(factory as unknown as globalThis.IDBFactory)!.clear();
    await until(async () => (await databases()).length === 1);
    expect(await databases()).toEqual(["picky-rooms"]);
    expect(await everything("rooms")).toEqual([]);
  });
});

async function databases(): Promise<string[]> {
  const list = await (factory as unknown as globalThis.IDBFactory).databases();
  return list.map((entry) => entry.name ?? "").sort();
}

async function until(condition: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 100 && !(await condition()); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}
