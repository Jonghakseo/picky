/**
 * Application state. One store instance per page load, fed by a `Transport`.
 *
 * Per-room state lives in its own signal so a streaming Pickle re-renders its
 * room and nothing else; the room list reads the `rooms` signal the gateway
 * rebuilds. Projection frames fold through the same reducer the Mac uses
 * (`agentd/src/domain/session-projection-reducer.ts`), which is what keeps the
 * phone and the HUD showing the same session.
 */
import { vaultAlwaysOffered } from "../room/vault-scope";
import { roomAutoRetry, type RoomAutoRetry } from "../room/contract";
import type { ConnectionNotice } from "./connection-notice";
import { PairingDrafts, ROOM_DRAFT_PREFIX } from "./pairing-drafts";
import type { CapturePrefill } from "./quick-capture";
import { batch, signal, type Signal } from "@preact/signals";
import { MAIN_ROOM_ID, REMOTE_OMITTED_FIELDS } from "../../../src/remote/constants";
import {
  applySessionProjectionSnapshot,
  applySessionProjectionTransaction,
  materializeSessionProjection,
  type SessionProjectionState,
} from "../../../src/domain/session-projection-reducer";
import { knownOf, mergeKept } from "../../../src/remote/room-digest";
import type { PickyAgentSession } from "../../../src/protocol";
import type {
  RemoteAlarm,
  RemoteClientMessage,
  RemoteCommand,
  RemoteDockGroup,
  RemoteError,
  RemoteFolders,
  RemoteGatewayFeature,
  RemoteMacState,
  RemoteMainState,
  RemoteQuery,
  RemoteRoom,
  RemoteServerMessage,
} from "../../../src/remote/protocol";
import { PONG_TIMEOUT_MS } from "./gateway-transport";
import { CommandRegistry, type CommandResult } from "./commands";
import { shownPickleTitle } from "../../../src/domain/pickle-placeholder-title";
import { currentLocale, t, type Locale } from "./i18n";
import { decideResume, decideSnapshot, decideTransaction, resumeCursor, type RoomCursor } from "./room-sync";
import { ReadPositionStore } from "./read-positions";
import { NO_FILTER, type RoomFilter } from "./room-filter";
import { loadCollapsedGroups, saveCollapsedGroups } from "./room-sections";
import { rememberRemoteLock } from "./remote-lock";
import { rememberPaired } from "./launch-pairing";
import type { ConnectionStatus, Transport, TransportHandlers } from "./transport";

const INACTIVE_REVOKED_KEY = "picky.inactiveRevoked";

/** `unreachable`: no answer from the gateway, on a phone never paired here (app/launch-pairing.ts). */
export type PairingState = "unknown" | "unpaired" | "paired" | "revoked" | "unreachable";

export interface RoomRuntime {
  /** No snapshot (or main state) yet. */
  loading: boolean;
  /** A `room.resync` is in flight; frames are dropped until the snapshot lands. */
  awaitingSnapshot: boolean;
  epoch?: string;
  revision?: number;
  /** The gateway's name for the snapshot this state started from (`session.snapshot.base`); sent back to resume. */
  base?: string;
  projection?: SessionProjectionState;
  session?: PickyAgentSession;
  unavailable?: "notFound" | "macOffline";
  /** The Pickle waits to re-send a failed model request, or for the Mac's network. Live only: not in the projection. */
  autoRetry?: RoomAutoRetry;
  /** The session shown is this phone's saved copy from this time (ms); the first live snapshot replaces it. */
  savedAt?: number;
  /**
   * The room was opened and its snapshot for this opening has not arrived: what is shown is what the phone held from
   * before (a saved copy, or the session as it was when the room was last closed, which got no frames since).
   */
  awaitingLive?: boolean;
}

/** A Pickle room as this phone kept it (`offline-cache.ts` `CachedSession`). */
export interface SavedSession {
  savedAt: number;
  session: PickyAgentSession;
  /** Every message is there: the room can be named to the gateway (`room.open.known`) and live frames apply to it. */
  complete?: boolean;
  /** Where it was in the gateway's lineage, for `room.open.have`. */
  cursor?: RoomCursor;
}

/** What `showSavedCopy` puts on screen; records come from `offline-cache.ts`. */
export interface SavedCopy {
  rooms?: { savedAt: number; rooms: RemoteRoom[]; groups: RemoteDockGroup[]; folders: RemoteFolders };
  main?: { savedAt: number; main: RemoteMainState };
  /** A saved Pickle room, read when a room opens with nothing held. */
  loadSession?: (roomId: string) => Promise<SavedSession | undefined>;
}

/**
 * How long an opening waits for its room's saved copy to be read before it goes without it. Reading takes tens of
 * milliseconds; a database held by another tab's upgrade can take much longer, and must not hold the room back.
 */
export const SAVED_READ_WAIT_MS = 400;

