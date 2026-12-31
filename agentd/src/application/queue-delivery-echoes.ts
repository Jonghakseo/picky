import type { PendingQueueDelivery } from "../domain/queue-policy.js";

type QueueKind = PendingQueueDelivery["kind"];

/**
 * One queued message reaching the model is reported twice: it leaves the runtime queue, then its input arrives. The first
 * report records it as sent; this remembers that, so the second is not taken for the next waiting message. That one would
 * lose its row, and with it every way to edit or delete it, while it is still queued.
 */
export class QueueDeliveryEchoes {
  private readonly recorded = new Map<string, Array<{ kind: QueueKind; texts: string[] }>>();

  recordedAsSent(sessionId: string, delivery: PendingQueueDelivery): void {
    const entries = this.recorded.get(sessionId) ?? [];
    entries.push({ kind: delivery.kind, texts: [delivery.text, ...(delivery.queueText ? [delivery.queueText] : [])] });
    this.recorded.set(sessionId, entries);
  }

  /** True when this arriving input is the second report of a message already recorded as sent. */
  consume(sessionId: string, kind: QueueKind | undefined, texts: readonly string[]): boolean {
    const entries = this.recorded.get(sessionId) ?? [];
    const index = entries.findIndex((entry) => (!kind || entry.kind === kind) && entry.texts.some((text) => texts.includes(text)));
    if (index < 0) return false;
    entries.splice(index, 1);
    return true;
  }

  /** The turn is over; a report still missing is not coming. */
  clear(sessionId: string): void {
    this.recorded.delete(sessionId);
  }
}
