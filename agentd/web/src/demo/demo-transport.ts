/**
 * `?demo=1`: the whole app without a Mac. Same `Transport` interface as the
 * gateway, same frame shapes (snapshot then transactions with a revision
 * chain), so the store, the reducer and the room UI run their real code paths.
 */
import { phoneDiagnostics } from "../app/diagnostics";
import { IMAGE_PATH, demoQueryResult, drawDemoImage } from "./demo-answers";
import type {
  PickyAgentSession,
  PickyMainActivity,
  PickySessionMessage,
  PickySessionProjectionMutation,
} from "../../../src/protocol";
import type {
  RemoteAutoRetry,
  RemoteClientMessage,
  RemoteCommand,
  RemoteDictationResponse,
  RemoteFileMetaResponse,
  RemoteFolders,
  RemoteMainMessage,
  RemoteMainState,
  RemoteMeResponse,
  RemotePairWaitResponse,
  RemotePushPreferences,
  RemotePushSubscription,
  RemoteRoom,
  RemoteServerMessage,
  RemoteUploadResponse,
} from "../../../src/remote/protocol";
import type { PickyReplyReference } from "../../../src/protocol-reply-reference";
import { MAIN_ROOM_ID } from "../../../src/remote/constants";
import { snapshotAgainst, type RoomKnown } from "../../../src/remote/room-digest";
import type { PairApprovalClient, PairOutcome, Transport, TransportHandlers } from "../app/transport";
import { cloneDemoSessions, demoFolders, demoGroups, demoMac, demoMain, demoRooms } from "./fixtures";

const EPOCH = "demo-epoch-1";
/** Same statuses the gateway counts as background work on the main room. */
const DEMO_ACTIVE_TASK_STATUSES = new Set(["queued", "evaluating", "running", "waiting", "stopping"]);
const REPLY_DELAY_MS = 1_400;

/** Review knobs; see src/demo/scenario.ts. Defaults are the full happy demo. */
export interface DemoOptions {
  /** false has the top bar say the Mac is not connected. */
  macConnected?: boolean;
  /** The Mac is reachable but Picky.app is closed: no dictation. */
  appClosed?: boolean;
  /** true keeps only the Picky room, so the empty state shows. */
  noPickles?: boolean;
  /** true loses the socket after the first data and fails the next attempt, so the connection notice shows. */
  dropSocket?: boolean;
  /** true sends a VAPID key, so push counts as set up and the room list offers to turn notifications on. */
  pushConfigured?: boolean;
  /** true has an alarm ringing on the Mac and one Pickle's notifications off on this phone. */
  alarmRinging?: boolean;
  /** true has `DEMO_LATE_WAITING_ROOM` start waiting for an answer a moment after the page opens. */
  startsWaitingLater?: boolean;
  /** `hold`: a send never gets an answer (it stays "sending"); `refuse`: the Mac refuses it. Default: the Mac takes it. */
  sendOutcome?: "hold" | "refuse";
  /** true keeps every room's snapshot until `control.releaseSnapshots()` (a Mac that answers slowly). */
  holdSnapshots?: boolean;
  /** true names no `toolHistory` in `welcome.features`, as a gateway from before it, and answers push preferences without kinds. */
  oldGateway?: boolean;
  /** true says the Mac lets the phone choose Always allow on a Vault approval (`RemoteMacState.vaultAlwaysAllow`). */
  vaultAlwaysAllow?: boolean;
}

/**
 * What the browser checks (web/tools/room-flow-check.mjs) drive through `globalThis.__pickyDemo`: things a real Mac does
 * on its own time, which a demo would otherwise do at once.
 */
