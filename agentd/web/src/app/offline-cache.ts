/**
 * The phone's own copy of what it received, kept on the device (docs/remote-pwa-plan.md decision 12): read at launch
 * and when a room opens, so it is on screen at once, and named to the gateway so that only what changed since travels
 * (`room.open` `have` and `known`, `app/store.ts`). It is also what the phone shows while the Mac is out of reach.
 *
 * IndexedDB on this origin keeps the room list, the Picky room, and the Pickle rooms this phone opened: the newest
 * `CACHED_ROOMS_LIMIT` rooms, each whole up to `CACHED_MESSAGES_LIMIT` messages. A room is one record without its
 * messages and one record per message, so saving a streaming room writes the messages that changed, not the room.
 * Every record names the device that received it. Live data always replaces the copy, nothing is ever sent from it,
 * and unpairing, a revoked device or another device's pairing removes all of it (`offline-copy.ts`).
 */
import type { PickyAgentSession, PickySessionMessage } from "../../../src/protocol";
import type { RemoteDockGroup, RemoteFolders, RemoteMainState, RemoteRoom } from "../../../src/remote/protocol";
import type { RoomCursor } from "./room-sync";

export const CACHED_ROOMS_LIMIT = 40;
/** Messages kept per room. A room within it is kept whole, which is what lets the gateway send only the rest. */
export const CACHED_MESSAGES_LIMIT = 3_000;
/** The Picky room keeps its newest messages, as the HUD's transcript does. */
export const CACHED_MAIN_MESSAGES_LIMIT = 200;

export interface CachedRoomList {
  deviceId: string;
  savedAt: number;
  rooms: RemoteRoom[];
  groups: RemoteDockGroup[];
  folders: RemoteFolders;
}

export interface CachedMain {
  deviceId: string;
  savedAt: number;
  main: RemoteMainState;
}

export interface CachedSession {
  roomId: string;
  deviceId: string;
  savedAt: number;
  session: PickyAgentSession;
  /**
   * On load: every message of the room is in `session`, so the gateway can be told what the phone holds. False for a
   * room longer than `CACHED_MESSAGES_LIMIT`, one an earlier version cut to its newest messages, or one missing a record.
   */
  complete?: boolean;
  /** Where the room was in the gateway's lineage (`session.snapshot.base`) when saved; kept only for a whole room. */
  cursor?: RoomCursor;
}

/**
 * A Pickle's session as saved: its tool calls without what they read or wrote, and its newest `limit` messages. A
 * tool's input and output never reach this phone's storage (docs/remote-pwa-implementation.md 4, "Tool history"): the
 * room keeps the running calls and the last one for its presence line, and the copy keeps only their names and times
 * (a resumed room gets them back from the gateway).
 */
