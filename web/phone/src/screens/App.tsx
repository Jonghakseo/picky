/**
 * Shell: pairing gate, routes, and the one connection banner. Each screen owns
 * its own scroll area so the list keeps its position when a room is opened.
 */
import { captureKit } from "@ui/room/composer/capture-kit";
import { useSignal } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";
import type { JSX } from "preact";
import { connectionNotice, type ConnectionNotice } from "../app/connection-notice";
import { formatRoomTime } from "@ui/format";
import { t } from "@ui/i18n";
import { keyboardSheet, singleKeyShortcuts } from "../app/keyboard-prefs";
import { SIDE_COLUMN_MIN_WIDTH, neighbourRoom, useWideLayout } from "../app/layout";
import { restorePreviewOpener } from "../app/preview-opener";
import { isTextEntry } from "../app/app-update";
import { isApplePlatform, shortcutFor } from "../app/shortcuts";
import { currentLocation, goBack, navigate, backToList, startNavigation } from "../app/navigation";
import { normalizePairingCode } from "../app/pairing";
import type { PlatformFacts } from "../app/platform";
import type { Route } from "../app/router";
import type { AppStore } from "../app/store";
import { IconSprite, Spinner } from "@ui/icons";
import { lazyComponent } from "@ui/lazy";
import { ArchiveUndoToast } from "./ArchiveUndoToast";
import { FilePreviewScreen, InstallScreen, PairScreen, RemoteLockedScreen, SettingsScreen, ShareScreen } from "./lazy-screens";
import { RoomAttentionNotice } from "./RoomAttentionNotice";
import { RoomListScreen, roomTimeLabels } from "./RoomListScreen";
import { RoomScreen } from "./RoomScreen";
import { UnreachableScreen } from "./UnreachableScreen";
import type { KeyboardSheetProps } from "./KeyboardSheets";

/** The quick switcher and the shortcut list, loaded the first time one opens. */
const KeyboardSheet = lazyComponent<KeyboardSheetProps>(() => import("./KeyboardSheets").then((module) => module.KeyboardSheet));

export interface AppProps {
  store: AppStore;
  platform: PlatformFacts;
  buildId: string;
  /** Demo mode skips the service worker and starts paired. */
  demo: boolean;
}

