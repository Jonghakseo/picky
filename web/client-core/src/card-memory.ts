/** What the cards of one Pickle share across displays (`PickySessionDisclosureState`, `PickyGithubSessionModel`, the composer's submission lock). */
import { foldsPlan, type CardMemory } from "./page/protocol-cards";

export class CardMemories {
  private readonly held = new Map<string, CardMemory>();
  private readonly plans = new Map<string, boolean>();
  /** Messages of composers on their way, by Pickle. */
  private readonly sends = new Map<string, number>();

  constructor(private readonly onChanged: () => void) {}

  state(): Record<string, CardMemory> {
    return Object.fromEntries(this.held);
  }

  keep(sessionId: string, change: CardMemory): void {
    this.held.set(sessionId, { ...this.held.get(sessionId), ...change });
    this.onChanged();
  }

  /**
   * No composer of the Pickle sends while `send` is under way, however long it takes and whether or not the page that asked for it is
   * still there: only its end ends the lock.
   */
  async whileSending<T>(sessionId: string, send: () => Promise<T>): Promise<T> {
    this.count(sessionId, 1);
    try {
      return await send();
    } finally {
      this.count(sessionId, -1);
    }
  }

  private count(sessionId: string, by: 1 | -1): void {
    const before = this.sends.get(sessionId);
    // The Pickle was deleted meanwhile, and its memory with it.
    if (before === undefined && by < 0) return;
    const now = (before ?? 0) + by;
    if (now === 0) this.sends.delete(sessionId);
    else this.sends.set(sessionId, now);
    this.keep(sessionId, { sending: now > 0 });
  }

  /** `isComplete` is undefined for a Pickle without a plan. */
  planChanged(sessionId: string, isComplete: boolean | undefined): void {
    const folds = foldsPlan(this.plans.get(sessionId), isComplete);
    if (isComplete === undefined) this.plans.delete(sessionId);
    else this.plans.set(sessionId, isComplete);
    if (folds && this.held.get(sessionId)?.planOpen) this.keep(sessionId, { planOpen: false });
  }

  forget(sessionIds: readonly string[]): void {
    for (const sessionId of sessionIds) {
      this.sends.delete(sessionId);
      this.plans.delete(sessionId);
      this.held.delete(sessionId);
    }
    this.onChanged();
  }
}
