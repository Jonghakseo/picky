/**
 * Where a Pickle's room opens: the HUD card's reading position.
 *
 * Swift sources: `PickyConversationScrollPolicy.lastReadableMessageID`, `openingReadingAnchorID`,
 * `lastDurableMessageID` and `readingAnchorLeadInset` (Picky/HUD/Conversation/PickyConversationScrollPolicy.swift), and
 * `PickyConversationListView`, which records the position whenever the end of the conversation is on screen.
 *
 * - Remembered: the last message laid out while the end of the conversation was in view, never a thinking row (a turn
 *   removes those when it commits, and a position measured from one would be lost).
 * - On open: the newest message worth reading that came after it, with its first line `READING_ANCHOR_LEAD_PX` below the
 *   top, so the end of the message before it stays in view. Short notes are passed over for the reply after them; the
 *   user's own messages are never the target; an activity summary is the target only when nothing else came.
 * - The end of the conversation, as before: nothing stored (first open), the stored message gone (a rewind), or nothing
 *   new after it.
 */
import type { PickySessionMessage } from "../../../../src/protocol";
import { bubbleKind } from "./message";

/** `PickyConversationScrollPolicy.readingAnchorLeadInset`. */
export const READING_ANCHOR_LEAD_PX = 60;

/** `lastReadableMessageID(in:after:)`. */
export function lastReadableMessageId(messages: readonly PickySessionMessage[], afterId: string | undefined): string | undefined {
  if (!afterId) return undefined;
  let index = -1;
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    if (messages[at]?.id === afterId) {
      index = at;
      break;
    }
  }
  if (index < 0) return undefined;
  let activityFallback: string | undefined;
  for (let at = messages.length - 1; at > index; at -= 1) {
    const message = messages[at];
    if (!message) continue;
    switch (bubbleKind(message)) {
      // Thinking and empty activity draw nothing; the user wrote their own bubbles.
      case "hidden":
      case "userText":
        continue;
      case "activitySummary":
        activityFallback ??= message.id;
        continue;
      default:
        return message.id;
    }
  }
  return activityFallback;
}

/** `openingReadingAnchorID`: the message the room opens on, or `undefined` for the end. */
export function openingAnchorId(messages: readonly PickySessionMessage[], lastReadId: string | undefined): string | undefined {
  return lastReadableMessageId(messages, lastReadId);
}

/** `lastDurableMessageID`: what to remember when the end is on screen. */
export function lastDurableMessageId(messages: readonly PickySessionMessage[]): string | undefined {
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at];
    if (message && message.kind !== "agent_thinking") return message.id;
  }
  return undefined;
}
