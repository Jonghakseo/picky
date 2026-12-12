/**
 * Which calls a tap opens, as `PickyToolHistoryScopePolicy`: an activity summary's own block, or the current request.
 * Kept apart from `tool-history.ts` so the transcript can name a range without loading the sheet.
 */
import type { PickySessionMessage } from "../../../../src/protocol";

/** `[start, end)` of `PickyToolHistoryScope.dateRange`; both open is the whole session. */
export interface ToolHistoryRange {
  start?: string;
  end?: string;
}

/** Everything since the user's latest request (`PickyToolHistoryScopePolicy.currentTurn`). */
export function currentTurnRange(messages: readonly PickySessionMessage[]): ToolHistoryRange {
  const start = findLast(messages, (message) => message.kind === "user_text")?.createdAt;
  return start ? { start } : {};
}

/**
 * One activity block: the calls its summary counts, from the later of the request and the summary before it up to the
 * summary itself. A slash command sent mid-turn does not split the block. An unknown message is the whole session
 * (`PickyToolHistoryScopePolicy.agentActivity`).
 *
 * The room passes the messages it draws, where a turn's summaries are already summed into its last one
 * (`mergeTurnActivitySnapshots`), so the sheet lists the calls the row counts: the whole turn.
 */
export function activityRange(messageId: string, messages: readonly PickySessionMessage[]): ToolHistoryRange {
  const index = messages.findIndex((message) => message.id === messageId && message.kind === "agent_activity");
  if (index < 0) return {};
  const end = messages[index]!.createdAt;
  const start = findLast(messages.slice(0, index), (message) => message.kind === "user_text" || message.kind === "agent_activity")?.createdAt;
  return { ...(start ? { start } : {}), ...(end ? { end } : {}) };
}

function findLast<T>(items: readonly T[], test: (item: T) => boolean): T | undefined {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (test(item)) return item;
  }
  return undefined;
}
