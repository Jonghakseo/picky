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

/** Recent activity first, the order a Pickle list is read in. */
export function compareByRecentActivity(left: Pick<PickyAgentSession, "updatedAt">, right: Pick<PickyAgentSession, "updatedAt">): number {
  return left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0;
}
