import type { ReadStore } from "../stores";

export interface Mark {
  unread: boolean;
  archived: boolean;
  /** Changes with every news of the Pickle: names what the user saw when they read it. */
  updatedAt: string;
}

/**
 * The unread dots this client shows (`Picky/Sessions/PickySessionUnreadController.swift`). The daemon decides the mark; a read
 * made here hides the dot at once and keeps it hidden until the daemon's own clear arrives, so it never flickers back.
 *
 * A read outlives this process, which may end before the daemon heard of it. After a restart it counts only for the Pickle as
 * the user saw it: one that moved on meanwhile has news again.
 */
export class UnreadMarks {
  private readonly pendingReads: Map<string, string>;
  /** Reads of an earlier run, until their Pickle arrives. */
  private readonly restored: Set<string>;

  constructor(private readonly store: ReadStore) {
    this.pendingReads = new Map(store.entries());
    this.restored = new Set(this.pendingReads.keys());
  }

  isShown(sessionId: string, mark: Mark): boolean {
    return mark.unread && !mark.archived && !this.pendingReads.has(sessionId);
  }

  /**
   * The daemon's mark changed. A clear settles this client's read: a later mark is news the user has not seen. Returns true for a
   * read of an earlier run that the daemon has to be told again.
   */
  noteMark(sessionId: string, mark: Mark): boolean {
    const restored = this.restored.delete(sessionId);
    if (!mark.unread || mark.archived || (restored && this.pendingReads.get(sessionId) !== mark.updatedAt)) this.dropRead(sessionId);
    return restored && this.pendingReads.has(sessionId);
  }

  /** Returns false when no dot shows, so no command is needed. */
  beginRead(sessionId: string, mark: Mark): boolean {
    if (!this.isShown(sessionId, mark)) return false;
    this.pendingReads.set(sessionId, mark.updatedAt);
    this.store.set(sessionId, mark.updatedAt);
    return true;
  }

  /** The read did not reach the daemon, or the session is gone: its current mark counts again. */
  dropRead(sessionId: string): void {
    if (this.pendingReads.delete(sessionId)) this.store.delete(sessionId);
  }
}
