import type { EventEnvelope, PickyContextPacket, PickyMainAgentState } from "../protocol.js";
import { MAIN_CONVERSATION_HISTORY_TOOL } from "./main-conversation-text.js";
import { remoteContextChannel } from "./remote-context.js";
import { sliceUtf16Safe } from "./safe-truncate.js";

export type QuickReplyEvent = Extract<EventEnvelope, { type: "quickReply" }>;
export type QuickReplyMetadata = Pick<QuickReplyEvent, "originSource" | "replyKind" | "sessionId" | "inputId" | "didStreamNarration" | "presentation" | "isError" | "isFinal" | "remoteChannel">;

export const MAIN_AGENT_MESSAGE_LIMIT = 100;
export const MAIN_AGENT_ROLLOVER_TURN_LIMIT = 20;
export const MAIN_AGENT_ROLLOVER_CONTEXT_PERCENT = 60;
// Minimum idle time (no main-agent activity) required before a threshold-triggered
// in-place compaction may run. Compaction never interrupts active use; it only fires
// once the user has been quiet for this long, so delay timers and other in-memory
// session state survive the compaction instead of being lost to a session teardown.
export const MAIN_AGENT_COMPACT_IDLE_MS = 5 * 60 * 1000;
// On restart, only tear down (start a fresh session file) when the persisted main Pi
// session file has grown past this size. In-place compaction appends to the same file, so a
// long-lived session bloats over time; a fresh short session stays small and resumes normally.
// Counted without base64 image data: screenshots made up 83-97% of every main session file
// from 2026-10-26 to 2026-11-02, so counting them tore the session down on almost every restart
// even though the text was 0.1-0.7 MB. The total cap still bounds disk use and resume time.
export const MAIN_AGENT_RESTART_TEARDOWN_SESSION_BYTES = 2_000_000;
export const MAIN_AGENT_RESTART_TEARDOWN_TOTAL_BYTES = 32_000_000;

/** Characters of base64 image data in a Pi session JSONL file. Lines that are not session entries count as text. */
export function piSessionImageDataChars(fileText: string): number {
  let chars = 0;
  for (const line of fileText.split("\n")) {
    if (!line.includes('"image"')) continue;
    let entry: unknown;
    try { entry = JSON.parse(line); } catch { continue; }
    const content = (entry as { message?: { content?: unknown } } | null)?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block && typeof block === "object" && (block as { type?: unknown }).type === "image" && typeof (block as { data?: unknown }).data === "string") {
        chars += (block as { data: string }).data.length;
      }
    }
  }
  return chars;
}
// Main-agent tool names retired in favor of the picky CLI; kept disabled for compatibility.
export const RETIRED_PICKLE_CLI_CAPABILITIES = new Set(["picky_start_pickle", "picky_pickle_sessions", "picky_steer_pickle", "picky_abort_pickle", "picky_manage_pickle_groups"]);
export const MAIN_AGENT_COMPACT_SUMMARY_LIMIT = 12_000;
/** Most recent messages a rollover memo lists; the character budget below usually stops it first. */
export const MAIN_AGENT_SUMMARY_MESSAGE_LIMIT = 40;
export const MAIN_AGENT_SUMMARY_PICKLE_SESSION_LIMIT = 10;
const MAIN_AGENT_MEMO_CONVERSATION_CHARS = 7_000;
const MAIN_AGENT_MEMO_RECENT_CHARS = 3_000;
const MAIN_AGENT_MEMO_MESSAGE_CHARS = 300;
const CONVERSATION_SUMMARY_OPEN = "<conversation-summary>";
const CONVERSATION_SUMMARY_CLOSE = "</conversation-summary>";

export function normalizeMainAgentState(state: PickyMainAgentState): PickyMainAgentState {
  const compactSummary = state.compactSummary ? truncateMainSummaryText(state.compactSummary, MAIN_AGENT_COMPACT_SUMMARY_LIMIT) : undefined;
  return { ...state, messages: state.messages.slice(-MAIN_AGENT_MESSAGE_LIMIT), ...(compactSummary ? { compactSummary } : { compactSummary: undefined }) };
}