export interface DemoControl {
  /** The main agent reports this activity (a turn in progress), as the gateway's `main.activity` frame. */
  showMainActivity(activity: PickyMainActivity): void;
  /** A Pickle waits to re-send a failed model request (`session.autoRetry`); no retry says the retry is over. */
  showAutoRetry(roomId: string, retry?: RemoteAutoRetry): void;
  /** The session the demo Mac holds now, as a copy (what a phone saved earlier, for a cold start). */
  sessionCopy(roomId: string): PickyAgentSession | undefined;
  /** A reply the Mac journals while the phone has the room closed: no frame goes out, the next snapshot has it. */
  appendQuietReply(roomId: string, id: string, text: string): void;
  /** Rooms opened from now on get their snapshot only on `releaseSnapshots`. */
  holdSnapshots(): void;
  releaseSnapshots(): void;
  /**
   * Every Pickle room snapshot sent so far: how many messages it carried, and how many it left out because the phone
   * said it holds them (`room.open.known`, as the gateway answers).
   */
  snapshotLog(): Array<{ roomId: string; messages: number; kept: number }>;
  /** Sends from now on wait for `settleSends`. */
  holdSends(): void;
  settleSends(ok: boolean): void;
  /** Answers to a Pickle's question from now on wait for `settleAnswers`. */
  holdAnswers(): void;
  /** What the Mac says to the held answers: refused, or taken with the question still open until its next transaction. */
  settleAnswers(outcome: "refused" | "taken"): void;
  /** How many answers wait. */
  heldAnswers(): number;
  /** Sends (`session.send`, `main.send`) the phone made so far: a share fills a composer and must not add one. */
  sendsMade(): number;
  /** The saved edits of waiting messages (`session.queue.edit`, `session.scheduled.edit`) the phone sent so far, as sent. */
  editsMade(): RemoteCommand[];
  /** The next saved edit is refused, as when the Mac cannot take it, or (`timeout`) gets no answer. The message stays as it was. */
  refuseNextEdit(code?: "rejected" | "timeout"): void;
  /** Saved edits from now on wait for `settleEdits` (a slow Mac), which then takes them. */
  holdEdits(): void;
  settleEdits(): void;
  /** What waits to be sent in a room changes on the Mac: a message goes out, or a stop holds one. */
  setWaiting(roomId: string, waiting: Partial<Pick<PickyAgentSession, "queuedFollowUps" | "scheduledMessages" | "heldInputs">>): void;
  /** The `inbox.add` commands the phone sent so far (quick capture), as sent. */
  inboxAdds(): RemoteCommand[];
  /** The next `inbox.add` is refused with this Host reason (`inboxRateLimited`, `inboxFull`), as the gateway relays it. */
  refuseNextInboxAdd(reason: string): void;
  /**
   * The next `inbox.add` is kept by the Mac but its answer is lost (the gateway's wait ran out): the phone hears
   * `inboxOutcomeUnknown`. A later add with the same `requestKey` is answered with that item, as the Host does.
   */
  loseNextInboxAddAnswer(): void;
  /** The `requestKey` of every `inbox.add` the demo Mac accepted, including lost replies and retries, excluding refusals. */
  inboxAddKeys(): Array<string | undefined>;
  /** `inbox.add` from now on waits for `settleInboxAdds` (a Mac copying large files), which then takes them. */
  holdInboxAdds(): void;
  settleInboxAdds(): void;
  /** The demo Mac's answer to the pairing it was asked about (`DEMO_PAIRING_CODE`): Connect, Decline, no answer, or a new code. */
  answerPairing(state: "approved" | "rejected" | "timedOut" | "cancelled"): void;
  /** How many times the phone gave a pending pairing up (its Cancel, or leaving the page). */
  pairingCancels(): number;
  /** How many times the phone locked remote access (`lockRemote`). */
  remoteLocks(): number;
  /** The Mac turns remote access back on: the phone's next connection is welcomed again. */
  unlockRemote(): void;
  /** The socket drops and the next attempt starts (`dropSocket`); that attempt fails and another starts (`failAttempt`). */
  dropSocket(): void;
  failAttempt(): void;
  /** The attempt under way succeeds: a fresh welcome, room list and, for the open rooms, their snapshots. */
  restoreSocket(): void;
  /** Picky on the Mac leaves or comes back while the socket stays open (the gateway's `mac` frame). */
  setMacConnected(connected: boolean): void;
  /** What the phone uploaded so far (the composer's chips), oldest first: name, bytes and type as sent. */
  uploads(): Array<{ name: string; size: number; type: string }>;
  /** Uploads fail from now on (a dropped connection), so a chip offers "Try again"; `false` lets them through again. */
  failUploads(fail: boolean): void;
}

/** The Pickle the `attention` scenario turns to "waiting for your answer". */
const DEMO_LATE_WAITING_ROOM = "s-docs";
const DEMO_LATE_WAITING_DELAY_MS = 900;

/** The alarm the `alarm` scenario rings. */
const DEMO_ALARM = { id: "demo-alarm", label: "회의", message: "3시 디자인 리뷰에 들어가기", firedAt: new Date().toISOString() };
/** The Pickle the `alarm` scenario shows with its notifications off. */
const DEMO_MUTED_ROOM = "s-pipeline";

/**
 * Any other code is refused, which is how the pairing error state is reviewed. This one is right, and the demo Mac is
 * asked to confirm it as a new gateway asks the app: the phone waits until `control.answerPairing`.
 */
export const DEMO_PAIRING_CODE = "PCKY2345";
const DEMO_CONFIRM_CODE = "47";

export class DemoTransport implements Transport {
  private handlers?: TransportHandlers;
  private readonly sessions = cloneDemoSessions();
  private readonly revisions = new Map<string, number>();
  private rooms: RemoteRoom[];
  private main: RemoteMainState = structuredClone(demoMain);
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private counter = 0;
  private readonly imageUrls = new Map<string, string>();

  private alarms: typeof DEMO_ALARM[] = [];
  private snapshotsHeld = false;
  /** Rooms whose snapshot waits for `releaseSnapshots`, with what the phone said it holds. */
  private readonly heldSnapshots = new Map<string, RoomKnown | undefined>();
  private readonly snapshotsSent: Array<{ roomId: string; messages: number; kept: number }> = [];
  private sendsHeld = false;
  private readonly inboxAdded: RemoteCommand[] = [];
  private inboxRefusal: string | undefined;
  private inboxAnswerLost = false;
  private readonly inboxAddKeysSent: Array<string | undefined> = [];
  /** The Host's memory of `requestKey`s: the first answer of each. */
  private readonly inboxAnswersByKey = new Map<string, { itemId: string; deliverAt?: string }>();
  private inboxAddsHeld = false;
  private readonly heldInboxAdds: Array<{ commandId: string; command: RemoteCommand }> = [];
  private readonly heldSends: Array<{ commandId: string; command: RemoteCommand }> = [];

