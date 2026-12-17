/**
 * What a phone missed in a room it already holds, so opening that room again (back from the room list, or a new socket
 * after the app sat in the background) costs the changes since then instead of the whole conversation.
 *
 * Over a tunnel a long Pickle's snapshot is hundreds of kilobytes and takes several round trips, on every opening.
 * Each snapshot the gateway takes from the Host starts a lineage, named by `base`; the phone keeps the `base` of the
 * snapshot it applied and sends it back with the epoch and revision it holds. The frames after a lineage starts are
 * kept here, bounded, exactly as phones received them, and a phone whose cursor they still reach gets them as one
 * compacted transaction. Anything else (another lineage, a revision trimmed away, a gateway that restarted) gets a
 * snapshot, as before.
 *
 * A new lineage starts on every snapshot, even one of the same epoch: a refresh may load sections an earlier, partial
 * snapshot left out, so a phone that took that earlier one must not be told it is current.
 */
import type { PickySessionProjectionMutation } from "../protocol.js";
import { randomId } from "./storage.js";

/** Frames kept per room. A room thinking aloud sends a few a second, so this is minutes of a busy turn. */
export const ROOM_BACKLOG_MAX_FRAMES = 5_000;
/** JSON characters of mutations kept per room; past it the oldest frames go first. */
export const ROOM_BACKLOG_MAX_CHARS = 2 * 1024 * 1024;
/** JSON characters kept across all rooms; past it the rooms written to longest ago lose their frames. */
export const ROOM_BACKLOG_TOTAL_MAX_CHARS = 24 * 1024 * 1024;

/** What a phone holds of a room: the lineage it applied and where it is in it. */
export interface RoomCursor {
  epoch: string;
  revision: number;
  base: string;
}

export interface RoomBacklogFrame {
  epoch: string;
  baseRevision: number;
  revision: number;
  /** As phones receive them (`remoteTransactionMutations`). */
  mutations: readonly PickySessionProjectionMutation[];
}

interface StoredFrame {
  baseRevision: number;
  revision: number;
  mutations: readonly PickySessionProjectionMutation[];
  chars: number;
}

interface Lineage {
  base: string;
  epoch: string;
  /** The oldest revision a phone can resume from. */
  startRevision: number;
  /** The revision the newest frame (or the snapshot, with none) left the room at. */
  tipRevision: number;
  frames: StoredFrame[];
  chars: number;
}

export interface RoomBacklogLimits {
  maxFrames: number;
  maxChars: number;
  totalMaxChars: number;
}

export class RoomBacklog {
  /** In order of the last write, oldest first, so the total bound evicts the quietest rooms. */
  private readonly lineages = new Map<string, Lineage>();
  private totalChars = 0;
  private counter = 0;
  /** Bases from an earlier gateway process never match: its frames are gone. */
  private readonly prefix = randomId(6);

  constructor(
    private readonly limits: RoomBacklogLimits = {
      maxFrames: ROOM_BACKLOG_MAX_FRAMES,
      maxChars: ROOM_BACKLOG_MAX_CHARS,
      totalMaxChars: ROOM_BACKLOG_TOTAL_MAX_CHARS,
    },
  ) {}

  /** A snapshot replaced the room's state. Returns the new lineage's `base`. */
  restart(sessionId: string, epoch: string, revision: number): string {
    this.forget(sessionId);
    this.counter += 1;
    const base = `${this.prefix}.${this.counter}`;
    this.lineages.set(sessionId, { base, epoch, startRevision: revision, tipRevision: revision, frames: [], chars: 0 });
    return base;
  }

  /** The current lineage's `base`, for a snapshot sent now. */
  base(sessionId: string): string | undefined {
    return this.lineages.get(sessionId)?.base;
  }

