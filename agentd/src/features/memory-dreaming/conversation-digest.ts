import path from "node:path";
import type { PickyAgentSession, PickySessionMessage } from "../../protocol.js";
import { redactSecrets } from "./principles.js";

export const DIGEST_MAX_CONVERSATIONS = 20;
const DIGEST_MAX_CHARS = 60_000;
const MESSAGES_PER_CONVERSATION = 12;
const USER_MESSAGE_CHARS = 600;
const AGENT_MESSAGE_CHARS = 400;

export interface ConversationSource {
  title: string;
  cwd?: string;
  updatedAt: string;
  messages: readonly PickySessionMessage[];
}

/** Pickle sessions and the main conversation that changed after `since`, newest first. */
export function conversationsSince(
  sessions: readonly PickyAgentSession[],
  mainMessages: readonly PickySessionMessage[],
  since: Date,
  mainTitle: string,
): ConversationSource[] {
  const recent: ConversationSource[] = sessions
    .filter((session) => Date.parse(session.updatedAt) > since.getTime() && (session.messages?.length ?? 0) > 0)
    .map((session) => ({ title: session.title, cwd: session.cwd, updatedAt: session.updatedAt, messages: session.messages ?? [] }));
  const mainRecent = mainMessages.filter((message) => Date.parse(message.createdAt) > since.getTime());
  if (mainRecent.length > 0) {
    recent.push({ title: mainTitle, updatedAt: mainRecent[mainRecent.length - 1]!.createdAt, messages: mainRecent });
  }
  return recent.sort((lhs, rhs) => Date.parse(rhs.updatedAt) - Date.parse(lhs.updatedAt));
}

/**
 * What the model reads of each conversation: the user's own words and the
 * agent's replies, newest messages kept, everything bounded. Tool output and
 * thinking stay out. Secrets are replaced before the text leaves this module.
 */
export function buildConversationDigest(conversations: readonly ConversationSource[]): { text: string; count: number } {
  const blocks: string[] = [];
  let total = 0;
  for (const conversation of conversations.slice(0, DIGEST_MAX_CONVERSATIONS)) {
    const lines = conversation.messages
      .filter((message) => typeof message.text === "string" && message.text.trim() && (
        (message.kind === "user_text" && message.originatedBy !== "main_agent" && message.originatedBy !== "pi_extension")
        || message.kind === "agent_text"
      ))
      .slice(-MESSAGES_PER_CONVERSATION)
      .map((message) => message.kind === "user_text"
        ? `User: ${clip(message.text!, USER_MESSAGE_CHARS)}`
        : `Agent: ${clip(message.text!, AGENT_MESSAGE_CHARS)}`);
    if (lines.length === 0) continue;
    const place = conversation.cwd ? `, ${path.basename(conversation.cwd)}` : "";
    const block = redactSecrets(`## ${clip(conversation.title, 120)} (${conversation.updatedAt.slice(0, 10)}${place})\n${lines.join("\n")}`);
    if (total + block.length > DIGEST_MAX_CHARS) break;
    blocks.push(block);
    total += block.length;
  }
  return { text: blocks.join("\n\n"), count: blocks.length };
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