  private pairingAnswer?: RemotePairWaitResponse;
  private readonly pairingWaiters: Array<(answer: RemotePairWaitResponse) => void> = [];
  private pairingCancelCount = 0;
  private lockCount = 0;

  readonly pairApproval: PairApprovalClient = {
    wait: async () => {
      const answer = this.pairingAnswer;
      if (answer) return answer;
      return await new Promise((resolve) => this.pairingWaiters.push(resolve));
    },
    cancel: () => {
      this.pairingCancelCount += 1;
    },
  };

  readonly control: DemoControl = {
    showMainActivity: (activity) => {
      this.main = { ...this.main, busy: true, activity };
      this.emit({ type: "main.activity", activity, busy: true });
    },
    showAutoRetry: (roomId, retry) => {
      this.emit({ type: "session.autoRetry", sessionId: roomId, ...(retry ? { retry } : {}) });
    },
    answerPairing: (state) => {
      this.pairingAnswer = state === "approved" ? { state, device: { id: "demo-device", name: "iPhone" } } : { state };
      for (const resolve of this.pairingWaiters.splice(0)) resolve(this.pairingAnswer);
    },
    pairingCancels: () => this.pairingCancelCount,
    uploads: () => [...this.uploaded],
    failUploads: (fail) => {
      this.uploadsFail = fail;
    },
    remoteLocks: () => this.lockCount,
    unlockRemote: () => {
      if (this.handlers) this.start(this.handlers);
    },
    dropSocket: () => this.failAttempt(),
    failAttempt: () => this.failAttempt(),
    restoreSocket: () => {
      if (this.handlers) this.start(this.handlers);
    },
    setMacConnected: (connected) => this.emit({ type: "mac", mac: { ...demoMac, connected } }),
    sessionCopy: (roomId) => {
      const session = this.sessions.get(roomId);
      return session ? structuredClone(session) : undefined;
    },
    appendQuietReply: (roomId, id, text) => {
      const session = this.sessions.get(roomId);
      if (!session) return;
      session.messages = [...(session.messages ?? []), { id, kind: "agent_text", text, createdAt: new Date().toISOString() }];
      this.revisions.set(roomId, (this.revisions.get(roomId) ?? session.revision ?? 1) + 1);
    },
    holdSnapshots: () => {
      this.snapshotsHeld = true;
    },
    releaseSnapshots: () => {
      this.snapshotsHeld = false;
      for (const [roomId, known] of this.heldSnapshots) this.sendRoomState(roomId, known);
      this.heldSnapshots.clear();
    },
    snapshotLog: () => [...this.snapshotsSent],
    holdSends: () => {
      this.sendsHeld = true;
    },
    sendsMade: () => this.sendCount,
    editsMade: () => structuredClone(this.edits),
    refuseNextEdit: (code = "rejected") => {
      this.editRefusal = code;
    },
    holdEdits: () => {
      this.editsHeld = true;
    },
    settleEdits: () => {
      this.editsHeld = false;
      for (const { commandId, command } of this.heldEdits.splice(0)) this.runCommand(commandId, command);
    },
    setWaiting: (roomId, waiting) => {
      const session = this.sessions.get(roomId);
      if (!session) return;
      Object.assign(session, waiting);
      this.publishQueue(session);
    },
    inboxAdds: () => structuredClone(this.inboxAdded),
    loseNextInboxAddAnswer: () => {
      this.inboxAnswerLost = true;
    },
    inboxAddKeys: () => [...this.inboxAddKeysSent],
    refuseNextInboxAdd: (reason) => {
      this.inboxRefusal = reason;
    },
    holdInboxAdds: () => {
      this.inboxAddsHeld = true;
    },
    settleInboxAdds: () => {
      this.inboxAddsHeld = false;
      for (const { commandId, command } of this.heldInboxAdds.splice(0)) this.runCommand(commandId, command);
    },
    holdAnswers: () => {
      this.answersHeld = true;
    },
    settleAnswers: (outcome) => {
      this.answersHeld = false;
      for (const commandId of this.heldAnswerIds.splice(0)) {
        if (outcome === "taken") this.ok(commandId);
        else this.emit({ type: "command.result", commandId, ok: false, error: { code: "rejected", message: "demo", reason: "runtimeUnavailable" } });
      }
    },
    heldAnswers: () => this.heldAnswerIds.length,
    settleSends: (ok) => {
      this.sendsHeld = false;
      for (const { commandId, command } of this.heldSends.splice(0)) {
        if (ok) this.runCommand(commandId, command);
        else this.emit({ type: "command.result", commandId, ok: false, error: { code: "rejected", message: "demo", reason: "runtimeUnavailable" } });
      }
    },
  };
  private readonly muted = new Set<string>();
  private sendCount = 0;
  private readonly edits: RemoteCommand[] = [];
  private editRefusal?: "rejected" | "timeout" | undefined;
  private editsHeld = false;
  private readonly heldEdits: Array<{ commandId: string; command: RemoteCommand }> = [];
  private answersHeld = false;
  private readonly heldAnswerIds: string[] = [];

