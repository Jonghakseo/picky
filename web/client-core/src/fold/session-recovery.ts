/**
 * The order of one session's projection frames, and how a missed one is repaired. A port of
 * `Picky/Sessions/PickySessionRevisionCursor.swift` and `PickySessionRecoveryCoordinator.swift`.
 *
 * A gap pauses only its session: later transactions wait in a buffer while one fresh snapshot is asked for, then the ones that
 * continue it are applied. There is never a second request while one is open, because the daemon refuses it. No answer in
 * `RECOVERY_DEADLINE_MS`, a full buffer, or a second refusal means asking again will not help: `onStalled` makes a new
 * connection, whose bootstrap replaces everything.
 */
import { randomUUID } from "node:crypto";

export const RECOVERY_DEADLINE_MS = 5_000;
export const MAX_BUFFERED_TRANSACTIONS = 256;

export interface OrderedTransaction {
  sessionId: string;
  epoch: string;
  baseRevision: number;
  revision: number;
}

export interface OrderedSnapshot {
  sessionId: string;
  epoch: string;
  revision: number;
  requestId?: string;
}

export interface RecoveryHandlers<S extends OrderedSnapshot, T extends OrderedTransaction> {
  /** Ask the Host for a snapshot whose `requestId` is this one. */
  requestSnapshot(sessionId: string, requestId: string): void;
  applySnapshot(snapshot: S): void;
  applyTransaction(transaction: T): void;
  onStalled(sessionId: string): void;
}

interface Track<T> {
  epoch?: string;
  revision?: number;
  /** Set while the session waits for a snapshot of this epoch. */
  awaiting?: string;
  request?: { id: string; deadline: NodeJS.Timeout };
  refusals: number;
  buffer: T[];
}

export class SessionRecovery<S extends OrderedSnapshot, T extends OrderedTransaction> {
  private readonly tracks = new Map<string, Track<T>>();

  constructor(private readonly handlers: RecoveryHandlers<S, T>, private readonly deadlineMs = RECOVERY_DEADLINE_MS) {}

  receiveTransaction(transaction: T): void {
    const { sessionId } = transaction;
    const track = this.track(sessionId);
    if (track.awaiting === undefined && track.epoch === transaction.epoch && track.revision !== undefined) {
      if (transaction.revision <= track.revision) return;
      if (transaction.baseRevision === track.revision) {
        track.revision = transaction.revision;
        this.handlers.applyTransaction(transaction);
        return;
      }
    }
    // A snapshot of another epoch than this transaction's can no longer continue the session.
    if (track.awaiting !== undefined && track.awaiting !== transaction.epoch) this.dropRequest(track);
    track.awaiting = transaction.epoch;
    track.buffer.push(transaction);
    if (track.buffer.length > MAX_BUFFERED_TRANSACTIONS) this.stall(sessionId);
    else this.ask(sessionId, track);
  }

  receiveSnapshot(snapshot: S): void {
    const track = this.track(snapshot.sessionId);
    if (snapshot.requestId !== undefined) {
      // Only the answer to the open request: a late one must not replace newer state.
      if (track.request?.id !== snapshot.requestId) return;
      this.dropRequest(track);
      if (track.awaiting !== undefined && track.awaiting !== snapshot.epoch) return this.ask(snapshot.sessionId, track);
      if (track.epoch === snapshot.epoch && track.revision !== undefined && snapshot.revision < track.revision) return;
    } else {
      this.dropRequest(track);
    }
    this.install(snapshot, track);
  }

  /** Asks for the whole session although nothing was missed (its snapshot left lists out). */
  refresh(sessionId: string): void {
    this.ask(sessionId, this.track(sessionId));
  }

  /** The Host answered a request with an error. One more try, since its answer proves no other request is open. */
  requestRefused(sessionId: string, requestId: string): void {
    const track = this.tracks.get(sessionId);
    if (track?.request?.id !== requestId) return;
    const refusals = track.refusals + 1;
    this.dropRequest(track);
    track.refusals = refusals;
    // A refused refresh is not a gap: the session goes on with what it holds.
    if (track.awaiting === undefined) return;
    if (refusals >= 2) this.stall(sessionId);
    else this.ask(sessionId, track);
  }

  forget(sessionId: string): void {
    const track = this.tracks.get(sessionId);
    if (track) this.dropRequest(track);
    this.tracks.delete(sessionId);
  }

  /** The connection is gone: its requests get no answer, and the next one starts every session with a snapshot. */
  reset(): void {
    for (const sessionId of [...this.tracks.keys()]) this.forget(sessionId);
  }

  private track(sessionId: string): Track<T> {
    let track = this.tracks.get(sessionId);
    if (!track) {
      track = { refusals: 0, buffer: [] };
      this.tracks.set(sessionId, track);
    }
    return track;
  }

  private ask(sessionId: string, track: Track<T>): void {
    if (track.request) return;
    const id = randomUUID();
    const deadline = setTimeout(() => {
      if (track.request?.id !== id) return;
      if (track.awaiting !== undefined) this.stall(sessionId);
      else this.dropRequest(track);
    }, this.deadlineMs);
    track.request = { id, deadline };
    this.handlers.requestSnapshot(sessionId, id);
  }

  private dropRequest(track: Track<T>): void {
    clearTimeout(track.request?.deadline);
    track.request = undefined;
    track.refusals = 0;
  }

  private stall(sessionId: string): void {
    this.forget(sessionId);
    this.handlers.onStalled(sessionId);
  }

  private install(snapshot: S, track: Track<T>): void {
    track.epoch = snapshot.epoch;
    track.revision = snapshot.revision;
    track.awaiting = undefined;
    const waiting = track.buffer
      .filter((transaction) => transaction.epoch === snapshot.epoch && transaction.revision > snapshot.revision)
      .sort((left, right) => left.baseRevision - right.baseRevision || left.revision - right.revision);
    track.buffer = [];
    this.handlers.applySnapshot(snapshot);
    for (const transaction of waiting) this.receiveTransaction(transaction);
  }
}