/**
 * How long a new socket waits for an open room's saved copy, so its address can carry the room's opening (`opening`)
 * and the room arrives with the socket. Less than the round trip that saves through a far tunnel (about 300 ms), so a
 * read slower than that costs no more than the round trip would have; the room is then opened on the socket.
 */
export const OPENING_READ_WAIT_MS = 250;

const emptyRuntime: RoomRuntime = { loading: true, awaitingSnapshot: false };

const emptyMac: RemoteMacState = { connected: false, dictation: { available: true } };

const emptyMain: RemoteMainState = { messages: [], busy: false, tasks: [], decisions: [] };

/**
 * A Pickle nobody has named yet arrives as "New Pickle · <folder>" (the Mac does not know this phone's language).
 * Every screen reads rooms from the store, so the word is put in this phone's language here, once.
 * A room that needs no change is returned as it is, so its row does not redraw.
 */
function withShownTitle(room: RemoteRoom): RemoteRoom {
  if (room.kind !== "pickle") return room;
  const title = shownPickleTitle(room.title, t("remote.roomList.newPickle"));
  return title === room.title ? room : { ...room, title };
}

function browserStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export class AppStore {
  readonly connection = signal<ConnectionStatus>("connecting");
  /**
   * Failed connections and unanswered foreground checks since the last open. A drop alone is not a failure.
   */
  readonly failedAttempts = signal(0);
  /** The browser's own `navigator.onLine`, kept by main.tsx. False means this device has no network. */
  readonly deviceOnline = signal(true);
  /** What the screens say about the connection; undefined while it is fine or only just gone (connection-grace.ts). */
  readonly connectionNotice = signal<ConnectionNotice | undefined>(undefined);
  readonly pairing = signal<PairingState>("unknown");
  /** The "can't reach your Mac" screen is asking `/api/me` again. */
  readonly reachChecking = signal(false);
  private reachRetry?: () => void;
  /** Remote access is locked for every device: the app shows only the lock screen until the Mac turns it back on. */
  readonly remoteLocked = signal(false);
  /** This phone locked it, and the Mac said it could not save the lock: the lock screen asks to check the Mac. */
  readonly remoteLockNotSaved = signal(false);
  readonly device = signal<{ id: string; name: string } | undefined>(undefined);
  readonly mac = signal<RemoteMacState>(emptyMac);
  readonly rooms = signal<RemoteRoom[]>([]);
  readonly groups = signal<RemoteDockGroup[]>([]);
  readonly folders = signal<RemoteFolders>({ pinned: [], recent: [] });
  readonly main = signal<RemoteMainState>(emptyMain);
  readonly vapidPublicKey = signal<string | undefined>(undefined);
  /**
   * Whether this browser holds a push subscription; undefined until asked. One value for the
   * settings switch and the room list's card, which are on screen together in the wide layout.
   */
  readonly pushSubscribed = signal<boolean | undefined>(undefined);
  /** What this gateway can do beyond the first protocol (`welcome.features`): an older one offers none of these controls. */
  readonly features = signal<ReadonlySet<RemoteGatewayFeature>>(new Set());
  /** The alarms ringing on the Mac, for the row on top of the room list. */
  readonly alarms = signal<RemoteAlarm[]>([]);
  /** Rooms whose pushes this device turned off. */
  readonly mutedRooms = signal<ReadonlySet<string>>(new Set());
  /** The PWA build the gateway serves (`welcome.webBuildId`); differs from the running one after a Picky update. */
  readonly webBuildId = signal<string | undefined>(undefined);
  readonly insecure = signal(false);
  /**
   * When the gateway's per-IP lockout lifts (epoch ms on this phone's clock), while one
   * is known. The pairing screen counts it down instead of letting codes fail.
   */
  readonly pairLockedUntil = signal<number | undefined>(undefined);
  /**
   * The gateway revoked this phone because nobody used it (`/api/me` `revoked: "inactivity"`, plan decision 28): the pairing
   * screen says so. Kept in `localStorage` until the phone pairs again, since the gateway clears the old cookie at once.
   */
  readonly revokedForInactivity = signal(false);
  /** True once a `rooms` message has arrived, so the list can tell empty from not-yet-loaded. */
  readonly roomsLoaded = signal(false);
  /**
   * Room list groups the user folded on this phone. Lives here, not in the list
   * screen, so opening a Pickle and coming back keeps them folded; persisted so
   * a reload does too.
   */
  readonly collapsedGroups = signal<ReadonlySet<string>>(loadCollapsedGroups(browserStorage()));
  /**
   * The room list's search and "needs answer" chip. Here rather than in the list screen so that opening a room and coming
   * back finds the same results; not saved, so a new launch starts with the whole list.
   */
  readonly roomFilter = signal<RoomFilter>(NO_FILTER);
  /**
   * Set while the room list on screen is this phone's saved copy: the time it was saved. Cleared by the first
   * live room list, so it also says whether `rooms` is live (offline-copy.ts saves only live data).
   */
  readonly savedCopyAt = signal<number | undefined>(undefined);
  /**
   * `rooms` holds everything the Mac had by this time (epoch ms, this phone's clock). Never later than that: a list can
   * be read long after the gateway made it (a slow network, a suspended page). So a connection's first list counts from
   * when the connection was started, and each answered ping from when it was sent, since the gateway sends list changes
   * ahead of the answer on the same socket.
   */
  readonly roomsLiveAt = signal<number | undefined>(undefined);
  /** How far each Pickle room was read on this device (app/read-positions.ts). */
  readonly readPositions = new ReadPositionStore(browserStorage());
  /** Each Pickle room's session after a live snapshot or transaction, for the saved copy, with where it is. */
  onLiveSession?: (roomId: string, session: PickyAgentSession, cursor: RoomCursor | undefined) => void;

  readonly locale: Locale = currentLocale();

  private readonly runtimes = new Map<string, Signal<RoomRuntime>>();
  private readonly openRooms = new Set<string>();
  private readonly queries = new Map<string, (result: { ok: true; data: unknown } | { ok: false; error: RemoteError }) => void>();
  private readonly commands: CommandRegistry;
  private queryCounter = 0;
  private reloadHolds = 0;
  /** The Picky room came from the gateway (`main.state`), not from the saved copy. */
  private mainLive = false;
  private loadSavedSession?: SavedCopy["loadSession"];
  /** Saved rooms being read from the device; an opening waits for its room's read so it can name what is held. */
  private readonly savedReads = new Map<string, Promise<void>>();
  /** Moves on every connection that opens: an opening sent on an earlier one is sent again. */
  private connectionGeneration = 0;
  /** The connection the room list came on; an answered ping on a later one says nothing about it. */
  private roomsGeneration?: number;
  /** When the current connection was started, before the gateway could make its first list. */
  private connectingAt?: number;
  /** The connection each open room's `room.open` went out on, so one opening is not sent twice. */
  private readonly openedOn = new Map<string, number>();
  /** A `start` waiting for open rooms' saved copies (`OPENING_READ_WAIT_MS`); cleared when it goes or `stop` comes. */
  private starting?: symbol;
  private readonly revokedListeners = new Set<() => void>();

  constructor(readonly transport: Transport) {
    try {
      this.revokedForInactivity.value = browserStorage()?.getItem(INACTIVE_REVOKED_KEY) === "1";
    } catch {
      // A blocked storage read must not block pairing.
    }
    this.commands = new CommandRegistry((id, command) => {
      this.transport.send({ type: "command", commandId: id, command });
    });
  }

  /**
   * Connects. A room opened with its saved copy still being read (a launch into a room) is waited for, at most
   * `OPENING_READ_WAIT_MS`, so the socket's address names what the phone holds of it.
   */
  start(): void {
    const handlers: TransportHandlers = {
      message: (message) => this.handle(message),
      status: (status, reason, opened) => this.setStatus(status, reason, opened),
      opening: () => this.openings(),
    };
    const reads = [...this.openRooms].map((roomId) => this.readSaved(roomId)).filter((read) => read !== undefined);
    if (reads.length === 0) {
      this.starting = undefined;
      this.transport.start(handlers);
      return;
    }
    const token = Symbol("start");
    this.starting = token;
    const go = (): void => {
      if (this.starting !== token) return;
      this.starting = undefined;
      clearTimeout(timer);
      this.transport.start(handlers);
    };
    const timer = setTimeout(go, OPENING_READ_WAIT_MS);
    void Promise.all(reads).then(go);
  }

  stop(): void {
    this.starting = undefined;
    this.transport.stop();
  }

  /** `room.open` for each open room that is not waiting on its saved copy: what a new socket's address carries. */
  private openings(): RemoteClientMessage[] {
    return [...this.openRooms].filter((roomId) => !this.savedReads.has(roomId)).map((roomId) => this.roomOpen(roomId));
  }

  /** "Try now" in the connection details. */
  reconnectNow(): void {
    this.transport.reconnectNow?.();
  }

  /** main.tsx's way to ask the gateway again from the "can't reach your Mac" screen. */
  setReachRetry(retry: () => void): void {
    this.reachRetry = retry;
  }

  /** "Try again" on the "can't reach your Mac" screen. */
  retryReach(): void {
    this.reachRetry?.();
  }

  markRevoked(): void {
    rememberPaired(false);
    this.forgetDrafts();
    this.pairing.value = "revoked";
    this.commands.failAll({ code: "unauthorized", message: "device revoked" });
    for (const listener of this.revokedListeners) listener();
  }

  /** Locked by this or another device, or the messenger owner. The pairing, the saved copy and drafts stay. */
  markRemoteLocked(notSaved = false): void {
    if (notSaved) this.remoteLockNotSaved.value = true;
    if (this.remoteLocked.value) return;
    this.transport.stop();
    this.remoteLocked.value = true;
    rememberRemoteLock(true);
    this.commands.failAll({ code: "remoteLocked", message: "remote access locked" });
  }

  clearRemoteLock(): void {
    if (!this.remoteLocked.value) return;
    this.remoteLocked.value = false;
    this.remoteLockNotSaved.value = false;
    rememberRemoteLock(false);
  }

  /** Remembers, or forgets once the phone is paired again, that the gateway revoked it for inactivity. */
  setRevokedForInactivity(revoked: boolean): void {
    this.revokedForInactivity.value = revoked;
    try {
      if (revoked) globalThis.localStorage?.setItem(INACTIVE_REVOKED_KEY, "1");
      else globalThis.localStorage?.removeItem(INACTIVE_REVOKED_KEY);
    } catch {
      // Storage full or blocked: the notice lasts for this page only.
    }
  }

  /** Runs when this phone stops being paired: revoked on the Mac, or disconnected in settings. */
  onRevoked(listener: () => void): () => void {
    this.revokedListeners.add(listener);
    return () => this.revokedListeners.delete(listener);
  }

  /* ---- saved copy (offline-copy.ts) ----------------------------------- */

  /** True while `main` holds live data from the gateway rather than the saved copy. */
  get isMainLive(): boolean {
    return this.mainLive;
  }

  /**
   * Shows the saved copy until live data arrives. Whatever is already live wins: a copy read after the
   * gateway answered must not cover newer data.
   */
  showSavedCopy(copy: SavedCopy): void {
    this.loadSavedSession = copy.loadSession;
    if (copy.rooms && !this.roomsLoaded.value) {
      const saved = copy.rooms;
      // One step: what watches `roomsLoaded` and `savedCopyAt` (the home screen badge) must never see a saved list as live.
      batch(() => {
        this.rooms.value = saved.rooms.map(withShownTitle);
        this.groups.value = saved.groups;
        this.folders.value = saved.folders;
        this.roomsLoaded.value = true;
        this.savedCopyAt.value = saved.savedAt;
      });
    }
    if (copy.main && !this.mainLive && this.main.value.messages.length === 0) {
      this.main.value = copy.main.main;
      const held = this.runtime(MAIN_ROOM_ID);
      held.value = { ...held.value, loading: false, savedAt: copy.main.savedAt };
    }
    for (const roomId of this.openRooms) void this.readSaved(roomId);
  }

  /** Takes the saved copy off screen: it belongs to another device, or this phone is no longer paired. */
  discardSavedCopy(): void {
    this.loadSavedSession = undefined;
    if (this.savedCopyAt.value !== undefined) {
      batch(() => {
        this.rooms.value = [];
        this.groups.value = [];
        this.folders.value = { pinned: [], recent: [] };
        this.roomsLoaded.value = false;
        this.savedCopyAt.value = undefined;
      });
    }
    if (!this.mainLive) this.main.value = emptyMain;
    for (const held of this.runtimes.values()) {
      if (held.value.savedAt !== undefined) held.value = emptyRuntime;
    }
  }

  /**
   * Reads the room's saved copy when the room holds nothing yet; undefined when there is nothing to read. A whole copy
   * is held as the live state it was, so the opening can name it and what arrives applies to it.
   */
  private readSaved(roomId: string): Promise<void> | undefined {
    const pending = this.savedReads.get(roomId);
    if (pending) return pending;
    const load = this.loadSavedSession;
    if (!load || roomId === MAIN_ROOM_ID) return undefined;
    const held = this.runtime(roomId);
    if (held.value.projection || held.value.session) return undefined;
    const read = load(roomId)
      .then(
        (saved) => {
          // A snapshot that arrived while the copy was read is newer; keep it.
          if (!saved || held.value.projection || held.value.session || this.loadSavedSession !== load) return;
          held.value = savedRuntime(roomId, saved);
        },
        () => {
          // An unreadable copy leaves the room loading, as it was before there was a copy.
        },
      )
      .finally(() => this.savedReads.delete(roomId));
    this.savedReads.set(roomId, read);
    return read;
  }

  /* ---- rooms --------------------------------------------------------- */

  runtime(roomId: string): Signal<RoomRuntime> {
    let held = this.runtimes.get(roomId);
    if (!held) {
      held = signal<RoomRuntime>(emptyRuntime);
      this.runtimes.set(roomId, held);
    }
    return held;
  }

  openRoom(roomId: string): void {
    this.openRooms.add(roomId);
    // Usually set already (`closeRoom`, a room never opened is still loading); this covers a room the page held otherwise.
    this.markAwaitingLive(roomId);
    this.openWhenRead(roomId);
  }

  /**
   * Sends `room.open` once the room's saved copy, if one is being read, is in, so the opening names what the phone
   * holds; after `SAVED_READ_WAIT_MS` it goes without it. Once per room per connection.
   */
  private openWhenRead(roomId: string): void {
    const generation = this.connectionGeneration;
    const send = (): void => {
      if (!this.openRooms.has(roomId) || generation !== this.connectionGeneration || this.openedOn.get(roomId) === generation) return;
      this.openedOn.set(roomId, generation);
      this.sendRoomOpen(roomId);
    };
    const read = this.readSaved(roomId);
    if (!read) {
      send();
      return;
    }
    const timer = setTimeout(send, SAVED_READ_WAIT_MS);
    void read.then(() => {
      clearTimeout(timer);
      send();
    });
  }

  /**
   * Names what this phone holds of the room, if anything: its place in the gateway's lineage (`have`), and digests of
   * its content (`known`), so the gateway sends only what it missed.
   */
  private sendRoomOpen(roomId: string): void {
    this.transport.send(this.roomOpen(roomId));
  }

  private roomOpen(roomId: string): RemoteClientMessage {
    const held = roomId === MAIN_ROOM_ID ? undefined : this.runtimes.get(roomId)?.value;
    const have = held ? resumeCursor(held) : undefined;
    const known = held?.projection && held.session && !held.awaitingSnapshot ? knownOf(held.session) : undefined;
    return { type: "room.open", roomId, ...(have ? { have } : {}), ...(known ? { known } : {}) };
  }

  closeRoom(roomId: string): void {
    this.openRooms.delete(roomId);
    this.openedOn.delete(roomId);
    this.transport.send({ type: "room.close", roomId });
    // A closed room gets no frames, so what it holds goes stale. Marked now, not when it opens again: the room's first
    // render comes before the opening's effect, and must already know.
    this.markAwaitingLive(roomId);
  }

  private markAwaitingLive(roomId: string): void {
    if (roomId === MAIN_ROOM_ID) return;
    const held = this.runtime(roomId);
    if (!held.value.awaitingLive) held.value = { ...held.value, awaitingLive: true };
  }

  room(roomId: string): RemoteRoom | undefined {
    return this.rooms.value.find((room) => room.id === roomId);
  }

  /* ---- commands and queries ------------------------------------------ */

  command(command: RemoteCommand): Promise<CommandResult> {
    if (this.pairing.value === "revoked") {
      return Promise.resolve({ ok: false, error: { code: "unauthorized", message: "device revoked" } });
    }
    return this.commands.send(command);
  }

  query(query: RemoteQuery): Promise<{ ok: true; data: unknown } | { ok: false; error: RemoteError }> {
    const queryId = `q_${(this.queryCounter += 1)}`;
    return new Promise((resolve) => {
      this.queries.set(queryId, resolve);
      this.transport.send({ type: "query", queryId, query });
      setTimeout(() => {
        if (!this.queries.delete(queryId)) return;
        resolve({ ok: false, error: { code: "timeout", message: "query timed out" } });
      }, 30_000);
    });
  }

  /** Turns this device's pushes for a room off or on. The mark changes at once and goes back if the gateway refuses. */
  async setRoomMuted(roomId: string, muted: boolean): Promise<CommandResult> {
    const before = this.mutedRooms.value;
    const next = new Set(before);
    if (muted) next.add(roomId);
    else next.delete(roomId);
    this.mutedRooms.value = next;
    const result = await this.command({ type: "push.mute", roomId, muted });
    if (!result.ok && this.mutedRooms.value === next) this.mutedRooms.value = before;
    return result;
  }

  /* ---- reloads for a new version (app-update.ts) --------------------- */

  /** The room holds something a reload would drop (an upload, a recording, an edit). Returns the release. */
  holdReload(): () => void {
    this.reloadHolds += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.reloadHolds -= 1;
    };
  }

  /** A reload now would lose work: a hold from the room, or a command whose result has not arrived. */
  get reloadWouldLoseWork(): boolean {
    return this.reloadHolds > 0 || this.commands.pendingCount > 0;
  }

  toggleGroupCollapsed(groupId: string): void {
    const next = new Set(this.collapsedGroups.value);
    if (!next.delete(groupId)) next.add(groupId);
    this.collapsedGroups.value = next;
    saveCollapsedGroups(browserStorage(), next);
  }

  /* ---- drafts -------------------------------------------------------- */

  drafts = new PairingDrafts();
  readonly draftRevision = signal(0);

  /** A local-open link can replace an expired cookie without ever showing the pairing screen. */
  bindDraftDevice(id: string, savedBy?: string): void {
    const current = this.drafts.current;
    const previous = this.drafts.deviceId ?? this.device.value?.id ?? savedBy;
    if (!current || (previous && previous !== id)) {
      // Retire only this tab's old view. A reconnect may now share another tab's cookie,
      // but a late welcome must never claim an unbound generation or a different device's drafts.
      this.forgetDrafts();
      const latest = new PairingDrafts();
      const owner = latest.deviceId;
      if (owner === id || (current && !owner)) this.drafts = latest;
      // Remount even when the device id stayed the same: callbacks captured the stale view.
      this.draftRevision.value++;
    }
    if (this.drafts.current && !this.drafts.deviceId) this.drafts.rememberDevice(id);
  }

  forgetDrafts(previous = this.drafts): void {
    previous.forget();
    this.sharedFiles.clear();
    this.pendingCapture = undefined;
    this.captureNotice.value = undefined;
  }

  beginPairing(): void {
    // Fence off even tabs that began checking /api/me between disconnection and approval.
    this.forgetDrafts(new PairingDrafts());
    this.device.value = undefined;
    this.drafts = new PairingDrafts();
  }

  loadDraft(roomId: string, drafts = this.drafts): string {
    try {
      return drafts.getItem(ROOM_DRAFT_PREFIX + roomId) ?? "";
    } catch {
      return "";
    }
  }

  saveDraft(roomId: string, text: string, drafts = this.drafts): void {
    try {
      if (text.length === 0) drafts.removeItem(ROOM_DRAFT_PREFIX + roomId);
      else drafts.setItem(ROOM_DRAFT_PREFIX + roomId, text);
    } catch {
      // Private mode or a full quota: a lost draft is not worth an error screen.
    }
  }

  /* ---- shared from another app (screens/ShareScreen.tsx) ------------- */

  private readonly sharedFiles = new Map<string, File[]>();

  /** Files another app shared, for the room's composer to attach when it opens. Nothing is sent from here. */
  offerSharedFiles(roomId: string, files: readonly File[]): void {
    if (files.length === 0) return;
    this.sharedFiles.set(roomId, [...(this.sharedFiles.get(roomId) ?? []), ...files]);
  }

  /** The composer takes them once; they become its chips. */
  takeSharedFiles(roomId: string): File[] {
    const files = this.sharedFiles.get(roomId) ?? [];
    this.sharedFiles.delete(roomId);
    return files;
  }

  /** What another app shared, for the quick capture sheet the share screen opens (screens/InboxAddSheet.tsx); taken once. */
  pendingCapture: CapturePrefill | undefined;
  /** "Added to your inbox", shown above the room list for a moment; set even when the sheet that added it is gone. */
  readonly captureNotice = signal<string | undefined>(undefined);

  /* ---- transport events ---------------------------------------------- */

  private setStatus(status: ConnectionStatus, reason?: "pongTimeout", opened: readonly string[] = []): void {
    batch(() => {
      if (status === "open") this.failedAttempts.value = 0;
      // An attempt made without a network says nothing about the Mac; once it is back, only new failures count.
      else if (status === "offline" && (this.connection.value === "connecting" || reason === "pongTimeout") && this.deviceOnline.value) this.failedAttempts.value += 1;
      this.connection.value = status;
    });
    if (status === "connecting") this.connectingAt = Date.now();
    if (status !== "open") return;
    // A retry that ended while the socket was down is never announced; the gateway repeats a live one on open.
    for (const held of this.runtimes.values()) {
      if (held.value.autoRetry) held.value = { ...held.value, autoRetry: undefined };
    }
    // Re-subscribe, then resend commands whose result we never saw. The gateway
    // dedupes by command id, so a command that did run is not run twice.
    this.connectionGeneration += 1;
    // Rooms the socket's address opened are open on the gateway already; one closed while connecting is closed now.
    for (const roomId of opened) {
      if (this.openRooms.has(roomId)) this.openedOn.set(roomId, this.connectionGeneration);
      else this.transport.send({ type: "room.close", roomId });
    }
    for (const roomId of this.openRooms) this.openWhenRead(roomId);
    this.commands.resend();
  }

  private handle(message: RemoteServerMessage): void {
    switch (message.type) {
      case "welcome":
        // Only an unlocked gateway welcomes a device.
        this.clearRemoteLock();
        this.pairing.value = "paired";
        rememberPaired(true);
        this.bindDraftDevice(message.device.id);
        this.device.value = message.device;
        this.mac.value = message.mac;
        vaultAlwaysOffered.value = message.mac.vaultAlwaysAllow === true;
        this.vapidPublicKey.value = message.vapidPublicKey;
        this.webBuildId.value = message.webBuildId;
        this.features.value = new Set(message.features ?? []);
        // The gateway sends both again after `hello`; an older one never does, and then there is nothing to show.
        this.alarms.value = [];
        this.mutedRooms.value = new Set();
        break;
      case "alarms":
        this.alarms.value = message.alarms;
        break;
      case "push.muted":
        this.mutedRooms.value = new Set(message.roomIds);
        break;
      case "mac":
        this.mac.value = message.mac;
        vaultAlwaysOffered.value = message.mac.vaultAlwaysAllow === true;
        break;
      case "rooms":
        batch(() => {
          this.rooms.value = message.rooms.map(withShownTitle);
          this.groups.value = message.groups;
          this.folders.value = message.folders;
          this.roomsLoaded.value = true;
          this.savedCopyAt.value = undefined;
          if (this.roomsGeneration !== this.connectionGeneration && this.connectingAt !== undefined) this.roomsLiveAt.value = this.connectingAt;
        });
        this.roomsGeneration = this.connectionGeneration;
        // A deleted Pickle leaves the full list (archived ones stay in it). A list with no Pickle at all is a gateway that
        // has not heard from the Mac yet; a list missing some is often one still filling in, which `prune` waits out.
        if (message.rooms.some((room) => room.kind === "pickle")) this.readPositions.prune(new Set(message.rooms.map((room) => room.id)));
        break;
      case "rooms.update":
        this.applyRoomsUpdate(message.rooms);
        break;
      case "session.snapshot":
        this.applySnapshot(message);
        break;
      case "session.transaction":
        this.applyTransaction(message);
        break;
      case "session.resumed":
        this.applyResumed(message);
        break;
      case "session.unavailable": {
        const held = this.runtime(message.sessionId);
        held.value = { ...held.value, loading: false, unavailable: message.reason, awaitingLive: undefined };
        break;
      }
      case "session.autoRetry": {
        const held = this.runtime(message.sessionId);
        held.value = { ...held.value, autoRetry: roomAutoRetry(message.retry, Date.now()) };
        break;
      }
      case "main.state": {
        this.mainLive = true;
        this.main.value = message.state;
        const held = this.runtime(MAIN_ROOM_ID);
        held.value = { ...held.value, loading: false, awaitingSnapshot: false, savedAt: undefined };
        break;
      }
      case "main.message": {
        const current = this.main.value;
        if (current.messages.some((held) => held.id === message.message.id)) break;
        this.main.value = { ...current, messages: [...current.messages, message.message] };
        break;
      }
      case "main.activity":
        this.main.value = { ...this.main.value, activity: message.activity, busy: message.busy };
        break;
      case "main.question":
        this.main.value = { ...this.main.value, pendingQuestion: message.request };
        break;
      case "main.tasks":
        this.main.value = { ...this.main.value, tasks: message.tasks, decisions: message.decisions };
        break;
      case "command.result":
        this.commands.resolve(message.commandId, message.ok ? { ok: true, data: message.data } : { ok: false, error: message.error });
        break;
      case "query.result": {
        const resolve = this.queries.get(message.queryId);
        this.queries.delete(message.queryId);
        resolve?.(message.ok ? { ok: true, data: message.data } : { ok: false, error: message.error });
        break;
      }
      case "revoked":
        this.markRevoked();
        break;
      case "remoteLocked":
        this.markRemoteLocked();
        break;
      case "pong":
        // An answer that waited out a suspended page is about the list from before it.
        if (this.roomsGeneration === this.connectionGeneration && Date.now() - message.t < PONG_TIMEOUT_MS) this.roomsLiveAt.value = message.t;
        break;
      case "error":
        break;
    }
  }

  /**
   * Replaces the rooms that changed and keeps every other room object as it was, so a row whose room
   * did not change does not redraw. The gateway sends updates only after this socket's full `rooms`;
   * a saved copy still on screen waits for that list instead.
   */
  private applyRoomsUpdate(changed: readonly RemoteRoom[]): void {
    if (!this.roomsLoaded.value || this.savedCopyAt.value !== undefined || changed.length === 0) return;
    const byId = new Map(changed.map((room) => [room.id, withShownTitle(room)]));
    this.rooms.value = this.rooms.value.map((room) => byId.get(room.id) ?? room);
  }

  private applySnapshot(message: Extract<RemoteServerMessage, { type: "session.snapshot" }>): void {
    const held = this.runtime(message.sessionId);
    const current = held.value;
    const decision = decideSnapshot(
      current.epoch && current.revision !== undefined ? { epoch: current.epoch, revision: current.revision } : undefined,
      { epoch: message.epoch, revision: message.revision },
    );
    if (decision === "ignore") {
      // The snapshot has nothing newer than what is held: what is held is current.
      if (current.awaitingLive || current.savedAt !== undefined) held.value = { ...current, awaitingLive: undefined, savedAt: undefined };
      return;
    }
    // A snapshot that left out what this phone said it holds: put it back, or ask for all of it when what is held is
    // no longer what the gateway compared (it changed meanwhile, or the copy was discarded).
    const whole = message.kept ? mergeKept(current.session, message.projection, message.kept) : message.projection;
    if (!whole) {
      if (!current.awaitingSnapshot) {
        held.value = { ...current, awaitingSnapshot: true };
        this.transport.send({ type: "room.resync", roomId: message.sessionId });
      }
      return;
    }
    // A snapshot from a different epoch replaces the state; the same epoch rehydrates it.
    const previous = current.epoch === message.epoch ? current.projection : undefined;
    const projection = applySessionProjectionSnapshot(previous, {
      sessionId: message.sessionId,
      revision: message.revision,
      omittedFields: message.omittedFields,
      projection: whole,
    });
    held.value = {
      loading: false,
      awaitingSnapshot: false,
      epoch: message.epoch,
      revision: message.revision,
      ...(message.base ? { base: message.base } : {}),
      projection,
      session: materializeSessionProjection(projection),
      // Not part of a snapshot: a retry under way stays until the gateway says it ended.
      ...(current.autoRetry ? { autoRetry: current.autoRetry } : {}),
    };
    this.liveSession(message.sessionId, held.value);
  }

  private applyTransaction(message: Extract<RemoteServerMessage, { type: "session.transaction" }>): void {
    const held = this.runtime(message.sessionId);
    const current = held.value;
    const decision = decideTransaction(
      current.epoch && current.revision !== undefined ? { epoch: current.epoch, revision: current.revision } : undefined,
      { epoch: message.epoch, baseRevision: message.baseRevision, revision: message.revision },
      current.awaitingSnapshot,
    );
    if (decision === "ignore") return;
    if (decision === "resync") {
      held.value = { ...current, awaitingSnapshot: true };
      this.transport.send({ type: "room.resync", roomId: message.sessionId });
      return;
    }
    const projection = applySessionProjectionTransaction(current.projection, {
      sessionId: message.sessionId,
      revision: message.revision,
      mutations: message.mutations,
    });
    if (!projection) {
      held.value = { ...current, awaitingSnapshot: true };
      this.transport.send({ type: "room.resync", roomId: message.sessionId });
      return;
    }
    if (message.mutations.length === 0) {
      // The gateway keeps the revision chain unbroken with frames it emptied (log lines the phone never
      // shows). The session did not change, so it keeps its object: the transcript skips it and nothing is saved.
      held.value = { ...current, loading: false, revision: message.revision, projection };
      return;
    }
    held.value = {
      ...current,
      loading: false,
      revision: message.revision,
      projection,
      session: materializeSharing(projection, current) ?? current.session,
    };
    this.liveSession(message.sessionId, held.value);
  }

  /** Hands a room's live session to the saved copy, with where it is in the gateway's lineage. */
  private liveSession(roomId: string, held: RoomRuntime): void {
    if (held.session) this.onLiveSession?.(roomId, held.session, resumeCursor(held));
  }

  /**
   * The answer to an opening that named what this phone held: what it missed, as one transaction, after which the
   * room is live. It ends the wait for this opening the way a snapshot does.
   */
  private applyResumed(message: Extract<RemoteServerMessage, { type: "session.resumed" }>): void {
    const held = this.runtime(message.sessionId);
    const current = held.value;
    const decision = decideResume(resumeCursor(current), message, current.awaitingSnapshot);
    if (decision === "ignore") return;
    if (decision === "current") {
      if (current.awaitingLive || current.savedAt !== undefined) held.value = { ...current, awaitingLive: undefined, savedAt: undefined };
      return;
    }
    const projection = decision === "apply"
      ? applySessionProjectionTransaction(current.projection, { sessionId: message.sessionId, revision: message.revision, mutations: message.mutations })
      : undefined;
    if (!projection) {
      held.value = { ...current, awaitingSnapshot: true };
      this.transport.send({ type: "room.resync", roomId: message.sessionId });
      return;
    }
    const changed = message.mutations.length > 0;
    held.value = {
      ...current,
      loading: false,
      awaitingLive: undefined,
      savedAt: undefined,
      revision: message.revision,
      projection,
      session: changed ? materializeSharing(projection, current) ?? current.session : current.session,
    };
    // The copy saved on the device moves to the new revision even when nothing else changed.
    this.liveSession(message.sessionId, held.value);
  }
}

