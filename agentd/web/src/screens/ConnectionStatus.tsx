/**
 * What the top bar's connection chip stands for: the sentence a screen reader hears, and the details a tap opens (why, how
 * old the saved copy is, Retry). The sheet closes by itself once the connection is back.
 */
import { useEffect } from "preact/hooks";
import type { JSX } from "preact";
import { connectionDetailsOpen } from "../app/connection-grace";
import type { ConnectionNotice } from "../app/connection-notice";
import { formatRoomTime } from "../app/format";
import { t } from "../app/i18n";
import { currentLocation } from "../app/navigation";
import type { PlatformFacts } from "../app/platform";
import type { AppStore } from "../app/store";
import { CONNECTION_TITLES } from "../ui/connection-chip";
import { Spinner } from "../ui/icons";
import { useDialog } from "../ui/use-dialog";
import { roomTimeLabels } from "./RoomListScreen";

interface Props {
  store: AppStore;
  platform: PlatformFacts;
  roomId?: string;
}

export function ConnectionStatus(props: Props): JSX.Element {
  const notice = props.store.connectionNotice.value;
  const connected = notice === undefined;
  const { route } = currentLocation.value;
  // Another screen (a notification tap) leaves it too: its history entry goes with the screen it was opened on.
  useEffect(() => () => void (connectionDetailsOpen.value = false), [connected, route]);
  // Connected again with the focus on the chip or in its sheet: both go, so the screen's title takes it. A sheet opened from a
  // control that stays (the send button) gives it back itself (ui/use-dialog.ts), a frame later.
  useEffect(
    () =>
      props.store.connectionNotice.subscribe((next) => {
        if (next || !document.activeElement?.closest(".connection-chip, .connection-sheet")) return;
        setTimeout(() => {
          const title = document.querySelector("h1");
          if (!title || document.activeElement !== document.body) return;
          title.tabIndex = -1;
          title.focus({ preventScroll: true });
        }, 150);
      }),
    [props.store],
  );
  return (
    <>
      {/* Always on the page, so a screen reader hears what appears in it. */}
      <div class="sr-only connection-live" role="status">
        {notice && [t(CONNECTION_TITLES[notice]), ...reasons(notice, props.platform)].map((text) => text.replace(/\.$/, "")).join(". ")}
      </div>
      {notice && connectionDetailsOpen.value && <ConnectionSheet {...props} notice={notice} />}
    </>
  );
}

function reasons(notice: ConnectionNotice, platform: PlatformFacts): string[] {
  switch (notice) {
    case "deviceOffline":
      return [t("remote.connection.deviceOffline.body")];
    case "macOffline":
      return [t("remote.mac.offline.body")];
    case "reconnecting":
      return [];
    case "unreachable":
      return [
        t(platform.tailnet ? "remote.connection.unreachable.body.tailnet" : "remote.connection.unreachable.body"),
        ...(platform.tailnet && platform.iosSafari ? [t("remote.connection.unreachable.privateRelay")] : []),
      ];
  }
}

function ConnectionSheet({ store, platform, roomId, notice }: Props & { notice: ConnectionNotice }): JSX.Element {
  const close = (): void => void (connectionDetailsOpen.value = false);
  const dialog = useDialog<HTMLDivElement>({ onDismiss: close });
  // The open room's copy (saved when it was last open), else the list's.
  const savedAt = (roomId ? store.runtime(roomId).value.savedAt : undefined) ?? store.savedCopyAt.value;
  const saved = savedAt === undefined ? "" : formatRoomTime(new Date(savedAt).toISOString(), new Date(), store.locale, roomTimeLabels());
  return (
    <div class="sheet-scrim" onClick={close}>
      <div class="sheet connection-sheet" role="dialog" aria-modal="true" aria-labelledby="connection-title" ref={dialog} onClick={(event) => event.stopPropagation()}>
        <div class="sheet-head">
          <span class="sheet-title" id="connection-title">{t(CONNECTION_TITLES[notice])}</span>
          <button class="sheet-cancel tap-target" type="button" onClick={close}>
            {t("common.close")}
          </button>
        </div>
        <div class="sheet-body">
          {reasons(notice, platform).map((text) => <span key={text}>{text}</span>)}
          {currentLocation.value.route.name === "room" && notice !== "macOffline" && <span>{t("remote.room.composer.reconnecting")}</span>}
          {saved && <span class="notice-body">{t("remote.connection.savedCopy", saved)}</span>}
          {/* Nothing to try without a network (`online` reconnects by itself) or while only the Mac's Picky is away. */}
          {(notice === "reconnecting" || notice === "unreachable") && (
            <button class="primary-button" type="button" onClick={() => store.reconnectNow()}>
              {store.connection.value === "connecting" && <Spinner />}
              {t("remote.connection.retry")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
