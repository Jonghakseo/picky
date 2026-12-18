/**
 * Decides what to do with a projection frame for an open room.
 *
 * The gateway streams `session.snapshot` then `session.transaction`, each with
 * an epoch (the owning daemon's bootstrap) and a revision chain. A transaction
 * whose `baseRevision` is not the revision we hold, or whose epoch differs,
 * means we missed a frame: ask for a fresh snapshot with `room.resync` and drop
 * frames until it lands, so the reducer never folds a gap.
 */
export interface HeldRevision {
  epoch: string;
  revision: number;
}

export interface IncomingTransaction {
  epoch: string;
  baseRevision: number;
  revision: number;
}

export type FrameDecision = "apply" | "resync" | "ignore";

export function decideTransaction(
  held: HeldRevision | undefined,
  incoming: IncomingTransaction,
  awaitingSnapshot: boolean,
): FrameDecision {
  // A resync is already in flight: everything before its snapshot is noise.
  if (awaitingSnapshot) return "ignore";
  if (!held) return "resync";
  if (held.epoch !== incoming.epoch) return "resync";
  if (held.revision !== incoming.baseRevision) {
    // A replayed frame we already folded is not a gap; drop it quietly.
    return incoming.revision <= held.revision ? "ignore" : "resync";
  }
  return "apply";
}

export interface IncomingSnapshot {
  epoch: string;
  revision: number;
}

/** A snapshot always replaces what we hold: it is authoritative for its epoch. */
export function decideSnapshot(held: HeldRevision | undefined, incoming: IncomingSnapshot): FrameDecision {
  if (held && held.epoch === incoming.epoch && incoming.revision < held.revision) return "ignore";
  return "apply";
}

/**
 * What a phone holds of a room, sent with `room.open` so the gateway can answer with only what it missed
 * (`session.resumed`) instead of the whole room. Only state that came from a live snapshot of a gateway that names
 * its copy (`base`) qualifies: a saved copy, a room waiting for a resync, or one the gateway could not find does not.
 */
export interface RoomCursor extends HeldRevision {
  base: string;
}

export function resumeCursor(held: {
  epoch?: string;
  revision?: number;
  base?: string;
  projection?: unknown;
  awaitingSnapshot: boolean;
  unavailable?: unknown;
}): RoomCursor | undefined {
  if (!held.projection || !held.epoch || held.revision === undefined || !held.base || held.awaitingSnapshot || held.unavailable) return undefined;
  return { epoch: held.epoch, revision: held.revision, base: held.base };
}

export interface IncomingResume extends IncomingTransaction {
  base: string;
}

/**
 * `apply` folds the catch-up; `current` means the phone already reached it (two openings answered in turn) and only
 * stops waiting; `resync` asks for a snapshot, since the catch-up does not start where the phone is.
 */
export type ResumeDecision = "apply" | "current" | "resync" | "ignore";

export function decideResume(held: RoomCursor | undefined, incoming: IncomingResume, awaitingSnapshot: boolean): ResumeDecision {
  if (awaitingSnapshot) return "ignore";
  if (!held || held.epoch !== incoming.epoch || held.base !== incoming.base) return "resync";
  if (held.revision === incoming.baseRevision) return "apply";
  return incoming.revision <= held.revision ? "current" : "resync";
}
