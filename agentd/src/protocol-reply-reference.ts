import { z } from "zod";

/** The longest excerpt a reply carries, in UTF-16 code units (what `String.length` and the schema count). */
export const REPLY_EXCERPT_MAX_CHARS = 2_000;

/**
 * The earlier message a user message replies to: who wrote it and the words the user quoted. Only the excerpt travels, never a
 * message id, so a reply from the Mac, the phone, or Telegram reads the same and still makes sense after the original left the
 * conversation (compaction, a new main session). `partial` is set when the user picked part of the message rather than all of it.
 *
 * Shared by the context packet (what the agent is told, `## Replying to`) and the transcript entries (what the conversation shows
 * above the bubble). Lives apart from `protocol.ts` to keep that file under its size limit.
 */
export const PickyReplyReferenceSchema = z.object({
  role: z.enum(["user", "assistant"]),
  excerpt: z.preprocess((value) => (typeof value === "string" ? normalizeReplyExcerpt(value) : value), z.string().min(1).max(REPLY_EXCERPT_MAX_CHARS)),
  partial: z.boolean().optional(),
});
export type PickyReplyReference = z.infer<typeof PickyReplyReferenceSchema>;

/**
 * The excerpt as it is stored and shown: line endings folded to `\n`, blank runs cut to one empty line, outer whitespace trimmed,
 * and anything past `REPLY_EXCERPT_MAX_CHARS` replaced by an ellipsis (never splitting a surrogate pair).
 */
export function normalizeReplyExcerpt(text: string): string {
  const folded = text.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (folded.length <= REPLY_EXCERPT_MAX_CHARS) return folded;
  let cut = folded.slice(0, REPLY_EXCERPT_MAX_CHARS - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/**
 * `text` with the reply folded in as a Markdown quotation above it, for a path that keeps text only (a timed message the
 * delayed-action extension holds). The model and the bubble both read the quotation as part of the message.
 */
export function textWithReplyQuote(text: string, replyTo: PickyReplyReference | undefined): string {
  if (!replyTo) return text;
  const quote = replyTo.excerpt.split("\n").map((line) => (line.trim() ? `> ${line}` : ">")).join("\n");
  return text.trim() ? `${quote}\n\n${text}` : quote;
}