  /** The New Pickle sheet's folders; pinning moves one between the lists, as the Host does. */
  private folders: RemoteFolders = demoFolders;

  constructor(private readonly options: DemoOptions = {}) {
    this.snapshotsHeld = options.holdSnapshots === true;
    const rooms = demoRooms();
    this.rooms = options.noPickles ? rooms.filter((room) => room.id === MAIN_ROOM_ID) : rooms;
    if (options.alarmRinging) {
      this.alarms = [DEMO_ALARM];
      this.muted.add(DEMO_MUTED_ROOM);
    }
  }

  start(handlers: TransportHandlers): void {
    this.handlers = handlers;
    handlers.status("connecting");
    this.later(() => {
      handlers.status("open");
      phoneDiagnostics.socketOpened();
      this.emit({
        type: "welcome",
        protocolVersion: 1,
        device: { id: "demo-device", name: "iPhone" },
        mac: this.options.appClosed
          ? { ...demoMac, connected: true, app: false, dictation: { available: false, reason: "appClosed" } }
          : { ...demoMac, connected: this.options.macConnected ?? true, ...(this.options.vaultAlwaysAllow ? { vaultAlwaysAllow: true as const } : {}) },
        serverTime: new Date().toISOString(),
        // Any key will do: the demo never subscribes, it only lets the screens treat push as set up.
        vapidPublicKey: this.options.pushConfigured ? "BDemoKeyForScreenshotsOnly" : undefined,
        // `oldGateway`: a gateway from before the tool history, which the room then leaves closed (the count grid stays).
        features: this.options.oldGateway ? ["main.new", "alarms", "push.mute", "diagnostics"] : ["main.new", "alarms", "push.mute", "diagnostics", "toolHistory", "inbox.add", "remoteLock"],
      });
      this.emit({ type: "rooms", rooms: this.rooms, groups: demoGroups, folders: this.folders });
      this.emit({ type: "alarms", alarms: this.alarms });
      this.emit({ type: "push.muted", roomIds: [...this.muted] });
      if (this.options.startsWaitingLater) {
        this.later(
          () => this.patchRoom(DEMO_LATE_WAITING_ROOM, { status: "waiting_for_input", pendingQuestion: true, unread: true, preview: "배포 전에 확인할 게 있어요. 계속할까요?" }),
          DEMO_LATE_WAITING_DELAY_MS,
        );
      }
      if (this.options.dropSocket) {
        handlers.status("offline");
        handlers.status("connecting");
        handlers.status("offline");
      }
    }, 0);
  }

  /** What a lost socket and a failed attempt both report: down, then the next attempt under way. */
  private failAttempt(): void {
    this.handlers?.status("offline");
    this.handlers?.status("connecting");
  }

