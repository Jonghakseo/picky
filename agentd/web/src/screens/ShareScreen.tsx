/**
 * `/share`: what another app shared to Picky (Android's share sheet; share-target.ts keeps it on this device). The
 * person picks the Picky room or a Pickle room, found with the room list's search rules; that room opens with the text
 * in its composer and the files as its chips. Nothing is sent from here: the person reads it and taps Send. With a gateway
 * that takes `inbox.add`, the Inbox comes first: the quick capture sheet opens filled with the share (its first line as the
 * title), and nothing is added until the person taps Add.
 *
 * Cancel, and picking a room, delete what was kept. A share nobody picks a room for goes after 30 minutes.
 *
 * A share whose origin the service worker could not confirm (`unverified`: another web page may have posted it) first shows
 * everything it holds with a warning and asks Continue or Discard; only Continue offers the rooms. Its text then never joins a
 * draft silently: when the room (or the quick capture sheet) already holds one, the screen asks whether to add it after the
 * draft or cancel and leave the draft alone (plan decision 20).
 */
import { roomPreviewText } from "../room/policy/presentation-copy";
import { useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import type { RemoteDockGroup, RemoteRoom } from "../../../src/remote/protocol";
import { formatBytes } from "../app/format";
import { t } from "../app/i18n";
import { navigate } from "../app/navigation";
import { quickSwitchRooms } from "../app/room-filter";
import type { Route } from "../app/router";
import type { AppStore } from "../app/store";
import { deleteShare, loadShare, pruneShares, sharedDraft, sharedTextWithoutBidiControls, showingBidiControls, withoutBidiControls, type SharedItem } from "../share-target";
import { ConnectionChip } from "../ui/connection-chip";
import { DocumentIcon, SearchIcon, Spinner, TrayInIcon } from "../ui/icons";
import { capturePrefill, loadCaptureDraft } from "../app/quick-capture";
import "./capture-strings";
import "./share-confirm-strings";
import { RoomAvatar } from "./RoomListScreen";

export interface ShareScreenProps {
  store: AppStore;
  route: Extract<Route, { name: "share" }>;
  /** Not paired yet: nothing can be put in a room until the phone is connected to a Mac. */
  paired: boolean;
}

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; item: SharedItem; files: File[] }
  | { kind: "gone" }
  | { kind: "problem"; problem: "missed" | "failed" | "refused" };

/** The rooms a share can go to: the Picky room and the Pickles not archived, in the list's order, by the list's search. */
export function shareTargetRooms(rooms: readonly RemoteRoom[], groups: readonly RemoteDockGroup[], query: string, composing = false): RemoteRoom[] {
  return quickSwitchRooms(rooms, groups, query, composing)
    .filter((entry) => !entry.archived)
    .map((entry) => entry.room);
}

/**
 * Puts a share in a room's composer: the text after any draft the room has, the files for its composer to attach. Sends
 * nothing.
 */
export function placeShare(
  store: Pick<AppStore, "loadDraft" | "saveDraft" | "offerSharedFiles">,
  roomId: string,
  item: Pick<SharedItem, "title" | "text" | "url">,
  files: readonly File[],
): void {
  store.saveDraft(roomId, sharedDraft(store.loadDraft(roomId), item));
  store.offerSharedFiles(roomId, files);
}

