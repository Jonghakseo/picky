import type { PickyAgentSession } from "../protocol.js";

/**
 * What the `picky` CLI is told about a Pickle: the session without its message and activity journals. Keeping them
 * out keeps a list of retained Pickles under the WebSocket frame limit, and the CLI never prints them. `messageJournalAvailable:
 * false` says the empty `messages` is not an authoritative journal.
 */
export function pickleListSummary(session: PickyAgentSession): PickyAgentSession {
  return {
    ...session,
    messages: [],
    messageJournalAvailable: false,
    logs: [],
    tools: [],
    subagentRuns: [],
    asyncTasks: undefined,
    completionTickets: undefined,
  };
}

/** What a reader of the conversation needs: what the user and the Pickle said, its questions, and its errors. */
const CONVERSATION_MESSAGE_KINDS: ReadonlySet<string> = new Set(["user_text", "agent_text", "agent_question", "agent_error"]);

/**
 * `pickleListSummary` with the last `count` lines of the conversation, for `picky pickle-show --messages`. Tool activity,
 * thinking, and system lines stay out. A session without a message journal keeps `messageJournalAvailable: false` and no lines.
 */
export function pickleSummaryWithConversation(session: PickyAgentSession, count: number): PickyAgentSession {
  if (session.messageJournalAvailable === false) return pickleListSummary(session);
  const conversation = (session.messages ?? []).filter((message) => CONVERSATION_MESSAGE_KINDS.has(message.kind));
  return { ...pickleListSummary(session), messages: conversation.slice(-count), messageJournalAvailable: true };
}

/** Recent activity first, the order a Pickle list is read in. */
export function compareByRecentActivity(left: Pick<PickyAgentSession, "updatedAt">, right: Pick<PickyAgentSession, "updatedAt">): number {
  return left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0;
}
