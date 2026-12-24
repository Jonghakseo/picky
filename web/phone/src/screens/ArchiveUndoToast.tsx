/**
 * The undo toast after an archive, at the bottom of the screen for six seconds.
 *
 * Source: Picky/HUD/Archive/PickyHUDArchiveUndoToast.swift. Undo is the same `session.archive` the header sends, with
 * `archived: false`; the room list brings the Pickle back when the Host answers. Styled in @ui/room/styles/chrome-parity.css,
 * which RoomView loads (the stylesheet must come after room.css, so it is imported there and not here).
 */
import { useEffect, useState } from "preact/hooks";
import type { JSX } from "preact";

import { ARCHIVE_UNDO_MS, archiveUndoOffer, dismissArchiveUndo } from "../app/archive-undo";
import { t } from "@ui/i18n";
import type { AppStore } from "../app/store";

export function ArchiveUndoToast({ store }: { store: AppStore }): JSX.Element | null {
  const offer = archiveUndoOffer.value;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // Six seconds from the offer, or from the failure note, whichever comes last; a restore in flight keeps it open.
  const offerId = offer?.id;
  useEffect(() => {
    setBusy(false);
    setFailed(false);
  }, [offerId]);
  useEffect(() => {
    if (offerId === undefined || busy) return;
    const timer = window.setTimeout(() => dismissArchiveUndo(offerId), ARCHIVE_UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [offerId, busy, failed]);

  if (!offer) return null;

  async function undo(): Promise<void> {
    if (!offer || busy) return;
    setBusy(true);
    setFailed(false);
    const result = await store.command({ type: "session.archive", sessionId: offer.sessionId, archived: false });
    if (result.ok) {
      dismissArchiveUndo(offer.id);
      return;
    }
    setBusy(false);
    setFailed(true);
  }

  return (
    <div class="archive-toast" role="status">
      <span class="archive-toast-text">
        <span class="archive-toast-title">{failed ? t("remote.room.menu.undoFailed") : t("hud.archiveToast.title")}</span>
        {failed || !offer.title ? null : <span class="archive-toast-name">{offer.title}</span>}
      </span>
      {failed ? null : (
        <button class="archive-toast-undo" type="button" disabled={busy} aria-busy={busy} onClick={() => void undo()}>
          {t("hud.archiveToast.undo")}
        </button>
      )}
    </div>
  );
}