  stop(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  send(message: RemoteClientMessage): void {
    switch (message.type) {
      case "room.open":
        // The gateway clears unread for a room a phone is looking at.
        this.later(() => this.patchRoom(message.roomId, { unread: false }), 0);
        this.later(() => {
          if (this.snapshotsHeld) this.heldSnapshots.set(message.roomId, message.known);
          else this.sendRoomState(message.roomId, message.known);
        }, 0);
        break;
      case "room.resync":
        this.later(() => this.sendRoomState(message.roomId), 0);
        break;
      case "command":
        if (message.command.type === "session.send" || message.command.type === "main.send") this.sendCount += 1;
        if (this.sendsHeld && (message.command.type === "session.send" || message.command.type === "main.send")) {
          this.heldSends.push({ commandId: message.commandId, command: message.command });
          break;
        }
        if (message.command.type === "session.queue.edit" || message.command.type === "session.scheduled.edit") {
          this.edits.push(message.command);
          if (this.editsHeld) {
            this.heldEdits.push({ commandId: message.commandId, command: message.command });
            break;
          }
        }
        if (this.answersHeld && message.command.type === "session.answer") {
          this.heldAnswerIds.push(message.commandId);
          break;
        }
        this.later(() => this.runCommand(message.commandId, message.command), 120);
        break;
      case "query": {
        const data = demoQueryResult(message.query);
        this.later(
          () =>
            this.emit(
              data === undefined
                ? { type: "query.result", queryId: message.queryId, ok: false, error: { code: "unsupported", message: "demo" } }
                : { type: "query.result", queryId: message.queryId, ok: true, data },
            ),
          60,
        );
        break;
      }
      case "ping":
        this.emit({ type: "pong", t: message.t });
        break;
      case "hello":
      case "visibility":
      case "room.close":
        break;
    }
  }

  /* ---- REST ---------------------------------------------------------- */

  async me(): Promise<RemoteMeResponse> {
    return { paired: true, device: { id: "demo-device", name: "iPhone" }, macName: demoMac.name, insecure: false };
  }

  async pair(code: string): Promise<PairOutcome> {
    if (code !== DEMO_PAIRING_CODE) return { ok: false, reason: "invalid" };
    this.pairingAnswer = undefined;
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    return { ok: false, reason: "pending", approval: { ticket: `demo-ticket-${Date.now()}`, confirmCode: DEMO_CONFIRM_CODE, expiresAt } };
  }

  async unpair(): Promise<void> {}

  async lockRemote(): Promise<"locked" | "lockedUnsaved" | "unavailable" | "failed"> {
    this.lockCount += 1;
    return "locked";
  }

  private readonly uploaded: Array<{ name: string; size: number; type: string }> = [];
  private uploadsFail = false;
  async upload(file: Blob, name: string): Promise<RemoteUploadResponse> {
    if (this.uploadsFail) throw new Error("demo: upload failed");
    this.uploaded.push({ name, size: file.size, type: file.type });
    return { uploadId: `demo-${(this.counter += 1)}`, name, size: file.size, mime: file.type || "image/png" };
  }

  uploadUrl(uploadId: string): string {
    return `/api/uploads/${uploadId}`;
  }

  async dictate(): Promise<RemoteDictationResponse> {
    return { ok: true, text: "받아쓴 문장이 여기에 들어가요" };
  }

  async fileMeta(_roomId: string, path: string): Promise<RemoteFileMetaResponse> {
    const name = path.split("/").pop() ?? path;
    if (/\.(png|jpe?g|gif|webp)$/i.test(name)) {
      return { kind: "image", name, path, size: 184_320 };
    }
    if (/\.md$/i.test(name)) {
      return { kind: "markdown", name, path, size: 2_140, text: `# ${name}\n\n데모 모드에서는 맥의 파일 대신 이 글을 보여 줘요.\n\n- 첫째 줄\n- 둘째 줄\n` };
    }
    return {
      kind: "text",
      name,
      path,
      size: 1_280,
      text: `// ${name}\n// 데모 모드에서는 맥의 파일 대신 이 글을 보여 줘요.\nfunc archive(_ sessionID: String) {\n    store.archive(sessionID, at: .now)\n}\n`,
      truncated: true,
    };
  }

  /**
   * Demo mode has no Mac behind it, so an image path would 404. The bytes are
   * drawn here instead and handed over as a `data:` URL, which the CSP allows
   * for images and which keeps demo pictures out of `web/public`.
   */
  fileUrl(_roomId: string, path: string): string {
    if (!IMAGE_PATH.test(path)) return `/api/files/raw?path=${encodeURIComponent(path)}`;
    const cached = this.imageUrls.get(path);
    if (cached) return cached;
    const drawn = drawDemoImage(path);
    this.imageUrls.set(path, drawn);
    return drawn;
  }

  async pushSubscribe(_subscription: RemotePushSubscription): Promise<void> {}
  async pushUnsubscribe(): Promise<void> {}
  async pushTest(): Promise<void> {}
  private pushWhileMacInUse = false;
  private pushKinds = { inbox: true, alarms: true };
  /** An older gateway answers without the inbox and alarm switches, which the settings screen then hides. */
  async pushPreferences(): Promise<RemotePushPreferences> {
    return this.options.oldGateway ? { whileMacInUse: this.pushWhileMacInUse } : { whileMacInUse: this.pushWhileMacInUse, ...this.pushKinds };
  }
  async setPushPreferences(preferences: RemotePushPreferences): Promise<RemotePushPreferences> {
    this.pushWhileMacInUse = preferences.whileMacInUse;
    if (this.options.oldGateway) return { whileMacInUse: this.pushWhileMacInUse };
    this.pushKinds = { inbox: preferences.inbox ?? this.pushKinds.inbox, alarms: preferences.alarms ?? this.pushKinds.alarms };
    return { whileMacInUse: this.pushWhileMacInUse, ...this.pushKinds };
  }

  /* ---- internals ------------------------------------------------------ */

  private later(run: () => void, delay: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, delay);
    this.timers.add(timer);
  }

  /** Counted like the real transport's frames, so settings' "Connection diagnostics" has this page's numbers to show. */
  private emit(message: RemoteServerMessage): void {
    const text = JSON.stringify(message);
    const started = performance.now();
    this.handlers?.message(message);
    phoneDiagnostics.receivedMessage(message.type, text, 0, performance.now() - started);
  }

  /** As the gateway answers an opening: a phone that said what it holds (`known`) gets only the rest. */
  private sendRoomState(roomId: string, known?: RoomKnown): void {
    if (roomId === MAIN_ROOM_ID) {
      this.emit({ type: "main.state", state: this.main });
      return;
    }
    const session = this.sessions.get(roomId);
    if (!session) {
      this.emit({ type: "session.unavailable", sessionId: roomId, reason: "notFound" });
      return;
    }
    const revision = this.revisions.get(roomId) ?? session.revision ?? 1;
    this.revisions.set(roomId, revision);
    const whole = { ...session, revision };
    const { projection, kept } = known ? snapshotAgainst(whole, known) : { projection: whole, kept: undefined };
    this.snapshotsSent.push({ roomId, messages: projection.messages?.length ?? 0, kept: kept?.messages.count ?? 0 });
    this.emit({
      type: "session.snapshot",
      sessionId: roomId,
      epoch: EPOCH,
      revision,
      complete: true,
      omittedFields: [],
      projection,
      ...(kept ? { kept } : {}),
    });
  }

