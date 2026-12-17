/**
 * Gateway state: hub, Host link, rooms, devices, push.
 *
 * The HTTP and WebSocket layers are thin on top of this. Everything that
 * decides *what* a phone may see or do lives here so it is reachable from tests
 * without opening a socket.
 */
import { AuditLog, type AuditAddress, type AuditEvent } from "./audit.js";
import { DeviceStore } from "./device-store.js";
import { ReachableClock, type ReachableClockOptions } from "./reachable-clock.js";
import { RevokedDevices } from "./revoked-devices.js";
import { DaemonPool } from "./daemon-pool.js";
import { HubLink, type HubConfig, type HubHost, type HubHello, type HubMessengerChannel, type HubMessengerConfig, type HubOverlay } from "./hub-link.js";
import { LocalOpenTokens } from "./local-open.js";
import { PublicAddress } from "./public-address.js";
import { mainRequestWithoutApp } from "./main-requests.js";
import { INGRESS_REFRESH_MS, IngressReader } from "./ingress.js";
import { LockoutTracker } from "./lockout.js";
import { CLOSE_REMOTE_LOCKED, REMOTE_LOCK_FEATURE, RemoteLockStore, type RemoteLockActor } from "./remote-lock.js";
import { MainConversation } from "./main-conversation.js";
import { PairingSession } from "./pairing.js";
import { PairingApprovals, type PairingApprovalEnd, type PairingApprovalRequest } from "./pairing-approval.js";
import { queryRepository, RepositoryClientError, runRepositoryRemote } from "./repository-client.js";
import { PushService } from "./push/push-service.js";
import {
  PushThrottle,
  badgeCount,
  diffRoomPushEvents,
  isMacInUse,
  isWithinMainReplyWindow,
  roomPushState,
  shouldNotifyDevice,
  shouldNotifyWhileMacInUse,
  type MacPresence,
  type RoomPushState,
} from "./push/triggers.js";
import { AlarmRingTracker, alarmLine, alertRoutes, NotificationChannelReader } from "./push/remote-alerts.js";
import { pushRoomId, type PushNotification } from "./push/push-copy.js";
import { UploadStore } from "./uploads.js";
import { MessengerService, type MessengerServiceDeps } from "./messenger/service.js";
import { WebBundleInfo } from "./web-bundle.js";
import { CommandDeduplicator } from "./command-dedupe.js";
import { OwnInboxPosts } from "./inbox-add.js";
import { GatewayDiagnostics, type ConnectionTally } from "./diagnostics.js";
import { FileReferenceCache } from "./file-reference-cache.js";
import type { FileAccessResult } from "./file-service.js";
import { mainAgentDisplayName } from "../domain/main-agent-name.js";
import { RepositoryFolders } from "./repository-folders.js";
import { ToolListAuditThrottle } from "./tool-history.js";
import { buildRoomList, diffRoomList, pickleArchivedState, type PublishedRoomList, type RoomListResult } from "./rooms.js";
import { REMOTE_OMITTED_FIELDS, remoteSnapshotProjection, remoteTransactionMutations } from "./remote-projection.js";
import { RoomBacklog, type RoomCursor } from "./room-backlog.js";
import { errorMessage, logGateway } from "./log.js";
import { dataPath, pruneOlderThan } from "./storage.js";
import { MAIN_ROOM_ID, REMOTE_CLIENT_IDLE_TIMEOUT_MS } from "../remote/constants.js";
import type { PickyAgentSession, PickySessionProjectionMutation } from "../protocol.js";
import type {
  RemoteAlarm,
  RemoteAutoRetry,
  RemoteGatewayDiagnostics,
  RemoteGatewayFeature,
  RemoteMacState,
  RemoteRoom,
  RemoteServerMessage,
} from "../remote/protocol.js";
import { HubMacPresenceSchema, type HubRequest } from "../remote/hub-protocol.js";
import type { RepositoryQuery } from "../host/repository/repository-types.js";
import type { CommandContext } from "./command-executor.js";
import type { FileReferenceSource } from "./file-references.js";
import { GATEWAY_LOOPBACK_HOST, type GatewayConfig } from "./config.js";
import type { PushFetch } from "./push/sender.js";
import type { InboxItemSummary } from "../domain/inbox.js";
import type { Alarm } from "../features/alarms/schema.js";

export const ROOM_REBUILD_DEBOUNCE_MS = 150;
const SESSION_WAIT_POLL_MS = 100;
/** How often expired uploads and stale `tmp/` files are swept while the gateway runs. */
export const MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000;
/** One warm-up hint per Pickle room within this window. */
export const WARM_HINT_INTERVAL_MS = 30_000;
/** A dictation recording lives seconds; anything this old was orphaned by a crash. */
export const TEMPORARY_FILE_MAX_AGE_MS = 60 * 60 * 1000;
/** How long the Mac gets to say whether someone is using it; after that the push goes out. */
export const MAC_PRESENCE_TIMEOUT_MS = 1_000;
/** One answer serves a burst of pushes, such as several Pickles finishing together. */
export const MAC_PRESENCE_CACHE_MS = 5_000;

/** What this gateway offers beyond the first protocol (`welcome.features`). */
export const GATEWAY_FEATURES: readonly RemoteGatewayFeature[] = ["main.new", "alarms", "push.mute", "diagnostics", "toolHistory", "inbox.add", "remoteLock"];

/** How a lock request ended: `already` locked, `unavailable` while an app that cannot turn it back on is connected, `webOff`. */
export type RemoteLockOutcome = "locked" | "lockedUnsaved" | "already" | "unavailable" | "webOff";

export interface ClientHandle {
  readonly deviceId: string;
  visible: boolean;
  locale?: string;
  readonly openRooms: Set<string>;
  /** When the phone last sent anything (epoch ms). Unset counts as heard from just now. */
  lastHeardAt?: number;
  /** Set when the phone's `hello` asked for `rooms.update` and was answered with a full `rooms`. */
  roomUpdates?: boolean;
  send: (message: RemoteServerMessage) => void;
  close: (code: number, reason: string) => void;
}

export interface GatewayCoreOptions {
  config: GatewayConfig;
  pushFetch?: PushFetch;
  /** How long the Mac has to answer a pairing request (`PAIRING_APPROVAL_TTL_MS`); tests shorten it. */
  pairingApprovalTtlMs?: number;
  /** How long an approved device can still be collected (`PAIRING_APPROVAL_CLAIM_MS`); tests shorten it. */
  pairingApprovalClaimMs?: number;
  /** Tests replace the messenger platforms (a fake Bot API) and the clock. */
  messenger?: Pick<MessengerServiceDeps, "adapterFactories" | "telegram" | "now" | "timing">;
  /** Tests drive the reachable clock (`reachable-clock.ts`) that the inactivity revocation counts on. */
  reachableClock?: Pick<ReachableClockOptions, "monotonicNow" | "maxStepMs">;
}

/**
 * A phone gone silent for `REMOTE_CLIENT_IDLE_TIMEOUT_MS` is not looking at anything, even before its
 * connection drops it: a network that died with the screen on leaves `visible` and the open rooms as
 * they were, and counting them would skip the room's push and clear the Mac's unread mark.
 */
function isHeardFrom(client: ClientHandle, nowMs = Date.now()): boolean {
  return client.lastHeardAt === undefined || nowMs - client.lastHeardAt < REMOTE_CLIENT_IDLE_TIMEOUT_MS;
}

function isLookingAt(client: ClientHandle, roomId: string): boolean {
  return client.visible && client.openRooms.has(roomId) && isHeardFrom(client);
}