  /**
   * A frame the gateway folded, as phones with the room open receive it. One that does not continue the lineage (the
   * gateway folds only frames that continue its own revision, so its lineage started without this backlog) starts a
   * new one after it.
   */
  record(sessionId: string, frame: RoomBacklogFrame): void {
    const lineage = this.lineages.get(sessionId);
    if (!lineage || lineage.epoch !== frame.epoch || lineage.tipRevision !== frame.baseRevision) {
      this.restart(sessionId, frame.epoch, frame.revision);
      return;
    }
    const chars = JSON.stringify(frame.mutations).length;
    lineage.frames.push({ baseRevision: frame.baseRevision, revision: frame.revision, mutations: frame.mutations, chars });
    lineage.chars += chars;
    lineage.tipRevision = frame.revision;
    this.totalChars += chars;
    // Most recently written last.
    this.lineages.delete(sessionId);
    this.lineages.set(sessionId, lineage);
    this.trim(lineage, this.limits.maxFrames, this.limits.maxChars);
    this.evictOverTotal(lineage);
  }

  /**
   * Everything after the phone's cursor followed by `after`, as one compacted list of mutations, or undefined when the
   * phone needs a snapshot. An empty list means the phone is current.
   */
  catchUp(sessionId: string, cursor: RoomCursor, after: readonly PickySessionProjectionMutation[] = []): PickySessionProjectionMutation[] | undefined {
    const lineage = this.lineages.get(sessionId);
    if (!lineage || lineage.base !== cursor.base || lineage.epoch !== cursor.epoch) return undefined;
    if (cursor.revision === lineage.tipRevision) return compactRoomMutations(after);
    if (cursor.revision < lineage.startRevision || cursor.revision > lineage.tipRevision) return undefined;
    const first = lineage.frames.findIndex((frame) => frame.baseRevision === cursor.revision);
    if (first < 0) return undefined;
    return compactRoomMutations([...lineage.frames.slice(first).flatMap((frame) => frame.mutations), ...after]);
  }

  /** Where the lineage is now; a resumed phone is left there. */
  tip(sessionId: string): number | undefined {
    return this.lineages.get(sessionId)?.tipRevision;
  }

  forget(sessionId: string): void {
    const lineage = this.lineages.get(sessionId);
    if (!lineage) return;
    this.totalChars -= lineage.chars;
    this.lineages.delete(sessionId);
  }

  /** For tests and diagnostics: the characters held across rooms. */
  heldChars(): number {
    return this.totalChars;
  }

  private trim(lineage: Lineage, maxFrames: number, maxChars: number): void {
    let drop = 0;
    let dropped = 0;
    while (drop < lineage.frames.length && (lineage.frames.length - drop > maxFrames || lineage.chars - dropped > maxChars)) {
      dropped += lineage.frames[drop].chars;
      drop += 1;
    }
    if (drop === 0) return;
    lineage.frames.splice(0, drop);
    lineage.chars -= dropped;
    this.totalChars -= dropped;
    lineage.startRevision = lineage.frames[0]?.baseRevision ?? lineage.tipRevision;
  }

  /** Rooms written to longest ago lose their frames first; a phone exactly at their tip can still resume. */
  private evictOverTotal(keep: Lineage): void {
    for (const lineage of this.lineages.values()) {
      if (this.totalChars <= this.limits.totalMaxChars) return;
      if (lineage === keep) continue;
      this.trim(lineage, 0, 0);
    }
    if (this.totalChars > this.limits.totalMaxChars) this.trim(keep, 0, 0);
  }
}

type Mutation = PickySessionProjectionMutation;
type MessageUpsert = Extract<Mutation, { type: "messageAppend" | "messageReplace" }>;

/**
 * How each mutation compacts. A mapped type, like the reducer's appliers, so a new mutation cannot reach phones
 * without a rule here.
 */
type CompactionKind = "meta" | "toolsSet" | "toolUpsert" | "messageUpsert" | "messageBarrier" | "lastWins" | "keep";
const COMPACTION: { [Type in Mutation["type"]]: CompactionKind } = {
  metaPatch: "meta",
  toolsSet: "toolsSet",
  toolUpsert: "toolUpsert",
  messageAppend: "messageUpsert",
  messageReplace: "messageUpsert",
  messageRemove: "messageBarrier",
  messagesImport: "messageBarrier",
  todoSet: "lastWins",
  subagentRunsSet: "lastWins",
  asyncTaskDetailSet: "lastWins",
  asyncControlSet: "lastWins",
  queueSet: "lastWins",
  activitySet: "lastWins",
  finalAnswerSet: "lastWins",
  extensionUiRequestSet: "lastWins",
  artifactUpsert: "keep",
  artifactsSet: "keep",
  changedFilesSet: "keep",
  logAppend: "keep",
  logsSet: "keep",
};

