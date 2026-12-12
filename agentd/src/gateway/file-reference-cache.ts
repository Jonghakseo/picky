/**
 * Which files a room may open, worked out once per state of its conversation
 * (docs/remote-pwa-implementation.md 2.3, "Mac files").
 *
 * Opening a room loads its images together, and each `/api/files/*` request
 * used to walk the whole conversation and `realpath` every reference it named.
 * The index (`indexFileReferences`) does that once; this keeps it per room,
 * keyed by the room's version, so the next request against the same state
 * reuses it.
 *
 * The allowlist is a security boundary, so a request is only answered from an
 * index of the room's state at the time of the request or later: a new version
 * (any change but log lines, `DaemonPool`'s `contentVersion`; the Picky room's
 * `fileReferenceVersion`) needs a new index, and a file whose reference left
 * the conversation is refused. An index also expires after
 * `FILE_REFERENCE_INDEX_TTL_MS`, so a symlink the agent retargets without
 * touching the conversation is looked up again soon.
 *
 * Building can be slow: a reference on a network share that stopped answering
 * holds its `realpath` for minutes. So a room has at most one build running. A
 * request that waits longer than `FILE_REFERENCE_INDEX_WAIT_MS` is refused
 * (`timeout`) but the build goes on, and the next request waits for the same
 * build instead of starting another. A version that arrives while a build runs
 * is built after it (only the newest one waiting), and the requests waiting
 * for an older pending version take that newer index. So stuck lookups never
 * outnumber the rooms, and a slow but finishing build eventually serves.
 */
import { homedir } from "node:os";
import { indexFileReferences, type FileAccessContext, type FileAccessResult, type FileReferenceIndex } from "./file-service.js";
import type { FileReferenceSource } from "./file-references.js";

/** Rooms whose index is kept; a phone shows one room at a time, two in the wide layout. */
export const FILE_REFERENCE_CACHE_ROOMS = 16;
export const FILE_REFERENCE_INDEX_TTL_MS = 30_000;
/** How long a request waits for its room's index before it is refused; the build itself is not abandoned. */
export const FILE_REFERENCE_INDEX_WAIT_MS = 5_000;

interface BuiltIndex {
  version: string;
  builtAt: number;
  index: FileReferenceIndex;
}

interface PendingBuild {
  version: string;
  session: FileReferenceSource;
  /** Settles with the index this build (or a newer one that replaced it) produced; undefined when it failed. */
  result: Promise<BuiltIndex | undefined>;
  settle: (result: Promise<BuiltIndex | undefined>) => void;
}

interface RoomIndexes {
  done?: BuiltIndex;
  running?: { version: string; result: Promise<BuiltIndex | undefined> };
  /** The newest version asked for while another build ran; starts when that build ends. */
  next?: PendingBuild;
}

export interface FileReferenceCacheOptions {
  now?: () => number;
  home?: string;
  waitMs?: number;
  /** Builds an index; tests replace it with a slow one. */
  indexer?: (context: FileAccessContext) => Promise<FileReferenceIndex>;
}

export class FileReferenceCache {
  private readonly rooms = new Map<string, RoomIndexes>();
  private readonly now: () => number;
  private readonly home: string;
  private readonly waitMs: number;
  private readonly indexer: (context: FileAccessContext) => Promise<FileReferenceIndex>;
  /** Indexes started, for tests and diagnostics. */
  builds = 0;

  constructor(options: FileReferenceCacheOptions = {}) {
    this.now = options.now ?? Date.now;
    this.home = options.home ?? homedir();
    this.waitMs = options.waitMs ?? FILE_REFERENCE_INDEX_WAIT_MS;
    this.indexer = options.indexer ?? indexFileReferences;
  }

  /**
   * Resolves `requestedPath` against the room as it is now. `version` names that state; `source` is read only when
   * no index of that state is held or on its way. Undefined when the room has no conversation to read.
   */
  async resolve(
    roomId: string,
    version: string,
    source: () => FileReferenceSource | undefined,
    requestedPath: string,
  ): Promise<FileAccessResult | undefined> {
    const room = this.room(roomId);
    const done = room.done;
    if (done && done.version === version && this.now() - done.builtAt < FILE_REFERENCE_INDEX_TTL_MS) {
      return await done.index.resolve(requestedPath);
    }
    let result: Promise<BuiltIndex | undefined>;
    if (room.running?.version === version) result = room.running.result;
    else if (room.next?.version === version) result = room.next.result;
    else {
      const session = source();
      if (!session) {
        if (!room.running && !room.next) this.rooms.delete(roomId);
        return undefined;
      }
      result = this.request(room, version, session);
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const built = await Promise.race([
      result.then((value) => value ?? ("failed" as const)),
      new Promise<"waiting">((resolve) => {
        timer = setTimeout(() => resolve("waiting"), this.waitMs);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
    if (built === "waiting") return { ok: false, reason: "timeout" };
    if (built === "failed") return { ok: false, reason: "unavailable" };
    return await built.index.resolve(requestedPath);
  }

  /** The room's entry, most recently used last; rooms past the limit go unless a build of theirs still runs. */
  private room(roomId: string): RoomIndexes {
    const room = this.rooms.get(roomId) ?? {};
    this.rooms.delete(roomId);
    this.rooms.set(roomId, room);
    for (const [id, held] of this.rooms) {
      if (this.rooms.size <= FILE_REFERENCE_CACHE_ROOMS) break;
      // Dropping a room whose build runs would let its next request start a second one.
      if (id !== roomId && !held.running) this.rooms.delete(id);
    }
    return room;
  }

  /** Starts a build for `version`, or queues it behind the room's running one (replacing an older queued version). */
  private request(room: RoomIndexes, version: string, session: FileReferenceSource): Promise<BuiltIndex | undefined> {
    if (!room.running) return this.start(room, version, session);
    let settle!: PendingBuild["settle"];
    const result = new Promise<BuiltIndex | undefined>((resolve) => {
      settle = (value) => resolve(value);
    });
    const replaced = room.next;
    room.next = { version, session, result, settle };
    // Whoever waited for the older queued version gets the newer state's index: it is the room as it is now.
    replaced?.settle(result);
    return result;
  }

  private start(room: RoomIndexes, version: string, session: FileReferenceSource): Promise<BuiltIndex | undefined> {
    this.builds += 1;
    const result = this.indexer({ session, home: this.home }).then(
      (index): BuiltIndex => ({ version, builtAt: this.now(), index }),
      () => undefined,
    );
    room.running = { version, result };
    void result.then((built) => {
      if (room.running?.result !== result) return;
      room.running = undefined;
      if (built) room.done = built;
      const next = room.next;
      room.next = undefined;
      if (next) next.settle(this.start(room, next.version, next.session));
    });
    return result;
  }
}
