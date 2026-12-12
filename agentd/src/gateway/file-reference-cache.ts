/**
 * Which files a room may open, worked out once per state of its conversation
 * (docs/remote-pwa-implementation.md 2.3, "Mac files").
 *
 * Opening a room loads its images together, and each `/api/files/*` request
 * used to walk the whole conversation and `realpath` every reference it named,
 * one after another. The index (`indexFileReferences`) does that once; this
 * keeps it per room, keyed by the room's version, so the next request against
 * the same state reuses it.
 *
 * The allowlist is a security boundary, so an index never outlives the state it
 * was built from: a new version (any change but log lines, `DaemonPool`'s
 * `contentVersion`; the Picky room's `fileReferenceVersion`) builds a new one,
 * and a file whose reference left the conversation is refused at once. An index
 * also expires after `FILE_REFERENCE_INDEX_TTL_MS`, so a symlink the agent
 * retargets without touching the conversation is looked up again soon.
 */
import { homedir } from "node:os";
import { indexFileReferences, type FileAccessResult, type FileReferenceIndex } from "./file-service.js";
import type { FileReferenceSource } from "./file-references.js";

/** Rooms whose index is kept; a phone shows one room at a time, two in the wide layout. */
export const FILE_REFERENCE_CACHE_ROOMS = 16;
export const FILE_REFERENCE_INDEX_TTL_MS = 30_000;
/**
 * How long a request waits for its room's list. A reference on a network share that stopped answering can hold a
 * `realpath` for minutes; the request is refused (404, reason `timeout`) instead of hanging, and the list is dropped so
 * the next request starts again.
 */
export const FILE_REFERENCE_INDEX_WAIT_MS = 5_000;

interface CachedIndex {
  version: string;
  builtAt: number;
  index: Promise<FileReferenceIndex>;
}

export interface FileReferenceCacheOptions {
  now?: () => number;
  home?: string;
  waitMs?: number;
}

export class FileReferenceCache {
  private readonly rooms = new Map<string, CachedIndex>();
  private readonly now: () => number;
  private readonly home: string;
  private readonly waitMs: number;
  /** Indexes built, for tests and diagnostics. */
  builds = 0;

  constructor(options: FileReferenceCacheOptions = {}) {
    this.now = options.now ?? Date.now;
    this.home = options.home ?? homedir();
    this.waitMs = options.waitMs ?? FILE_REFERENCE_INDEX_WAIT_MS;
  }

  /**
   * Resolves `requestedPath` against the room as it is now. `version` names that state; `source` is read only when
   * the held index is for another state (or none). Undefined when the room has no conversation to read.
   */
  async resolve(
    roomId: string,
    version: string,
    source: () => FileReferenceSource | undefined,
    requestedPath: string,
  ): Promise<FileAccessResult | undefined> {
    const now = this.now();
    let held = this.rooms.get(roomId);
    if (!held || held.version !== version || now - held.builtAt >= FILE_REFERENCE_INDEX_TTL_MS) {
      const session = source();
      if (!session) {
        this.rooms.delete(roomId);
        return undefined;
      }
      this.builds += 1;
      const fresh: CachedIndex = { version, builtAt: now, index: indexFileReferences({ session, home: this.home }) };
      // A failed build is not kept: the next request tries again.
      fresh.index.catch(() => {
        if (this.rooms.get(roomId) === fresh) this.rooms.delete(roomId);
      });
      held = fresh;
    }
    // Most recently used last, so the first key is the one to drop.
    this.rooms.delete(roomId);
    this.rooms.set(roomId, held);
    while (this.rooms.size > FILE_REFERENCE_CACHE_ROOMS) this.rooms.delete(this.rooms.keys().next().value as string);
    const entry = held;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const index = await Promise.race([
      entry.index,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), this.waitMs);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
    if (!index) {
      if (this.rooms.get(roomId) === entry) this.rooms.delete(roomId);
      return { ok: false, reason: "timeout" };
    }
    return await index.resolve(requestedPath);
  }
}