export class GatewayCore {
  readonly config: GatewayConfig;
  readonly devices: DeviceStore;
  /** How long phones could have connected, over every run: what the inactivity revocation counts (decision 28). */
  readonly reachable: ReachableClock;
  /** Cookies of devices revoked for inactivity, so that phone is told why (`revoked-devices.ts`). */
  readonly revokedDevices: RevokedDevices;
  readonly pairing = new PairingSession();
  /** A right code waiting for the Mac's Connect (`pairing-approval.ts`). */
  readonly pairingApprovals: PairingApprovals;
  readonly lockout = new LockoutTracker();
  /** The entrance the user chose, which decides whether `CF-Connecting-IP` names the client (`ingress.ts`). */
  readonly ingress: IngressReader;
  readonly localOpen = new LocalOpenTokens();
  /** The port the gateway actually listens on (the config may say 0 for "any"). Set by the server. */
  boundPort = 0;
  readonly audit: AuditLog;
  /** The phone and web channel's emergency lock (`remote-lock.ts`). */
  readonly remoteLock: RemoteLockStore;
  readonly uploads: UploadStore;
  readonly push: PushService;
  readonly hub: HubLink;
  readonly daemons: DaemonPool;
  readonly main: MainConversation;
  /** Messenger channels (docs/remote-messenger-plan.md): Telegram today. */
  readonly messenger: MessengerService;
  /** The PWA build this gateway serves, sent in `welcome`. */
  readonly webBundle: WebBundleInfo;
  readonly clients = new Set<ClientHandle>();
  /** Per-device command history so a retry after a dropped socket is not a resend. */
  readonly dedupe = new CommandDeduplicator<unknown>();
  /** Items a phone put in to arrive now, whose arrival that phone is not pushed (`inbox-add.ts`). */
  private readonly ownInboxPosts = new OwnInboxPosts();
  /** Counters for the phone's "Connection diagnostics" (`diagnostics.ts`). */
  readonly diagnostics = new GatewayDiagnostics();
  /** What each room lets `/api/files/*` open, per state of its conversation. */
  readonly fileReferences = new FileReferenceCache();

  private rebuildTimer?: NodeJS.Timeout;
  private maintenanceTimer?: NodeJS.Timeout;
  private settingsTimer?: NodeJS.Timeout;
  private roomsResult: RoomListResult = { rooms: [], groups: [], folders: { pinned: [], recent: [] } };
  /** The list as connected phones have it: the last one published (a phone joining gets `roomsResult`, the same). */
  private publishedRooms?: PublishedRoomList;
  private lastRoomStates = new Map<string, RoomPushState>();
  private readonly throttle = new PushThrottle();
  private readonly lastMainSendAt = new Map<string, number>();
  private readonly mainUnread = new Set<string>();
  /** Pickles with a read on its way to their daemon, so a burst of rebuilds asks once. */
  private readonly markReadInFlight = new Set<string>();
  /** When each Pickle room last sent its sleeping child a warm-up hint, so a reconnect that re-opens every room hints once. */
  private readonly warmHintAt = new Map<string, number>();
  /** What phones were sent of each room since its last snapshot, so one that opens it again gets only what it missed. */
  private readonly backlog = new RoomBacklog();
  /** One audit line per device and room for a tool history sheet that keeps asking (`tool-history.ts`). */
  private readonly toolListAudit = new ToolListAuditThrottle();
  private macPresenceAnswer?: { askedAtMs: number; presence: Promise<MacPresence | undefined> };
  /** The app's last `hub.hello`, kept after it disconnects so the phone still sees the Mac's name. */
  private lastHello?: HubHello;
  /** Which New Pickle folders are git checkouts, for the sheet's worktree button. */
  private readonly repositoryFolders = new RepositoryFolders({
    onChange: () => this.scheduleRoomRebuild(),
    // Like the Mac, which looks when its picker opens: only while someone can see the sheet's list.
    active: () => [...this.clients].some((client) => client.visible && isHeardFrom(client)),
  });
  /** The phone's address for pairing links and the Web Push subject, with or without the app. */
  readonly publicAddress: PublicAddress;
  /** Where Pickle notifications go while the phone app and Telegram could both send them (`alertRoutes`). */
  readonly notificationChannel: NotificationChannelReader;
  /** The alarms ringing on the Mac, as the phones' room lists show them. */
  private ringingAlarms: RemoteAlarm[] = [];
  private readonly alarmRings = new AlarmRingTracker();

  constructor(options: GatewayCoreOptions) {
    this.config = options.config;
    this.pairingApprovals = new PairingApprovals(
      {
        onEnded: (request, end) => this.pairingApprovalEnded(request, end),
        onLapsed: (request, paired) => void this.dropUncollectedDevice(request, paired.device.id),
        addDevice: async (request) => await this.addPairedDevice(request.deviceName, request.local, request.clientIp, {
          via: "macApproval",
          browser: request.browser,
          ...(request.ingress ? { ingress: request.ingress } : {}),
        }),
      },
      {
        ...(options.pairingApprovalTtlMs !== undefined ? { ttlMs: options.pairingApprovalTtlMs } : {}),
        ...(options.pairingApprovalClaimMs !== undefined ? { claimMs: options.pairingApprovalClaimMs } : {}),
      },
    );
    this.reachable = new ReachableClock({
      dataDir: this.config.dataDir,
      // A phone can connect only while the web channel is on and not locked; the gateway not running is not counted at all.
      reachable: () => this.config.webEnabled && !this.remoteLock.locked,
      ...options.reachableClock,
    });
    this.devices = new DeviceStore(this.config.dataDir, () => this.reachable.now());
    this.revokedDevices = new RevokedDevices(this.config.dataDir);
    this.ingress = IngressReader.forAppSupport(this.config.appSupportDir);
    this.notificationChannel = NotificationChannelReader.forAppSupport(this.config.appSupportDir);
    this.audit = new AuditLog(this.config.dataDir);
    this.remoteLock = new RemoteLockStore(this.config.dataDir);
    this.uploads = new UploadStore(this.config.dataDir);
    this.webBundle = new WebBundleInfo(this.config.webRoot);
    this.push = new PushService({
      dataDir: this.config.dataDir,
      devices: this.devices,
      ...(options.pushFetch ? { fetchImpl: options.pushFetch } : {}),
      paused: () => this.remoteLock.locked,
    });
    this.main = new MainConversation({
      onMessage: (message) => {
        this.broadcast({ type: "main.message", message });
        if (message.role === "assistant") this.notifyMainReply();
        this.scheduleRoomRebuild();
      },
      onActivity: (activity, busy) => {
        this.broadcast({ type: "main.activity", ...(activity ? { activity } : {}), busy });
        this.scheduleRoomRebuild();
      },
      onQuestion: (request) => {
        this.broadcast({ type: "main.question", ...(request ? { request } : {}) });
        this.scheduleRoomRebuild();
      },
      onStateReplaced: (state) => {
        this.broadcast({ type: "main.state", state });
        this.scheduleRoomRebuild();
      },
      onTasks: (view) => {
        this.broadcast({ type: "main.tasks", tasks: view.tasks, decisions: view.decisions });
        this.scheduleRoomRebuild();
      },
    });
    this.publicAddress = new PublicAddress({
      dataDir: this.config.dataDir,
      ...(this.config.hostStateFile ? { hostStateFile: this.config.hostStateFile } : {}),
      hubConnected: () => this.hub.connected,
      // With the web off there is no app for a push to open (every route is 404), so Web Push stays off too.
      onChange: (publicUrl) => this.push.setSubject(this.config.webEnabled ? publicUrl : undefined),
    });
    this.hub = new HubLink(this.hubListener());
    this.daemons = new DaemonPool(this.daemonListener());
    this.messenger = new MessengerService({
      dataDir: this.config.dataDir,
      audit: this.audit,
      hubConnected: () => this.mainReachable(),
      remoteLocked: () => this.remoteLock.locked,
      lockRemote: (channel, userId) => this.lockRemote({ kind: "messenger", channel, userId }),
      hostConnected: () => this.daemons.host() !== undefined,
      hubRequest: (deviceId, request) => this.mainRequest(deviceId, request),
      pendingMainQuestion: () => this.main.pendingQuestionRequest,
      mainAgentName: () => this.mainRoomTitle(),
      rooms: () => this.roomsResult.rooms,
      macPresence: () => this.macPresence(),
      notificationsRoutedHere: () => this.alertRoutes().messenger,
      saveUpload: async (bytes, name, mime) => {
        const saved = await this.uploads.save(bytes, name, mime);
        const path = await this.uploads.pathFor(saved.uploadId);
        if (!path) throw new Error("upload vanished");
        return { path };
      },
      publishStatus: (status) => {
        if (this.hub.connected) this.hub.send({ type: "gateway.messenger.status", status });
      },
      onMainSend: () => this.main.markTurnStarted(),
      onMainSettled: () => this.main.markTurnSettled(),
      ...options.messenger,
    });
  }

