/**
 * Each Pickle room's reading position on this device (@ui/room/policy/read-position.ts decides what it means).
 *
 * The Mac keeps the same thing per Mac in its user defaults (`PickyUserDefaultsConversationReadPositionStore`): it is how
 * far this screen was read, not session state, so it stays out of the daemon and is not shared between the Mac and the
 * phone. Here it lives in `localStorage` under one key, at most `READ_POSITION_LIMIT` rooms (the least recently read
 * go first, where the Mac keeps every session it knows), and rooms the Mac stops listing are dropped (`prune`).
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

/** How long a room has to be missing from the Mac's list before its position goes. */
export const PRUNE_GRACE_MS = 10 * 60_000;

export class ReadPositionStore {
  /** When each stored room was first seen missing from the list (this page only). */
  private readonly missingSince = new Map<string, number>();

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

  /**
   * Drops rooms the Mac no longer has (a deleted Pickle). Archived ones stay: they are still in the list. A room has to be
   * missing for `PRUNE_GRACE_MS` first, because a gateway that just started builds its list as each daemon reports in, and
   * a list without some Pickles is often one still filling in, not one where they were deleted.
   */
  prune(knownRoomIds: ReadonlySet<string>): void {
    const now = this.now();
    for (const id of [...this.missingSince.keys()]) if (knownRoomIds.has(id)) this.missingSince.delete(id);
    const entries = this.read();
    let removed = false;
    for (const id of Object.keys(entries)) {
      if (knownRoomIds.has(id)) continue;
      const since = this.missingSince.get(id);
      if (since === undefined) this.missingSince.set(id, now);
      else if (now - since >= PRUNE_GRACE_MS) {
        delete entries[id];
        this.missingSince.delete(id);
        removed = true;
      }
    }
    if (removed) this.write(entries);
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
