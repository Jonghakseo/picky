/**
 * Who may reach the Mac through a messenger (docs/remote-messenger-plan.md,
 * "거르는 입력"). Pure, so the rule can be read and tested on its own.
 *
 * The owner is one person in one private conversation: the immutable user id,
 * the conversation id, and the conversation type must all match. Everything
 * else is dropped before the gateway builds a hub request; only a private
 * message from a stranger while no owner is set gets a connection code.
 */
import type { MessengerInbound } from "./types.js";

export interface MessengerOwner {
  userId: string;
  chatId: string;
  name: string;
  username?: string;
  /** What the messenger reported when the owner was approved; picks the bot's language for notices. */
  languageCode?: string;
  approvedAt: string;
}

export type InboundDropReason =
  | "notPrivate"
  | "bot"
  | "forwarded"
  | "edited"
  | "notOwner"
  | "ownerOtherChat";

export type InboundDecision =
  | { kind: "owner" }
  | { kind: "pairing" }
  | { kind: "drop"; reason: InboundDropReason };

export function classifyInbound(event: MessengerInbound, owner: MessengerOwner | undefined): InboundDecision {
  if (event.chatType !== "private") return { kind: "drop", reason: "notPrivate" };
  if (event.sender.isBot) return { kind: "drop", reason: "bot" };
  if (event.kind === "message" && event.edited) return { kind: "drop", reason: "edited" };
  if (event.kind === "message" && event.forwarded) return { kind: "drop", reason: "forwarded" };
  if (!owner) {
    // Only a message can ask for a code; a button press from a stranger is never ours.
    return event.kind === "message" ? { kind: "pairing" } : { kind: "drop", reason: "notOwner" };
  }
  if (event.sender.id !== owner.userId) return { kind: "drop", reason: "notOwner" };
  if (event.chatId !== owner.chatId) return { kind: "drop", reason: "ownerOtherChat" };
  return { kind: "owner" };
}
