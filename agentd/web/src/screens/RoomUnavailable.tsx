/**
 * The room the Mac does not have: a deleted Pickle, or a link that outlived it (`session.unavailable`, `notFound`).
 * It takes the room view's props because `web/build.mjs` can also resolve `picky:room` to it
 * (`PICKY_WEB_ROOM=placeholder`), to keep the shell buildable while the conversation UI is mid-change.
 */
import type { JSX } from "preact";
import type { RoomViewProps } from "../room/contract";
import { t } from "../app/i18n";
import { ConnectionChip } from "../ui/connection-chip";
import { ChevronLeftIcon } from "../ui/icons";

export function RoomView({ vm, actions }: RoomViewProps): JSX.Element {
  return (
    <div class="app-shell">
      <div class="app-topbar bordered app-side-inset">
        <button class="icon-button" type="button" aria-label={t("remote.room.back")} onClick={() => actions.back()}>
          <ChevronLeftIcon size={17} />
        </button>
        <h1 class="app-topbar-title">{vm.room.title}</h1>
        <ConnectionChip notice={vm.connectionNotice} />
      </div>
      <div class="app-scroll app-side-inset">
        <div class="app-empty">
          <span class="app-empty-title">{t("remote.room.unavailable")}</span>
        </div>
      </div>
    </div>
  );
}
