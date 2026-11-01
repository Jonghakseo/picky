import type { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import type { RewindResult, RewindUndoRef } from "./types.js";

/**
 * Pi's `branch()` moves the leaf in memory only, so a rewound conversation would snap back to the
 * file's last line on the next resume. Picky therefore appends a marker as a child of the new leaf:
 * the file's last line then sits on the kept branch and a reload lands where the user rewound to.
 *
 * It is a `custom` entry (Pi's extension-state entry type). `buildSessionContext` turns custom entries
 * into no model messages, the picker only lists `message` entries, and the HUD importer only imports
 * message entries, so the marker never reaches the model or the transcript.
 */
export const REWIND_MARKER_TYPE = "picky-rewind";

export type RewindMarkerKind = "rewind" | "undo";

export interface RewindMarkerData {
  version: 1;
  kind: RewindMarkerKind;
  /** Leaf before the move; `null` when the conversation was empty. */
  from: string | null;
  /** The entry the conversation continues from; `null` when it was reset before the first message. */
  to: string | null;
}

type MarkerManager = Pick<SessionManager, "appendCustomEntry" | "getLeafId">;
type TreeManager = Pick<SessionManager, "getEntry" | "getLeafId">;

/** Appends the marker as a child of the current leaf and returns its entry id (the new leaf). */
export function appendRewindMarker(manager: MarkerManager, kind: RewindMarkerKind, from: string | null): string {
  const data: RewindMarkerData = { version: 1, kind, from, to: manager.getLeafId() };
  return manager.appendCustomEntry(REWIND_MARKER_TYPE, data);
}

/**
 * Entry types that may follow a marker without making an undo stale: they add nothing to the conversation.
 * Pi's `setModel` and `setThinkingLevel` append `model_change` and `thinking_level_change` entries, so
 * changing either after a rewind must not take the undo away.
 */
const HARMLESS_AFTER_MARKER = new Set(["custom", "label", "session_info", "model_change", "thinking_level_change"]);

/**
 * True while the marker is still on the live branch and nothing that matters came after it. A new
 * message, summary or compaction means the user moved on, so undoing would drop it.
 */
export function rewindUndoIsCurrent(manager: TreeManager, undo: RewindUndoRef): boolean {
  if (!manager.getEntry(undo.markerEntryId) || !manager.getEntry(undo.previousLeafId)) return false;
  let cursor = manager.getEntry(manager.getLeafId() ?? "");
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor.id)) {
    if (cursor.id === undo.markerEntryId) return true;
    if (!HARMLESS_AFTER_MARKER.has(cursor.type)) return false;
    seen.add(cursor.id);
    cursor = cursor.parentId ? manager.getEntry(cursor.parentId) : undefined;
  }
  return false;
}

/**
 * Rewinds a live Pi session to an entry and records the move in the session file. Picking a user message
 * leaves the leaf at its parent and hands back its text; picking anything else makes it the new end.
 */
export async function rewindPiSessionToEntry(session: AgentSession, entryId: string): Promise<RewindResult> {
  if (session.isStreaming) throw new Error("Cannot rewind while Pi session is streaming");
  const manager = session.sessionManager;
  const previousLeafId = manager.getLeafId();
  const result = await session.navigateTree(entryId);
  const moved = !result.cancelled && previousLeafId !== null && manager.getLeafId() !== previousLeafId;
  // Record the move in the file so a restart, a sleeping child or a resume lands on the same branch.
  const undo = moved ? { markerEntryId: appendRewindMarker(manager, "rewind", previousLeafId), previousLeafId } : undefined;
  return {
    ...(result.editorText !== undefined ? { editorText: result.editorText } : {}),
    cancelled: result.cancelled,
    ...(undo ? { undo } : {}),
  };
}

/** Moves a live Pi session's leaf back to where the rewind found it, and records that too. */
export async function undoPiSessionRewind(session: AgentSession, undo: RewindUndoRef): Promise<RewindResult> {
  if (session.isStreaming) throw new Error("Cannot undo a rewind while Pi session is streaming");
  const manager = session.sessionManager;
  if (!rewindUndoIsCurrent(manager, undo)) throw new Error("This rewind can no longer be undone");
  const leafBeforeUndo = manager.getLeafId();
  // navigateTree refreshes Pi's context and tools. It lands on the parent when the target is a user
  // message, but the undo must land on exactly that entry, so finish the move here.
  await session.navigateTree(undo.previousLeafId);
  if (manager.getLeafId() !== undo.previousLeafId) {
    manager.branch(undo.previousLeafId);
    session.agent.state.messages = manager.buildSessionContext().messages;
  }
  appendRewindMarker(manager, "undo", leafBeforeUndo);
  return { cancelled: false };
}
