/** What the cards of one Pickle share across displays (`PickySessionDisclosureState`, `PickyGithubSessionModel`, the composer's submission lock). */
import { foldsPlan, type CardMemory } from "./page/protocol-cards";

/** Longer than any answer takes: the lock of a page that went away ends by itself. */
const SENDING_LIMIT_MS = 70_000;

export class CardMemories {
  private readonly held = new Map<string, CardMemory>();
  private readonly plans = new Map<string, boolean>();
  private readonly locks = new Map<string, NodeJS.Timeout>();

  constructor(private readonly onChanged: () => void) {}

  state(): Record<string, CardMemory> {
    return Object.fromEntries(this.held);
  }

  keep(sessionId: string, change: CardMemory): void {
    if (change.sending !== undefined) {
      clearTimeout(this.locks.get(sessionId));
      this.locks.delete(sessionId);
      if (change.sending) this.locks.set(sessionId, setTimeout(() => this.keep(sessionId, { sending: false }), SENDING_LIMIT_MS).unref());
    }
    this.held.set(sessionId, { ...this.held.get(sessionId), ...change });
    this.onChanged();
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
      clearTimeout(this.locks.get(sessionId));
      this.locks.delete(sessionId);
      this.plans.delete(sessionId);
      this.held.delete(sessionId);
    }
    this.onChanged();
  }
}
