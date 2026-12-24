import type { SessionListName } from "../page/protocol";

/**
 * How much one message to a page may weigh. The Host sends whole projections (one real session was 6.7 MB, 5.2 MB of it tool
 * calls); a page that parsed that on its UI thread would drop frames, and a socket that carries it delays every other topic.
 *
 * 512 KiB of JSON is the hard limit for one message: `PageConnection` cuts anything larger into parts, whatever it is. A
 * `session/<id>` snapshot stays under it by construction, because its lists carry only their newest items within the shares
 * below and one item is cut to the share's `itemBytes`. The shares add up to 368 KiB; the rest is for metadata, the plan, and an open
 * question, which is never cut.
 */
export const MAX_PAGE_MESSAGE_BYTES = 512 * 1024;

export interface Share {
  bytes: number;
  count: number;
  /** One item; at most `bytes`, so the newest item always fits. */
  itemBytes: number;
}

const ITEM_BYTES = 12 * 1024;
/** Each of the four queue lists. */
const QUEUE_SHARE: Share = { bytes: 16 * 1024, count: 50, itemBytes: ITEM_BYTES };

export const SESSION_SHARES = {
  /** A long answer is what the user came to read, so it may take more than another item. */
  messages: { bytes: 160 * 1024, count: 200, itemBytes: 48 * 1024 },
  tools: { bytes: 64 * 1024, count: 100, itemBytes: ITEM_BYTES },
  subagentRuns: { bytes: 32 * 1024, count: 50, itemBytes: ITEM_BYTES },
  artifacts: { bytes: 16 * 1024, count: 100, itemBytes: ITEM_BYTES },
  changedFiles: { bytes: 16 * 1024, count: 200, itemBytes: ITEM_BYTES },
  backgroundTasks: { bytes: 16 * 1024, count: 100, itemBytes: ITEM_BYTES },
  steers: QUEUE_SHARE,
  followUps: QUEUE_SHARE,
  scheduled: QUEUE_SHARE,
  held: QUEUE_SHARE,
} as const satisfies Record<SessionListName, Share>;

export const FINAL_ANSWER_BYTES = ITEM_BYTES;
/** The newest main messages client-core keeps. */
export const MAX_MAIN_MESSAGES = 100;
export const MAIN_MESSAGES_SHARE: Share = { ...SESSION_SHARES.messages, count: MAX_MAIN_MESSAGES };

export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
}
