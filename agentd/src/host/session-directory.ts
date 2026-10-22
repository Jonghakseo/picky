import { randomUUID } from "node:crypto";

/**
 * The Host's one table of sessions, shared by every session connection (docs/multi-platform-plan.md
 * 6.3). Pure policy: it never touches a socket. It decides which daemon's frames a client may see,
 * how a daemon's revisions map onto one monotonic client-facing numbering, and which sessions a
 * daemon's completed bootstrap proves are gone. It never folds a projection: frames are forwarded,
 * not reduced.
 */

/** `primary`, or `child:<sessionId>#<generation>`: a respawned child is a new daemon. */
export type DaemonId = string;

export const PRIMARY_DAEMON: DaemonId = "primary";
/** How many deleted session ids the directory remembers to drop their late projection frames. */
const MAX_REMEMBERED_DELETIONS = 1_024;

export function childDaemonId(sessionId: string, generation: number): DaemonId {
  return `child:${sessionId}#${generation}`;
}

/** What the Host reads from the supervisor. The supervisor is the only source of ownership. */
export interface SessionTopology {
  primaryPort(): number | undefined;
  /** A ready or adopted child for this session, including one that is stopping until it has exited. */
  childFor(sessionId: string): { sessionId: string; generation: number; port: number } | undefined;
  liveChildren(): Array<{ sessionId: string; generation: number; port: number }>;
  /** Resolves when this child generation's process is gone, and at once when it already is. */
  childExited(sessionId: string, generation: number): Promise<void>;
  /** SIGTERM the child generation now and SIGKILL it after `killGraceMs`. Nothing happens for a generation that is not running. */
  stopChild(sessionId: string, generation: number, killGraceMs: number): void;

  /**
   * Where a command for this session goes now, and, for a session whose child ended, the decision to start it
   * again. One Host-wide answer for every client connection, so the app and a phone sending at once share one
   * spawn. `fresh` is a command arriving, as opposed to one held earlier being tried again.
   */
  placeCommand(request: { sessionId: string; type: string; fresh: boolean; command?: Record<string, unknown> }): CommandPlacement;
  /**
   * A daemon sent a projection frame for a session that clients were given. A child's first one means the child has the
   * session; the primary's first one after it took the lease back means it reports the session again.
   */
  noteProjectionFrame(daemon: DaemonId, sessionId: string): void;
  /**
   * The Host forwarded `commitRuntimeRelease` to the child. From now on the child is leaving: it disposes its runtime, then
   * acks and exits, and refuses commands meanwhile, so no command for the session is placed on it.
   */
  noteReleaseCommitSent(sessionId: string, generation: number): void;
  /** A commit ended without the child leaving (it rejected the commit, its link dropped, or the Host stopped tracking it): the child takes commands again. */
  noteReleaseCommitEnded(sessionId: string, generation: number): void;
  /** A command held for this session ran out of time waiting for its child. */
  commandHoldExpired(sessionId: string): void;
  /** A daemon acknowledged the deletion of this session: no child is started for it again. */
  noteSessionDeleted(sessionId: string): void;
  /**
   * The child a creation command went to answered it with an error. A session the child never reported leaves nothing
   * behind: its child is stopped. One it created and then marked failed stays, as a failed session.
   */
  noteCreationFailed(sessionId: string): void;
  /**
   * False while the Host, restarted within an app run, has not yet started the return of every session the primary still has
   * lent: a view of the sessions taken meanwhile is not complete. Absent means the topology has no such phase.
   */
  restartReconciled?(): boolean;
}

/** The answer to `placeCommand`. */
export type CommandPlacement =
  /** Send to this child, which has the session. */
  | { kind: "child"; child: { sessionId: string; generation: number; port: number } }
  /** Hold: the lease is moving, or a child for the session is starting, has not reported it yet, or is exiting. */
  | { kind: "wait" }
  /** No child serves this session: the primary does. */
  | { kind: "primary" }
  /** The command cannot be served; fail it. `code` is the error code the client sees (`sessionOwnerUnavailable` when absent). */
  | { kind: "fail"; message: string; code?: string };

/** `owner(S)`: the child the supervisor holds for S, otherwise the primary. */
export function ownerOf(topology: SessionTopology, sessionId: string): DaemonId {
  const child = topology.childFor(sessionId);
  return child ? childDaemonId(child.sessionId, child.generation) : PRIMARY_DAEMON;
}

interface SessionRecord {
  /** Highest client-facing revision forwarded for this session to any client. */
  maxRevision: number;
  /**
   * The segment (daemon, daemon epoch) whose frames clients get now, and its offset. A frame from any
   * other segment, a new owner or an owner coming back, gets a fresh offset above every revision
   * forwarded so far. Reusing an owner's earlier offset would move revisions backwards after
   * primary, child, primary, and clients drop a snapshot older than what they hold.
   */
  segment?: string;
  offset: number;
  /** Segments that reported this session, whether or not the frame was forwarded. */
  reported: Set<string>;
  /** A frame was forwarded: clients know this session. */
  present: boolean;
}

export interface AdmitFrame {
  /** The daemon that sent the frame. */
  daemon: DaemonId;
  /** The session's owner right now. */
  owner: DaemonId;
  sessionId: string;
  /** The daemon's epoch (not the Host's). */
  epoch: string;
  revision: number;
  baseRevision?: number | undefined;
}