export function App({ store, platform, buildId, demo }: AppProps): JSX.Element {
  const forcePair = useSignal(false);
  const { wide, previewBesideRoom } = useWideLayout();
  // The Home Screen guide is a route, so the back swipe closes it like its own button.
  const showInstallGuide = (): void => navigate({ name: "install" });

  useEffect(() => startNavigation(), []);

  useEffect(() => {
    if (demo) return;
    // A notification tap in an already-open app arrives as a message.
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; roomId?: string } | undefined;
      if (data?.type === "open-room" && data.roomId) navigate({ name: "room", roomId: data.roomId });
      // An alarm: the room list, where the ringing alarm's row is.
      else if (data?.type === "open-rooms") backToList();
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => navigator.serviceWorker?.removeEventListener("message", onMessage);
  }, [demo]);

  const location = currentLocation.value;
  const pairing = store.pairing.value;
  const pairCode = location.pairCode ? normalizePairingCode(location.pairCode) : undefined;

  // Locked for every device: nothing else is drawn, saved conversations included, until the Mac turns it back on.
  if (store.remoteLocked.value) {
    return (
      <>
        <IconSprite />
        <main class="app-main">
          <RemoteLockedScreen notSaved={store.remoteLockNotSaved.value} />
        </main>
      </>
    );
  }

  if (pairing === "unknown") {
    return (
      <>
        <IconSprite />
        <main class="app-shell" aria-busy="true">
          <div class="loading-row">
            <Spinner />
            <span>{t("remote.loading")}</span>
          </div>
        </main>
      </>
    );
  }

  // Never paired here and the Mac out of reach: what to check, asked again until the gateway answers.
  if (pairing === "unreachable") {
    return (
      <>
        <IconSprite />
        <main class="app-main">
          <UnreachableScreen
            platform={platform}
            deviceOnline={store.deviceOnline.value}
            checking={store.reachChecking.value}
            onRetry={() => store.retryReach()}
          />
        </main>
      </>
    );
  }

  // What another app shared, before this phone is paired: the screen says why it cannot go anywhere yet.
  if (pairing !== "paired" && location.route.name === "share") {
    return (
      <>
        <IconSprite />
        <main class="app-main">
          <ShareScreen store={store} route={location.route} paired={false} />
        </main>
      </>
    );
  }

  if (pairing !== "paired") {
    const onHomeScreenHint = platform.ios && !platform.standalone && !forcePair.value && !pairCode;
    return (
      <>
        <IconSprite />
        {pairing === "revoked" && <RevokedNotice />}
        <main class="app-main">
          {onHomeScreenHint ? (
            <InstallScreen action={{ label: t("remote.install.continueAnyway"), run: () => (forcePair.value = true) }} />
          ) : (
            <PairScreen
              transport={store.transport}
              platform={platform}
              initialCode={pairCode}
              lockedUntil={store.pairLockedUntil.value}
              revokedForInactivity={store.revokedForInactivity.value}
              onLockChange={(untilMs) => (store.pairLockedUntil.value = untilMs)}
              onPaired={() => {
                store.beginPairing();
                store.setRevokedForInactivity(false);
                store.pairing.value = "paired";
                store.start();
                navigate({ name: "rooms" }, { replace: true });
              }}
            />
          )}
        </main>
      </>
    );
  }

  if (location.route.name === "install") {
    return (
      <>
        <IconSprite />
        <main class="app-main">
          <InstallScreen action={{ label: t("common.close"), run: () => goBack() }} />
        </main>
      </>
    );
  }

  return (
    <>
      <IconSprite />
      <ConnectionBanner store={store} platform={platform} roomId={location.route.name === "room" || location.route.name === "preview" ? location.route.roomId : undefined} />
      {wide && location.route.name !== "pair" ? (
        <WideShell
          key={store.draftRevision.value}
          store={store}
          platform={platform}
          route={location.route}
          previewBesideRoom={previewBesideRoom}
          onShowInstallGuide={showInstallGuide}
        >
          {renderWideMain(location.route)}
        </WideShell>
      ) : (
        <main key={store.draftRevision.value} class="app-main">{renderRoute()}</main>
      )}
      <ArchiveUndoToast store={store} />
      <RoomAttentionNotice store={store} openRoomId={location.route.name === "room" ? location.route.roomId : undefined} wide={wide} />
    </>
  );

  /** The right-hand pane of the wide layout. The list is always beside it. */
  function renderWideMain(route: Route): JSX.Element {
    switch (route.name) {
      case "room":
        return <WideRoom store={store} roomId={route.roomId} />;
      case "settings":
        return <SettingsScreen store={store} platform={platform} buildId={buildId} wide />;
      case "preview":
        // A window wide enough keeps the room beside the file; a narrower one gives the file the room's place.
        return previewBesideRoom ? (
          <WideRoom store={store} roomId={route.roomId} previewPath={route.path} />
        ) : (
          <FilePreviewScreen key={previewKey(route.roomId, route.path)} store={store} roomId={route.roomId} path={route.path} />
        );
      case "share":
        return <ShareScreen store={store} route={route} paired />;
      case "pair":
      case "install":
      case "rooms":
        return <WideEmpty />;
    }
  }

  function renderRoute(): JSX.Element {
    switch (location.route.name) {
      case "room":
        return <RoomScreen store={store} roomId={location.route.roomId} />;
      case "settings":
        return <SettingsScreen store={store} platform={platform} buildId={buildId} />;
      case "preview":
        return <FilePreviewScreen key={previewKey(location.route.roomId, location.route.path)} store={store} roomId={location.route.roomId} path={location.route.path} />;
      case "share":
        return <ShareScreen store={store} route={location.route} paired />;
      case "pair":
      case "install":
      case "rooms":
        return (
          <RoomListScreen
            store={store}
            platform={platform}
            onShowInstallGuide={showInstallGuide}
            openNewPickle={location.route.name === "rooms" && location.route.newPickle === true}
            openInbox={location.route.name === "rooms" && location.route.inbox === true}
            captureKit={captureKit}
          />
        );
    }
  }
}

/**
 * List and open room side by side. The list stays mounted while rooms change,
 * so its filter, scroll position and archive section stay as they were.
 */
