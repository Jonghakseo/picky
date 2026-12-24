export const WARM_HINT_INTERVAL_MS = 30_000;

/**
 * Tells the Host that someone is about to talk to a Pickle, so its sleeping child starts now
 * (`Picky/Sessions/PickySessionWarmHintController.swift`). At most one hint per Pickle per interval, whatever becomes of it.
 */
export class WarmHints {
  private readonly lastAt = new Map<string, number>();

  constructor(private readonly send: (sessionId: string) => void, private readonly now: () => number = Date.now) {}

  hint(sessionId: string): void {
    const last = this.lastAt.get(sessionId);
    if (last !== undefined && this.now() - last < WARM_HINT_INTERVAL_MS) return;
    this.lastAt.set(sessionId, this.now());
    this.send(sessionId);
  }

  forget(sessionIds: readonly string[]): void {
    for (const sessionId of sessionIds) this.lastAt.delete(sessionId);
  }
}
