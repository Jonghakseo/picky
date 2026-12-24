/** The conversation above Quick Input's card: `QuickInputHistoryPolicy` and the room `QuickInputPanelManager` gives it. */
import { quickInputTokens } from "../desktop/tokens/quick-input";
import { decisionCreatingPickle, decisionFailed, decisionNeedsUser, type MainTimelineEntry } from "../room/policy/main-tasks";

const { history } = quickInputTokens;

/** Light until the user scrolls, then solid until Quick Input opens again. */
export type HistorySurface = "light" | "solid";

/** One height whatever it holds, so the panel does not jump from turn to turn; only a small screen or little room shortens it. */
export function historyCardHeight(room?: { readonly screenHeight: number; readonly above: number }): number {
  if (!room) return history.defaultCardHeight;
  return Math.max(0, Math.min(history.defaultCardHeight, room.screenHeight * history.maximumScreenHeightFraction, room.above));
}

export function showsHistory(entries: readonly MainTimelineEntry[], height: number): boolean {
  return entries.length > 0 && height >= history.minimumCardHeight;
}

const isOpenQuestion = (entry: MainTimelineEntry): boolean =>
  entry.kind === "decision" && (decisionNeedsUser(entry.decision) || decisionFailed(entry.decision) || decisionCreatingPickle(entry.decision));

/** Where the card opens: the last thing the user said, or a question of that turn that still waits, so its buttons show. */
export function historyAnchor(entries: readonly MainTimelineEntry[]): string | undefined {
  const lastPrompt = entries.map((entry) => entry.kind === "message" && entry.message.role === "user").lastIndexOf(true);
  const question = entries.slice(Math.max(0, lastPrompt)).find(isOpenQuestion);
  return (question ?? entries[lastPrompt] ?? entries.at(-1))?.key;
}

export function hasEarlier(entries: readonly MainTimelineEntry[]): boolean {
  const anchor = historyAnchor(entries);
  return entries.findIndex(({ key }) => key === anchor) > 0;
}
