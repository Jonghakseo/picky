/**
 * The sessions one relay has sent its client a projection frame of, and the callers waiting for a session's first frame there
 * (`SessionRelay.awaitProjected`: the Pickle creator answers a creation only once the new Pickle reached every client's view).
 */
export class ProjectionWaiters {
  private readonly projected = new Set<string>();
  private readonly waiters = new Map<string, Array<() => void>>();

  /** Resolves once a frame of the session went to the client, and at once if one already did. */
  wait(sessionId: string): Promise<void> {
    if (this.projected.has(sessionId)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const waiting = this.waiters.get(sessionId) ?? [];
      waiting.push(resolve);
      this.waiters.set(sessionId, waiting);
    });
  }

  /** A frame of the session went to the client. */
  sent(sessionId: string): void {
    this.projected.add(sessionId);
    const settled = this.waiters.get(sessionId) ?? [];
    this.waiters.delete(sessionId);
    for (const resolve of settled) resolve();
  }

  /** The session was deleted for good: a later session under the same id has not reached the client yet. */
  forget(sessionId: string): void {
    this.projected.delete(sessionId);
  }

  /** Resolves every waiter: the relay stopped, so no frame will follow. */
  releaseAll(): void {
    const settled = [...this.waiters.values()].flat();
    this.waiters.clear();
    for (const resolve of settled) resolve();
  }
}
