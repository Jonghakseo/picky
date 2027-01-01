/**
 * Binds the store to the conversation UI. Everything the room needs arrives as
 * a `RoomViewModel` plus `RoomActions`, so the conversation UI never touches
 * the transport (`src/room/contract.ts`).
 */
import { useEffect, useMemo } from "preact/hooks";
import type { JSX } from "preact";
import { RoomView } from "picky:room";
import { RoomView as RoomNotFound } from "./RoomUnavailable";
import { PickleRoomsContext } from "../room/pickle-rooms";
import { MAIN_ROOM_ID } from "../../../src/remote/constants";
import type { RemoteRoom } from "../../../src/remote/protocol";
import type { RoomActions, RoomViewModel } from "../room/contract";
import { offerArchiveUndo } from "../app/archive-undo";
import { otherRoomsAttentionCount } from "../app/room-attention";
import { t } from "../app/i18n";
import { backToList, currentLocation, goBack, navigate } from "../app/navigation";
import { rememberPreviewOpener } from "../app/preview-opener";
import type { AppStore } from "../app/store";

export function RoomScreen({
  store,
  roomId,
  wide = false,
  filePreviewOpen = false,
}: {
  store: AppStore;
  roomId: string;
  wide?: boolean;
  /** A file preview is open beside this room (App.tsx `WideRoom`). */
  filePreviewOpen?: boolean;
}): JSX.Element {
  useEffect(() => {
    store.openRoom(roomId);
    return () => store.closeRoom(roomId);
  }, [roomId]);

  const runtime = store.runtime(roomId).value;
  const main = roomId === MAIN_ROOM_ID ? store.main.value : undefined;
  const room = store.room(roomId) ?? placeholderRoom(roomId, runtime.session?.title);

  const vm: RoomViewModel = {
    room,
    session: runtime.session,
    autoRetry: runtime.autoRetry,
    main,
    loading: roomId === MAIN_ROOM_ID ? runtime.loading && main === undefined : runtime.loading,
    macConnected: store.mac.value.connected,
    online: store.connection.value === "open",
    connectionNotice: store.connectionNotice.value,
    dictation: store.mac.value.dictation,
    locale: store.locale,
    layout: wide ? "wide" : "phone",
    ...(store.features.value.has("push.mute") ? { pushMuted: store.mutedRooms.value.has(roomId) } : {}),
    ...(roomId === MAIN_ROOM_ID && store.features.value.has("main.new") ? { newConversation: true } : {}),
    ...(roomId !== MAIN_ROOM_ID && store.features.value.has("toolHistory") ? { toolHistory: true } : {}),
    // Beside the back button; the wide layout has the list itself on screen.
    ...(wide ? {} : { otherRoomsAttention: otherRoomsAttentionCount(store.rooms.value, roomId) }),
    ...(runtime.awaitingLive ? { live: false } : {}),
    ...(filePreviewOpen ? { filePreviewOpen: true } : {}),
  };

  // Built once per room: the transcript's rows hold these callbacks, and a new set on every
  // store change would make every row draw again.
  const actions = useMemo(() => roomActions(store, roomId), [store, roomId]);

  // The Mac says no such Pickle exists (deleted, or a stale link) and the phone holds no copy of it: say so, rather than
  // drawing an empty room with a composer that sends nowhere.
  if (runtime.unavailable === "notFound" && !runtime.session && !store.room(roomId)) {
    return <RoomNotFound vm={vm} actions={actions} />;
  }

  // The Picky room's Pickle cards read the live room list (room/pickle-rooms.ts).
  return (
    <PickleRoomsContext.Provider value={store.rooms}>
      <RoomView vm={vm} actions={actions} />
    </PickleRoomsContext.Provider>
  );
}

function roomActions(store: AppStore, roomId: string): RoomActions {
  // A failed send can restore text after this room has gone and a new pairing has started.
  const drafts = store.drafts;
  return {
    command: (command) => store.command(command),
    query: (query) => store.query(query),
    upload: (file, name) => store.transport.upload(file, name),
    uploadUrl: (uploadId) => store.transport.uploadUrl(uploadId),
    dictate: (audio) => store.transport.dictate(audio),
    fileMeta: (path) => store.transport.fileMeta(roomId, path),
    fileUrl: (path) => store.transport.fileUrl(roomId, path),
    // A file opened while another is open beside the room takes its place in history, so closing it returns to the room.
    openFile: (path) => {
      rememberPreviewOpener();
      navigate({ name: "preview", roomId, path }, { replace: currentLocation.value.route.name === "preview" });
    },
    closeFilePreview: () => goBack({ name: "room", roomId }),
    openExternal: (url) => {
      globalThis.open(url, "_blank", "noopener,noreferrer");
    },
    back: backToList,
    openRoom: (id) => navigate({ name: "room", roomId: id }),
    offerArchiveUndo: (sessionId, title) => {
      offerArchiveUndo(sessionId, title);
    },
    setPushMuted: (muted) => store.setRoomMuted(roomId, muted),
    loadReadPosition: () => store.readPositions.lastReadMessageId(roomId),
    saveReadPosition: (messageId) => store.readPositions.setLastReadMessageId(roomId, messageId),
    loadDraft: () => store.loadDraft(roomId, drafts),
    takeSharedFiles: () => store.takeSharedFiles(roomId),
    saveDraft: (text) => store.saveDraft(roomId, text, drafts),
    holdReload: () => store.holdReload(),
    feedback: (kind) => {
      // Taptic Engine is not reachable from the web; vibration is the closest
      // thing browsers expose and iOS ignores it.
      const pattern = kind === "error" ? [12, 40, 12] : kind === "warning" ? [10, 30] : 10;
      globalThis.navigator?.vibrate?.(pattern);
    },
  };
}

/** A room opened by a link or a notification before the room list arrived. */
function placeholderRoom(roomId: string, title: string | undefined): RemoteRoom {
  const isMain = roomId === MAIN_ROOM_ID;
  return {
    id: roomId,
    kind: isMain ? "main" : "pickle",
    title: title ?? (isMain ? t("remote.room.main.title") : ""),
    status: isMain ? "idle" : "queued",
    unread: false,
    pinned: isMain,
    archived: false,
    groupIds: [],
    pendingQuestion: false,
    backgroundTasks: 0,
  };
}
