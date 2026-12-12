import { extractPickyPromptUserInstruction } from "./queue-policy.js";

/**
 * How the main agent's Pi session text reads as a conversation: what the user said, what the
 * agent answered, and which Picky-written notices sit between them. Used by main compaction (so
 * the summary keeps the user's words, not the captured screen context around them) and by the
 * conversation history search.
 */

/** The first line of `buildMainAgentBootstrapPair`'s user message; only main sessions start with it. */
export const MAIN_BOOTSTRAP_MARKER = "It is a one-time bootstrap notice injected by Picky agentd when a Picky session starts.";
const CARRIED_SUMMARY_HEADING = "## Previous Picky epoch summary";
const CAPTURED_CONTEXT_HEADING = "\n## Captured context";
const CARRIED_SUMMARY_END = "\nIf you understand, reply with just a short 'OK'.";

/** The main agent's tool that searches every main session, not only the current context. */
export const MAIN_CONVERSATION_HISTORY_TOOL = "conversation_history";

export type MainConversationRole = "user" | "assistant" | "notice";

export function isMainBootstrapText(text: string): boolean {
  return text.includes(MAIN_BOOTSTRAP_MARKER);
}

/** The previous epoch memo a bootstrap message carried, without its framing lines. */
export function carriedEpochSummary(bootstrapText: string): string | undefined {
  const headingIndex = bootstrapText.indexOf(CARRIED_SUMMARY_HEADING);
  if (headingIndex < 0) return undefined;
  const afterHeading = bootstrapText.slice(headingIndex + CARRIED_SUMMARY_HEADING.length);
  const endIndex = afterHeading.lastIndexOf(CARRIED_SUMMARY_END);
  const body = (endIndex >= 0 ? afterHeading.slice(0, endIndex) : afterHeading).trim();
  // The first paragraph is the fixed "this is a memo" explanation, not the memo.
  const paragraphBreak = body.indexOf("\n\n");
  const memo = (paragraphBreak >= 0 ? body.slice(paragraphBreak + 2) : "").trim();
  return memo || undefined;
}

/**
 * Reads one user-role message of the main session. A `# Picky turn` (or a follow-up or steer)
 * becomes the user's own words; Task results and Pickle completions are notices; the bootstrap
 * is not part of the conversation.
 */
export function mainUserMessageText(text: string): { role: "user" | "notice"; text: string } | undefined {
  const trimmed = text.trim();
  if (!trimmed || isMainBootstrapText(trimmed)) return undefined;
  if (trimmed.startsWith("# Picky turn")) {
    const request = pickyTurnUserRequest(trimmed);
    return request ? { role: "user", text: request } : undefined;
  }
  const instruction = extractPickyPromptUserInstruction(trimmed);
  if (instruction) return { role: "user", text: instruction };
  return { role: "notice", text: trimmed };
}

/**
 * The transcript inside `buildMainAgentPrompt`'s `## User request` section, without the source
 * and channel lines. The transcript may hold its own `##` headings (a handoff's source session, pasted
 * markdown), so it ends only where `appendContext` begins: the last `## Captured context`.
 */
function pickyTurnUserRequest(text: string): string | undefined {
  const heading = "## User request";
  const headingIndex = text.indexOf(heading);
  if (headingIndex < 0) return undefined;
  const contextIndex = text.lastIndexOf(CAPTURED_CONTEXT_HEADING);
  const section = text.slice(headingIndex + heading.length, contextIndex > headingIndex ? contextIndex : undefined);
  const lines = section.split("\n");
  while (lines.length > 0 && (lines[0]!.trim() === "" || lines[0]!.trim().startsWith("- Source:") || lines[0]!.trim().startsWith("- Channel:"))) lines.shift();
  const request = lines.join("\n").trim();
  return request && request !== "(no transcript provided)" ? request : undefined;
}