/**
 * A room read from the device. A whole copy is held as the live state it was (its projection, and its place in the
 * gateway's lineage when it has one), so the opening names it and frames apply to it; a cut one is only shown.
 */
function savedRuntime(roomId: string, saved: SavedSession): RoomRuntime {
  const shown: RoomRuntime = { loading: false, awaitingSnapshot: false, session: saved.session, savedAt: saved.savedAt, awaitingLive: true };
  if (!saved.complete) return shown;
  const projection = applySessionProjectionSnapshot(undefined, {
    sessionId: roomId,
    revision: saved.cursor?.revision ?? saved.session.revision ?? 0,
    // As the gateway sends a room.
    omittedFields: [...REMOTE_OMITTED_FIELDS],
    projection: saved.session,
  });
  const session = materializeSessionProjection(projection);
  if (!session) return shown;
  return { ...shown, projection, session, ...(saved.cursor ? { epoch: saved.cursor.epoch, revision: saved.cursor.revision, base: saved.cursor.base } : {}) };
}

/**
 * The session for a folded projection, reusing the previous session's message and subagent lists when
 * their sections did not change. Most frames touch tools, logs or metadata only; a list that keeps its
 * identity lets the transcript skip its rows instead of re-deriving every message.
 */
function materializeSharing(projection: SessionProjectionState, previous: RoomRuntime): PickyAgentSession | undefined {
  const session = materializeSessionProjection(projection);
  const before = previous.projection?.sections;
  const held = previous.session;
  if (!session || !before || !held) return session;
  if (before.messages === projection.sections.messages && held.messages) session.messages = held.messages;
  if (before.subagentRuns === projection.sections.subagentRuns && held.subagentRuns) session.subagentRuns = held.subagentRuns;
  return session;
}
