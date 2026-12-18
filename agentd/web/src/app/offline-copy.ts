/**
 * Connects the store to the saved copy in `offline-cache.ts`: live data is
 * saved as it arrives, the copy is shown at launch and while the Mac is out of
 * reach, and it is removed when this phone stops being paired
 * (docs/remote-pwa-plan.md decision 12).
 */
import { effect } from "@preact/signals";
import type { OfflineCache } from "./offline-cache";
import type { AppStore } from "./store";

/** A changed room is saved at most this often, with the latest state; a streaming reply is not written per token. */
export const SAVE_INTERVAL_MS = 1_500;

export class OfflineCopy {
  private readonly pending = new Map<string, { timer: ReturnType<typeof setTimeout>; run: () => Promise<void> }>();

  constructor(
    private readonly store: AppStore,
    private readonly cache: OfflineCache,
  ) {}

  /**
   * Shows the saved copy. Resolves to the device id that saved it, or undefined when there is none: a copy
   * exists only on a phone that was paired, so the caller may show the paired shell before the Mac answers.
   */
  async restore(): Promise<string | undefined> {
    const [rooms, main] = await Promise.all([
      this.cache.loadRoomList().catch(() => undefined),
      this.cache.loadMain().catch(() => undefined),
    ]);
    const known = this.store.device.value?.id;
    const deviceId = known ?? rooms?.deviceId ?? main?.deviceId;
    if (!deviceId) return undefined;
    const ownRooms = rooms?.deviceId === deviceId ? rooms : undefined;
    const ownMain = main?.deviceId === deviceId ? main : undefined;
    if (!ownRooms && !ownMain) return undefined;
    this.store.showSavedCopy({
      ...(ownRooms ? { rooms: ownRooms } : {}),
      ...(ownMain ? { main: ownMain } : {}),
      loadSession: async (roomId) => {
        const saved = await this.cache.loadSession(roomId);
        return saved?.deviceId === deviceId ? saved : undefined;
      },
    });
    return deviceId;
  }

  /** Saves live data from now on, and forgets the copy when this phone stops being paired. */
  start(): void {
    effect(() => {
      const rooms = this.store.rooms.value;
      const groups = this.store.groups.value;
      const folders = this.store.folders.value;
      const live = this.store.roomsLoaded.value && this.store.savedCopyAt.value === undefined;
      const deviceId = this.store.device.value?.id;
      if (!live || !deviceId) return;
      this.save("rooms", () => this.cache.saveRoomList({ deviceId, savedAt: Date.now(), rooms, groups, folders }));
    });
    effect(() => {
      const main = this.store.main.value;
      const deviceId = this.store.device.value?.id;
      if (!this.store.isMainLive || !deviceId) return;
      this.save("main", () => this.cache.saveMain({ deviceId, savedAt: Date.now(), main }));
    });
    this.store.onRevoked(() => void this.forget());
    this.store.onLiveSession = (roomId, session, cursor) => {
      const deviceId = this.store.device.value?.id;
      if (!deviceId) return;
      // The session and its place in the gateway's lineage go together: a resume starts from exactly what was saved.
      this.save(`session:${roomId}`, () => this.cache.saveSession({ roomId, deviceId, savedAt: Date.now(), session, ...(cursor ? { cursor } : {}) }));
    };
  }

  /** Writes what is waiting now: a hidden Home Screen app may be suspended before its timers fire. */
  flush(): void {
    for (const [key, entry] of this.pending) {
      clearTimeout(entry.timer);
      this.pending.delete(key);
      void entry.run().catch(() => {});
    }
  }

  /** Removes the saved copy from this phone and from the screen. */
  async forget(): Promise<void> {
    for (const entry of this.pending.values()) clearTimeout(entry.timer);
    this.pending.clear();
    this.store.discardSavedCopy();
    await this.cache.clear().catch(() => {});
  }

  /** Keeps the newest write per key and runs it once the interval passes. */
  private save(key: string, run: () => Promise<void>): void {
    const waiting = this.pending.get(key);
    if (waiting) {
      waiting.run = run;
      return;
    }
    const entry = {
      run,
      timer: setTimeout(() => {
        this.pending.delete(key);
        // A full or unavailable store only means less to read offline.
        void entry.run().catch(() => {});
      }, SAVE_INTERVAL_MS),
    };
    this.pending.set(key, entry);
  }
}
