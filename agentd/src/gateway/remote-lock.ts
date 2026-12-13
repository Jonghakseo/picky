/**
 * The emergency lock of the phone and web channel (docs/remote-pwa-plan.md decision 26).
 *
 * Anyone the gateway already trusts can lock (a paired device, the Telegram owner): locking only takes access away, so
 * misusing it costs nothing but "remote access is locked", and that person could run a shell anyway. Only the Mac turns
 * it back on (`hub.remoteLock.release`). Devices are not removed, so every phone carries on with its pairing once the Mac
 * turns it back on. Messenger channels are not locked: the owner may lock from Telegram and keep using it.
 *
 * The state lives in `Remote/remote-lock.json` so it outlives the gateway, the Host and the app. A file that exists but
 * cannot be read counts as locked (somebody locked, and the details are lost); the Mac's "turn back on" writes a fresh
 * file over it. A missing file is unlocked: that is every gateway before this one, and removing the file by hand is the
 * way back that needs no app at all.
 */
import { stat } from "node:fs/promises";
import { z } from "zod";
import { dataPath, ensureDirectory, readJsonFile, writeJsonFileAtomic } from "./storage.js";

export const REMOTE_LOCK_FILE = "remote-lock.json";
/** WebSocket close code for a device's sockets when the channel locks, and for a device that connects while it is locked. */
export const CLOSE_REMOTE_LOCKED = 4423;
/** What a connected app names in `hub.hello.features` when it can turn remote access back on. */
export const REMOTE_LOCK_FEATURE = "remoteLock";

const IngressSchema = z.enum(["local", "tailscale", "cloudflare"]);

export const RemoteLockActorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("device"),
    deviceId: z.string().min(1).max(200),
    deviceName: z.string().max(200),
    ingress: IngressSchema.optional(),
    ip: z.string().max(100),
  }),
  z.object({ kind: z.literal("messenger"), channel: z.string().min(1).max(40), userId: z.string().max(100) }),
]);
export type RemoteLockActor = z.infer<typeof RemoteLockActorSchema>;

const LockFileSchema = z.discriminatedUnion("locked", [
  z.object({ version: z.literal(1), locked: z.literal(true), lockedAt: z.string().max(40), by: RemoteLockActorSchema }),
  z.object({ version: z.literal(1), locked: z.literal(false), releasedAt: z.string().max(40).optional() }),
]);

export interface RemoteLockState {
  locked: boolean;
  lockedAt?: string;
  by?: RemoteLockActor;
  /** The file exists but could not be read: locked, with nothing known about who or when. */
  unreadable?: true;
}

export class RemoteLockStore {
  private current: RemoteLockState = { locked: false };
  /** What the file should say but could not be written: written again by `retrySave` until it is. */
  private pending?: z.infer<typeof LockFileSchema>;
  private readonly path: string;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir: string) {
    this.path = dataPath(dataDir, REMOTE_LOCK_FILE);
  }

  async load(): Promise<void> {
    this.current = await readLockFile(this.path);
  }

  get state(): RemoteLockState {
    return this.current;
  }

  get locked(): boolean {
    return this.current.locked;
  }

  /**
   * The state in force is not on disk (a full disk, `Remote/` not writable): a restart would bring back the previous one.
   * The lock holds in memory meanwhile; the person who locked and the Mac are told.
   */
  get unsaved(): boolean {
    return this.pending !== undefined;
  }

  /**
   * Locks now, in memory first so nothing gets through while the file is written. `changed` is false when it already was;
   * `saved` is false when the file could not be written (`retrySave` tries again).
   */
  async lock(by: RemoteLockActor, now = new Date()): Promise<{ changed: boolean; saved: boolean }> {
    if (this.current.locked) return { changed: false, saved: !this.unsaved };
    this.current = { locked: true, lockedAt: now.toISOString(), by };
    return { changed: true, saved: await this.save({ version: 1, locked: true, lockedAt: now.toISOString(), by }) };
  }

  /** The Mac turned remote access back on. `changed` is false when it was not locked. */
  async release(now = new Date()): Promise<{ changed: boolean; saved: boolean }> {
    if (!this.current.locked) return { changed: false, saved: !this.unsaved };
    this.current = { locked: false };
    return { changed: true, saved: await this.save({ version: 1, locked: false, releasedAt: now.toISOString() }) };
  }

  /** Writes a state that could not be written before. True when nothing is left unsaved. */
  async retrySave(): Promise<boolean> {
    const pending = this.pending;
    if (!pending) return true;
    return await this.save(pending);
  }

  private async save(file: z.infer<typeof LockFileSchema>): Promise<boolean> {
    this.pending = file;
    const write = this.writing.catch(() => {}).then(async () => {
      await ensureDirectory(this.dataDir);
      await writeJsonFileAtomic(this.path, file);
    });
    this.writing = write;
    try {
      await write;
    } catch {
      return false;
    }
    // A newer state may have been asked for while this one was written; it stays pending until it is written itself.
    if (this.pending === file) this.pending = undefined;
    return this.pending === undefined;
  }
}

/** Missing: unlocked. Present but not a lock file this gateway understands: locked, details unknown. */
export async function readLockFile(path: string): Promise<RemoteLockState> {
  const exists = await stat(path).then(() => true, () => false);
  if (!exists) return { locked: false };
  const parsed = LockFileSchema.safeParse(await readJsonFile<unknown>(path));
  if (!parsed.success) return { locked: true, unreadable: true };
  return parsed.data.locked ? { locked: true, lockedAt: parsed.data.lockedAt, by: parsed.data.by } : { locked: false };
}
