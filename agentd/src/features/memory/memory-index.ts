/**
 * The memory title index of one Pi session, kept so that a memory change does not rewrite the session's prompt cache.
 *
 * Until 2026-11-15 every turn rebuilt the `[Memory Layer]` block from the files and put it in the system prompt. A
 * memory saved or removed anywhere (another Pickle, memory cleanup, the Hub) therefore changed the system prompt of
 * every running session, and each of them paid for its whole conversation again on its next turn: 23 of the 30
 * `system_changed` cache misses in three days of `pi prompt cache` log lines, 5.1M rewritten tokens.
 *
 * Now a session keeps the list it was given, and what changed since is told in a message (a hidden custom message),
 * once. The list is the `memory_layer` section of the system prompt (`runtime/picky-prompt-sections.ts`), and Pi
 * keeps what a session was given in the session file: the section is part of the leading system message, a later
 * change of it is a system message appended to the conversation, and a compaction stores the section as it is
 * then. Nothing is kept in the process or in an entry of Picky's own, so a restart, a woken Pickle, a rewind, and a
 * fork all get the answer the file gives.
 *
 * The rule, checked by the model in `tools/memory-index/tla` (change them together):
 *
 * - What the model reading the conversation believes is read back from the session file in reading order: each
 *   list replaces what it believed, each update message changes it. A turn tells exactly the difference between
 *   that and the files.
 * - The section stays the text the session has. The whole list is sent again only when the session has none (its
 *   first turn; a session begun on a build that did not keep the list in the session file), or when the session
 *   reads no update and more than half of its list differs (after a compaction dropped the updates of a long
 *   session). Telling single titles is cheaper in every other case.
 * - A session whose prompt another extension replaces shows the list at the head of every request, before the
 *   updates. Where that reader and the one above would believe different things, the update names every title
 *   either of them has wrong, so both end at the files.
 * - A turn that cannot read the files keeps the section as it is and tells nothing.
 *
 * A session of the builds of 2026-11-15 and 16 has `picky-memory-index` entries, which held the frozen list then.
 * They are not read any more: the first rule written for sections kept using them, and a session from the older
 * build then got that old list appended after the updates that had already corrected it (the model's `marker`
 * mode; found on a real session on 2026-11-17).
 */

/** The custom message that tells what changed since the list the session has. In context, hidden from the conversation. */
export const MEMORY_INDEX_UPDATE_TYPE = "picky-memory-index-update";

/** The index as the files have it now: one line per listed memory, and the text of the section ("" with no memory). */
export interface MemoryIndexListing {
  lines: string[];
  text: string;
}

export interface MemoryIndexUpdate {
  added: string[];
  removed: string[];
}

/** One thing the model reads about the index, in the order it reads them. */
export type MemoryIndexContextItem =
  /** The section in a system message. `null`: the message took the section out. */
  | { list: string | null }
  | { update: MemoryIndexUpdate };

/** What the session file says about the index, read at the start of a turn. */
export interface MemoryIndexSessionState {
  /** The text of the section as the session has it now, or undefined when it has none. */
  given?: string;
  /** What the context holds about the index, oldest first. */
  context: MemoryIndexContextItem[];
}

export interface MemoryIndexTurn {
  /** The text of the section for this turn. Undefined: no section. */
  section: string | undefined;
  /** What to tell in this turn. */
  update?: MemoryIndexUpdate;
}

/** The lines of a section text that name a memory. */
export function memoryIndexLinesOf(text: string | null | undefined): string[] {
  return (text ?? "").split("\n").filter((line) => line.startsWith("- ["));
}

function applyUpdate(believed: Set<string>, update: MemoryIndexUpdate): void {
  for (const line of update.added) believed.add(line);
  for (const line of update.removed) believed.delete(line);
}

/** What a reader of the conversation believes: each list replaces it, each update changes it. */
function believedInPlace(context: readonly MemoryIndexContextItem[]): Set<string> {
  let believed = new Set<string>();
  for (const item of context) {
    if ("list" in item) believed = new Set(memoryIndexLinesOf(item.list));
    else applyUpdate(believed, item.update);
  }
  return believed;
}

/** What a reader believes when the newest list leads the request and every update follows it. */
function believedAtHead(given: string | undefined, context: readonly MemoryIndexContextItem[]): Set<string> {
  const believed = new Set(memoryIndexLinesOf(given));
  for (const item of context) {
    if ("update" in item) applyUpdate(believed, item.update);
  }
  return believed;
}

/** `current` is undefined when the files could not be read. */
export function planMemoryIndexTurn(state: MemoryIndexSessionState, current: MemoryIndexListing | undefined): MemoryIndexTurn {
  if (!current) return { section: state.given };
  const currentLines = new Set(current.lines);
  const givenLines = memoryIndexLinesOf(state.given);
  const differing = givenLines.filter((line) => !currentLines.has(line)).length + current.lines.filter((line) => !givenLines.includes(line)).length;
  const readsNoUpdate = !state.context.some((item) => "update" in item);
  const resend = state.given === undefined ? current.text !== "" : readsNoUpdate && differing * 2 > givenLines.length;
  const section = resend ? current.text || undefined : state.given;
  // Pi appends the section to the conversation when it is sent again, so the reader meets it last.
  const context: MemoryIndexContextItem[] = resend ? [...state.context, { list: section ?? null }] : state.context;
  const inPlace = believedInPlace(context);
  const atHead = believedAtHead(section, context);
  const added = current.lines.filter((line) => !inPlace.has(line) || !atHead.has(line));
  const removed = [...new Set([...inPlace, ...atHead])].filter((line) => !currentLines.has(line));
  return { section, ...(added.length > 0 || removed.length > 0 ? { update: { added, removed } } : {}) };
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

export function isMemoryIndexUpdate(value: unknown): value is MemoryIndexUpdate {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return isLines(data.added) && isLines(data.removed);
}

function isLines(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((line) => typeof line === "string");
}
