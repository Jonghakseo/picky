/**
 * The unread dots this client shows (`Picky/Sessions/PickySessionUnreadController.swift`). The daemon decides the mark; a read
 * made here hides the dot at once and keeps it hidden until the daemon's own clear arrives, so it never flickers back.
 */
export class UnreadMarks {
  private readonly pendingReads = new Set<string>();

  isShown(sessionId: string, mark: { unread: boolean; archived: boolean }): boolean {
    return mark.unread && !mark.archived && !this.pendingReads.has(sessionId);
  }

  /** The daemon's mark changed. A clear settles this client's read: a later mark is news the user has not seen. */
  noteMark(sessionId: string, mark: { unread: boolean; archived: boolean }): void {
    if (!mark.unread || mark.archived) this.pendingReads.delete(sessionId);
  }

  /** Returns false when no dot shows, so no command is needed. */
  beginRead(sessionId: string, mark: { unread: boolean; archived: boolean }): boolean {
    if (!this.isShown(sessionId, mark)) return false;
    this.pendingReads.add(sessionId);
    return true;
  }

  /** The read did not reach the daemon, or the session is gone: its current mark counts again. */
  dropRead(sessionId: string): void {
    this.pendingReads.delete(sessionId);
  }
}
