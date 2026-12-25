/**
 * Replying to one message of a room (docs/remote-pwa-implementation.md): the phone sends the message's words, never an id, and
 * the gateway's schema normalizes them again (`agentd/src/protocol-reply-reference.ts`). Only types come from there, so the zod
 * schema stays out of the page bundle.
 */
import type { PickyReplyReference } from "@src/protocol-reply-reference";

/** `REPLY_EXCERPT_MAX_CHARS` of the daemon schema; a longer excerpt would be cut there anyway. */
const REPLY_EXCERPT_MAX_CHARS = 2_000;

/** The reply for a whole message, or `null` when it has no words to quote. */
export function replyReference(role: PickyReplyReference["role"], text: string): PickyReplyReference | null {
  const folded = text.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (folded.length === 0) return null;
  if (folded.length <= REPLY_EXCERPT_MAX_CHARS) return { role, excerpt: folded };
  let cut = folded.slice(0, REPLY_EXCERPT_MAX_CHARS - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return { role, excerpt: `${cut.trimEnd()}…` };
}

/** The excerpt on one line, for the composer chip and the quote above a sent bubble (CSS cuts the tail). */
export function replyPreview(excerpt: string): string {
  return excerpt.replace(/\s+/g, " ").trim();
}
