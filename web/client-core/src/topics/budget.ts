/**
 * How much one message to a page may weigh. The Host sends whole projections (one real session was 6.7 MB, 5.2 MB of it tool
 * calls); a page that parsed that on its UI thread would drop frames, and a socket that carries it delays every other topic.
 *
 * 512 KiB of JSON is the hard limit for one message: `PageConnection` cuts anything larger into parts, whatever it is. A
 * `session/<id>` snapshot stays under it by construction, because its lists carry only their newest items within the shares
 * below and one item is cut to `MAX_ITEM_BYTES`. The shares add up to 352 KiB; the rest is for metadata, the plan, and an open
 * question, which is never cut.
 */
export const MAX_PAGE_MESSAGE_BYTES = 512 * 1024;

export const SESSION_SHARES = {
  messages: { bytes: 160 * 1024, count: 200 },
  tools: { bytes: 64 * 1024, count: 100 },
  subagentRuns: { bytes: 32 * 1024, count: 50 },
  artifacts: { bytes: 16 * 1024, count: 100 },
  changedFiles: { bytes: 16 * 1024, count: 200 },
  backgroundTasks: { bytes: 16 * 1024, count: 100 },
  /** Each of the four queue lists. */
  queue: { bytes: 12 * 1024, count: 50 },
} as const;

/** One list item; at most the smallest share, so the newest item always fits. */
export const MAX_ITEM_BYTES = 12 * 1024;
/** One page of `session.messages` and the main transcript. */
export const MESSAGE_PAGE = SESSION_SHARES.messages;
/** The newest main messages a page gets. */
export const MAX_MAIN_MESSAGES = 100;

export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
}