export function sessionForCache(session: PickyAgentSession, limit = CACHED_MESSAGES_LIMIT): PickyAgentSession {
  const messages = session.messages ?? [];
  return {
    ...session,
    ...(messages.length > limit ? { messages: messages.slice(-limit) } : {}),
    tools: (session.tools ?? []).map(({ toolCallId, name, status, startedAt, endedAt, durationMs, subagentSummary }) => ({
      toolCallId,
      name,
      status,
      ...(startedAt ? { startedAt } : {}),
      ...(endedAt ? { endedAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(subagentSummary ? { subagentSummary } : {}),
    })),
  };
}

/** The Picky room as saved: the newest messages only, and nothing in flight. */
export function mainForCache(main: RemoteMainState, limit = CACHED_MAIN_MESSAGES_LIMIT): RemoteMainState {
  const { activity: _activity, pendingQuestion: _question, ...rest } = main;
  return { ...rest, busy: false, messages: main.messages.length > limit ? main.messages.slice(-limit) : main.messages };
}

/** The saved rooms to delete so at most `limit` remain, oldest saves first. */
export function roomsToDrop(saved: ReadonlyArray<{ roomId: string; savedAt: number }>, limit = CACHED_ROOMS_LIMIT): string[] {
  if (saved.length <= limit) return [];
  return [...saved]
    .sort((left, right) => left.savedAt - right.savedAt)
    .slice(0, saved.length - limit)
    .map((entry) => entry.roomId);
}

export interface OfflineCache {
  loadRoomList(): Promise<CachedRoomList | undefined>;
  loadMain(): Promise<CachedMain | undefined>;
  loadSession(roomId: string): Promise<CachedSession | undefined>;
  saveRoomList(entry: CachedRoomList): Promise<void>;
  saveMain(entry: CachedMain): Promise<void>;
  saveSession(entry: CachedSession): Promise<void>;
  clear(): Promise<void>;
}

/**
 * Its own name, not the earlier `picky-offline` at a higher version: a build from before this one (a Picky rolled back)
 * opens `picky-offline` at version 3 and could neither read nor clear a database a newer build had moved on. The first
 * open moves what the earlier database holds (`moveEarlierCopy`) and deletes it, so that build starts an empty one.
 */
const DATABASE = "picky-rooms";
const VERSION = 1;
/** Versions 1 to 3 kept one record per room with its messages under `sessions`, and the same `state`. */
const EARLIER_DATABASE = "picky-offline";
/** Single records under fixed keys: "rooms" and "main". */
const STATE = "state";
/** In `EARLIER_DATABASE`: one record per room with its messages. */
const LEGACY_SESSIONS = "sessions";
/** One record per Pickle room, keyed by `roomId`, without its messages (`RoomRecord`). */
const ROOMS = "rooms";
/** One record per message, keyed by `[roomId, id]` (`MessageRecord`). */
const MESSAGES = "messages";
/** Save time of each room, so pruning reads keys instead of every saved conversation. */
const SAVED_AT = "savedAt";
/** An earlier version kept a room's newest 200 messages: one with fewer was whole. */
const LEGACY_MESSAGES_LIMIT = 200;

interface RoomRecord {
  roomId: string;
  deviceId: string;
  savedAt: number;
  /** Without its messages: they are `ids`, in order, in `MESSAGES`. */
  session: PickyAgentSession;
  ids: string[];
  complete: boolean;
  cursor?: RoomCursor;
}

interface MessageRecord {
  roomId: string;
  id: string;
  message: PickySessionMessage;
}

/** Every message record of one room: `[roomId]` sorts before `[roomId, id]`, and an array after any string id. */
function roomMessages(roomId: string): IDBKeyRange {
  return IDBKeyRange.bound([roomId], [roomId, []]);
}

/** Undefined where the browser has no IndexedDB; the app then simply has no saved copy. */
export function openOfflineCache(factory: IDBFactory | undefined = globalThis.indexedDB): OfflineCache | undefined {
  if (!factory) return undefined;
  let opened: Promise<IDBDatabase> | undefined;
  /**
   * The messages of each room as this page last wrote or read them, by id, so the next save writes only the ones that
   * changed (the store keeps a message's object while it is unchanged). A room not here is written whole.
   */
  const written = new Map<string, Map<string, PickySessionMessage>>();
  const database = (): Promise<IDBDatabase> => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DATABASE, VERSION);
      let created = false;
      request.onupgradeneeded = (event) => {
        created = event.oldVersion === 0;
        const db = request.result;
        if (!db.objectStoreNames.contains(STATE)) db.createObjectStore(STATE);
        if (!db.objectStoreNames.contains(ROOMS)) db.createObjectStore(ROOMS, { keyPath: "roomId" }).createIndex(SAVED_AT, "savedAt");
        if (!db.objectStoreNames.contains(MESSAGES)) db.createObjectStore(MESSAGES, { keyPath: ["roomId", "id"] });
      };
      let blocked = false;
      request.onsuccess = () => {
        const db = request.result;
        // The open this request stood for already failed as blocked; a later attempt opens its own connection.
        if (blocked) {
          db.close();
          return;
        }
        // Another tab of this origin opening a newer version waits for this connection: let it go, and open again on the
        // next read or write (the newer version is that tab's to make).
        db.onversionchange = () => {
          db.close();
          opened = undefined;
        };
        void moveEarlierCopy(factory, db, created).then(() => resolve(db));
      };
      // An older tab of this origin still holds the database open, so the upgrade waits for it. The app does not wait
      // with it: this read or write fails (as a saved copy that cannot be read does), and the next one tries again.
      request.onblocked = () => {
        blocked = true;
        reject(new Error("IndexedDB upgrade blocked by another tab"));
      };
      request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
    }).catch((error: unknown) => {
      // A failed open (private mode, quota) must not stay cached: the next call tries again.
      opened = undefined;
      throw error;
    });
    return opened;
  };

  const read = async <T>(store: string, key: string): Promise<T | undefined> => {
    const db = await database();
    return await settle<T | undefined>(db.transaction(store, "readonly").objectStore(store).get(key));
  };

  return {
    loadRoomList: () => read<CachedRoomList>(STATE, "rooms"),
    loadMain: () => read<CachedMain>(STATE, "main"),
    async loadSession(roomId) {
      const db = await database();
      const tx = db.transaction([ROOMS, MESSAGES], "readonly");
      // Both asked at once: awaiting one before asking the other can find the transaction already finished.
      const [record, rows] = await Promise.all([
        settle<RoomRecord | undefined>(tx.objectStore(ROOMS).get(roomId)),
        settle<MessageRecord[]>(tx.objectStore(MESSAGES).getAll(roomMessages(roomId))),
      ]);
      if (!record) return undefined;
      const byId = new Map(rows.map((row) => [row.id, row.message]));
      const list = record.ids.map((id) => byId.get(id)).filter((message): message is PickySessionMessage => message !== undefined);
      // A message record missing (another tab, a write cut short): shown as it is, but not named to the gateway as whole.
      const whole = list.length === record.ids.length;
      if (whole) written.set(roomId, new Map(list.map((message) => [message.id, message])));
      else written.delete(roomId);
      const complete = whole && record.complete;
      return {
        roomId,
        deviceId: record.deviceId,
        savedAt: record.savedAt,
        session: { ...record.session, messages: list },
        complete,
        ...(complete && record.cursor ? { cursor: record.cursor } : {}),
      };
    },
    async saveRoomList(entry) {
      const db = await database();
      const tx = db.transaction(STATE, "readwrite");
      tx.objectStore(STATE).put(entry, "rooms");
      await finished(tx);
    },
    async saveMain(entry) {
      const db = await database();
      const tx = db.transaction(STATE, "readwrite");
      tx.objectStore(STATE).put({ ...entry, main: mainForCache(entry.main) }, "main");
      await finished(tx);
    },
    async saveSession(entry) {
      const db = await database();
      const tx = db.transaction([ROOMS, MESSAGES], "readwrite");
      const rooms = tx.objectStore(ROOMS);
      const messages = tx.objectStore(MESSAGES);
      const whole = (entry.session.messages?.length ?? 0) <= CACHED_MESSAGES_LIMIT;
      const next = putRoom(rooms, messages, { ...entry, session: sessionForCache(entry.session) }, whole, written.get(entry.roomId));
      // Pruned inside the request callbacks: awaiting a promise here could let the transaction commit first.
      // The index walk reads each room's id and save time only; reading the records would copy up to
      // 40 conversations onto the main thread on every save of a room that is streaming.
      const saved: Array<{ roomId: string; savedAt: number }> = [];
      const dropped: string[] = [];
      const walk = rooms.index(SAVED_AT).openKeyCursor();
      walk.onsuccess = () => {
        const cursor = walk.result;
        if (cursor) {
          saved.push({ roomId: String(cursor.primaryKey), savedAt: Number(cursor.key) });
          cursor.continue();
          return;
        }
        for (const roomId of roomsToDrop(saved)) {
          rooms.delete(roomId);
          messages.delete(roomMessages(roomId));
          dropped.push(roomId);
        }
      };
      try {
        await finished(tx);
      } catch (error) {
        // What reached the disk is unknown now: the next save of this room writes it whole.
        written.delete(entry.roomId);
        throw error;
      }
      written.set(entry.roomId, next);
      for (const roomId of dropped) written.delete(roomId);
    },
    async clear() {
      const db = await database();
      const tx = db.transaction([STATE, ROOMS, MESSAGES], "readwrite");
      tx.objectStore(STATE).clear();
      tx.objectStore(ROOMS).clear();
      tx.objectStore(MESSAGES).clear();
      await finished(tx);
      written.clear();
      // A build from before may have made the earlier database again (a Picky rolled back and forward).
      dropEarlierCopy(factory);
    },
  };
}