  async start(): Promise<void> {
    // First: a locked channel must not let a request through while the rest loads.
    await this.remoteLock.load();
    await this.reachable.load();
    await this.devices.load();
    await this.revokedDevices.load();
    this.reachable.start();
    this.watchSettings();
    await this.push.init();
    await this.publicAddress.start();
    // A gateway the Host started links to that Host itself, so Pickles stay reachable with no app connected.
    if (this.config.host) this.daemons.setHost(this.config.host);
    await this.messenger.start();
    await this.runMaintenance();
    if (!this.maintenanceTimer) {
      this.maintenanceTimer = setInterval(() => void this.runMaintenance(), MAINTENANCE_INTERVAL_MS);
      this.maintenanceTimer.unref();
    }
  }

  /**
   * Sweeps expired uploads, orphaned `tmp/` files, stale lockout entries, devices unused for 90 days of reachable time, and
   * revoked cookies past their memory. Never throws: housekeeping must not take the gateway down.
   */
  async runMaintenance(now = Date.now()): Promise<void> {
    // A hint older than its interval no longer throttles anything, so the room's entry is not worth keeping.
    for (const [sessionId, hintedAt] of this.warmHintAt) if (now - hintedAt >= WARM_HINT_INTERVAL_MS) this.warmHintAt.delete(sessionId);
    this.lockout.prune(now);
    logGateway("gateway diagnostics", this.diagnostics.summary(this.diagnosticsFacts()));
    await this.retryRemoteLockSave().catch(() => {});
    await this.revokeInactiveDevices(now).catch(() => {});
    await this.revokedDevices.pruneExpired(now).catch(() => {});
    // Each device's earliest revocation time is a wall-clock estimate that moves while the Mac is off or locked.
    this.publishDevices();
    await this.uploads.pruneExpired(now).catch(() => 0);
    await pruneOlderThan(dataPath(this.config.dataDir, "tmp"), TEMPORARY_FILE_MAX_AGE_MS, now).catch(() => 0);
  }

  stop(): void {
    this.pairingApprovals.dispose();
    // `GatewayServer.stop` writes the reachable time first; this only stops its timer.
    this.reachable.halt();
    if (this.settingsTimer) clearInterval(this.settingsTimer);
    this.settingsTimer = undefined;
    void this.messenger.stop();
    this.repositoryFolders.stop();
    if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
    this.maintenanceTimer = undefined;
    this.publicAddress.stop();
    this.daemons.stop();
    for (const client of this.clients) client.close(1001, "gateway shutting down");
    this.clients.clear();
  }

  /* --------------------------------------------------------------- */
  /* Clients                                                          */
  /* --------------------------------------------------------------- */

  addClient(client: ClientHandle): void {
    this.clients.add(client);
  }

  removeClient(client: ClientHandle): void {
    this.clients.delete(client);
  }

  broadcast(message: RemoteServerMessage): void {
    for (const client of this.clients) client.send(message);
  }

  clientsFor(deviceId: string): ClientHandle[] {
    return [...this.clients].filter((client) => client.deviceId === deviceId);
  }

  /**
   * The Mac as a phone sees it. With the app connected, as before. With the app closed and the Host's own link up (a
   * gateway the Host started), Pickles still work: `connected` stays true, `app` is false, and dictation says why it is
   * off. The last name and version the app gave stay, so the phone still knows which Mac it is.
   */
  macState(): RemoteMacState {
    const hello = this.hub.hello ?? (this.config.host ? this.lastHello : undefined);
    const app = this.hub.connected;
    const connected = app || this.pickleLinkUp();
    return {
      connected,
      app,
      ...(hello?.macName ? { name: hello.macName } : {}),
      ...(hello?.appVersion ? { appVersion: hello.appVersion } : {}),
      ...(this.ingress.allowsWebVaultAlways() ? { vaultAlwaysAllow: true } : {}),
      dictation: app
        ? this.hub.config?.dictation ?? { available: false, reason: "macUnavailable" }
        : { available: false, reason: connected ? "appClosed" : "macUnavailable" },
    };
  }

  /** Room commands can reach the Mac: through the app's hub, or through the Host link of a gateway the Host started. */
  private pickleLinkUp(): boolean {
    return this.config.host !== undefined && this.daemons.host() !== undefined;
  }

  /**
   * The main conversation's requests: to Picky.app's hub while it is connected; with the app closed and the Host that started
   * this gateway linked, straight to the primary through that Host, without screen context (`main-requests.ts`).
   */
  mainRequest(deviceId: string | undefined, request: HubRequest): Promise<unknown> {
    const host = this.config.host ? this.daemons.host() : undefined;
    if (this.hub.connected || !host) return this.hub.request(deviceId, request);
    return mainRequestWithoutApp(host, request);
  }

  /** Whether the main conversation can be reached now (dictation still needs the app). */
  mainReachable(): boolean {
    return this.hub.connected || this.pickleLinkUp();
  }

  /** Whether commands for Pickle rooms can go out now. */
  roomsReachable(): boolean {
    return this.hub.connected || this.pickleLinkUp();
  }

  rooms(): RoomListResult {
    return this.roomsResult;
  }

  /**
   * The one place the main room's name comes from: the latest `hub.config`, or "Picky" before the
   * Mac has said anything. The last name survives a Mac disconnect on purpose.
   */
  mainRoomTitle(): string {
    return mainAgentDisplayName(this.hub.config?.mainAgentDisplayName);
  }

  roomTitle(roomId: string): string {
    if (roomId === MAIN_ROOM_ID) return this.mainRoomTitle();
    return this.roomsResult.rooms.find((room) => room.id === roomId)?.title ?? roomId;
  }

  session(sessionId: string): PickyAgentSession | undefined {
    return this.daemons.projection(sessionId);
  }

  /** What a room has mentioned, for `/api/files/*`. The Picky room has no projection of its own. */
  fileReferenceSource(roomId: string): FileReferenceSource | undefined {
    if (roomId === MAIN_ROOM_ID) return this.main.fileReferences();
    return this.session(roomId);
  }

  /**
   * Whether a room's conversation lets the phone open `requestedPath`, judged against the room as it is now
   * (`file-reference-cache.ts`). Undefined when the room is not known.
   */
  async resolveRoomFile(roomId: string, requestedPath: string): Promise<FileAccessResult | undefined> {
    const version = roomId === MAIN_ROOM_ID ? `main:${this.main.fileReferenceVersion()}` : this.daemons.entry(roomId)?.contentVersion;
    if (version === undefined) return undefined;
    return await this.fileReferences.resolve(roomId, String(version), () => this.fileReferenceSource(roomId), requestedPath);
  }

  /** The gateway's counters for a phone's diagnostics; `self` marks the connection that asked. */
  diagnosticsReport(self?: ConnectionTally): RemoteGatewayDiagnostics {
    return this.diagnostics.report(self, this.diagnosticsFacts());
  }

  private diagnosticsFacts(): { projections: number; rooms: number; fileReferenceIndexes: number } {
    return { projections: this.daemons.sessionIds().length, rooms: this.roomsResult.rooms.length, fileReferenceIndexes: this.fileReferences.builds };
  }

  /* --------------------------------------------------------------- */
  /* Rooms                                                            */
  /* --------------------------------------------------------------- */

