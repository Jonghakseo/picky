/** Which queued messages still wait (Picky/Sessions/PickyVisibleQueuePolicy.swift). */
import type { PickyQueueItem, PickySessionMessage } from "@src/protocol";
import { queueItemText } from "@ui/room/policy/composer";
import { normalizedText } from "@ui/room/policy/pending-send";

/** Pi takes a queued message before the snapshot loses it, so the conversation may have it already. */
const TAKEN_WITHIN_MS = 300_000;

/** An item with an id is there until the daemon drops it, so the same words sent twice both show. */
export function visibleQueue<T extends PickyQueueItem>(items: readonly T[], messages: readonly PickySessionMessage[]): T[] {
  return items.filter((item) => {
    const text = normalizedText(queueItemText(item));
    if (text === "" || item.id !== undefined) return text !== "";
    const at = Date.parse(item.enqueuedAt);
    return !messages.some((message) => message.kind === "user_text" && Math.abs(Date.parse(message.createdAt) - at) <= TAKEN_WITHIN_MS && normalizedText(message.text ?? "") === text);
  });
}
