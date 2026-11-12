/**
 * Naming a Pickle from its first message (Settings > Pickle names). The Pickle's daemon sees the message and asks the primary,
 * which owns the setting and the model choice, for a name (`generatePickleTitle`). The name becomes the Pi session's name, and
 * from there the Pickle's title, unless the user named the Pickle themselves.
 */

/** What reaches the model of a first message. A name needs the gist, not a long paste. */
export const PICKLE_TITLE_MESSAGE_LIMIT = 2_000;

/** A name longer than this is cut. The dock row shows about this much. */
export const PICKLE_TITLE_MAX_CHARS = 60;

/** Room for a short line; also covers a model that spends a few tokens on thinking first. */
export const PICKLE_TITLE_MAX_TOKENS = 200;

export const PICKLE_TITLE_SYSTEM_PROMPT = [
  "You name a work session from the first message the user sent to an AI agent.",
  "Reply with the name only: one line, a short noun phrase of at most 40 characters, in the language the message is written in.",
  "Name the work itself (\"Login redirect fix\"), not the request (\"Request to fix the login\"). Keep product names, file names, and issue numbers as written.",
  "No quotes, no trailing period, no emoji, no explanation.",
].join(" ");

/** What the primary answers. `skipped` when the user turned naming off: the daemon then leaves the Pickle as it is. */
export type PickleTitleSuggestion = { title: string } | { skipped: "disabled" };

/** How a Pickle's daemon asks for a name: in the primary itself, or over the Host's session endpoint from a child. */
export interface PickleTitleSource {
  suggest(message: string, signal?: AbortSignal): Promise<PickleTitleSuggestion>;
}

export function pickleTitlePrompt(message: string): string {
  const trimmed = message.trim();
  const clipped = trimmed.length > PICKLE_TITLE_MESSAGE_LIMIT ? `${trimmed.slice(0, PICKLE_TITLE_MESSAGE_LIMIT)}…` : trimmed;
  return `First message:\n${clipped}`;
}

const WRAPPING_QUOTES = /^["'`“”‘’「」『』]+|["'`“”‘’「」『』]+$/g;

/**
 * The model's reply as a name: the first non-empty line, without a "Name:" label, wrapping quotes, markdown emphasis, or a
 * trailing period, cut to `PICKLE_TITLE_MAX_CHARS`. Empty when nothing usable is left.
 */
export function cleanPickleTitle(reply: string): string {
  const line = reply.split(/\r?\n/).map((part) => part.trim()).find((part) => part.length > 0) ?? "";
  const cleaned = line
    .replace(/^(?:#+\s*)?(?:title|name|session name)\s*[:：]\s*/i, "")
    .replace(/[.。]+$/u, "")
    .replace(/^\*+|\*+$/g, "")
    .replace(WRAPPING_QUOTES, "")
    .replace(/[.。]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  const characters = Array.from(cleaned);
  return characters.length > PICKLE_TITLE_MAX_CHARS ? `${characters.slice(0, PICKLE_TITLE_MAX_CHARS - 1).join("").trimEnd()}…` : cleaned;
}