/**
 * Rooms an earlier build saved in `EARLIER_DATABASE`, moved into a database just made (tool previews removed, no cursor,
 * whole only when shorter than its limit), and the earlier database deleted. Whatever fails leaves the new one empty,
 * as a phone that never saved anything.
 */
async function moveEarlierCopy(factory: IDBFactory, db: IDBDatabase, created: boolean): Promise<void> {
  if (created) {
    try {
      const earlier = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = factory.open(EARLIER_DATABASE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
      });
      const names = [STATE, LEGACY_SESSIONS].filter((name) => earlier.objectStoreNames.contains(name));
      let state: Array<[string, unknown]> = [];
      let sessions: CachedSession[] = [];
      if (names.length > 0) {
        const tx = earlier.transaction(names, "readonly");
        const [list, main, saved] = await Promise.all([
          names.includes(STATE) ? settle<unknown>(tx.objectStore(STATE).get("rooms")) : undefined,
          names.includes(STATE) ? settle<unknown>(tx.objectStore(STATE).get("main")) : undefined,
          names.includes(LEGACY_SESSIONS) ? settle<CachedSession[]>(tx.objectStore(LEGACY_SESSIONS).getAll()) : [],
        ]);
        state = ([["rooms", list], ["main", main]] as Array<[string, unknown]>).filter(([, value]) => value !== undefined);
        sessions = saved ?? [];
      }
      earlier.close();
      const tx = db.transaction([STATE, ROOMS, MESSAGES], "readwrite");
      for (const [key, value] of state) tx.objectStore(STATE).put(value, key);
      for (const entry of sessions) {
        const list = entry.session.messages ?? [];
        putRoom(tx.objectStore(ROOMS), tx.objectStore(MESSAGES), { ...entry, cursor: undefined, session: sessionForCache(entry.session, LEGACY_MESSAGES_LIMIT) }, list.length < LEGACY_MESSAGES_LIMIT);
      }
      await finished(tx);
    } catch {
      // An earlier copy that cannot be read is not moved; the rooms fill in from the gateway.
    }
  }
  dropEarlierCopy(factory);
}