function WideShell({
  store,
  platform,
  route,
  previewBesideRoom,
  onShowInstallGuide,
  children,
}: {
  store: AppStore;
  platform: PlatformFacts;
  route: Route;
  previewBesideRoom: boolean;
  onShowInstallGuide: () => void;
  children: JSX.Element;
}): JSX.Element {
  const selected = route.name === "room" || route.name === "preview" ? route.roomId : undefined;
  const sheet = keyboardSheet.value;
  const setSheet = (kind: typeof sheet): void => {
    keyboardSheet.value = kind;
  };
  // A sheet whose code could not be fetched (offline before it was ever cached) says so for a moment, as the work panel does.
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    if (!loadFailed) return;
    const timer = setTimeout(() => setLoadFailed(false), 4_000);
    return () => clearTimeout(timer);
  }, [loadFailed]);
  const apple = isApplePlatform(globalThis.navigator?.platform ?? "", globalThis.navigator?.userAgent ?? "");
  const previewBeside = previewBesideRoom && route.name === "preview" ? route : undefined;

  // The wide layout's shortcuts (app/shortcuts.ts). A key that is not one of them is left alone, never prevented.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const active = document.activeElement;
      const typing = isTextEntry(active as HTMLInputElement | null);
      // The room's drawer is a column beside the conversation from SIDE_COLUMN_MIN_WIDTH (@ui/room/styles/room-wide.css): the keys stay the
      // page's then, as ⌥↑/⌥↓ always did. An overlaid drawer, a sheet or the switcher keeps them.
      const column = globalThis.innerWidth >= SIDE_COLUMN_MIN_WIDTH;
      const dialogOpen = [...document.querySelectorAll("[aria-modal='true']")].some((dialog) => !(column && dialog.closest(".work-sheet")));
      // Esc closes the preview beside the room, unless it is closing something else or typing is under way.
      if (event.key === "Escape" && previewBeside && !dialogOpen && !typing && !event.isComposing) {
        event.preventDefault();
        closePreviewBeside(previewBeside.roomId);
        return;
      }
      const action = shortcutFor(event, { apple, typing, dialogOpen, singleKeys: singleKeyShortcuts.value });
      switch (action) {
        case null:
          return;
        case "quickSwitch":
        case "help":
          event.preventDefault();
          setSheet(action);
          return;
        case "focusComposer": {
          const composer = document.querySelector<HTMLTextAreaElement>(".wide-main .composer-editor:not(:disabled)");
          if (!composer) return;
          event.preventDefault();
          composer.focus();
          return;
        }
        case "previousRoom":
        case "nextRoom": {
          const order = [...document.querySelectorAll<HTMLElement>(".wide-list .room-row[data-room-id]")]
            .map((row) => row.dataset.roomId ?? "")
            .filter((id) => id.length > 0);
          const next = neighbourRoom(order, selected, action === "nextRoom" ? 1 : -1);
          event.preventDefault();
          if (!next) return;
          navigate({ name: "room", roomId: next });
          document.querySelector(`.wide-list .room-row[data-room-id="${CSS.escape(next)}"]`)?.scrollIntoView({ block: "nearest" });
        }
      }
    };
    globalThis.addEventListener("keydown", onKey);
    return () => globalThis.removeEventListener("keydown", onKey);
  }, [selected, apple, previewBeside?.roomId]);

  return (
    <div class="wide-shell">
      <nav class="wide-list" aria-label={t("messages.title")}>
        <RoomListScreen
          store={store}
          platform={platform}
          onShowInstallGuide={onShowInstallGuide}
          selectedRoomId={selected}
          sidebar={route.name !== "rooms" && route.name !== "pair"}
          openNewPickle={route.name === "rooms" && route.newPickle === true}
          openInbox={route.name === "rooms" && route.inbox === true}
          captureKit={captureKit}
        />
      </nav>
      <main class="wide-main">{children}</main>
      {sheet ? (
        <KeyboardSheet
          kind={sheet}
          store={store}
          apple={apple}
          singleKeys={singleKeyShortcuts.value}
          onClose={() => setSheet(null)}
          onLoadFailed={() => {
            setSheet(null);
            setLoadFailed(true);
          }}
        />
      ) : null}
      {loadFailed ? (
        <div class="notice error wide-shell-notice" role="alert">
          <span class="notice-text">{t("remote.shortcuts.openFailed")}</span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * One preview per file: another file opened in its place (a link in the preview column replaces the route) starts a new
 * screen, so a share still under way for the first file never reports into the second.
 */
function previewKey(roomId: string, path: string): string {
  return `${roomId}\n${path}`;
}

/** Closes the preview beside the room (its ✕ or Esc) and gives focus back to the link that opened it. */
function closePreviewBeside(roomId: string): void {
  // The room stays mounted, so the link can take focus before history moves; the preview's ✕ then unmounts unfocused.
  restorePreviewOpener();
  goBack({ name: "room", roomId });
}

/**
 * The open room, with a file preview beside it on a window wide enough (`previewBesideRoom`, app/layout.ts). Both the
 * room and the preview route draw this, so the room stays mounted, scrolled where it was, while a file opens and closes.
 */
function WideRoom({ store, roomId, previewPath }: { store: AppStore; roomId: string; previewPath?: string }): JSX.Element {
  return (
    <div class="wide-room">
      <RoomScreen store={store} roomId={roomId} wide filePreviewOpen={previewPath !== undefined} />
      {previewPath !== undefined ? (
        <aside class="wide-preview">
          <FilePreviewScreen key={previewKey(roomId, previewPath)} store={store} roomId={roomId} path={previewPath} onClose={() => closePreviewBeside(roomId)} />
        </aside>
      ) : null}
    </div>
  );
}

/** Right pane with no room open. A room is never opened on its own: opening one marks it read. */
function WideEmpty(): JSX.Element {
  return (
    <div class="wide-empty">
      <span class="wide-empty-title">{t("remote.wide.empty.title")}</span>
    </div>
  );
}

/**
 * Above the screen: the socket is down and the app is retrying. While the
 * phone shows its saved copy, a second line says how old it is: the open room's
 * copy when a room is open (saved when the room was last open), else the list's.
 */
function ConnectionBanner({ store, platform, roomId }: { store: AppStore; platform: PlatformFacts; roomId?: string }): JSX.Element | null {
  const notice = connectionNotice({ status: store.connection.value, deviceOnline: store.deviceOnline.value, failedAttempts: store.failedAttempts.value });
  if (!notice) return null;
  const savedAt = (roomId ? store.runtime(roomId).value.savedAt : undefined) ?? store.savedCopyAt.value;
  const saved = savedAt === undefined ? "" : formatRoomTime(new Date(savedAt).toISOString(), new Date(), store.locale, roomTimeLabels());
  const connecting = store.connection.value === "connecting";
  return (
    <div class="notice info connection-banner" role="status">
      {connecting && <Spinner />}
      <span class="notice-text">
        <span>{t(CONNECTION_TITLES[notice])}</span>
        {notice === "deviceOffline" && <span class="notice-body">{t("remote.connection.deviceOffline.body")}</span>}
        {notice === "unreachable" && (
          <span class="notice-body">{t(platform.tailnet ? "remote.connection.unreachable.body.tailnet" : "remote.connection.unreachable.body")}</span>
        )}
        {notice === "unreachable" && platform.tailnet && platform.iosSafari && (
          <span class="notice-body">{t("remote.connection.unreachable.privateRelay")}</span>
        )}
        {saved && <span class="notice-body">{t("remote.connection.savedCopy", saved)}</span>}
      </span>
      {/* Without a network there is nothing to try; the `online` event reconnects by itself. */}
      {notice !== "deviceOffline" && (
        <button class="notice-action" type="button" onClick={() => store.reconnectNow()}>
          {t("remote.connection.retry")}
        </button>
      )}
    </div>
  );
}

const CONNECTION_TITLES: Record<ConnectionNotice, string> = {
  deviceOffline: "remote.connection.deviceOffline",
  reconnecting: "remote.connection.reconnecting",
  unreachable: "remote.connection.unreachable",
};

function RevokedNotice(): JSX.Element {
  return (
    <div class="notice error" role="alert">
      <span class="notice-text">
        <span class="notice-title">{t("remote.revoked.title")}</span>
        <span class="notice-body">{t("remote.revoked.body")}</span>
      </span>
    </div>
  );
}
