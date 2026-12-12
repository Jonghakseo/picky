/**
 * Naming a Pickle from what the user asked (Settings > Pickle names). The Pickle's daemon sees each message that starts a turn
 * and asks the primary, which owns the setting and the model choice, for a name (`generatePickleTitle`). The name becomes the Pi
 * session's name, and from there the Pickle's title, unless the user named the Pickle themselves.
 *
 * The model answers through a tool, never in prose: a small model writing its reasoning before the name once turned that
 * reasoning into the title ("Korean message asking whether…", 2026-12-12). A first message that does not say what the work is
 * ("hi", "you know the Hermes agent?") gets no name; the daemon asks again on the next message, with the earlier ones.
 */

/** What reaches the model of the latest message. A name needs the gist, not a long paste. */
export const PICKLE_TITLE_MESSAGE_LIMIT = 2_000;

/** What reaches the model of each earlier message that did not say what the work is. */
export const PICKLE_TITLE_EARLIER_MESSAGE_LIMIT = 500;

/** Earlier messages the daemon keeps for the next attempt, newest last. */
export const PICKLE_TITLE_MAX_EARLIER_MESSAGES = 3;

/** A name longer than this is cut. The dock row shows about this much. */
export const PICKLE_TITLE_MAX_CHARS = 60;

/**
 * Room for one tool call and the thinking before it. A small model asked for the least thinking still thinks 100 to 250 tokens
 * before a tool call, and a short message ("push") sometimes more: 300 tokens left most of those cut off (2026-12-12).
 */
export const PICKLE_TITLE_MAX_TOKENS = 1_000;

/** The languages a name falls back to when the user's own words are too few to tell. */
export type PickleTitleLanguage = "en" | "ko";

const LANGUAGE_NAMES: Readonly<Record<PickleTitleLanguage, string>> = { en: "English", ko: "Korean" };

export const PICKLE_TITLE_TOOL_NAME = "set_pickle_name";

/** Same shape as `RuntimeCompletionTool` (runtime/types.ts imports the Pi SDK; the domain does not). */
export interface PickleTitleTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export const PICKLE_TITLE_TOOL: PickleTitleTool = {
  name: PICKLE_TITLE_TOOL_NAME,
  description: "Set the session's name. Call it exactly once. Do not answer in text.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["title"],
    properties: {
      title: {
        type: ["string", "null"],
        description: "The name: one short noun phrase of at most 40 characters. Null when the messages do not yet say what the work is.",
      },
    },
  },
};

export function pickleTitleSystemPrompt(language: PickleTitleLanguage): string {
  return [
    "You name a work session from what the user asked an AI agent, and answer only by calling set_pickle_name.",
    "The name says the purpose of the work in one short noun phrase of at most 40 characters: \"Login redirect fix\", not \"Request to fix the login\" and not a description of the message.",
    "Keep product names, file names, and issue numbers as written. No quotes, no trailing period, no emoji.",
    `Write it in the language of the user's own words. When they are too few to tell (only a link, a path, a greeting), write it in ${LANGUAGE_NAMES[language]}.`,
    "Use the latest message and the earlier ones together. Set title to null when they do not yet say what the work is: a greeting, \"look at this\", a bare link or file with no ask, or an opener that only checks whether you know or see something before the real ask (\"you know the X agent?\", \"I have a Y, right?\", \"I just restarted the app\").",
    "A question that asks for an answer about the thing itself is work: name it.",
  ].join(" ");
}

/** What the primary answers. `skipped: "disabled"` when the user turned naming off, `"unclear"` when the messages do not say the work yet. */
export type PickleTitleSuggestion = { title: string } | { skipped: "disabled" | "unclear" };

/** How a Pickle's daemon asks for a name: in the primary itself, or over the Host's session endpoint from a child. */
export interface PickleTitleSource {
  /** `earlier`: the messages before `message` that did not say what the work is, oldest first. */
  suggest(message: string, signal?: AbortSignal, earlier?: readonly string[]): Promise<PickleTitleSuggestion>;
}

const SKILL_BLOCK = /<skill\b([^>]*)>[\s\S]*?<\/skill>/g;
const SKILL_NAME = /\bname="([^"]*)"/;

/**
 * The user's own words of a message: a skill the message loads arrives as its whole instructions before the request (about
 * 9,000 characters), which left the request past the clip and named the Pickle after the skill. Only the skill's name stays.
 */
export function userWordsOfMessage(message: string): string {
  const skills: string[] = [];
  const words = message.replace(SKILL_BLOCK, (_block, attributes: string) => {
    const name = SKILL_NAME.exec(attributes)?.[1];
    if (name) skills.push(name);
    return "";
  }).trim();
  return skills.length > 0 ? `${words}\n(Loaded skill: ${skills.join(", ")})`.trim() : words;
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export function pickleTitlePrompt(message: string, earlier: readonly string[] = []): string {
  const latest = clip(userWordsOfMessage(message), PICKLE_TITLE_MESSAGE_LIMIT);
  const before = earlier.slice(-PICKLE_TITLE_MAX_EARLIER_MESSAGES).map((text) => clip(userWordsOfMessage(text), PICKLE_TITLE_EARLIER_MESSAGE_LIMIT));
  if (before.length === 0) return `Message:\n${latest}`;
  return [...before.map((text, index) => `Earlier message ${index + 1}:\n${text}`), `Latest message:\n${latest}`].join("\n\n");
}

const WRAPPING_QUOTES = /^["'`“”‘’「」『』]+|["'`“”‘’「」『』]+$/g;

/** The tool call's name, cleaned to one line; `null` when the model said the work is not clear yet. Throws on anything else. */
export function readPickleTitleCall(argumentsJson: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson);
  } catch {
    throw new Error("The model sent a name that is not JSON.");
  }
  const title = (parsed as { title?: unknown } | null)?.title;
  if (title === null) return null;
  if (typeof title !== "string") throw new Error("The model sent no name.");
  const cleaned = cleanPickleTitle(title);
  if (!cleaned) throw new Error("The model answered without a name.");
  return cleaned;
}

/**
 * A name as one line: without wrapping quotes, markdown emphasis, or a trailing period, cut to `PICKLE_TITLE_MAX_CHARS`.
 * Empty when nothing usable is left.
 */
export function cleanPickleTitle(name: string): string {
  const cleaned = name
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.。]+$/u, "")
    .replace(/^\*+|\*+$/g, "")
    .replace(WRAPPING_QUOTES, "")
    .replace(/[.。]+$/u, "")
    .trim();
  const characters = Array.from(cleaned);
  return characters.length > PICKLE_TITLE_MAX_CHARS ? `${characters.slice(0, PICKLE_TITLE_MAX_CHARS - 1).join("").trimEnd()}…` : cleaned;
}