function dropEarlierCopy(factory: IDBFactory): void {
  try {
    const request = factory.deleteDatabase(EARLIER_DATABASE);
    request.onerror = () => {};
  } catch {
    // Nothing to delete where the browser refuses.
  }
}

/**
 * Writes one room: its record, and the messages that differ from `before` (what is on disk, by id), or all of them, the
 * room's old message records removed first, when `before` is not known. Returns the messages now on disk.
 */
function putRoom(
  rooms: IDBObjectStore,
  messages: IDBObjectStore,
  entry: CachedSession,
  whole: boolean,
  before?: ReadonlyMap<string, PickySessionMessage>,
): Map<string, PickySessionMessage> {
  const list = entry.session.messages ?? [];
  if (!before) messages.delete(roomMessages(entry.roomId));
  const next = new Map<string, PickySessionMessage>();
  for (const message of list) {
    next.set(message.id, message);
    if (before?.get(message.id) !== message) messages.put({ roomId: entry.roomId, id: message.id, message } satisfies MessageRecord);
  }
  if (before) {
    for (const id of before.keys()) if (!next.has(id)) messages.delete([entry.roomId, id]);
  }
  const record: RoomRecord = {
    roomId: entry.roomId,
    deviceId: entry.deviceId,
    savedAt: entry.savedAt,
    session: { ...entry.session, messages: [] },
    ids: list.map((message) => message.id),
    complete: whole,
    ...(whole && entry.cursor ? { cursor: entry.cursor } : {}),
  };
  rooms.put(record);
  return next;
}

function settle<T>(request: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB write failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB write aborted"));
  });
}