/**
 * The same end state in fewer mutations. The reducer's mutations each touch one section (`session-projection-reducer.ts`),
 * so sections compact independently:
 * - metadata patches merge into one (per field, the last value wins; `null` still clears);
 * - a section replaced outright keeps only its last replacement;
 * - tool calls before the last `toolsSet` go, and a call upserted again keeps its first position with its last value,
 *   which is where and what the upserts leave it;
 * - the same for messages between removals and imports, which stay where they were.
 * Artifacts, changed files and log lines (phones get none) pass through as they are.
 */
export function compactRoomMutations(mutations: readonly Mutation[]): Mutation[] {
  const compactor = new Compactor(mutations);
  mutations.forEach((mutation, index) => compactor.take(mutation, index));
  return compactor.result();
}

class Compactor {
  private readonly out: Array<Mutation | undefined> = [];
  private readonly lastOfType = new Map<Mutation["type"], number>();
  private metaSlot = -1;
  private metaPatch?: Record<string, unknown>;
  private readonly toolSlots = new Map<string, number>();
  private messageSlots = new Map<string, number>();

  constructor(mutations: readonly Mutation[]) {
    mutations.forEach((mutation, index) => this.lastOfType.set(mutation.type, index));
  }

  take(mutation: Mutation, index: number): void {
    switch (COMPACTION[mutation.type]) {
      case "meta":
        this.mergeMeta((mutation as Extract<Mutation, { type: "metaPatch" }>).patch);
        return;
      case "toolsSet":
      case "lastWins":
        if (this.lastOfType.get(mutation.type) === index) this.out.push(mutation);
        return;
      case "toolUpsert":
        if (index > (this.lastOfType.get("toolsSet") ?? -1)) this.upsert(this.toolSlots, (mutation as Extract<Mutation, { type: "toolUpsert" }>).tool.toolCallId, mutation);
        return;
      case "messageUpsert":
        this.upsertMessage(mutation as MessageUpsert);
        return;
      case "messageBarrier":
        this.messageSlots = new Map();
        this.out.push(mutation);
        return;
      case "keep":
        this.out.push(mutation);
        return;
    }
  }

  result(): Mutation[] {
    if (this.metaPatch) this.out[this.metaSlot] = { type: "metaPatch", patch: this.metaPatch } as Mutation;
    return this.out.filter((mutation): mutation is Mutation => mutation !== undefined);
  }

  private mergeMeta(patch: object): void {
    if (this.metaPatch) {
      Object.assign(this.metaPatch, patch);
      return;
    }
    this.metaPatch = { ...patch };
    this.metaSlot = this.out.length;
    this.out.push(undefined);
  }

  /** The first position, the last value. */
  private upsert(slots: Map<string, number>, id: string, mutation: Mutation): void {
    const slot = slots.get(id);
    if (slot === undefined) {
      slots.set(id, this.out.length);
      this.out.push(mutation);
    } else {
      this.out[slot] = mutation;
    }
  }

  /** Keeps the first mutation's kind: the reducer upserts `messageAppend` and `messageReplace` alike. */
  private upsertMessage(mutation: MessageUpsert): void {
    const slot = this.messageSlots.get(mutation.message.id);
    if (slot === undefined) {
      this.upsert(this.messageSlots, mutation.message.id, mutation);
      return;
    }
    const first = this.out[slot] as MessageUpsert;
    const message = mutation.message;
    this.out[slot] = first.type === "messageReplace" ? { type: "messageReplace", messageId: message.id, message } : { type: "messageAppend", message };
  }
}
