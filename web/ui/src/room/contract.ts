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
import type { ComponentChildren, ComponentType } from "preact";
import type { PickyAgentSession, PickyExtensionUiRequest, PickyScreenContextAttachment, PickySessionMessage, PickyToolImage, SessionStatus } from "@src/protocol";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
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
import type { SendTimingMenuProps } from "./composer/SendTimingMenu";
import type { SettingsSheetProps } from "./composer/SettingsSheet";
import type { QueueEdit } from "./MessageList";
import type { Presence } from "./policy/presence";
import type { ReferenceLink } from "./policy/reference-link";
import type { ToolHistoryRange } from "./policy/tool-history-scope";
import type { ToolHistoryRequest } from "./ToolHistorySheet";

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
   * The working line as somebody else decided it, for the moment the room draws: the room then derives none of its own. `null` is no line.
   * The desktop's client-core holds each wording for a while, as the Mac does.
   */
  presence?: (now: number) => Presence | null;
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
  /** Opens a message as a report somewhere else than in the room's own sheet. */
  openReport?(message: PickySessionMessage): void;
  /** Shows a turn's tool calls, or what the current request did, somewhere else than in the room's own sheet. */
  openToolHistory?(request: ToolHistoryRequest): void;
  /** Opens the page where an AI account is connected: the error that asks for one then has a button. Missing on the phone, which says where. */
  connectAccount?(): void;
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
  /** The message the next send replies to, where it is kept with the draft. Missing: it goes when the room closes. */
  loadReply?(): PickyReplyReference | null;
  saveReply?(reply: PickyReplyReference | null): void;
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
  /** What a desktop card draws instead of the phone's parts, or beside them. */
  slots?: RoomSlots;
  /** What the page around the room can ask of it while it is there. */
  handle?: { current: RoomHandle | null };
}

export interface RoomHandle {
  /** Starts the edit of a message that waits, as its own row does. */
  editQueued(edit: QueueEdit): void;
  focusComposer(): void;
  /** Replaces what is typed. */
  setDraft(text: string): void;
  reply(reply: PickyReplyReference): void;
  openRewind(): void;
  /** Scrolls the question that waits into the middle and gives it the keyboard; false when it is not in the conversation yet. */
  showQuestion(): boolean;
}

/** With slots the room is a desktop card: a pointer over a suggestion does not pick it, and rows carry `data-message-id`. */
export interface RoomSlots {
  /** In place of the line under the header. `null` leaves it out. */
  contextLine: ComponentChildren;
  /** Between the plan and the conversation. */
  liveStep?: ComponentChildren;
  /** Over the conversation's lower end, in place of "New messages". */
  jumpButton?: ComponentChildren;
  /** Right above the composer. */
  aboveComposer?: ComponentChildren;
  /** Stable for as long as the room is open: a new object draws every row again. */
  rows: RoomRowSlots;
  /** How far down a reader at the end follows what arrives; missing follows to the end. */
  followTo?(scroll: HTMLElement): number;
  /** Whether the plan's list is open, where that outlives the room. */
  plan?: PlanFold;
  /** What the line under the conversation says of a command that failed; undefined for the room's own words. */
  failureText?(command: RemoteCommand["type"], error: RemoteError): string | undefined;
  composer: ComposerSlots;
}

export interface PlanFold {
  isOpen(): boolean;
  set(isOpen: boolean): void;
}

export interface RoomRowSlots {
  /** A turn's summary with what opens under it. */
  Activity: ComponentType<{ message: PickySessionMessage; label: string; range: ToolHistoryRange }>;
  /** Beside a bubble, in place of the time and the strip of actions a press opens. */
  Aside: ComponentType<BubbleAsideProps>;
  /** The lines under a message that name the inbox item it is about, and pasted `picky://` links. `grouped`: there is nothing else. */
  References: ComponentType<{ message: PickySessionMessage; links: readonly ReferenceLink[]; grouped: boolean }>;
  /** First in the line of the buttons of a question that waits. `says`: what Return does now, as words, or a failure to send. */
  QuestionNote: ComponentType<{ request: PickyExtensionUiRequest; says: ComponentChildren; hasOwnDeadline?: boolean | undefined }>;
  ToolImage: ComponentType<{ toolImage: PickyToolImage }>;
  ScreenContext: ComponentType<{ message: PickySessionMessage; screenContext: PickyScreenContextAttachment }>;
  /** In the button that connects an AI account, and whether a failure offers it. */
  accountIcon: ComponentChildren;
  offersAccount(message: PickySessionMessage): boolean;
  /** The bubble of this message of the user cuts a block of code in it, so it offers "Show more" however short the text is. */
  cutsCode(text: string): boolean;
  /** Messages that wait are listed elsewhere: only a steer has a row. */
  hidesWaiting: boolean;
}

export interface BubbleAsideProps {
  message: PickySessionMessage;
  side: "user" | "agent";
  time: string | null;
  onReply?: (() => void) | undefined;
  /** Always there: whether the message has one to offer is the part's to decide. */
  onOpenAsReport(): void;
}

export interface ComposerSlots {
  /** First in the composer's box. */
  top?: ComponentChildren;
  /** Something besides the text goes with the message, so it can be sent without words. */
  hasContent?: boolean;
  /** Beside the settings chip. */
  settingsNote?: ComponentChildren;
  /** What the send button says under the pointer. */
  sendHelp?(state: { bashMode: "none" | "visible" | "private"; kind: "steer" | "followUp" | null; hasDraft: boolean; isCompacting: boolean }): string;
  Settings?: ComponentType<SettingsSheetProps>;
  SendTiming?: ComponentType<SendTimingMenuProps>;
  /** Grows when the Pickle's commands and completions may have changed: they are asked for again. */
  resourcesRevision?: number;
  /** A message of this Pickle is on its way, perhaps from a room that was closed since. */
  isSending?: boolean;
  /** The draft after a refused send: what came back, then what was typed since. Missing: joined by a line break. */
  rejoin?(current: string, sent: string): string;
  /** A message sent like this is listed with those that wait, not in the conversation. */
  waits?(kind: "steer" | "followUp", status: SessionStatus): boolean;
}

/**
 * Props of the markdown renderer at `src/room/markdown/Markdown.tsx`. The shell's
 * file preview renders markdown files with the same component, so a `.md` link
 * looks the same in the conversation and in the preview.
 */
export interface MarkdownProps {
  text: string;
}