  private transact(sessionId: string, mutations: PickySessionProjectionMutation[]): void {
    const baseRevision = this.revisions.get(sessionId) ?? 1;
    const revision = baseRevision + 1;
    this.revisions.set(sessionId, revision);
    this.emit({ type: "session.transaction", sessionId, epoch: EPOCH, baseRevision, revision, mutations });
  }

  private publishQueue(session: PickyAgentSession): void {
    this.transact(session.id, [{
      type: "queueSet",
      queuedSteers: session.queuedSteers ?? [],
      queuedFollowUps: session.queuedFollowUps ?? [],
      scheduledMessages: session.scheduledMessages ?? [],
      heldInputs: session.heldInputs ?? [],
      steeringMode: session.steeringMode ?? "one-at-a-time",
      followUpMode: session.followUpMode ?? "one-at-a-time",
    }]);
  }

  private refreshRooms(): void {
    this.emit({ type: "rooms", rooms: this.rooms, groups: demoGroups, folders: this.folders });
  }

  private patchRoom(roomId: string, patch: Partial<RemoteRoom>): void {
    this.rooms = this.rooms.map((room) => (room.id === roomId ? { ...room, ...patch } : room));
    this.refreshRooms();
  }

  private runCommand(commandId: string, command: RemoteCommand): void {
    if (command.type === "session.send" || command.type === "main.send") {
      if (this.options.sendOutcome === "hold") return;
      if (this.options.sendOutcome === "refuse") {
        this.emit({ type: "command.result", commandId, ok: false, error: { code: "rejected", message: "demo", reason: "runtimeUnavailable" } });
        return;
      }
    }
    switch (command.type) {
      case "session.send":
        this.appendUserMessage(command.sessionId, command.text, command.replyTo);
        this.ok(commandId);
        return;
      case "session.queue.edit":
      case "session.scheduled.edit": {
        const refusal = this.editRefusal;
        if (refusal) {
          this.editRefusal = undefined;
          this.emit({ type: "command.result", commandId, ok: false, error: { code: refusal, message: "demo", ...(refusal === "rejected" ? { reason: "runtimeUnavailable" } : {}) } });
          return;
        }
        const session = this.sessions.get(command.sessionId);
        if (session) {
          const id = command.type === "session.queue.edit" ? command.itemId : command.scheduledId;
          const rewrite = <T extends { id?: string | undefined; text: string }>(items: T[] | undefined): T[] =>
            (items ?? []).map((item) => (item.id === id ? { ...item, text: command.text } : item));
          session.queuedFollowUps = rewrite(session.queuedFollowUps).map(({ displayText: _, ...item }) => item);
          session.scheduledMessages = rewrite(session.scheduledMessages);
          session.heldInputs = rewrite(session.heldInputs);
          this.publishQueue(session);
        }
        this.ok(commandId);
        return;
      }
      case "main.send":
        this.appendMainMessage(command.text, command.replyTo);
        this.ok(commandId);
        return;
      case "main.abort":
        this.main = { ...this.main, busy: false, activity: undefined };
        this.emit({ type: "main.activity", activity: undefined, busy: false });
        this.ok(commandId);
        return;
      case "main.answer":
        this.main = { ...this.main, pendingQuestion: undefined };
        this.emit({ type: "main.question", request: undefined });
        this.ok(commandId);
        return;
      case "main.task.control": {
        // The daemon decides what a control does; the demo shows the states a
        // phone has to render: stopping, then stopped, and a resumed Task.
        const tasks = this.main.tasks.map((task) => (task.id !== command.taskId ? task : command.action === "stop"
          ? { ...task, status: "stopping" as const, canStop: false, canResume: false, updatedAt: new Date().toISOString() }
          : { ...task, status: "running" as const, canStop: true, canResume: false, updatedAt: new Date().toISOString() }));
        this.setMainTasks(tasks, this.main.decisions);
        if (command.action === "stop") {
          this.later(() => {
            this.setMainTasks(
              this.main.tasks.map((task) => (task.id === command.taskId
                ? { ...task, status: "cancelled" as const, canStop: false, canResume: true }
                : task)),
              this.main.decisions,
            );
          }, REPLY_DELAY_MS);
        }
        this.ok(commandId);
        return;
      }
      case "main.delegation.resolve": {
        const decisions = this.main.decisions.map((decision) => (decision.id !== command.decisionId ? decision : {
          ...decision,
          state: command.choice === "cancel" ? ("cancelled" as const) : command.choice,
          updatedAt: new Date().toISOString(),
          ...(command.choice === "pickle" ? { pickle: { state: "created" as const, sessionId: "s-demo-pickle" } } : {}),
          ...(command.choice === "task" ? { taskId: `task-${command.decisionId}` } : {}),
        }));
        const started = this.main.decisions.find((decision) => decision.id === command.decisionId);
        const tasks = command.choice === "task" && started
          ? [{
              id: `task-${started.id}`,
              title: started.title,
              status: "queued" as const,
              ...(started.cwd ? { cwd: started.cwd } : {}),
              readonly: false,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              canStop: true,
              canResume: false,
              instructions: started.instructions,
            }, ...this.main.tasks]
          : this.main.tasks;
        this.setMainTasks(tasks, decisions);
        this.ok(commandId);
        return;
      }
      case "session.answer": {
        const session = this.sessions.get(command.sessionId);
        if (session) {
          session.pendingExtensionUiRequest = undefined;
          session.status = "running";
          this.transact(command.sessionId, [
            { type: "extensionUiRequestSet", request: null },
            { type: "metaPatch", patch: { status: "running", lastSummary: "답을 받고 이어서 진행하는 중" } },
          ]);
          this.patchRoom(command.sessionId, { status: "running", pendingQuestion: false, unread: false, preview: "답을 받고 이어서 진행하는 중" });
        }
        this.ok(commandId);
        return;
      }
      case "session.abort": {
        const session = this.sessions.get(command.sessionId);
        if (session) {
          session.status = "cancelled";
          this.transact(command.sessionId, [{ type: "metaPatch", patch: { status: "cancelled", lastSummary: "사용자가 중지했어요" } }]);
          this.patchRoom(command.sessionId, { status: "cancelled", preview: "사용자가 중지했어요" });
        }
        this.ok(commandId);
        return;
      }
      case "inbox.add": {
        if (this.inboxAddsHeld) {
          this.heldInboxAdds.push({ commandId, command });
          return;
        }
        // The Mac's inbox takes it; the demo only remembers what the phone sent (no room changes, no turn).
        const reason = this.inboxRefusal;
        this.inboxRefusal = undefined;
        if (reason) {
          this.emit({ type: "command.result", commandId, ok: false, error: { code: reason === "inboxRateLimited" ? "rateLimited" : "rejected", message: "demo", reason } });
          return;
        }
        this.inboxAddKeysSent.push(command.requestKey);
        const known = command.requestKey ? this.inboxAnswersByKey.get(command.requestKey) : undefined;
        if (known) {
          this.emit({ type: "command.result", commandId, ok: true, data: known });
          return;
        }
        this.inboxAdded.push(command);
        const answer = { itemId: `inbox-demo-${this.inboxAdded.length}`, ...(command.deliverAt ? { deliverAt: command.deliverAt } : {}) };
        if (command.requestKey) this.inboxAnswersByKey.set(command.requestKey, answer);
        if (this.inboxAnswerLost) {
          this.inboxAnswerLost = false;
          this.emit({ type: "command.result", commandId, ok: false, error: { code: "timeout", message: "demo", reason: "inboxOutcomeUnknown" } });
          return;
        }
        this.emit({ type: "command.result", commandId, ok: true, data: answer });
        return;
      }
      case "session.markRead":
        this.patchRoom(command.sessionId, { unread: false });
        this.ok(commandId);
        return;
      case "session.archive":
        this.patchRoom(command.sessionId, { archived: command.archived });
        this.ok(commandId);
        return;
      case "session.rename": {
        const session = this.sessions.get(command.sessionId);
        if (session) {
          session.title = command.title.trim();
          this.transact(command.sessionId, [{ type: "metaPatch", patch: { title: session.title } }]);
        }
        this.patchRoom(command.sessionId, { title: command.title.trim() });
        this.ok(commandId);
        return;
      }
      case "session.setNotify": {
        const session = this.sessions.get(command.sessionId);
        if (session) {
          const patch =
            command.target === "main"
              ? { notifyMainOnCompletion: command.enabled }
              : command.target === "macos"
                ? { notifyMacOSOnCompletion: command.enabled }
                : { muteCompletionUnread: !command.enabled };
          Object.assign(session, patch);
          this.transact(command.sessionId, [{ type: "metaPatch", patch }]);
        }
        this.ok(commandId);
        return;
      }
      case "session.delete":
        // Only an archived Pickle can be deleted, as at the gateway.
        if (this.rooms.find((room) => room.id === command.sessionId)?.archived) {
          this.rooms = this.rooms.filter((room) => room.id !== command.sessionId);
          this.sessions.delete(command.sessionId);
          this.refreshRooms();
          this.ok(commandId);
        } else {
          this.emit({ type: "command.result", commandId, ok: false, error: { code: "rejected", message: "Cannot delete a session that is not archived" } });
        }
        return;
      case "pickle.create": {
        const sessionId = `s-demo-${(this.counter += 1)}`;
        const now = new Date().toISOString();
        const created: PickyAgentSession = {
          id: sessionId,
          title: command.cwd.split("/").pop() ?? "새 피클",
          status: "queued",
          cwd: command.cwd,
          createdAt: now,
          updatedAt: now,
          logs: [],
          tools: [],
          artifacts: [],
          changedFiles: [],
          messages: [],
          revision: 1,
        };
        this.sessions.set(sessionId, created);
        this.revisions.set(sessionId, 1);
        this.rooms = [
          this.rooms[0] as RemoteRoom,
          {
            id: sessionId,
            kind: "pickle",
            title: created.title,
            status: "queued",
            updatedAt: now,
            unread: false,
            pinned: false,
            archived: false,
            groupIds: command.dockGroupId ? [command.dockGroupId] : [],
            cwd: command.cwd,
            pendingQuestion: false,
            backgroundTasks: 0,
          },
          ...this.rooms.slice(1),
        ];
        this.refreshRooms();
        this.emit({ type: "command.result", commandId, ok: true, data: { sessionId } });
        return;
      }
      case "push.mute":
        if (command.muted) this.muted.add(command.roomId);
        else this.muted.delete(command.roomId);
        this.emit({ type: "push.muted", roomIds: [...this.muted] });
        this.ok(commandId);
        return;
      case "alarm.dismiss":
      case "alarm.snooze":
        this.alarms = this.alarms.filter((alarm) => alarm.id !== command.alarmId);
        this.emit({ type: "alarms", alarms: this.alarms });
        this.ok(commandId);
        return;
      case "main.new":
        // As the gateway: a new conversation waits until the current turn is over.
        if (this.main.busy || this.main.pendingQuestion) {
          this.emit({ type: "command.result", commandId, ok: false, error: { code: "rejected", message: "demo", reason: "mainBusy" } });
          return;
        }
        this.main = { ...this.main, messages: [] };
        this.emit({ type: "main.state", state: this.main });
        this.ok(commandId);
        return;
      case "pickle.folder.pin": {
        const { pinned, recent, frequent } = this.folders;
        this.folders = command.pinned
          ? { ...this.folders, pinned: [...pinned, command.cwd], recent: recent.filter((path) => path !== command.cwd), frequent: (frequent ?? []).filter((path) => path !== command.cwd) }
          : { ...this.folders, pinned: pinned.filter((path) => path !== command.cwd), recent: [command.cwd, ...recent] };
        this.refreshRooms();
        this.ok(commandId);
        return;
      }
      default:
        this.ok(commandId);
    }
  }

