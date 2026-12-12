/**
 * Each Pickle room's reading position on this device (room/policy/read-position.ts decides what it means).
 *
 * The Mac keeps the same thing per Mac in its user defaults (`PickyUserDefaultsConversationReadPositionStore`): it is how
 * far this screen was read, not session state, so it stays out of the daemon and is not shared between the Mac and the
 * phone. Here it lives in `localStorage` under one key, at most `READ_POSITION_LIMIT` rooms (the least recently read
 * go first, where the Mac keeps every session it knows), and rooms the Mac no longer lists are dropped (`prune`).
 */
const KEY = "picky.readPositions";

/** Rooms remembered. An archive can hold hundreds of Pickles, and a forgotten one just opens at its end. */
export const READ_POSITION_LIMIT = 200;

interface Entry {
  /** The message id. */
  m: string;
  /** When it was recorded, for eviction (epoch ms). */
  t: number;
}

type ReadStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export class ReadPositionStore {
  constructor(
    private readonly storage: ReadStorage | undefined,
    private readonly now: () => number = Date.now,
    private readonly limit = READ_POSITION_LIMIT,
  ) {}

  lastReadMessageId(roomId: string): string | undefined {
    return roomId ? this.read()[roomId]?.m : undefined;
  }

  /** Called whenever the end is in view, so an unchanged position does not write. */
  setLastReadMessageId(roomId: string, messageId: string): void {
    if (!roomId || !messageId) return;
    const entries = this.read();
    if (entries[roomId]?.m === messageId) return;
    entries[roomId] = { m: messageId, t: this.now() };
    const ids = Object.keys(entries);
    if (ids.length > this.limit) {
      ids.sort((left, right) => (entries[left]?.t ?? 0) - (entries[right]?.t ?? 0));
      for (const id of ids.slice(0, ids.length - this.limit)) delete entries[id];
    }
    this.write(entries);
  }

  /** Drops rooms the Mac no longer has (a deleted Pickle). Archived ones stay: they are still in the list. */
  prune(knownRoomIds: ReadonlySet<string>): void {
    const entries = this.read();
    const ids = Object.keys(entries);
    const kept = ids.filter((id) => knownRoomIds.has(id));
    if (kept.length === ids.length) return;
    const next: Record<string, Entry> = {};
    for (const id of kept) {
      const entry = entries[id];
      if (entry) next[id] = entry;
    }
    this.write(next);
  }

  private read(): Record<string, Entry> {
    try {
      const parsed: unknown = JSON.parse(this.storage?.getItem(KEY) ?? "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const entries: Record<string, Entry> = {};
      for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
        const entry = value as Partial<Entry> | null;
        if (entry && typeof entry.m === "string" && typeof entry.t === "number") entries[id] = { m: entry.m, t: entry.t };
      }
      return entries;
    } catch {
      return {};
    }
  }

  private write(entries: Record<string, Entry>): void {
    try {
      if (Object.keys(entries).length === 0) this.storage?.removeItem(KEY);
      else this.storage?.setItem(KEY, JSON.stringify(entries));
    } catch {
      // Private mode or a full quota: the room opens at its end next time, as it did before.
    }
  }
}