export function ShareScreen({ store, route, paired }: ShareScreenProps): JSX.Element {
  const [state, setState] = useState<LoadState>(() => (route.id ? { kind: "loading" } : { kind: "problem", problem: route.problem ?? "failed" }));
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  /** The person said an unverified share is theirs. */
  const [confirmed, setConfirmed] = useState(false);
  /** Where an unverified share would go over a draft already there: the room's id, or the Inbox. */
  const [overDraft, setOverDraft] = useState<{ roomId: string } | { inbox: true } | undefined>(undefined);
  const overDraftCancel = useRef<HTMLButtonElement>(null);
  /** The row picked before the question, so Cancel gives focus back to it. */
  const pickedRow = useRef<string | undefined>(undefined);

  // The rows the person tapped go away with the question, so focus moves into it, and back to that row on Cancel.
  useEffect(() => {
    if (overDraft) {
      overDraftCancel.current?.focus();
      return;
    }
    const row = pickedRow.current;
    if (!row) return;
    pickedRow.current = undefined;
    document.querySelector<HTMLElement>(row === "inbox" ? ".share-inbox" : `.share-room[data-room-id="${CSS.escape(row)}"]`)?.focus();
  }, [overDraft]);

  useEffect(() => {
    if (!route.id) return;
    let cancelled = false;
    const now = Date.now();
    void (async () => {
      const storage = globalThis.caches;
      const loaded = storage ? await loadShare(storage, route.id!, now).catch(() => undefined) : undefined;
      if (storage) await pruneShares(storage, now).catch(() => undefined);
      if (!cancelled) setState(loaded ? { kind: "ready", ...loaded } : { kind: "gone" });
    })();
    return () => {
      cancelled = true;
    };
  }, [route.id]);

  const forget = (): void => {
    if (route.id && globalThis.caches) void deleteShare(globalThis.caches, route.id).catch(() => undefined);
  };
  const cancel = (): void => {
    forget();
    navigate({ name: "rooms" }, { replace: true });
  };
  const unverified = state.kind === "ready" && state.item.unverified === true;
  const pick = (roomId: string, overDraftAllowed = false): void => {
    if (state.kind !== "ready") return;
    // An unverified share does not join a draft without asking.
    if (unverified && !overDraftAllowed && store.loadDraft(roomId).trim().length > 0) {
      pickedRow.current = roomId;
      setOverDraft({ roomId });
      return;
    }
    // Shown with its direction controls marked, put in without them.
    placeShare(store, roomId, unverified ? sharedTextWithoutBidiControls(state.item) : state.item, state.files);
    forget();
    navigate({ name: "room", roomId }, { replace: true });
  };

  const pickInbox = (overDraftAllowed = false): void => {
    if (state.kind !== "ready") return;
    if (unverified && !overDraftAllowed) {
      const draft = loadCaptureDraft(store.drafts);
      if (draft.title.trim() || draft.body.trim()) {
        pickedRow.current = "inbox";
        setOverDraft({ inbox: true });
        return;
      }
    }
    store.pendingCapture = capturePrefill(unverified ? sharedTextWithoutBidiControls(state.item) : state.item, state.files);
    forget();
    navigate({ name: "rooms", inbox: true }, { replace: true });
  };

  // Rooms can be picked while the gateway answers with the Mac connected: the files go up as the composer's chips.
  const reachable = store.connection.value === "open" && store.mac.value.connected;
  const rooms = shareTargetRooms(store.rooms.value, store.groups.value, query, composing);

  return (
    <div class="app-shell share-screen">
      <div class="app-topbar bordered app-side-inset">
        <h1 class="app-topbar-title">{t("remote.share.title")}</h1>
        <ConnectionChip notice={store.connectionNotice.value} />
        <button class="list-new share-cancel" type="button" onClick={cancel}>
          {t("common.cancel")}
        </button>
      </div>
      <div class="app-scroll app-side-inset">
        {state.kind === "loading" && (
          <div class="loading-row">
            <Spinner />
            <span>{t("remote.loading")}</span>
          </div>
        )}
        {state.kind === "gone" && <ShareNotice title={t("remote.share.gone.title")} body={t("remote.share.gone.body")} />}
        {state.kind === "problem" && (
          <ShareNotice
            title={t(state.problem === "refused" ? "remote.share.refused.title" : "remote.share.missed.title")}
            body={t(state.problem === "missed" ? "remote.share.missed.body" : state.problem === "refused" ? "remote.share.refused.body" : "remote.share.failed.body")}
          />
        )}
        {state.kind === "ready" && unverified && !confirmed && (
          <>
            <div class="notice warning share-unverified" role="alert">
              <span class="notice-text">
                <span class="notice-title">{t("shareConfirm.title")}</span>
                <span class="notice-body">{t("shareConfirm.body")}</span>
              </span>
            </div>
            <SharedPreview item={state.item} files={state.files} locale={store.locale} full />
            <div class="share-confirm-actions is-sticky">
              <button class="secondary-button share-discard" type="button" onClick={cancel}>
                {t("shareConfirm.discard")}
              </button>
              <button class="primary-button share-continue" type="button" onClick={() => setConfirmed(true)}>
                {t("shareConfirm.continue")}
              </button>
            </div>
          </>
        )}
        {state.kind === "ready" && overDraft && (
          <div class="notice info share-over-draft" role="alertdialog" aria-labelledby="share-over-draft-title">
            <span class="notice-text">
              <span class="notice-title" id="share-over-draft-title">{t("shareConfirm.draft.title")}</span>
              <span class="notice-body">{t("shareConfirm.draft.body")}</span>
            </span>
            <span class="share-confirm-actions">
              <button ref={overDraftCancel} class="secondary-button share-draft-cancel" type="button" onClick={() => setOverDraft(undefined)}>
                {t("common.cancel")}
              </button>
              <button
                class="primary-button share-draft-append"
                type="button"
                onClick={() => ("roomId" in overDraft ? pick(overDraft.roomId, true) : pickInbox(true))}
              >
                {t("shareConfirm.draft.append")}
              </button>
            </span>
          </div>
        )}
        {state.kind === "ready" && (!unverified || confirmed) && !overDraft && (
          <>
            {/* After Continue, what goes into the composer: an unverified share without its direction controls. */}
            <SharedPreview item={unverified ? sharedTextWithoutBidiControls(state.item) : state.item} files={state.files} locale={store.locale} stripControls={unverified} />
            {!paired ? (
              <div class="notice info share-reason" role="status">
                <span class="notice-text">
                  <span class="notice-title">{t("remote.share.unpaired.title")}</span>
                  <span class="notice-body">{t("remote.share.unpaired.body")}</span>
                </span>
                <button class="notice-action" type="button" onClick={() => navigate({ name: "pair" })}>
                  {t("remote.share.unpaired.action")}
                </button>
              </div>
            ) : (
              <>
                <p class="share-help">{t("remote.share.help")}</p>
                {!reachable && (
                  <div class="notice info share-reason" role="status">
                    <span class="notice-text">{t("remote.share.offline")}</span>
                  </div>
                )}
                <div class="list-search" role="search">
                  <div class="list-search-field">
                    <SearchIcon size={14} class="list-search-icon" />
                    <input
                      class="list-search-input"
                      type="search"
                      value={query}
                      placeholder={t("remote.roomList.search.placeholder")}
                      aria-label={t("remote.roomList.search.label")}
                      enterKeyHint="search"
                      autoComplete="off"
                      autoCorrect="off"
                      spellcheck={false}
                      onInput={(event) => setQuery(event.currentTarget.value)}
                      onCompositionStart={() => setComposing(true)}
                      onCompositionEnd={(event) => {
                        setComposing(false);
                        setQuery(event.currentTarget.value);
                      }}
                    />
                  </div>
                </div>
                <ul class="share-rooms" aria-label={t("remote.share.title")}>
                  {store.features.value.has("inbox.add") && (
                    <li>
                      <button class="room-row share-inbox" type="button" disabled={!reachable} onClick={() => pickInbox()}>
                        <span class="avatar">
                          <TrayInIcon size={18} class="avatar-glyph" />
                        </span>
                        <span class="row-main">
                          <span class="row-top">
                            <span class="row-title">{t("capture.share.inbox")}</span>
                          </span>
                          <span class="row-bottom">
                            <span class="row-summary">{t("capture.share.inbox.hint")}</span>
                          </span>
                        </span>
                      </button>
                    </li>
                  )}
                  {rooms.map((room) => (
                    <li key={room.id}>
                      <button
                        class="room-row share-room"
                        type="button"
                        data-room-id={room.id}
                        disabled={!reachable}
                        onClick={() => pick(room.id)}
                      >
                        <RoomAvatar room={room} scheduled={false} />
                        <span class="row-main">
                          <span class="row-top">
                            <span class="row-title">{room.title}</span>
                          </span>
                          {roomPreviewText(room) ? (
                            <span class="row-bottom">
                              <span class="row-summary">{roomPreviewText(room)}</span>
                            </span>
                          ) : null}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                {rooms.length === 0 && store.roomsLoaded.value && (
                  <div class="list-empty" role="status">
                    <span class="list-empty-title">{t("remote.roomList.search.empty")}</span>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ShareNotice({ title, body }: { title: string; body: string }): JSX.Element {
  return (
    <div class="preview-unsupported share-notice" role="status">
      <DocumentIcon size={24} />
      <span class="preview-unsupported-title">{title}</span>
      <span class="preview-unsupported-body">{body}</span>
    </div>
  );
}

/**
 * What will land in the composer: the text as it will read there, and the files with their names and sizes. `full` shows
 * the whole text and whole file names instead of their first part, with direction controls as visible marks, for a share
 * the person is asked about; `stripControls` draws its file names without them after Continue, as its text already is.
 */
function SharedPreview({ item, files, locale, full = false, stripControls = false }: { item: SharedItem; files: File[]; locale: "ko" | "en"; full?: boolean; stripControls?: boolean }): JSX.Element {
  const draft = sharedDraft("", item);
  const text = full ? showingBidiControls(draft) : draft;
  const [thumbs] = useState(() => files.map((file) => (file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined)));
  useEffect(() => () => thumbs.forEach((url) => url && URL.revokeObjectURL(url)), [thumbs]);
  return (
    <div class={`share-preview${full ? " is-full" : ""}`}>
      {text ? <p class="share-text">{text}</p> : null}
      {files.length > 0 ? (
        <ul class="share-files">
          {files.map((file, index) => (
            <li class="attachment-chip share-file" key={`${file.name}-${index}`}>
              <span class="attachment-thumb">{thumbs[index] ? <img src={thumbs[index]} alt="" decoding="async" /> : <DocumentIcon size={16} />}</span>
              <span class="attachment-name">{full ? showingBidiControls(file.name) : stripControls ? withoutBidiControls(file.name) : file.name}</span>
              <span class="attachment-size">{formatBytes(file.size, locale)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {item.skipped > 0 ? (
        <p class="share-skipped">{item.skipped === 1 ? t("remote.share.skipped.one", item.skipped) : t("remote.share.skipped.other", item.skipped)}</p>
      ) : null}
    </div>
  );
}
