import type { PickyContextPacket } from "../protocol.js";
import type { PickyInboxItemReference } from "../protocol-inbox-item.js";

/**
 * The inbox item a user message was written about, or `undefined` when the context packet named
 * none. Recorded on the message so the conversation can show where it started, next to the
 * screen context from `screen-context-attachment.ts`.
 */
export function inboxItemReference(context: PickyContextPacket | undefined): PickyInboxItemReference | undefined {
  return context?.inboxItem;
}
