/**
 * What the conversation menu offers for one Pickle, and the rename rules.
 *
 * Swift sources: `PickyConversationMenu` (Picky/HUD/Conversation/PickyConversationMenu.swift) for which items are enabled,
 * `PickyHUDArchivedSessionsListView` for the delete confirmation, and `PickyPickleRenamePolicy` for the title rules. "Copy the
 * resume command" and "Sync from Pi" are left out on purpose: both are about a Pi terminal on the Mac.
 */
import type { PickyAgentSession, SessionStatus } from "../../../../src/protocol";
import { compactionState } from "./compaction";

export interface RoomMenuAvailability {
  /** Needs a Pi session file to fork from. */
  duplicate: boolean;
  /** Needs a Pi session file to cut back. */
  rewind: boolean;
  /** The dock's rule: only while the Pickle is not working or compacting. */
  compact: boolean;
  /** Anything that is not finished can be stopped. */
  stop: boolean;
}

export type MenuSession = Pick<PickyAgentSession, "status" | "piSessionFilePath" | "lastSummary">;

function isTerminal(status: SessionStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function roomMenuAvailability(session: MenuSession | undefined): RoomMenuAvailability {
  if (!session) return { duplicate: false, rewind: false, compact: false, stop: false };
  const hasSessionFile = session.piSessionFilePath !== undefined && session.piSessionFilePath.length > 0;
  return {
    duplicate: hasSessionFile,
    rewind: hasSessionFile,
    compact: compactionState(session.status, session.lastSummary) === "available",
    stop: !isTerminal(session.status),
  };
}

export type RenameCheck = { ok: true; title: string } | { ok: false };

/** 1 to 200 characters, no line breaks or control characters. The daemon checks again; this saves the round trip. */
export function checkRenameTitle(input: string): RenameCheck {
  const title = input.trim();
  if (title.length === 0) return { ok: false };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(title)) return { ok: false };
  if ([...title].length > 200) return { ok: false };
  return { ok: true, title };
}

/** The title the sheet would save differs from the current one. */
export function renameChangesTitle(current: string, check: RenameCheck): boolean {
  return check.ok && check.title !== current.trim();
}

/** How long the first press on "Delete" stays armed (the Mac's archive list uses 4 seconds). */
export const DELETE_ARM_MS = 4000;
