/**
 * Which calls a tap opens, as `PickyToolHistoryScopePolicy`: an activity summary's whole turn, or the current request.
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
 * The calls of the turn holding the activity summary `messageId`, the range its row times and counts. An unknown message
 * is the whole session (`PickyToolHistoryScopePolicy.agentActivity`).
 */
export function activityRange(messageId: string, messages: readonly PickySessionMessage[]): ToolHistoryRange {
  return activityTurnRanges(messages).get(messageId) ?? {};
}

/**
 * Every activity summary's range, keyed by each of its turn's activity ids, in one pass. Mirrors
 * `PickyToolHistoryScopePolicy.activityTurns`: a turn starts at a request or a slash command and holds every block
 * committed before the next one (a question, a finished background job, a subagent result each wake the Pickle for
 * another block); the range runs from the turn's start to its last block. A slash command sent while a request still
 * ran leaves the first block counting calls from that request, so the range then starts at the request.
 *
 * The result is the same over raw messages and over `mergeTurnActivitySnapshots`, which keeps only each turn's last
 * activity.
 */
export function activityTurnRanges(messages: readonly PickySessionMessage[]): Map<string, ToolHistoryRange> {
  const ranges = new Map<string, ToolHistoryRange>();
  let boundary: PickySessionMessage | undefined;
  // The later of the last request and the last block: where the daemon started counting.
  let countingFrom: PickySessionMessage | undefined;
  let open: { start: string | undefined; ids: string[]; end: string | undefined } | undefined;
  const close = () => {
    if (!open) return;
    const range: ToolHistoryRange = { ...(open.start ? { start: open.start } : {}), ...(open.end ? { end: open.end } : {}) };
    for (const id of open.ids) ranges.set(id, range);
    open = undefined;
  };
  for (const message of messages) {
    if (message.kind === "user_text" || message.kind === "command_receipt") {
      close();
      boundary = message;
      if (message.kind === "user_text") countingFrom = message;
    } else if (message.kind === "agent_activity") {
      if (open) {
        open.ids.push(message.id);
        open.end = message.createdAt;
      } else {
        const start = countingFrom?.kind === "user_text" ? countingFrom.createdAt : boundary?.createdAt;
        open = { start, ids: [message.id], end: message.createdAt };
      }
      countingFrom = message;
    }
  }
  close();
  return ranges;
}

function findLast<T>(items: readonly T[], test: (item: T) => boolean): T | undefined {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (test(item)) return item;
  }
  return undefined;
}