export interface AdmittedFrame {
  revision: number;
  baseRevision?: number;
}

export interface AcceptedCompletion {
  daemon: DaemonId;
  /** The completion's epoch, equal to the epoch of the bootstrap's snapshots (or no snapshot came). */
  epoch: string;
  sessionIds: readonly string[];
  ownerOf: (sessionId: string) => DaemonId;
}

function segmentKey(daemon: DaemonId, epoch: string): string {
  return `${daemon}\u0000${epoch}`;
}

export class SessionDirectory {
  readonly hostEpoch: string;
  private readonly sessions = new Map<string, SessionRecord>();
  /** Sessions whose write lease is moving (lending, starting, returning): no completion removes them. */
  private readonly pinned = new Set<string>();
  private handovers = 0;
  /** Sessions deleted for good, newest last and bounded: their late frames are not admitted. */
  private readonly deleted = new Set<string>();
  private readonly presentListeners: Array<(sessionId: string) => void> = [];

  constructor(hostEpoch: string = `host-${randomUUID()}`) {
    this.hostEpoch = hostEpoch;
  }

  /**
   * Decides whether a projection frame reaches clients and with which revisions. A frame from a
   * daemon that is not the owner is dropped, but the daemon is still recorded as having reported
   * the session: that is what lets its later completion remove the session.
   */
  admit(frame: AdmitFrame): AdmittedFrame | undefined {
    if (this.deleted.has(frame.sessionId)) return undefined;
    const record = this.record(frame.sessionId);
    const segment = segmentKey(frame.daemon, frame.epoch);
    record.reported.add(segment);
    if (frame.daemon !== frame.owner) return undefined;

    if (record.segment !== segment) {
      record.segment = segment;
      record.offset = record.maxRevision + 1;
    }
    const offset = record.offset;
    const revision = frame.revision + offset;
    record.maxRevision = Math.max(record.maxRevision, revision);
    const first = !record.present;
    record.present = true;
    if (first) for (const listener of this.presentListeners) listener(frame.sessionId);
    return frame.baseRevision === undefined ? { revision } : { revision, baseRevision: frame.baseRevision + offset };
  }

  /**
   * An accepted, authoritative completion removes every session it omits whose owner is that daemon
   * and that the daemon reported earlier at the same epoch. Returns the ids clients knew about.
   */
  applyCompletion(completion: AcceptedCompletion): string[] {
    const listed = new Set(completion.sessionIds);
    const segment = segmentKey(completion.daemon, completion.epoch);
    const removed: string[] = [];
    for (const [sessionId, record] of this.sessions) {
      if (listed.has(sessionId) || !record.reported.has(segment)) continue;
      if (completion.ownerOf(sessionId) !== completion.daemon) continue;
      // The card stays on screen while its write lease moves; the new holder reports it soon, and a real deletion still removes it.
      if (this.pinned.has(sessionId)) continue;
      this.sessions.delete(sessionId);
      if (record.present) removed.push(sessionId);
    }
    return removed;
  }

  /**
   * A session the daemon deleted for good. Clients that know it are told so, and the next bootstrap no longer lists
   * it. A projection frame that was already on its way from another daemon connection is dropped from here on, so
   * it cannot bring the card back. Returns whether clients knew the session.
   */
  removeSession(sessionId: string): boolean {
    const record = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    this.pinned.delete(sessionId);
    this.deleted.delete(sessionId);
    this.deleted.add(sessionId);
    if (this.deleted.size > MAX_REMEMBERED_DELETIONS) {
      const oldest = this.deleted.values().next().value;
      if (oldest !== undefined) this.deleted.delete(oldest);
    }
    return record?.present === true;
  }

  /** A client is creating a session under this id: it is not a deleted session any more. */
  noteSessionCreated(sessionId: string): void {
    this.deleted.delete(sessionId);
  }

  /** A handover of the session's write lease began: no bootstrap completion removes it until `unpin`. */
  pin(sessionId: string): void {
    this.pinned.add(sessionId);
    this.handovers += 1;
  }

  /** How many handovers have begun. A list taken while this number moved may have seen a lease in neither daemon. */
  get handoverCount(): number {
    return this.handovers;
  }

  /** The new lease holder reported the session (or the handover ended without one). */
  unpin(sessionId: string): void {
    this.pinned.delete(sessionId);
  }

  isPinned(sessionId: string): boolean {
    return this.pinned.has(sessionId);
  }

  /**
   * Runs the first time clients are given a frame for a session, and again if the session left the table and came
   * back. The dock layout appends a session to itself from this.
   */
  onSessionPresent(listener: (sessionId: string) => void): void {
    this.presentListeners.push(listener);
  }

  isPresent(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.present === true;
  }

  /** A handover is in flight for some session: the table is not a stable picture of who has what. */
  hasPinned(): boolean {
    return this.pinned.size > 0;
  }

  /** The sessions whose write lease is moving right now. */
  pinnedSessionIds(): string[] {
    return [...this.pinned];
  }

  /** Every session clients know and that has not been removed. */
  presentSessionIds(): string[] {
    return [...this.sessions].flatMap(([sessionId, record]) => (record.present ? [sessionId] : []));
  }

  private record(sessionId: string): SessionRecord {
    let record = this.sessions.get(sessionId);
    if (!record) {
      record = { maxRevision: 0, offset: 0, reported: new Set(), present: false };
      this.sessions.set(sessionId, record);
    }
    return record;
  }
}
