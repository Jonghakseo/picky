/**
 * The seam between the app shell (web foundation: store, transport, routing)
 * and the conversation UI (web room: everything under `src/room/`).
 *
 * The shell builds a `RoomViewModel` from its store and passes `RoomActions`
 * bound to the gateway. The room UI renders from these alone, so it can be
 * driven by fixtures in the gallery and by the real store in the app.
 *
 * Changing this file changes both sides: keep it small and additive.
 */
import type { PickyAgentSession } from "@src/protocol";
import type {
  RemoteAutoRetry,
  RemoteCommand,
  RemoteDictationAvailability,
  RemoteDictationResponse,
  RemoteError,
  RemoteFileMetaResponse,
  RemoteMainState,
  RemoteQuery,
  RemoteRoom,
  RemoteUploadResponse,
} from "@src/remote/protocol";

/**
 * `RemoteAutoRetry` as the phone holds it. `retryAt` is when Pi sends the request again, in ms on this phone's clock:
 * the time left the gateway measured on the Mac, counted from when the message arrived.
 */
export type RoomAutoRetry = Omit<RemoteAutoRetry, "retryInMs"> & { retryAt?: number };

/** The retry the gateway sent, held from `receivedAt` (this phone's clock, ms). */
export function roomAutoRetry(retry: RemoteAutoRetry | undefined, receivedAt: number): RoomAutoRetry | undefined {
  if (!retry) return undefined;
  const { retryInMs, ...rest } = retry;
  return typeof retryInMs === "number" && retryInMs > 0 ? { ...rest, retryAt: receivedAt + retryInMs } : rest;
}

export type RoomCommandResult = { ok: true; data?: unknown } | { ok: false; error: RemoteError };

export interface RoomViewModel {
  /** The room list entry: title, status, unread, pending question, background task count. */
  room: RemoteRoom;
  /** Pickle rooms: the session folded from snapshot + transactions. Undefined until the first snapshot. */
  session?: PickyAgentSession;
  /** The main ("Picky") room only. */
  main?: RemoteMainState;
  /** Pickle rooms: live retry state while Pi re-sends a failed model request (`session.autoRetry`). */
  autoRetry?: RoomAutoRetry;
  /**
   * What the model is doing between tools (`isWritingReply`, `isPreparingToolCall`): the working line then says "writing" or
   * "preparing" instead of "thinking". Missing where they are not known; the gateway does not relay them to the phone.
   */
  streaming?: { writing: boolean; preparingTool: boolean };
  /**
   * "mac" reads messages and reports as the Mac app does (markdown/Markdown.tsx `macMessage`): numbered lists stay text, a quote stays
   * the text that was written, and a wide table turns into cards. Missing is the phone's reading: CommonMark, drawn in full.
   */
  markdown?: "mac";
  /** True while the first snapshot (or main state) for this room has not arrived. */
  loading: boolean;
  /** False when Picky.app is not connected to the gateway: commands will fail with `macOffline`. */
  macConnected: boolean;
  /**
   * The phone's own socket to the gateway is open. While it is down the shell
   * shows a reconnecting banner and commands could only wait, so sending is
   * paused instead of queueing silently (seen on a real device: a tap did
   * nothing visible until the connection came back).
   */
  online: boolean;
  dictation: RemoteDictationAvailability;
  /** Locale used for copy and dates ("ko" | "en"). */
  locale: "ko" | "en";
  /**
   * "wide" when the room is the right pane next to the room list
   * (`isWideLayout` in web/phone/src/app/layout.ts): no back button, a centred reading column, menus kept inside the pane.
   * Missing means "phone".
   */
  layout?: "phone" | "wide";
  /**
   * Whether this device turned the room's pushes off. Missing when the gateway cannot (an older one), and then the menu has no
   * such item.
   */
  pushMuted?: boolean;
  /** The Picky room's menu offers "New conversation": the gateway takes `main.new`. */
  newConversation?: boolean;
  /**
   * The gateway answers the tool history queries (`welcome.features` names `toolHistory`): a Pickle room's activity
   * summaries and presence row open the tool history sheet. Missing on an older gateway, which keeps the count grid.
   */
  toolHistory?: boolean;
  /**
   * Other rooms that are unread or wait for an answer (web/phone/src/app/room-attention.ts), beside the back button. Missing where the
   * room has no back button (the wide layout) or no room list (the gallery).
   */
  otherRoomsAttention?: number;
  /**
   * False while the room shows what the phone held from before this opening (a saved copy, or the session as it was
   * when the room was last closed) and the Mac's current snapshot has not arrived. The reading position waits for it.
   * Missing means current.
   */
  live?: boolean;
  /**
   * A file preview is open beside the room (the wide layout from `PREVIEW_BESIDE_ROOM_MIN_WIDTH`, web/phone/src/app/layout.ts). One side
   * column at a time: while it is open the work panel and the tool history close, and opening either closes the preview
   * (`closeFilePreview`).
   */
  filePreviewOpen?: boolean;
}