export function truncateMainSummaryText(value: string, maxChars: number): string {
  const normalized = value.replace(/[\t ]+\n/g, "\n").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${sliceUtf16Safe(normalized, Math.max(0, maxChars - 1))}…`;
}

export interface MainRolloverPickleSession {
  id: string;
  title: string;
  status: string;
}

// Returns the reason a threshold-triggered main rollover should fire, or undefined if none.
export function mainRolloverReason(state: PickyMainAgentState): string | undefined {
  const turns = state.epochTurnCount ?? 0;
  if (turns >= MAIN_AGENT_ROLLOVER_TURN_LIMIT) return `turn-limit:${turns}`;
  const percent = state.contextUsage?.percent;
  if (typeof percent === "number" && Number.isFinite(percent) && percent >= MAIN_AGENT_ROLLOVER_CONTEXT_PERCENT) return `context:${Math.round(percent)}%`;
  return undefined;
}

/**
 * Builds the memo a new main Pi session starts with: a summary of the whole previous conversation
 * (`conversationSummary`, made from the previous session file; else the one the last memo carried),
 * the latest messages that fit the budget, and recent Pickles. Earlier memos are not nested: the
 * conversation summary already covers them.
 */
export function buildMainAgentRolloverSummary(
  reason: string,
  state: PickyMainAgentState,
  pickleSessions: readonly MainRolloverPickleSession[],
  conversationSummary?: string,
): string {
  const lines = [`Rollover reason: ${reason}`, `Previous epoch turns: ${state.epochTurnCount ?? 0}`];
  const conversation = conversationSummary?.trim() || (state.compactSummary ? memoConversationSummary(state.compactSummary) : undefined);
  if (conversation) {
    lines.push("", "Conversation summary:", CONVERSATION_SUMMARY_OPEN, truncateMainSummaryText(conversation, MAIN_AGENT_MEMO_CONVERSATION_CHARS), CONVERSATION_SUMMARY_CLOSE);
  }
  const recentMessages = recentMessageLines(state.messages);
  if (recentMessages.length > 0) lines.push("", "Recent visible messages:", ...recentMessages);
  if (pickleSessions.length > 0) {
    lines.push("", "Recent Pickle sessions:");
    for (const session of pickleSessions) lines.push(`- ${session.id} | ${session.title} | status=${session.status}`);
  }
  lines.push("", `Older messages are not listed here; search them with \`${MAIN_CONVERSATION_HISTORY_TOOL}\`.`);
  return truncateMainSummaryText(lines.join("\n"), MAIN_AGENT_COMPACT_SUMMARY_LIMIT);
}

/** The conversation summary a rollover memo carries, or undefined for a memo without one. */
export function memoConversationSummary(memo: string): string | undefined {
  const open = memo.indexOf(CONVERSATION_SUMMARY_OPEN);
  const close = memo.indexOf(CONVERSATION_SUMMARY_CLOSE, open + CONVERSATION_SUMMARY_OPEN.length);
  if (open < 0 || close < 0) return undefined;
  return memo.slice(open + CONVERSATION_SUMMARY_OPEN.length, close).trim() || undefined;
}

/** Newest messages first until the budget is spent, then listed in conversation order. */
function recentMessageLines(messages: readonly PickyMainAgentState["messages"][number][]): string[] {
  const lines: string[] = [];
  let used = 0;
  for (const message of messages.slice(-MAIN_AGENT_SUMMARY_MESSAGE_LIMIT).reverse()) {
    const role = message.role === "user" ? "User" : "Assistant";
    const line = `- ${role}: ${truncateMainSummaryText(message.text, MAIN_AGENT_MEMO_MESSAGE_CHARS)}`;
    if (lines.length > 0 && used + line.length > MAIN_AGENT_MEMO_RECENT_CHARS) break;
    lines.unshift(line);
    used += line.length + 1;
  }
  return lines;
}

export function quickReplyOriginFromContextSource(source: string | undefined): QuickReplyMetadata["originSource"] {
  switch (source) {
    case "voice":
      return "voice";
    case "voice-follow-up":
    case "voiceFollowUp":
    case "voice_follow_up":
      return "voiceFollowUp";
    case "text":
      return "text";
    case "text-follow-up":
    case "textFollowUp":
    case "text_follow_up":
      return "textFollowUp";
    case "cli":
      // External picky CLI submissions surface as cursor bubble + TTS in the app
      // (PickyContextOwner.cli mirrors .quickInputText semantics), so propagate the
      // dedicated origin instead of collapsing to "unknown" which would render as a
      // silent text-reply update.
      return "cli";
    case undefined:
    default:
      return "unknown";
  }
}

/** What the task router's own reply says about the request it answers. */
export function routerReplyMetadata(context: PickyContextPacket): Partial<QuickReplyMetadata> {
  const remoteChannel = remoteContextChannel(context);
  return { originSource: quickReplyOriginFromContextSource(context.source), replyKind: "router", ...(remoteChannel ? { remoteChannel } : {}) };
}
