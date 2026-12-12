/**
 * The phone's saved copy of what it last received, for reading while the Mac is
 * out of reach (docs/remote-pwa-plan.md decision 12).
 *
 * IndexedDB on this origin keeps the room list, the Picky room, and the Pickle
 * rooms this phone opened: the newest `CACHED_ROOMS_LIMIT` rooms, each with its
 * newest `CACHED_MESSAGES_LIMIT` messages. Every record names the device that
 * received it. Live data always replaces the copy, nothing is ever sent from it,
 * and unpairing, a revoked device or another device's pairing removes all of it
 * (`offline-copy.ts`).
 */
import type { PickyAgentSession } from "../../../src/protocol";
import type { RemoteDockGroup, RemoteFolders, RemoteMainState, RemoteRoom } from "../../../src/remote/protocol";

export const CACHED_ROOMS_LIMIT = 40;
export const CACHED_MESSAGES_LIMIT = 200;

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
}

/**
 * A Pickle's session as saved: the newest messages only, and its tool calls without what they read or wrote. A tool's
 * input and output never reach this phone's storage (docs/remote-pwa-implementation.md 4, "Tool history"): the room
 * keeps the running calls and the last one for its presence line, and the copy keeps only their names and times.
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
export function mainForCache(main: RemoteMainState, limit = CACHED_MESSAGES_LIMIT): RemoteMainState {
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

const DATABASE = "picky-offline";
/** 2 added the `savedAt` index on `sessions`; 3 removed the tool previews rooms saved before (`sessionForCache`). */
const VERSION = 3;
/** Single records under fixed keys: "rooms" and "main". */
const STATE = "state";
/** One record per Pickle room, keyed by `roomId`. */
const SESSIONS = "sessions";
/** Save time of each room, so pruning reads keys instead of every saved conversation. */
const SAVED_AT = "savedAt";

/** Undefined where the browser has no IndexedDB; the app then simply has no saved copy. */
export function openOfflineCache(factory: IDBFactory | undefined = globalThis.indexedDB): OfflineCache | undefined {
  if (!factory) return undefined;
  let opened: Promise<IDBDatabase> | undefined;
  const database = (): Promise<IDBDatabase> => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DATABASE, VERSION);
      request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STATE)) db.createObjectStore(STATE);
        const sessions = db.objectStoreNames.contains(SESSIONS)
          ? request.transaction?.objectStore(SESSIONS)
          : db.createObjectStore(SESSIONS, { keyPath: "roomId" });
        if (sessions && !sessions.indexNames.contains(SAVED_AT)) sessions.createIndex(SAVED_AT, "savedAt");
        // Rooms saved by an earlier version kept their tools' argument and output previews: rewritten without them.
        if (sessions && event.oldVersion > 0 && event.oldVersion < 3) {
          const walk = sessions.openCursor();
          walk.onsuccess = () => {
            const cursor = walk.result;
            if (!cursor) return;
            const entry = cursor.value as CachedSession;
            cursor.update({ ...entry, session: sessionForCache(entry.session) });
            cursor.continue();
          };
        }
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
        resolve(db);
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
    loadSession: (roomId) => read<CachedSession>(SESSIONS, roomId),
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
      const tx = db.transaction(SESSIONS, "readwrite");
      const sessions = tx.objectStore(SESSIONS);
      sessions.put({ ...entry, session: sessionForCache(entry.session) });
      // Pruned inside the request callbacks: awaiting a promise here could let the transaction commit first.
      // The index walk reads each room's id and save time only; reading the records would copy up to
      // 40 conversations onto the main thread on every save of a room that is streaming.
      const saved: Array<{ roomId: string; savedAt: number }> = [];
      const walk = sessions.index(SAVED_AT).openKeyCursor();
      walk.onsuccess = () => {
        const cursor = walk.result;
        if (cursor) {
          saved.push({ roomId: String(cursor.primaryKey), savedAt: Number(cursor.key) });
          cursor.continue();
          return;
        }
        for (const roomId of roomsToDrop(saved)) sessions.delete(roomId);
      };
      await finished(tx);
    },
    async clear() {
      const db = await database();
      const tx = db.transaction([STATE, SESSIONS], "readwrite");
      tx.objectStore(STATE).clear();
      tx.objectStore(SESSIONS).clear();
      await finished(tx);
    },
  };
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