  /** Mirrors the gateway: broadcast the new set, then refresh the room's counts. */
  private setMainTasks(tasks: RemoteMainState["tasks"], decisions: RemoteMainState["decisions"]): void {
    this.main = { ...this.main, tasks, decisions };
    this.emit({ type: "main.tasks", tasks, decisions });
    this.patchRoom(MAIN_ROOM_ID, {
      backgroundTasks: tasks.filter((task) => DEMO_ACTIVE_TASK_STATUSES.has(task.status)).length,
      pendingQuestion: this.main.pendingQuestion !== undefined || decisions.some((decision) => decision.state === "pending"),
    });
  }

  private ok(commandId: string): void {
    this.emit({ type: "command.result", commandId, ok: true });
  }

  private appendUserMessage(sessionId: string, text: string, replyTo?: PickyReplyReference): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    const user: PickySessionMessage = {
      id: `demo-u-${(this.counter += 1)}`,
      kind: "user_text",
      text,
      createdAt: new Date().toISOString(),
      originatedBy: "user",
      ...(replyTo ? { replyTo } : {}),
    };
    session.messages = [...(session.messages ?? []), user];
    session.status = "running";
    this.transact(sessionId, [
      { type: "messageAppend", message: user },
      { type: "metaPatch", patch: { status: "running", updatedAt: user.createdAt, lastSummary: "방금 보낸 지시를 처리하는 중" } },
    ]);
    this.patchRoom(sessionId, { status: "running", updatedAt: user.createdAt, preview: "방금 보낸 지시를 처리하는 중" });