  scheduleRoomRebuild(): void {
    if (this.rebuildTimer) return;
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = undefined;
      this.rebuildRooms();
    }, ROOM_REBUILD_DEBOUNCE_MS);
    this.rebuildTimer.unref?.();
  }

  rebuildRooms(): void {
    const started = performance.now();
    const sessions = new Map<string, PickyAgentSession>();
    for (const sessionId of this.daemons.sessionIds()) {
      const session = this.daemons.projection(sessionId);
      if (session) sessions.set(sessionId, session);
    }
    const mainState = this.main.state();
    const questionPrompt = mainState.pendingQuestion?.prompt ?? mainState.pendingQuestion?.title;
    const lastAssistantText = this.main.lastAssistantText();
    const mainUpdatedAt = this.main.lastUpdatedAt();
    const hostLayout = this.daemons.dockLayout();
    const hostFolders = this.daemons.pickleFolders();
    this.roomsResult = buildRoomList({
      sessions,
      ...(this.hub.overlay ? { overlay: this.hub.overlay } : {}),
      ...(hostLayout ? { hostLayout } : {}),
      ...(hostFolders ? { hostFolders } : {}),
      isRepository: (cwd) => this.repositoryFolders.isRepository(cwd),
      main: {
        title: this.mainRoomTitle(),
        busy: this.main.busy,
        pendingQuestion: this.main.hasPendingQuestion,
        pendingDecision: this.main.hasPendingDecision,
        ...(questionPrompt ? { questionPrompt } : {}),
        ...(lastAssistantText ? { lastAssistantText } : {}),
        ...(mainUpdatedAt ? { updatedAt: mainUpdatedAt } : {}),
        unread: this.mainUnread.size > 0,
        backgroundTasks: this.main.activeTaskCount,
      },
    });
    this.publishRooms();
    void this.evaluatePush(this.roomsResult.rooms);
    this.markViewedRoomsRead();
    this.diagnostics.recordRoomRebuild(performance.now() - started);
  }

  /**
   * Sends phones what the rebuild changed. A rebuild follows every projection frame of any Pickle,
   * a log line included, and the full list (archive included) is hundreds of KB, so an unchanged list
   * is not sent at all, and a phone that applies `rooms.update` gets only the rooms that changed.
   */
  private publishRooms(): void {
    const { change, published } = diffRoomList(this.publishedRooms, this.roomsResult);
    this.publishedRooms = published;
    if (change.kind === "unchanged") return;
    const full: RemoteServerMessage = { type: "rooms", ...this.roomsResult };
    const update: RemoteServerMessage | undefined = change.kind === "rooms" ? { type: "rooms.update", rooms: change.rooms } : undefined;
    for (const client of this.clients) client.send(update && client.roomUpdates ? update : full);
  }

  /**
   * A Pickle a phone is looking at has been read, the way an open HUD card is:
   * clear its unread mark on the daemon that owns it. Runs when the room opens,
   * when the list marks it unread while it is on screen, and when the app comes
   * back to the foreground with the room still open. Like every room command,
   * it waits while the Mac hub is disconnected.
   */
  markViewedRoomsRead(): void {
    for (const room of this.roomsResult.rooms) {
      if (!room.unread || room.id === MAIN_ROOM_ID || this.markReadInFlight.has(room.id)) continue;
      const viewer = [...this.clients].find((client) => isLookingAt(client, room.id));
      const owner = this.daemons.host();
      if (!viewer || !owner || !this.roomsReachable()) continue;
      this.markReadInFlight.add(room.id);
      void owner.send({ type: "markSessionRead", sessionId: room.id })
        .catch((error: unknown) => logGateway("mark read failed", { sessionId: room.id, error: errorMessage(error) }))
        .finally(() => this.markReadInFlight.delete(room.id));
    }
  }

  /**
   * A phone opening a Pickle's room is about to use it: tell the Host so a sleeping child starts now instead of
   * on the first command. A hint only, at most one per room per `WARM_HINT_INTERVAL_MS`; a failure (an older Host
   * answers "Unknown command", the Mac may be offline) is logged and never shown. An archived Pickle gets none,
   * and neither does one whose state is not known yet: an archived Pickle's child is never idle-released, so a
   * wrongly sent hint would keep it running until the app quits.
   */
  private warmRoom(sessionId: string): void {
    const owner = this.daemons.host();
    if (sessionId === MAIN_ROOM_ID || !owner || !this.roomsReachable()) return;
    if (pickleArchivedState(sessionId, this.daemons.projection(sessionId), this.hub.overlay) !== false) return;
    const now = Date.now();
    const last = this.warmHintAt.get(sessionId);
    if (last !== undefined && now - last < WARM_HINT_INTERVAL_MS) return;
    this.warmHintAt.set(sessionId, now);
    void owner.send({ type: "warmSession", sessionId })
      .catch((error: unknown) => logGateway("warm session failed", { sessionId, error: errorMessage(error) }));
  }

  /* --------------------------------------------------------------- */
  /* Push                                                             */
  /* --------------------------------------------------------------- */

  private async evaluatePush(rooms: readonly RemoteRoom[]): Promise<void> {
    const states = rooms.map(roomPushState);
    const events = diffRoomPushEvents(this.lastRoomStates, states);
    this.lastRoomStates = new Map(states.map((state) => [state.id, state]));
    this.messenger.notifyRoomEvents(events);
    if (!this.push.enabled || events.length === 0) return;

    const badge = badgeCount(states);
    const toWeb = this.alertRoutes().web;
    for (const event of events) {
      // A messenger tells Pickle events only: the Picky room's question goes to the phone whatever the user chose.
      if (!toWeb && event.roomId !== MAIN_ROOM_ID) continue;
      if (!this.throttle.allow(event.roomId)) continue;
      const deviceIds = event.roomId === MAIN_ROOM_ID ? this.devicesToNotify(event.roomId) : await this.pickleDevicesToNotify(event.roomId);
      this.sendPush(deviceIds, { ...event, badge });
    }
  }

  /**
   * Which channels send a Pickle notification now (Pickle events, inbox items, alarms: what both channels tell): the user's
   * choice in the Mac's remote access settings, which only counts while the phone app and a messenger could both send it.
   */
  alertRoutes(): { web: boolean; messenger: boolean } {
    const web = this.push.enabled && this.devices.list().some((device) => device.pushSubscriptions.length > 0);
    return alertRoutes(this.notificationChannel.current(), { web, messenger: this.messenger.sendsNotifications() });
  }

  /** Sends one push to these devices, minus the ones that turned its room off, off the caller's path. */
  private sendPush(deviceIds: readonly string[], notification: PushNotification): void {
    const roomId = pushRoomId(notification);
    const targets = roomId === undefined ? deviceIds : deviceIds.filter((deviceId) => !this.devices.get(deviceId)?.mutedRoomIds?.includes(roomId));
    if (targets.length === 0) return;
    void this.push.notify(targets, notification).catch((error: unknown) => {
      logGateway("push notify failed", { kind: notification.kind, ...(roomId ? { roomId } : {}), error: errorMessage(error) });
      return 0;
    });
  }

  /**
   * An inbox item arrived (`inboxItemArrived` from the Host link): every messenger channel, and the phones with its title only,
   * under the rule Pickle pushes follow while someone uses the Mac, as Telegram's `notifyInboxArrival` does. A press opens the
   * Picky room, which can read it.
   */
  async handleInboxArrival(item: InboxItemSummary): Promise<void> {
    this.messenger.notifyInboxArrival(item);
    // A phone that just put the item in (to arrive now) was told "added"; the other devices are told as for any item. Only a
    // phone's item can be one, so an item from anywhere else never waits for the phone's posts on their way.
    const poster = item.source.kind === "remote" ? await this.ownInboxPosts.posterOf(item.id) : undefined;
    if (!this.push.enabled || !this.alertRoutes().web) return;
    // A device that turned inbox pushes off (phone settings) is not told; the others and messengers are.
    const subscribed = this.devices.list().filter((device) => device.pushSubscriptions.length > 0 && device.id !== poster && device.pushInbox !== false);
    const deviceIds = await this.devicesOutsideMacUse(subscribed.map((device) => device.id));
    this.sendPush(deviceIds, { kind: "inbox", itemId: item.id, title: item.title, badge: badgeCount([...this.lastRoomStates.values()]) });
  }

  /**
   * The Host's alarm list (`alarmsUpdated` from the Host link): phones get the ringing ones for their room list, and each alarm
   * that just started ringing is pushed once, under the same rules as Telegram (`AlarmRingTracker`, the Mac-in-use rule).
   */
  async handleAlarms(alarms: readonly Alarm[]): Promise<void> {
    this.messenger.notifyAlarms(alarms);
    const ringing = alarms
      .filter((alarm) => alarm.state === "ringing" && alarm.firedAt !== undefined)
      .map((alarm): RemoteAlarm => ({ id: alarm.id, message: alarm.message, ...(alarm.label ? { label: alarm.label } : {}), firedAt: alarm.firedAt ?? "" }));
    if (JSON.stringify(ringing) !== JSON.stringify(this.ringingAlarms)) {
      this.ringingAlarms = ringing;
      this.broadcast({ type: "alarms", alarms: ringing });
    }
    const fresh = this.alarmRings.fresh(alarms, Date.now());
    if (fresh.length === 0 || !this.push.enabled || !this.alertRoutes().web) return;
    // A device that turned alarm pushes off (phone settings) is not told; the room list's alarm row still shows the ring.
    const subscribed = this.devices.list().filter((device) => device.pushSubscriptions.length > 0 && device.pushAlarms !== false);
    const deviceIds = await this.devicesOutsideMacUse(subscribed.map((device) => device.id));
    const badge = badgeCount([...this.lastRoomStates.values()]);
    for (const alarm of fresh) this.sendPush(deviceIds, { kind: "alarm", alarmId: alarm.id, text: alarmLine(alarm), badge });
  }

  /** The alarms ringing now, for a phone that just said `hello`. */
  alarms(): RemoteAlarm[] {
    return this.ringingAlarms;
  }

  /** Not routed (`alertRoutes`): a messenger never tells a reply to a request the phone sent, so only the phone can. */
  private notifyMainReply(): void {
    if (!this.push.enabled) return;
    const badge = badgeCount([...this.lastRoomStates.values()]);
    const deviceIds = this.devicesToNotify(MAIN_ROOM_ID)
      .filter((deviceId) => isWithinMainReplyWindow(this.lastMainSendAt.get(deviceId)));
    for (const deviceId of deviceIds) this.mainUnread.add(deviceId);
    if (deviceIds.length === 0 || !this.throttle.allow(MAIN_ROOM_ID)) return;
    this.sendPush(deviceIds, { roomId: MAIN_ROOM_ID, roomTitle: this.mainRoomTitle(), kind: "reply", badge });
  }

  /**
   * `devicesToNotify`, minus the devices that keep Pickle pushes off while someone uses the Mac,
   * whose dock already shows the Pickle. The main room is not filtered: its questions and replies
   * often follow a request sent from the phone, which the Mac deliberately does not show.
   */
  private async pickleDevicesToNotify(roomId: string): Promise<string[]> {
    return this.devicesOutsideMacUse(this.devicesToNotify(roomId));
  }

  /** These devices, minus the ones that keep pushes off while someone uses the Mac (`shouldNotifyWhileMacInUse`) when someone does. */
  private async devicesOutsideMacUse(deviceIds: readonly string[]): Promise<string[]> {
    const preference = (deviceId: string) => this.devices.get(deviceId)?.pushWhileMacInUse;
    if (deviceIds.every((deviceId) => preference(deviceId) === true)) return [...deviceIds];
    const macInUse = isMacInUse(await this.macPresence());
    return deviceIds.filter((deviceId) => shouldNotifyWhileMacInUse({ pushWhileMacInUse: preference(deviceId), macInUse }));
  }

  /**
   * Asks the hub whether someone is using the Mac (`mac.presence`). A missing hub, a failure or no
   * answer within `MAC_PRESENCE_TIMEOUT_MS` is undefined, which counts as nobody, so a push is
   * never lost to a slow Mac.
   */
  private macPresence(nowMs = Date.now()): Promise<MacPresence | undefined> {
    const held = this.macPresenceAnswer;
    if (held && nowMs - held.askedAtMs < MAC_PRESENCE_CACHE_MS) return held.presence;
    const presence = this.hub.connected
      ? this.hub.request(undefined, { type: "mac.presence" }, MAC_PRESENCE_TIMEOUT_MS)
        .then((data) => HubMacPresenceSchema.safeParse(data).data)
        .catch((error: unknown) => {
          logGateway("mac presence unavailable", { error: errorMessage(error) });
          return undefined;
        })
      : Promise.resolve(undefined);
    this.macPresenceAnswer = { askedAtMs: nowMs, presence };
    return presence;
  }

  /** Every paired device except the ones already looking at that room. */
  private devicesToNotify(roomId: string): string[] {
    return this.devices.list()
      .filter((device) => device.pushSubscriptions.length > 0)
      .filter((device) => this.clientsFor(device.id).every((client) => shouldNotifyDevice({
        visible: client.visible && isHeardFrom(client),
        ...(client.openRooms.has(roomId) ? { viewingRoomId: roomId } : {}),
        roomId,
      })))
      .map((device) => device.id);
  }

  /** Turns a device's pushes for one room off or on, and tells that device's open pages. */
  async setRoomMuted(deviceId: string, roomId: string, muted: boolean): Promise<void> {
    await this.devices.setRoomMuted(deviceId, roomId, muted);
    this.publishMutedRooms(deviceId);
  }

  mutedRooms(deviceId: string): string[] {
    return [...(this.devices.get(deviceId)?.mutedRoomIds ?? [])];
  }

  private publishMutedRooms(deviceId: string): void {
    const roomIds = this.mutedRooms(deviceId);
    for (const client of this.clientsFor(deviceId)) client.send({ type: "push.muted", roomIds });
  }

  /**
   * The Host says a Pickle was deleted: it leaves every device's muted list. A Pickle a bootstrap leaves out keeps its place (it
   * may come back after a Host restart); the per-device cap bounds what is left over.
   */
  async forgetRoom(roomId: string): Promise<void> {
    const changed = await this.devices.forgetMutedRoom(roomId).catch((error: unknown) => {
      logGateway("muted room cleanup failed", { roomId, error: errorMessage(error) });
      return [];
    });
    for (const deviceId of changed) this.publishMutedRooms(deviceId);
  }

  markRoomViewed(deviceId: string, roomId: string): void {
    if (roomId === MAIN_ROOM_ID) this.mainUnread.delete(deviceId);
  }

  /* --------------------------------------------------------------- */
  /* Commands                                                         */
  /* --------------------------------------------------------------- */

  /** `address`: where the device's connection came from, which its audit lines carry. */
  commandContext(address?: AuditAddress): CommandContext {
    return {
      hubConnected: this.mainReachable(),
      roomsReachable: this.roomsReachable(),
      hubRequest: (deviceId: string, request: HubRequest) => this.mainRequest(deviceId, request),
      daemon: () => this.daemons.host(),
      resolveUploads: (uploadIds: readonly string[]) => this.uploads.resolveAll(uploadIds),
      waitForSession: (sessionId: string, timeoutMs: number) => this.waitForSession(sessionId, timeoutMs),
      forgetSession: (sessionId: string) => this.daemons.forgetSession(sessionId),
      pickleArchivedState: (sessionId: string) => pickleArchivedState(sessionId, this.daemons.projection(sessionId), this.hub.overlay),
      listedFolder: (cwd: string, pinned: boolean) => {
        const { folders } = this.roomsResult;
        if (folders.pinnable !== true) return false;
        return pinned ? folders.recent.includes(cwd) || (folders.frequent ?? []).includes(cwd) : folders.pinned.includes(cwd);
      },
      sessionFolder: (sessionId: string) => {
        const session = this.daemons.projection(sessionId);
        return session ? { ...(session.cwd ? { cwd: session.cwd } : {}) } : undefined;
      },
      sessionProjection: (sessionId: string) => this.daemons.projection(sessionId),
      sessionToolsComplete: (sessionId: string) => this.daemons.entry(sessionId)?.toolsComplete !== false,
      recordsToolListQuery: (deviceId: string, sessionId: string) => this.toolListAudit.shouldRecord(deviceId, sessionId),
      pendingQuestion: (sessionId: string | undefined) =>
        sessionId === undefined ? this.main.pendingQuestionRequest : this.daemons.projection(sessionId)?.pendingExtensionUiRequest,
      // Read fresh, like a pairing decision: a switch turned off a moment ago holds for this answer.
      webVaultAlwaysAllow: () => {
        this.ingress.refreshNow();
        return this.ingress.allowsWebVaultAlways();
      },
      queryRepository: (cwd: string, query: RepositoryQuery) => {
        const host = this.daemons.host();
        if (!host) return Promise.reject(new RepositoryClientError("macOffline", "Picky on the Mac is not reachable right now."));
        return queryRepository(host, cwd, query);
      },
      runRepositoryRemote: (cwd: string, action: "push" | "pull") => {
        const host = this.daemons.host();
        if (!host) return Promise.reject(new RepositoryClientError("macOffline", "Picky on the Mac is not reachable right now."));
        return runRepositoryRemote(host, cwd, action);
      },
      audit: address ? this.audit.forAddress(address) : this.audit,
      // What Telegram's `/new` waits for, its own channel's work included (a voice memo still being transcribed would land in the new conversation).
      mainConversationBusy: () => this.main.busy || this.main.hasPendingQuestion || this.messenger.workUnderWay(),
      setRoomMuted: (deviceId: string, roomId: string, muted: boolean) => this.setRoomMuted(deviceId, roomId, muted),
      deviceName: (deviceId: string) => this.devices.get(deviceId)?.name,
      onInboxPost: (deviceId: string, itemId: Promise<string | undefined>) => this.ownInboxPosts.track(deviceId, itemId),
      onMainSend: (deviceId: string) => {
        this.lastMainSendAt.set(deviceId, Date.now());
        this.main.markTurnStarted();
      },
      onMainSettled: () => this.main.markTurnSettled(),
    };
  }

  private async waitForSession(sessionId: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.daemons.entry(sessionId)) return true;
      await new Promise((resolve) => setTimeout(resolve, SESSION_WAIT_POLL_MS));
    }
    return this.daemons.entry(sessionId) !== undefined;
  }

  /* --------------------------------------------------------------- */
  /* Devices                                                          */
  /* --------------------------------------------------------------- */

  async revokeDevice(deviceId: string, by: "hub" | "device" | "inactivity" | "unclaimed"): Promise<boolean> {
    const device = by === "inactivity" ? this.devices.get(deviceId) : undefined;
    const lastSeenAt = device?.lastSeenAt ?? device?.createdAt;
    const removed = await this.devices.remove(deviceId);
    if (!removed) return false;
    // That phone, opening the app with its old cookie, is told why (`/api/me`). A device removed on the Mac is not remembered.
    if (device) await this.revokedDevices.remember(device.tokenHash, "inactivity", new Date()).catch(() => {});
    this.audit.record({ action: "device.revoke", deviceId, by, ...(lastSeenAt ? { lastSeenAt } : {}) });
    for (const client of this.clientsFor(deviceId)) {
      client.send({ type: "revoked" });
      client.close(4401, "device revoked");
    }
    this.lastMainSendAt.delete(deviceId);
    this.publishDevices();
    return true;
  }

  /**
   * Revokes every device not seen for `DEVICE_INACTIVITY_REVOKE_MS` of reachable time (`reachable-clock.ts`), the way the
   * Mac's "remove" does. A device with a socket open right now is in use, whatever its last `hello` says: it stays, and
   * counts as seen now, because it is seen only on `hello` and a connection that outlived the window would otherwise be
   * revoked at the first sweep after it closes. A device stored by a build before the reachable clock gets its starting
   * point first (`adoptReachableClock`).
   */
  async revokeInactiveDevices(now = Date.now()): Promise<void> {
    await this.devices.adoptReachableClock(now);
    for (const device of this.devices.inactive()) {
      if (this.clientsFor(device.id).length > 0) {
        await this.devices.markSeen(device.id, new Date(now));
        continue;
      }
      await this.revokeDevice(device.id, "inactivity");
    }
  }

  /** A socket of this device opened: its last address, and an audit line when the address is new for it. */
  async deviceConnected(deviceId: string, address: AuditAddress): Promise<void> {
    const isNew = await this.devices.noteAddress(deviceId, address.ip, address.ingress).catch(() => false);
    const device = this.devices.get(deviceId);
    if (isNew && device) this.audit.record({ action: "device.newAddress", deviceId, deviceName: device.name, ip: address.ip, ...(address.ingress ? { ingress: address.ingress } : {}) });
  }

  publishDevices(): void {
    if (!this.hub.connected) return;
    const online = new Set([...this.clients].map((client) => client.deviceId));
    this.hub.send({ type: "gateway.devices", devices: this.devices.hubDevices(online) });
  }

  /**
   * The settings the phone's screen follows while it is open: today whether a Vault approval may be answered "Always allow"
   * from the web (`remoteAccess.webVaultAlwaysAllow`). Read with the entrance (at most every `INGRESS_REFRESH_MS`); a change
   * reaches every open page as a new `mac` state.
   */
  private watchSettings(): void {
    if (this.settingsTimer) return;
    let known = this.ingress.allowsWebVaultAlways();
    this.settingsTimer = setInterval(() => {
      const now = this.ingress.allowsWebVaultAlways();
      if (now === known) return;
      known = now;
      this.broadcast({ type: "mac", mac: this.macState() });
    }, INGRESS_REFRESH_MS);
    this.settingsTimer.unref();
  }

  /* --------------------------------------------------------------- */
  /* Emergency lock (remote-lock.ts)                                  */
  /* --------------------------------------------------------------- */

  /**
   * Locks the phone and web channel for everyone: every device's sockets close (`CLOSE_REMOTE_LOCKED`), `/api` answers
   * `remoteLocked`, pairing stops, and pushes stop after one notice to the other devices. Devices stay paired. Refused while
   * an app that cannot turn it back on is connected (it said `hello` without `remoteLock`): a lock nobody can lift must not
   * happen. With no app connected it locks; the next app is this gateway's own build or newer.
   */
  async lockRemote(by: RemoteLockActor): Promise<RemoteLockOutcome> {
    const who = lockAuditFields(by);
    if (!this.config.webEnabled) {
      this.audit.record({ ...who, refused: "webOff" });
      return "webOff";
    }
    if (this.remoteLock.locked) return "already";
    if (this.hub.hello && !this.hub.supports(REMOTE_LOCK_FEATURE)) {
      this.audit.record({ ...who, refused: "unavailable" });
      return "unavailable";
    }
    // The reachable clock counts up to this moment as reachable, and nothing while locked.
    this.reachable.tick();
    const { changed, saved } = await this.remoteLock.lock(by);
    this.reachable.tick();
    if (!changed) return "already";
    this.audit.record(who);
    // It holds in memory; a restart before the file is written would lift it, so whoever locked and the Mac are told.
    if (!saved) this.recordUnsavedLock();
    // A code on the Mac's screen, or a request waiting there, ends: a locked channel takes no new device.
    const codeShowing = this.pairing.isActive();
    this.pairingApprovals.cancel();
    this.pairing.cancel();
    if (codeShowing) this.hub.send({ type: "gateway.pairing.ended", reason: "cancelled" });
    const locker = by.kind === "device" ? by.deviceId : undefined;
    const others = this.devices.list().filter((device) => device.pushSubscriptions.length > 0 && device.id !== locker).map((device) => device.id);
    if (others.length > 0) this.sendPush(others, { kind: "remoteLocked", badge: badgeCount([...this.lastRoomStates.values()]) });
    if (by.kind !== "messenger") this.messenger.notifyRemoteLocked();
    for (const client of [...this.clients]) {
      client.send({ type: "remoteLocked" });
      client.close(CLOSE_REMOTE_LOCKED, "remote access locked");
    }
    this.publishRemoteLock();
    return saved ? "locked" : "lockedUnsaved";
  }

  private recordUnsavedLock(): void {
    logGateway("remote lock state not saved", { locked: this.remoteLock.locked });
    this.audit.record({ action: "remote.lock.unsaved", locked: this.remoteLock.locked });
  }

  /** Writes a lock state that could not be written before (maintenance, the Mac connecting); tells the Mac once it is. */
  async retryRemoteLockSave(): Promise<void> {
    if (!this.remoteLock.unsaved) return;
    if (await this.remoteLock.retrySave()) this.publishRemoteLock();
  }

  /** "Turn back on" from the Mac (`hub.remoteLock.release`): the only way back, and devices carry on with their cookies. */
  async releaseRemoteLock(): Promise<void> {
    this.reachable.tick();
    const { changed, saved } = await this.remoteLock.release();
    this.reachable.tick();
    if (changed) this.audit.record({ action: "remote.unlock", by: "hub" });
    // Open now; a restart before the file is written would lock it again, which the Mac is told.
    if (changed && !saved) this.recordUnsavedLock();
    this.publishRemoteLock();
  }

  publishRemoteLock(): void {
    if (!this.hub.connected) return;
    const { locked, lockedAt, by, unreadable } = this.remoteLock.state;
    this.hub.send({
      type: "gateway.remoteLock",
      locked,
      ...(this.remoteLock.unsaved ? { unsaved: true as const } : {}),
      ...(locked && lockedAt ? { lockedAt } : {}),
      ...(locked && by ? { by: by.kind === "device" ? by : { kind: "messenger", channel: "telegram" } } : {}),
      ...(locked && unreadable ? { unreadable } : {}),
    });
  }

  /* --------------------------------------------------------------- */
  /* Hub and daemon wiring                                            */
  /* --------------------------------------------------------------- */

  /** The device a pairing code made, now that nothing stands between it and the phone. */
  async addPairedDevice(
    name: string,
    local: boolean,
    ip: string,
    how: { via: "macApproval" | "trustedNetwork" | "notAsked"; browser: string; ingress?: string },
  ): Promise<{ device: { id: string; name: string }; token: string }> {
    const { device, token } = await this.devices.add(name, { local, ip });
    this.audit.record({ action: "pair.success", ip, deviceId: device.id, deviceName: device.name, ...how });
    this.hub.send({ type: "gateway.pairing.ended", reason: "paired", deviceName: device.name });
    this.publishDevices();
    return { device: { id: device.id, name: device.name }, token };
  }

  /**
   * An approved request's lifetime ended and its phone may never have received the device (it came back asking, or never
   * did). A device that has not connected once and has no socket open is one nobody holds: it goes, as the user would
   * otherwise have to find and revoke it.
   */
  private async dropUncollectedDevice(request: PairingApprovalRequest, deviceId: string): Promise<void> {
    const device = this.devices.get(deviceId);
    if (!device || device.lastSeenAt || this.clientsFor(deviceId).length > 0) return;
    this.audit.record({ action: "pair.approval", result: "lapsed", ...approvalAuditFields(request) });
    await this.revokeDevice(deviceId, "unclaimed").catch(() => false);
  }

  /** A pairing request ended without a device: logged, and the Mac told unless the Mac itself ended it. */
  private pairingApprovalEnded(request: PairingApprovalRequest, end: PairingApprovalEnd): void {
    this.audit.record({ action: "pair.approval", result: end, ...approvalAuditFields(request) });
    const reasons = { rejected: "rejected", timedOut: "approvalExpired", withdrawn: "withdrawn", unclaimed: "unclaimed", cancelled: undefined } as const;
    const reason = reasons[end];
    if (reason) this.hub.send({ type: "gateway.pairing.ended", reason, deviceName: request.deviceName });
  }

  private hubListener() {
    return {
      onHello: (hello: HubHello) => {
        this.lastHello = hello;
        logGateway("hub connected", { appVersion: hello.appVersion });
        this.broadcast({ type: "mac", mac: this.macState() });
        this.publishDevices();
        // The Mac connecting is a chance to write a lock state that could not be written; it hears the result either way.
        void this.retryRemoteLockSave().finally(() => this.publishRemoteLock());
        this.messenger.publishAll();
      },
      onHost: (host: HubHost) => {
        // The Host that started this gateway is the one to link to; the app's report names the same Host.
        if (this.config.host) return;
        this.daemons.setHost({ token: host.token, ...(host.url ? { url: normalizeHostUrl(host.url) } : {}) });
      },
      onOverlay: (_overlay: HubOverlay) => this.scheduleRoomRebuild(),
      onConfig: (config: HubConfig) => {
        this.publicAddress.noteHubAddress(config.publicUrl);
        this.broadcast({ type: "mac", mac: this.macState() });
        // HubLink has already replaced `hub.config`, so comparing it with `config` would always
        // say "unchanged". Compare with what the room list shows instead. Until a list exists the
        // next rebuild reads the latest name anyway, and a config that only moved publicUrl or
        // dictation must not resend rooms.
        const projectedTitle = this.roomsResult.rooms.find((room) => room.id === MAIN_ROOM_ID)?.title;
        if (projectedTitle !== undefined && projectedTitle !== this.mainRoomTitle()) this.scheduleRoomRebuild();
      },
      onPairingStart: () => {
        // A locked channel takes no new device: the Mac turns it back on first.
        if (this.remoteLock.locked) {
          this.hub.send({ type: "gateway.pairing.ended", reason: "cancelled" });
          this.publishRemoteLock();
          return;
        }
        // A new code replaces whatever was waiting for the Mac: one request at a time, from the code on screen.
        this.pairingApprovals.cancel();
        const code = this.pairing.start();
        // The person at the Mac asked for a fresh try; a phone locked out by stale
        // cookies or typos must not wait out the block (remote-pwa-implementation.md 2.3).
        this.lockout.clear();
        this.hub.send({
          type: "gateway.pairing",
          code: code.display,
          expiresAt: code.expiresAt,
          ...(this.publicAddress.current() ? { url: `${this.publicAddress.current()}/#pair=${code.code}` } : {}),
        });
      },
      onPairingCancel: () => {
        this.pairingApprovals.cancel();
        this.pairing.cancel();
        this.hub.send({ type: "gateway.pairing.ended", reason: "cancelled" });
      },
      onPairingDecision: (requestId: string, approve: boolean) => {
        const request = this.pairingApprovals.decide(requestId, approve);
        // A decline is logged as the request ends (`pairingApprovalEnded`); Connect here, the device when the phone collects it.
        if (request && approve) this.audit.record({ action: "pair.approval", result: "approved", ...approvalAuditFields(request) });
      },
      onLocalOpen: () => {
        const token = this.localOpen.issue();
        this.hub.send({ type: "gateway.localOpen", url: `http://${GATEWAY_LOOPBACK_HOST}:${this.boundPort}/api/local-open?token=${token}` });
      },
      onRevoke: (deviceId: string) => void this.revokeDevice(deviceId, "hub"),
      onRemoteLockRelease: () => void this.releaseRemoteLock(),
      onRename: (deviceId: string, name: string) => void this.devices.rename(deviceId, name).then(() => this.publishDevices()),
      onMessengerConfig: (config: HubMessengerConfig) => {
        void this.messenger.configure(config.channel, {
          enabled: config.enabled,
          ...(config.credential ? { credential: config.credential } : {}),
          notifications: config.notifications,
        }).catch((error: unknown) => logGateway("messenger configure failed", { channel: config.channel, error: errorMessage(error) }));
      },
      onMessengerApprove: (channel: HubMessengerChannel, code: string) => {
        void this.messenger.approve(channel, code).catch((error: unknown) => {
          // A failed owner write must neither end the gateway nor leave the Hub waiting for an answer.
          logGateway("messenger approve failed", { channel, error: errorMessage(error) });
          return "unavailable" as const;
        }).then((result) => this.hub.send({ type: "gateway.messenger.approval", channel, result }));
      },
      onMessengerResetOwner: (channel: HubMessengerChannel) => {
        void this.messenger.resetOwner(channel).catch((error: unknown) => {
          logGateway("messenger owner reset failed", { channel, error: errorMessage(error) });
        });
      },
      onMessengerOwnerLink: (channel: HubMessengerChannel) => {
        void this.messenger.ownerLink(channel)
          .then((answer) => this.hub.send({ type: "gateway.messenger.ownerLink", channel, ...answer }))
          .catch((error: unknown) => logGateway("messenger owner link failed", { channel, error: errorMessage(error) }));
      },
      onConnectionChange: (connected: boolean) => {
        // Nobody is left to answer a pairing request: the app went away, or a new socket replaced the one it was shown on
        // (the old socket's close is not reported then).
        this.pairingApprovals.cancel();
        // The app leaving a gateway the Host started does not cut the main conversation (`mainRequest` goes through the Host):
        // a messenger turn under way keeps its reply.
        this.messenger.connectionChanged(connected || this.mainReachable());
        this.broadcast({ type: "mac", mac: this.macState() });
        if (connected) this.publishDevices();
        // Without the app there is no Host endpoint to hold, unless the Host started this gateway: then the link is
        // the Host's own and stays. Otherwise it stops; the projections stay until the next Host's bootstrap says
        // what is gone.
        else if (!this.config.host) this.daemons.setHost({ token: "" });
        else {
          // The Host keeps the Pickles going and gives the order, groups and folders itself; what only the app knew (Cron
          // runs, and its archive list, which would keep a Pickle restored from the phone reading as archived) is stale
          // now, so it goes until the app connects again.
          this.hub.overlay = undefined;
          this.scheduleRoomRebuild();
        }
        this.publicAddress.refresh();
      },
    };
  }

  private daemonListener() {
    return {
      onSessionReset: (sessionId: string) => {
        // First, so the snapshots below already name the lineage they start.
        const entry = this.daemons.entry(sessionId);
        if (entry) this.backlog.restart(sessionId, entry.epoch, entry.revision);
        else this.backlog.forget(sessionId);
        for (const client of this.clients) {
          if (client.openRooms.has(sessionId)) this.sendSessionSnapshot(client, sessionId);
        }
      },
      onSessionTransaction: (frame: { sessionId: string; epoch: string; baseRevision: number; revision: number; mutations: PickySessionProjectionMutation[] }, logOnly: boolean) => {
        this.diagnostics.recordTransaction(logOnly);
        const mutations = remoteTransactionMutations(frame.mutations);
        this.backlog.record(frame.sessionId, { epoch: frame.epoch, baseRevision: frame.baseRevision, revision: frame.revision, mutations });
        for (const client of this.clients) {
          if (!client.openRooms.has(frame.sessionId)) continue;
          // Field by field, not a spread: the daemon frame carries its own
          // `type` (`sessionProjectionTransaction`), which would overwrite the
          // remote message type and leave the phone unable to apply the diff.
          client.send({
            type: "session.transaction",
            sessionId: frame.sessionId,
            epoch: frame.epoch,
            baseRevision: frame.baseRevision,
            revision: frame.revision,
            mutations,
          } as RemoteServerMessage);
        }
      },
      onSessionsChanged: () => this.scheduleRoomRebuild(),
      onMainEvent: (event: { type: string; [key: string]: unknown }) => this.handleMainEvent(event),
      onInboxArrival: (item: InboxItemSummary) => void this.handleInboxArrival(item),
      onAlarms: (alarms: readonly Alarm[]) => void this.handleAlarms(alarms),
      onSessionGone: (sessionId: string) => void this.forgetRoom(sessionId),
      onAutoRetry: (sessionId: string, retry: RemoteAutoRetry | undefined) => {
        for (const client of this.clients) {
          if (client.openRooms.has(sessionId)) client.send({ type: "session.autoRetry", sessionId, ...(retry ? { retry } : {}) });
        }
      },
      onLinkConnected: () => void this.loadMainMessages(),
      onConnectionChange: () => {
        this.messenger.connectionChanged(this.daemons.host() !== undefined);
        this.broadcast({ type: "mac", mac: this.macState() });
      },
    };
  }

  /** A main-agent event from the Host link: the Picky room folds it, then every messenger channel reads it. */
  handleMainEvent(event: { type: string; [key: string]: unknown }): void {
    this.main.handleEvent(event);
    this.messenger.handleMainEvent(event);
  }

  private async loadMainMessages(): Promise<void> {
    const host = this.daemons.host();
    if (!host) return;
    try {
      const event = await host.request({ type: "listMainMessages" }, (candidate) => candidate.type === "mainMessagesSnapshot");
      this.main.handleEvent(event);
    } catch (error) {
      logGateway("main messages load failed", { error: errorMessage(error) });
    }
  }

  /* --------------------------------------------------------------- */
  /* Room subscription                                                */
  /* --------------------------------------------------------------- */

  /**
   * Opening a room: a phone that still holds it (`have`) gets what it missed since, when the gateway kept that
   * (`room-backlog.ts`); otherwise the newest snapshot the gateway holds, but the owner is asked first when that
   * snapshot was partial, so the phone never renders a section the daemon merely omitted as if it were empty. A
   * snapshot cut to fit a frame stays partial however often it is asked for, so that is asked once per epoch.
   */
  async openRoom(client: ClientHandle, sessionId: string, forceRefresh = false, have?: RoomCursor): Promise<void> {
    client.openRooms.add(sessionId);
    this.markViewedRoomsRead();
    this.warmRoom(sessionId);
    const entry = this.daemons.entry(sessionId);
    if (entry && have && !forceRefresh && this.resumeRoom(client, sessionId, entry.epoch, entry.revision, have)) return;
    if (entry && (entry.complete || entry.refreshed) && !forceRefresh) {
      this.sendSessionSnapshot(client, sessionId);
      return;
    }
    // A successful refresh re-enters through `onSessionReset`, which sends the
    // snapshot to every client with this room open, including this one.
    const refreshed = await this.daemons.refreshSnapshot(sessionId).then(() => true).catch(() => false);
    if (!refreshed) this.sendSessionSnapshot(client, sessionId);
  }

  sendSessionSnapshot(client: ClientHandle, sessionId: string): void {
    const entry = this.daemons.entry(sessionId);
    const projection = this.daemons.projection(sessionId);
    if (!entry || !projection) {
      client.send({ type: "session.unavailable", sessionId, reason: this.roomsReachable() ? "notFound" : "macOffline" });
      return;
    }
    const base = this.backlog.tip(sessionId) === entry.revision ? this.backlog.base(sessionId) : undefined;
    client.send({
      type: "session.snapshot",
      sessionId,
      epoch: entry.epoch,
      revision: entry.revision,
      complete: entry.complete,
      omittedFields: [...REMOTE_OMITTED_FIELDS],
      projection: remoteSnapshotProjection(projection),
      base: base ?? this.backlog.restart(sessionId, entry.epoch, entry.revision),
    });
    this.sendAutoRetry(client, sessionId);
  }

  /**
   * The phone holds the room at `have`: send what it missed as one transaction and say it is current. False when the
   * gateway no longer has that (another lineage or epoch, frames trimmed away), and the caller sends a snapshot.
   */
  private resumeRoom(client: ClientHandle, sessionId: string, epoch: string, revision: number, have: RoomCursor): boolean {
    if (have.epoch !== epoch || this.backlog.tip(sessionId) !== revision) return false;
    const mutations = this.backlog.catchUp(sessionId, have);
    if (!mutations) return false;
    client.send({ type: "session.resumed", sessionId, epoch, base: have.base, baseRevision: have.revision, revision, mutations });
    this.sendAutoRetry(client, sessionId);
    return true;
  }

  /** A retry already under way is not part of the room's state: a phone that opens the room now has to be told. */
  private sendAutoRetry(client: ClientHandle, sessionId: string): void {
    const retry = this.daemons.autoRetry(sessionId);
    if (retry) client.send({ type: "session.autoRetry", sessionId, retry });
  }
}

/** The hub may send `ws://127.0.0.1:17630/`; the link compares exact urls. */
function normalizeHostUrl(url: string): string {
  return url.replace(/\/$/, "");
}

function lockAuditFields(by: RemoteLockActor): Extract<AuditEvent, { action: "remote.lock" }> {
  return by.kind === "device"
    ? { action: "remote.lock", by: "device", deviceId: by.deviceId, deviceName: by.deviceName, ip: by.ip, ...(by.ingress ? { ingress: by.ingress } : {}) }
    : { action: "remote.lock", by: "messenger", channel: by.channel, userId: by.userId };
}

function approvalAuditFields(request: PairingApprovalRequest): { requestId: string; ip: string; ingress?: string; browser: string; deviceName: string } {
  return {
    requestId: request.requestId,
    ip: request.clientIp,
    ...(request.ingress ? { ingress: request.ingress } : {}),
    browser: request.browser,
    deviceName: request.deviceName,
  };
}