export interface RoomActions {
  /** Sends one command; the shell adds the command id, retries over reconnects, and dedupes. */
  command(command: RemoteCommand): Promise<RoomCommandResult>;
  query(query: RemoteQuery): Promise<{ ok: true; data: unknown } | { ok: false; error: RemoteError }>;
  /** Uploads one image for the composer. */
  upload(file: Blob, name: string): Promise<RemoteUploadResponse>;
  /** URL that shows an uploaded image (composer chip thumbnail). */
  uploadUrl(uploadId: string): string;
  /** Sends a finished recording to the Mac for transcription. */
  dictate(audio: Blob): Promise<RemoteDictationResponse>;
  /** Metadata + text preview for a path referenced in this room (`/api/files/meta`). */
  fileMeta(path: string): Promise<RemoteFileMetaResponse>;
  /** URL of the raw bytes of a referenced image/PDF/HTML/SVG (`/api/files/raw`). */
  fileUrl(path: string): string;
  /** Opens the shell's file preview for a path referenced in this room: full screen, or beside the room on a wide window. */
  openFile(path: string): void;
  /** Closes the preview beside the room (`filePreviewOpen`). */
  closeFilePreview?(): void;
  /** Opens an http(s) link outside the app. */
  openExternal(url: string): void;
  /** Navigates back to the room list. */
  back(): void;
  /** Opens another room, such as the Pickle a delegation question created. */
  openRoom(roomId: string): void;
  /**
   * The room archived its Pickle and is about to close: the shell offers the undo for a few seconds, because the room is gone
   * by then (`web/phone/src/app/archive-undo.ts`). Missing where there is no shell, as in the gallery.
   */
  offerArchiveUndo?(sessionId: string, title: string): void;
  /** Turns this device's pushes for the room off or on. */
  setPushMuted?(muted: boolean): Promise<RoomCommandResult>;
  /**
   * This device's reading position in a Pickle room (room/policy/read-position.ts): the message id last on screen with
   * the end in view. Missing where nothing is stored, as in the gallery; the room then opens at its end.
   */
  loadReadPosition?(): string | undefined;
  saveReadPosition?(messageId: string): void;
  /** Per-room draft that survives navigation and reloads. */
  loadDraft(): string;
  /** Files shared from another app for this room (web/phone/src/screens/ShareScreen.tsx), taken once by the composer as its chips. */
  takeSharedFiles?(): File[];
  saveDraft(text: string): void;
  /** Haptic-like feedback hook (no-op where unsupported). */
  feedback?(kind: "success" | "warning" | "error"): void;
  /**
   * Keeps the shell from reloading into a new PWA build while the room holds
   * something a reload would drop (image chips, a recording, a send in flight,
   * a queued-message edit). Returns the release.
   */
  holdReload?(): () => void;
}

export interface RoomViewProps {
  vm: RoomViewModel;
  actions: RoomActions;
}

/**
 * Props of the markdown renderer at `src/room/markdown/Markdown.tsx`. The shell's
 * file preview renders markdown files with the same component, so a `.md` link
 * looks the same in the conversation and in the preview.
 */
export interface MarkdownProps {
  text: string;
}
