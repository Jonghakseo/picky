/**
 * The offer to undo an archive, which has to outlive the room: archiving closes the room and returns to the list, so the toast
 * that carries the offer belongs to the shell, not to the room.
 *
 * Source: Picky/HUD/Archive/PickyHUDArchiveUndoToast.swift (one toast, replaced by the next archive, gone after six seconds).
 */
import { signal } from "@preact/signals";

export const ARCHIVE_UNDO_MS = 6000;

export interface ArchiveUndoOffer {
  /** Tells one offer from the next, so a timer from an earlier offer never closes a later one. */
  id: number;
  sessionId: string;
  title: string;
}

export const archiveUndoOffer = signal<ArchiveUndoOffer | undefined>(undefined);

let lastId = 0;

/** Shows the offer for a Pickle that was just archived; a second archive replaces the first. */
export function offerArchiveUndo(sessionId: string, title: string): ArchiveUndoOffer {
  const offer = { id: (lastId += 1), sessionId, title };
  archiveUndoOffer.value = offer;
  return offer;
}

/** Closes the offer with this id; an offer that has been replaced since is left alone. */
export function dismissArchiveUndo(id: number): void {
  if (archiveUndoOffer.value?.id === id) archiveUndoOffer.value = undefined;
}
