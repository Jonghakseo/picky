/**
 * How much of a Pickle's conversation the room draws. A port of
 * `Picky/HUD/Conversation/PickyConversationHistoryWindowPolicy.swift`.
 *
 * The room shows the newest `BASE_TURN_COUNT` user turns; "show earlier turns"
 * walks back `LOAD_MORE_TURN_STEP` turns at a time by pinning an anchor, the id
 * of the oldest user message on screen. The anchor is an absolute id, so a new
 * turn never pushes history the user brought back out of view, and the room
 * pins the window it opened with, so the base window only trims on the next open.
 * The snapshot still carries every message; this is purely what gets drawn,
 * which keeps a room with thousands of messages as cheap as a short one.
 */
import type { PickySessionMessage } from "../../../../src/protocol";

export const BASE_TURN_COUNT = 5;
export const LOAD_MORE_TURN_STEP = 5;

type Message = Pick<PickySessionMessage, "id" | "kind">;

function isUserTurn(message: Message): boolean {
  return message.kind === "user_text";
}

function userIndices(messages: readonly Message[]): number[] {
  const indices: number[] = [];
  messages.forEach((message, index) => {
    if (isUserTurn(message)) indices.push(index);
  });
  return indices;
}

/**
 * Index of the first message to draw, or `null` when every message is drawn
 * (no more user turns than the base window). An anchor that no longer names a
 * user message (a session switch, a compaction rewrite) falls back to the base window.
 */
export function visibleStartIndex(messages: readonly Message[], anchorId: string | null): number | null {
  const users = userIndices(messages);
  if (users.length <= BASE_TURN_COUNT) return null;
  const baseStart = users[users.length - BASE_TURN_COUNT];
  const anchorIndex = anchorId === null ? -1 : messages.findIndex((message) => message.id === anchorId);
  if (anchorIndex < 0 || !isUserTurn(messages[anchorIndex]) || anchorIndex >= baseStart) return baseStart;
  return anchorIndex === users[0] ? null : anchorIndex;
}

/** User turns above the window: the pill's count, and whether it shows at all. */
export function hiddenTurnCount(messages: readonly Message[], anchorId: string | null): number {
  const start = visibleStartIndex(messages, anchorId);
  if (start === null) return 0;
  return messages.slice(0, start).filter(isUserTurn).length;
}

/**
 * Whether the top row (the pill, or the "beginning of the conversation" marker
 * in its place) shows. A short conversation starts right at its first message,
 * so the marker would only repeat it; once the window holds `BASE_TURN_COUNT`
 * turns the row stays, so the pill never pops in above rows already on screen.
 */
export function showsTopMarker(hiddenTurns: number, visibleMessages: readonly Message[]): boolean {
  if (hiddenTurns > 0) return true;
  return visibleMessages.filter(isUserTurn).length >= BASE_TURN_COUNT;
}

/**
 * The anchor that keeps the window on screen in place while the room stays
 * open: a valid anchor is kept, otherwise the oldest user turn of the base
 * window, which is exactly what is drawn now. `null` while there is no user turn.
 */
export function pinnedAnchorId(messages: readonly Message[], currentAnchorId: string | null): string | null {
  if (currentAnchorId !== null && messages.some((message) => message.id === currentAnchorId && isUserTurn(message))) {
    return currentAnchorId;
  }
  const users = userIndices(messages);
  if (users.length === 0) return null;
  return messages[users[Math.max(0, users.length - BASE_TURN_COUNT)]].id;
}

/** The anchor after "show earlier turns": `LOAD_MORE_TURN_STEP` user turns further back. */
export function anchorIdAfterLoadingMore(messages: readonly Message[], anchorId: string | null): string | null {
  const start = visibleStartIndex(messages, anchorId);
  if (start === null) return anchorId;
  const earlier = userIndices(messages).filter((index) => index < start);
  if (earlier.length === 0) return anchorId;
  return messages[earlier[Math.max(0, earlier.length - LOAD_MORE_TURN_STEP)]].id;
}

/**
 * An anchor that also brings `index` into the window: the user turn the
 * message belongs to, when the current window starts after it. A question still
 * waiting for an answer must stay where the pinned bar can scroll to it.
 */
export function anchorIdIncluding(messages: readonly Message[], anchorId: string | null, index: number): string | null {
  const start = visibleStartIndex(messages, anchorId);
  if (start === null || index < 0 || index >= start) return anchorId;
  for (let candidate = index; candidate >= 0; candidate -= 1) {
    if (isUserTurn(messages[candidate])) return messages[candidate].id;
  }
  // Before the first user turn: only the whole conversation includes it.
  const users = userIndices(messages);
  return users.length > 0 ? messages[users[0]].id : anchorId;
}
