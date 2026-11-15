/**
 * The memory title index of one Pi session, kept so that a memory change does not rewrite the session's prompt cache.
 *
 * Until 2026-11-15 every turn rebuilt the `[Memory Layer]` block from the files and appended it to the system prompt.
 * A memory saved or removed anywhere (another Pickle, memory cleanup, the Hub) therefore changed the system prompt of
 * every running session, and each of them paid for its whole conversation again on its next turn: 23 of the 30
 * `system_changed` cache misses in three days of `pi prompt cache` log lines, 5.1M rewritten tokens.
 *
 * Now the block is written once and kept in the session file (a custom entry), so the system prompt stays the same
 * bytes across turns, restarts, and Picky updates. What changed since is told in a message (a hidden custom message),
 * once. The rule, checked by the model in `tools/memory-index/tla`:
 *
 * - The frozen list stands while it is this session's and no compaction came after it. Otherwise the turn freezes a
 *   new one: the first turn, the turn after a compaction (the context is rewritten then anyway), a fork. An empty
 *   list is frozen like any other (as no block at all), so the user's first memory reaches a running session as an
 *   update too.
 * - A reader believes the list in the system prompt, changed by every update message still in context, in order. A
 *   turn announces exactly the difference between that belief and the files. Counting every update in context, and
 *   not only those written after the frozen list, is what the model found: an update kept by a compaction or copied
 *   into a fork can contradict the newer list (`proposed` fails there).
 * - A turn that cannot read the files sends the session's last frozen list and announces nothing.
 */

/** The custom entry that holds a frozen list. Never in context. */
export const MEMORY_INDEX_ENTRY_TYPE = "picky-memory-index";
/** The custom message that tells what changed since the frozen list. In context, hidden from the conversation. */
export const MEMORY_INDEX_UPDATE_TYPE = "picky-memory-index-update";

/** The index as it is now: one line per listed memory, and the block for the system prompt ("" with no memory). */
export interface MemoryIndexListing {
  lines: string[];
  text: string;
}

export interface MemoryIndexUpdate {
  added: string[];
  removed: string[];
}

/** What the session file says about the index, read at the start of a turn. */
export interface MemoryIndexSessionState {
  /** The frozen list in force: this session's, with no compaction after it. */
  base?: MemoryIndexListing;
  /** This session's newest frozen list, in force or not. Used when the files cannot be read. */
  lastBase?: MemoryIndexListing;
  /** The updates still in context, oldest first. */
  updates: MemoryIndexUpdate[];
}

export interface MemoryIndexTurn {
  /** The block to append to the system prompt. Empty when there is none. */
  prompt: string;
  /** A list frozen by this turn, to be written to the session file. */
  freeze?: MemoryIndexListing;
  /** What to announce in this turn. */
  update?: MemoryIndexUpdate;
}

/** The lines a reader believes exist: the frozen list, then each update in order. */
export function believedMemoryLines(base: readonly string[], updates: readonly MemoryIndexUpdate[]): string[] {
  const believed = new Set(base);
  for (const update of updates) {
    for (const line of update.added) believed.add(line);
    for (const line of update.removed) believed.delete(line);
  }
  return [...believed];
}

/** `current` is undefined when the files could not be read. */
export function planMemoryIndexTurn(state: MemoryIndexSessionState, current: MemoryIndexListing | undefined): MemoryIndexTurn {
  if (!current) return { prompt: (state.base ?? state.lastBase)?.text ?? "" };
  const base = state.base ?? { lines: [...current.lines], text: current.text };
  const believed = believedMemoryLines(base.lines, state.updates);
  const believedSet = new Set(believed);
  const currentSet = new Set(current.lines);
  const added = current.lines.filter((line) => !believedSet.has(line));
  const removed = believed.filter((line) => !currentSet.has(line));
  return {
    prompt: base.text,
    ...(state.base ? {} : { freeze: base }),
    ...(added.length > 0 || removed.length > 0 ? { update: { added, removed } } : {}),
  };
}

/**
 * The text of an update message. It follows the user's message in the request, so it says that it is not one. The
 * first line stands alone: a compaction summary keeps only that line of a hidden message.
 */
export function formatMemoryIndexUpdate(update: MemoryIndexUpdate): string {
  const counts = [
    ...(update.added.length > 0 ? [`${update.added.length} added`] : []),
    ...(update.removed.length > 0 ? [`${update.removed.length} removed`] : []),
  ].join(", ");
  return [
    `[Memory Layer] Memory index changed since this session last saw it (${counts}). For reference only; not a request.`,
    ...(update.added.length > 0 ? ["Added:", ...update.added] : []),
    ...(update.removed.length > 0 ? ["Removed:", ...update.removed] : []),
  ].join("\n");
}

export function isMemoryIndexListing(value: unknown): value is MemoryIndexListing {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return typeof data.text === "string" && isLines(data.lines);
}

export function isMemoryIndexUpdate(value: unknown): value is MemoryIndexUpdate {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return isLines(data.added) && isLines(data.removed);
}

function isLines(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((line) => typeof line === "string");
}
