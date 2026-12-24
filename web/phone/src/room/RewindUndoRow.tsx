/**
 * "N messages rewound · Undo rewind", shown above the input box right after a rewind.
 *
 * Source: `PickyRewindUndoRow` (Picky/HUD/Conversation/PickyRewindUndoRow.swift) and the notice kept by
 * `PickyRewindUndoController`. The room keeps the notice (from `RewindSheet.onRewound`) and shows this row while it is set.
 * The daemon accepts an undo only while the conversation's last message is where the rewind left it, so the room drops the
 * notice when that changes (`rewindUndoTail`), whoever sent the new message, or when the user rewinds again; a refused undo
 * drops it here (the row shows why, then closes).
 */
import { useState } from "preact/hooks";
import type { JSX } from "preact";

import type { RoomActions } from "@ui/room/contract";
import { t } from "@ui/room/i18n";
import { rewindUndoTitle, type RewindUndoNotice } from "@ui/room/policy/rewind";
import "./styles/work-parity.css";

export interface RewindUndoRowProps {
  sessionId: string;
  notice: RewindUndoNotice;
  actions: RoomActions;
  /**
   * The rewind was undone: the room clears the notice, and takes `notice.insertedEditorText` out of the input box again,
   * because the message that came back to the conversation leaves it.
   */
  onUndone: (notice: RewindUndoNotice) => void;
  /** The row is closed without an undo (the daemon refused it, or the user dismissed the failure). */
  onDismiss: () => void;
}

export function RewindUndoRow({ sessionId, notice, actions, onUndone, onDismiss }: RewindUndoRowProps): JSX.Element {
  const [undoing, setUndoing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const undo = async (): Promise<void> => {
    if (undoing) return;
    setUndoing(true);
    const result = await actions.command({ type: "session.rewindUndo", sessionId });
    if (result.ok) {
      actions.feedback?.("success");
      onUndone(notice);
      return;
    }
    // The daemon refuses once something was added after the rewind: the row has nothing left to offer.
    actions.feedback?.("error");
    setUndoing(false);
    setFailure(result.error.code === "macOffline" ? t("remote.mac.offline.title") : t("hud.actionFailure.undoRewind"));
  };

  if (failure) {
    return (
      <div class="rewind-undo is-failed" role="alert">
        <span class="rewind-undo-text">{failure}</span>
        <button class="rewind-undo-action" type="button" onClick={onDismiss}>
          {t("common.close")}
        </button>
      </div>
    );
  }

  return (
    <div class="rewind-undo" role="group" aria-label={rewindUndoTitle(notice.removedMessageCount)}>
      <svg class="rewind-undo-icon" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
        <path d="M6 3 2.5 6.5 6 10" />
        <path d="M2.5 6.5H10a3.5 3.5 0 0 1 0 7H6" />
      </svg>
      <span class="rewind-undo-text">{rewindUndoTitle(notice.removedMessageCount)}</span>
      <button class="rewind-undo-action" type="button" disabled={undoing} aria-busy={undoing} onClick={() => void undo()}>
        {t("hud.rewind.undo.action")}
      </button>
    </div>
  );
}