    this.later(() => {
      const reply: PickySessionMessage = {
        id: `demo-a-${(this.counter += 1)}`,
        kind: "agent_text",
        text: `"${text.slice(0, 40)}" 요청을 데모 모드에서 받았어요. 실제 피클은 맥에서 돌아요.`,
        createdAt: new Date().toISOString(),
      };
      const held = this.sessions.get(sessionId);
      if (!held) return;
      held.messages = [...(held.messages ?? []), reply];
      held.status = "completed";
      this.transact(sessionId, [
        { type: "messageAppend", message: reply },
        { type: "metaPatch", patch: { status: "completed", updatedAt: reply.createdAt, lastSummary: "데모 응답을 보냈어요" } },
      ]);
      this.patchRoom(sessionId, { status: "completed", updatedAt: reply.createdAt, preview: "데모 응답을 보냈어요" });
    }, REPLY_DELAY_MS);
  }

  private appendMainMessage(text: string, replyTo?: PickyReplyReference): void {
    const user: RemoteMainMessage = { id: `demo-m-${(this.counter += 1)}`, role: "user", text, createdAt: new Date().toISOString(), ...(replyTo ? { replyTo } : {}) };
    this.main = { ...this.main, messages: [...this.main.messages, user], busy: true };
    this.emit({ type: "main.message", message: user });
    this.emit({ type: "main.activity", activity: { kind: "thinking", thinkingPreview: "무엇을 해야 할지 정하는 중" }, busy: true });

    this.later(() => {
      const reply: RemoteMainMessage = {
        id: `demo-m-${(this.counter += 1)}`,
        role: "assistant",
        text: "데모 모드라 실제로 실행하지는 않았어요. 맥에 연결하면 같은 요청이 그대로 돌아가요.",
        createdAt: new Date().toISOString(),
      };
      this.main = { ...this.main, messages: [...this.main.messages, reply], busy: false, activity: undefined };
      this.emit({ type: "main.message", message: reply });
      this.emit({ type: "main.activity", activity: undefined, busy: false });
    }, REPLY_DELAY_MS);
  }
}
