/**
 * `<support folder>/Client/client.db`: what the user would miss after a restart or a crash (drafts with their attachments, the
 * selected Pickle, what each display shows, reads the daemon has not confirmed, how far each conversation was read).
 *
 * Everything is read once at the start and served from memory. A change is written within `WRITE_DELAY_MS` of the first change
 * that is not written yet, not of the last one: somebody who never stops typing loses no more than that either when the process
 * is killed. One transaction holds all of them, and WAL keeps it when only this process dies.
 *
 * One process owns the file (`locking_mode = EXCLUSIVE`). A second client-core on the same support folder, a file written by a
 * newer Picky, and a folder that cannot be written all leave the stores working in memory: losing a draft at the next restart is
 * better than not starting, and nothing overwrites what the other one wrote. A damaged file is set aside, not deleted.
 */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { renameWithRetrySync } from "@src/platform/atomic-file";
import { errorMessage, silentLog, type Log } from "./log";
import type { DraftState } from "./page/protocol";
import { emptyStoredState, memoryStores, type ClientStores, type StoredState, type StoreTable } from "./stores";

// Loaded at run time, as in agentd/src/host/picky-db.ts: Vitest cannot resolve a static import of it.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: typeof DatabaseSyncType };

/** Less than the 100 ms the user may lose, because the write itself takes time and timers come late. */
export const WRITE_DELAY_MS = 60;
/** While the file cannot be written: another program has it open, or the disk is full. */
const RETRY_DELAY_MS = 1_000;
/** How long an earlier client-core that is just ending may still hold the file. */
const LOCK_WAIT_MS = 2_000;
const TABLES: readonly StoreTable[] = ["drafts", "displays", "reads", "selection", "positions", "reviews", "branchPins", "dockCopies"];
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

/** Applied in order, and never edited once shipped. The file's `user_version` says how many it has. */
const MIGRATIONS: readonly string[] = [
  "CREATE TABLE entries (store TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (store, key)) STRICT, WITHOUT ROWID",
];

export function clientDatabasePath(supportDir: string): string {
  return join(supportDir, "Client", "client.db");
}

export function openClientStores(supportDir: string, log: Log = silentLog): ClientStores {
  const file = clientDatabasePath(supportDir);
  try {
    return persistentStores(open(file, log), log);
  } catch (error) {
    log("client stores are in memory only", { error: errorMessage(error) });
    return memoryStores();
  }
}

interface Opened {
  db: DatabaseSyncType;
  state: StoredState;
}

function open(file: string, log: Log): Opened {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try {
    return openFile(file, log);
  } catch (error) {
    if (!isDamaged(error)) throw error;
    const aside = `${file}.damaged-${Date.now()}`;
    // The log belongs to the file: left behind, it would be replayed into the new one.
    for (const suffix of ["-wal", "-shm", ""]) {
      try {
        renameWithRetrySync(file + suffix, aside + suffix);
      } catch (failure) {
        if ((failure as NodeJS.ErrnoException).code !== "ENOENT") throw failure;
      }
    }
    log("client store was damaged and is set aside", { file: aside });
    return openFile(file, log);
  }
}

function isDamaged(error: unknown): boolean {
  const code = (error as { errcode?: number }).errcode;
  // The low byte is the primary code; the rest says more about it.
  return code !== undefined && [SQLITE_CORRUPT, SQLITE_NOTADB].includes(code & 0xff);
}

function openFile(file: string, log: Log): Opened {
  const db = new DatabaseSync(file, { timeout: LOCK_WAIT_MS });
  try {
    // Before WAL is entered: the lock then lives in the file itself and no shared-memory file is needed.
    db.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
    // Takes the lock for good, also when there is nothing to migrate.
    db.exec("BEGIN EXCLUSIVE");
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version > MIGRATIONS.length) throw new Error(`client.db has version ${version}, this Picky knows ${MIGRATIONS.length}`);
    for (const sql of MIGRATIONS.slice(version)) db.exec(sql);
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    db.exec("COMMIT");
    return { db, state: load(db, log) };
  } catch (error) {
    db.close();
    throw error;
  }
}

function load(db: DatabaseSyncType, log: Log): StoredState {
  const state = emptyStoredState();
  for (const { store, key, value } of db.prepare("SELECT store, key, value FROM entries").all() as Array<{ store: string; key: string; value: string }>) {
    if (!TABLES.includes(store as StoreTable)) continue;
    try {
      const parsed: unknown = JSON.parse(value);
      // As on the Mac, a reply does not outlive the app: the conversation it quotes has moved on (P22-109).
      state[store as StoreTable].set(key, store === "drafts" ? { ...(parsed as DraftState), replyTo: null } : parsed);
    } catch {
      log("client store entry unreadable", { store, key });
    }
  }
  return state;
}

function persistentStores({ db, state }: Opened, log: Log): ClientStores {
  const changed = new Map<string, { table: StoreTable; key: string; value: unknown }>();
  const put = db.prepare("INSERT INTO entries (store, key, value) VALUES (?, ?, ?) ON CONFLICT (store, key) DO UPDATE SET value = excluded.value");
  const remove = db.prepare("DELETE FROM entries WHERE store = ? AND key = ?");
  let timer: NodeJS.Timeout | undefined;

  const write = (): void => {
    clearTimeout(timer);
    timer = undefined;
    if (changed.size === 0 || !db.isOpen) return;
    try {
      db.exec("BEGIN IMMEDIATE");
      for (const { table, key, value } of changed.values()) {
        if (value === undefined) remove.run(table, key);
        else put.run(table, key, JSON.stringify(value));
      }
      db.exec("COMMIT");
      changed.clear();
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      log("client store not written, trying again", { error: errorMessage(error) });
      timer = setTimeout(write, RETRY_DELAY_MS);
    }
  };

  return {
    ...memoryStores(state, (table, key, value) => {
      changed.set(`${table}\n${key}`, { table, key, value });
      timer ??= setTimeout(write, WRITE_DELAY_MS);
    }),
    flush: async () => write(),
    close: () => {
      write();
      clearTimeout(timer);
      if (db.isOpen) db.close();
    },
  };
}
