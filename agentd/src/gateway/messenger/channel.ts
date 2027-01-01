/**
 * The messenger common layer for one channel (docs/remote-messenger-plan.md).
 *
 * Owns everything that is the same on every messenger: who may talk (owner,
 * private conversation), connection codes, commands, the FIFO of messages
 * waiting for the main conversation, matching each request to its turn,
 * asking main-agent questions, notifications, and the status the Hub shows.
 * The adapter it drives only moves text and buttons.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { InboxItemSummary } from "../../domain/inbox.js";
import type { Alarm } from "../../features/alarms/schema.js";
import type { PickyExtensionUiRequest } from "../../protocol.js";
import type { PickyReplyReference } from "../../protocol-reply-reference.js";
import type { HubRequest, MessengerApprovalResult, MessengerChannelStatus, MessengerFailureCode, MessengerOwnerLinkAnswer } from "../../remote/hub-protocol.js";
import { MAIN_ROOM_ID } from "../../remote/constants.js";
import type { RemoteRoom } from "../../remote/protocol.js";
import type { AuditLog } from "../audit.js";
import { HubRequestError } from "../hub-link.js";
import { errorMessage, logGateway } from "../log.js";
import { dataPath, ensureDirectory, writeFileAtomic } from "../storage.js";
import { shownRoomTitle } from "../push/push-copy.js";
import { isMacInUse, isWithinMainReplyWindow, PushThrottle, type MacPresence, type PushEvent } from "../push/triggers.js";
import { AlarmRingTracker, alarmLine } from "../push/remote-alerts.js";
import { submissionTextWithAttachments } from "../submission-text.js";
import { messengerCopy, messengerLanguage, type MessengerCopy, type MessengerLanguage } from "./copy.js";
import { isLockButton, LockConfirmations } from "./lock-command.js";
import { messengerFailureText } from "./failure-copy.js";
import { MainTurnWatcher, type ForeignReply, type MainTurnOutcome } from "./main-turns.js";
import { OWNER_CODE_TTL_MS, OwnerPairing } from "./owner-pairing.js";
import { classifyInbound, type InboundDropReason, type MessengerOwner } from "./policy.js";
import { isMessengerAnswerable, isQuestionRequest, questionSession, type QuestionEffect, type QuestionSession } from "./question-bridge.js";
import { MessengerStore } from "./store.js";
import { labelPieces, splitMessageText } from "./text.js";
import type { MessengerAccount, MessengerAdapter, MessengerAdapterHost, MessengerAttachment, MessengerChannelId, MessengerCommandMenu, MessengerConnection, MessengerInbound, MessengerOutbound } from "./types.js";

type InboundMessage = Extract<MessengerInbound, { kind: "message" }>;
type VoiceAttachment = Extract<MessengerAttachment, { kind: "voice" }>;

/** Files other than photos and voice memos are not taken (docs/remote-messenger-plan.md, "첨부"). */
function attachmentRefusal(event: InboundMessage, copy: MessengerCopy): string | undefined {
  if (event.attachments.some((attachment) => attachment.kind === "other")) return copy.unsupportedAttachment;
  return undefined;
}

function voiceOf(event: InboundMessage): VoiceAttachment | undefined {
  return event.attachments.find((attachment): attachment is VoiceAttachment => attachment.kind === "voice");
}

/** `/start <code>` from an owner link: the code, or undefined for a plain `/start` or any other text. */
function startPayload(text: string | undefined): string | undefined {
  const trimmed = text?.trim() ?? "";
  if (!trimmed.startsWith("/") || commandName(trimmed) !== "start") return undefined;
  const payload = trimmed.split(/\s+/)[1];
  return payload && payload.length > 0 ? payload : undefined;
}

/** At most this many messages wait for the main conversation. */
export const MESSENGER_QUEUE_LIMIT = 10;
/** After the main agent's activity clears, its turn has this long to end before it counts as stopped on the Mac. */
export const IDLE_SETTLE_GRACE_MS = 8_000;
/** Telegram shows "typing" for about five seconds; refresh it a little sooner. */
export const TYPING_REFRESH_MS = 4_000;
/** How often a queue that waits for the main conversation looks again (covers a turn seen to start but never to end). */
export const QUEUE_RECHECK_MS = 5_000;
/** A running request with no turn event and no visible activity for this long ended unseen (stopped before it showed anything, a missed reply). */
export const RUNNING_QUIET_LIMIT_MS = 10 * 60 * 1000;
/** Owner messages older than this (Telegram keeps undelivered ones for a day) are not run: the person may no longer mean them. */
export const MESSENGER_MAX_MESSAGE_AGE_MS = 10 * 60 * 1000;
/** After a reconnect or a turn's end, the agent may start a turn of its own (a Task or Pickle report) that shows nothing yet; wait this long before sending. */
export const DISPATCH_SETTLE_MS = 3_000;
/** Stopping the channel says goodbye (unsent messages, the open question) for at most this long before the adapter stops. */
export const STOP_NOTICE_TIMEOUT_MS = 2_000;
/** While a question takes a typed answer, only these stay commands; any other `/...` text is the answer (a path, say). */
const QUESTION_TIME_COMMANDS = new Set(["stop", "status", "help", "start", "new", "lock", "unlock"]);
/** Telegram keeps voice memos for bots up to 20 MB; longer than this is refused before downloading. */
export const VOICE_MAX_SECONDS = 10 * 60;
export const VOICE_MAX_BYTES = 20 * 1024 * 1024;
/** The transcript quoted back to the owner is cut here; the main agent gets all of it. */
export const VOICE_ECHO_MAX_CHARS = 300;
export { ALARM_FORWARD_WINDOW_MS } from "../push/remote-alerts.js";
const DEDUPE_LIMIT = 1_000;
const CANCELLED_UNSHOWN_LIMIT = 50;
const PHOTO_MAX_BYTES = 20 * 1024 * 1024;

/** `/stop@MyBot` is how Telegram writes a command picked from the menu in some clients. */
function commandName(text: string): string {
  return text.slice(1).split(/\s/)[0].split("@")[0].toLowerCase();
}

export interface MessengerNotificationSettings {
  pickles: boolean;
  whileMacInUse: boolean;
}

export interface MessengerChannelConfig {
  enabled: boolean;
  credential?: string;
  notifications: MessengerNotificationSettings;
}

export interface MessengerChannelDeps {
  channel: MessengerChannelId;
  dataDir: string;
  audit: AuditLog;
  /** Builds the adapter for a credential, or says the credential cannot be right. */
  createAdapter: (credential: string) => MessengerAdapter | { invalid: true };
  /**
   * The main conversation can be reached: Picky.app's hub is connected, or, with the app closed, the Host that started this
   * gateway is linked (`GatewayCore.mainRequest`). Voice memos still need the app; their request fails with `appClosed`.
   */
  hubConnected: () => boolean;
  /** The gateway's link to the Host, which carries the main conversation's events; without it a reply could not be seen. */
  hostConnected: () => boolean;
  /** The phone and web channel is locked (`/status` says so). Absent: this gateway has no lock. */
  remoteLocked?: () => boolean;
  /** `/lock` after its confirmation (`GatewayCore.lockRemote`). */
  lockRemote?: (channel: MessengerChannelId, userId: string) => Promise<"locked" | "lockedUnsaved" | "already" | "unavailable" | "webOff">;
  hubRequest: (deviceId: string, request: HubRequest) => Promise<unknown>;
  pendingMainQuestion: () => PickyExtensionUiRequest | undefined;
  mainAgentName: () => string;
  rooms: () => readonly RemoteRoom[];
  macPresence: () => Promise<MacPresence | undefined>;
  /**
   * False while the user sends Pickle notifications (Pickle events, inbox items, alarms) to the phone app only
   * (`alertRoutes`). Replies to the owner's own messages are not notifications and always come here.
   */
  notificationsRoutedHere?: () => boolean;
  saveUpload: (bytes: Buffer, name: string | undefined, mime: string) => Promise<{ path: string }>;
  publishStatus: (status: MessengerChannelStatus) => void;
  /** The main room shows "busy" while the request runs, as for a web send. */
  onMainSend: () => void;
  onMainSettled: () => void;
  now?: () => number;
  newContextId?: () => string;
  /** Tests shorten the waits. */
  timing?: Partial<MessengerTiming>;
}

export interface MessengerTiming {
  idleGraceMs: number;
  queueRecheckMs: number;
  typingRefreshMs: number;
  runningQuietLimitMs: number;
  maxMessageAgeMs: number;
  dispatchSettleMs: number;
}

interface QueuedRequest {
  chatId: string;
  text: string;
  /** The earlier message the owner replied to; the main agent reads it as `## Replying to`. */
  replyTo?: PickyReplyReference;
  language: MessengerLanguage;
  queuedNoticeSent: boolean;
}

interface RunningRequest extends QueuedRequest {
  contextId: string;
  typingTimer?: NodeJS.Timeout;
}

interface OpenQuestion {
  session: QuestionSession;
  chatId: string;
  messageId?: string;
  /** The first send of the question; an update waits for it so it edits that message instead of adding one. */
  shown?: Promise<void>;
  language: MessengerLanguage;
  /** The daemon closed the question while our answer was on its way; a failed answer then ends it instead of reopening. */
  closedElsewhere?: boolean;
}

/** The reply a message or a queued request carries, spread into the next step only when there is one. */
function replyOf(source: { replyTo?: PickyReplyReference }): { replyTo?: PickyReplyReference } {
  return source.replyTo ? { replyTo: source.replyTo } : {};
}

/** Waits for `work`, but never longer than `ms`. */
function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    work.then(done, done);
  });
}

export class MessengerChannel {
  readonly channel: MessengerChannelId;
  private readonly store: MessengerStore;
  private readonly pairing: OwnerPairing;
  private readonly watcher: MainTurnWatcher;
  private readonly now: () => number;
  private readonly newContextId: () => string;
  private config: MessengerChannelConfig = { enabled: false, notifications: { pickles: true, whileMacInUse: false } };
  private adapter?: MessengerAdapter;
  private readonly lockConfirmations = new LockConfirmations();
  private adapterCredential?: string;
  private connection: MessengerConnection | { state: "invalid" } = { state: "connecting" };
  private loaded?: Promise<void>;
  private readonly seenEvents = new Set<string>();
  private queue: QueuedRequest[] = [];
  private running?: RunningRequest;
  private dispatching = false;
  private idleTimer?: NodeJS.Timeout;
  private recheckTimer?: NodeJS.Timeout;
  private quietTimer?: NodeJS.Timeout;
  /** Set while dispatching waits out `DISPATCH_SETTLE_MS`. */
  private settleTimer?: NodeJS.Timeout;
  /** Configuration and stop run one at a time, so two never start or leave behind an adapter. */
  private configuring: Promise<void> = Promise.resolve();
  /** One "not run" notice per run of old messages; a fresh owner message resets it. */
  private staleNoticeSent = false;
  /** When the hub or the Host link dropped; queued messages are not run after a gap longer than `maxMessageAgeMs`. */
  private disconnectedAtMs?: number;
  private question?: OpenQuestion;
  /** Questions the daemon closed before they were shown (the presence check was still pending). */
  private readonly cancelledUnshown = new Set<string>();
  /** Starts somewhere random so buttons from an earlier gateway process never match this one's questions. */
  private questionSerial = randomInt(1, 1_000_000);
  private lastOwnerMessageMs?: number;
  private ownerLanguage: MessengerLanguage = "en";
  private readonly notifyThrottle = new PushThrottle();
  private candidateTimer?: NodeJS.Timeout;
  private lastPublished?: string;
  /** Owner messages behind a voice memo wait here, so a text sent after it never overtakes it. */
  private intake: Promise<void> = Promise.resolve();
  private intakePending = 0;
  /**
   * Bumped by `/stop`, an owner reset, a long disconnect, and stopping the adapter: a voice memo or a message still on its way in
   * (transcribing, a photo downloading) then drops its result instead of quoting or sending it.
   */
  private intakeGeneration = 0;
  /** Alarm rings already forwarded, so a list sent again does not ring twice. */
  private readonly alarmRings = new AlarmRingTracker();
  private readonly timing: MessengerTiming;

  constructor(private readonly deps: MessengerChannelDeps) {
    this.timing = {
      idleGraceMs: IDLE_SETTLE_GRACE_MS,
      queueRecheckMs: QUEUE_RECHECK_MS,
      typingRefreshMs: TYPING_REFRESH_MS,
      runningQuietLimitMs: RUNNING_QUIET_LIMIT_MS,
      maxMessageAgeMs: MESSENGER_MAX_MESSAGE_AGE_MS,
      dispatchSettleMs: DISPATCH_SETTLE_MS,
      ...deps.timing,
    };
    this.channel = deps.channel;
    this.now = deps.now ?? (() => Date.now());
    this.newContextId = deps.newContextId ?? (() => `context-${randomUUID()}`);
    this.store = new MessengerStore(deps.dataDir, deps.channel);
    this.pairing = new OwnerPairing(this.now);
    this.watcher = new MainTurnWatcher(this.now);
    // Nothing is known yet about the main conversation the gateway just joined.
    this.holdDispatch();
  }

  /** Loads the saved owner and cursor once. */
  load(): Promise<void> {
    this.loaded ??= this.store.load().then(() => {
      this.ownerLanguage = messengerLanguage(this.store.owner?.languageCode);
    });
    return this.loaded;
  }

  /* --------------------------------------------------------------- */
  /* Configuration and status                                         */
  /* --------------------------------------------------------------- */

  configure(config: MessengerChannelConfig): Promise<void> {
    return this.serially(() => this.applyConfig(config));
  }

  stop(): Promise<void> {
    return this.serially(async () => {
      await this.stopAdapter();
      this.clearTimers();
    });
  }

  private serially(step: () => Promise<void>): Promise<void> {
    const run = this.configuring.then(step);
    this.configuring = run.catch(() => {});
    return run;
  }

  private async applyConfig(config: MessengerChannelConfig): Promise<void> {
    await this.load();
    this.config = config;
    if (this.needsAdapterChange()) {
      await this.stopAdapter();
      // What to run is read again after the stop, from the configuration that is current now.
      const wanted = this.wantedCredential();
      if (wanted) this.startAdapter(wanted);
    }
    this.publish(true);
  }

  private wantedCredential(): string | undefined {
    return this.config.enabled ? this.config.credential : undefined;
  }

  private needsAdapterChange(): boolean {
    const wanted = this.wantedCredential();
    return wanted !== this.adapterCredential || (wanted !== undefined && !this.adapter && this.connection.state !== "invalid");
  }

  status(): MessengerChannelStatus {
    const owner = this.store.owner;
    const account = this.store.account;
    const base = {
      channel: this.channel,
      ...(account && this.adapterCredential ? { account: { name: account.name, ...(account.username ? { username: account.username } : {}) } } : {}),
      ...(owner ? { owner: { name: owner.name, ...(owner.username ? { username: owner.username } : {}), approvedAt: owner.approvedAt } } : {}),
      candidates: owner ? [] : this.pairing.list().map((candidate) => ({
        name: candidate.name,
        ...(candidate.username ? { username: candidate.username } : {}),
        expiresAt: new Date(candidate.expiresAtMs).toISOString(),
      })),
    };
    if (!this.config.enabled) return { ...base, state: "off", candidates: [] };
    if (!this.config.credential) return { ...base, state: "tokenRequired", candidates: [] };
    const connection = this.connection;
    switch (connection.state) {
      case "invalid":
        return { ...base, state: "failed", failure: { code: "invalidCredential" } };
      case "connecting":
        return { ...base, state: "connecting" };
      case "connected":
        return { ...base, state: owner ? "connected" : "awaitingOwner" };
      case "reconnecting":
        return { ...base, state: "reconnecting", failure: { code: connection.reason, retryAt: connection.retryAt } };
      case "failed":
        return { ...base, state: "failed", failure: { code: connection.reason } };
    }
  }

  /** Sends the status when it changed, or always when `force`. */
  publish(force = false): void {
    const status = this.status();
    const serialized = JSON.stringify(status);
    if (!force && serialized === this.lastPublished) return;
    this.lastPublished = serialized;
    this.deps.publishStatus(status);
  }

  /* --------------------------------------------------------------- */
  /* Owner                                                            */
  /* --------------------------------------------------------------- */

  async approve(code: string): Promise<MessengerApprovalResult> {
    await this.load();
    if (!this.adapter || this.store.owner) {
      this.deps.audit.record({ action: "messenger.approve", channel: this.channel, result: "unavailable" });
      return "unavailable";
    }
    const outcome = this.pairing.approve(code);
    if (outcome.result !== "approved") {
      this.deps.audit.record({ action: "messenger.approve", channel: this.channel, result: outcome.result });
      this.publish();
      return outcome.result;
    }
    const candidate = outcome.candidate;
    this.deps.audit.record({ action: "messenger.approve", channel: this.channel, result: "approved", userId: candidate.userId });
    await this.makeOwner({
      userId: candidate.userId,
      chatId: candidate.chatId,
      name: candidate.name,
      ...(candidate.username ? { username: candidate.username } : {}),
      ...(candidate.languageCode ? { languageCode: candidate.languageCode } : {}),
    }, "hubCode");
    return "approved";
  }

  /** Stores the new owner and tells them; the same for a code typed into the Hub and an owner link opened in the messenger. */
  private async makeOwner(person: Omit<MessengerOwner, "approvedAt">, via: "hubCode" | "link"): Promise<void> {
    const owner: MessengerOwner = { ...person, approvedAt: new Date(this.now()).toISOString() };
    this.ownerLanguage = messengerLanguage(owner.languageCode);
    await this.store.setOwner(owner);
    this.deps.audit.record({ action: "messenger.pair", channel: this.channel, via, userId: owner.userId });
    logGateway("messenger owner approved", { channel: this.channel, via });
    this.publish(true);
    const copy = messengerCopy(this.ownerLanguage);
    void this.say(owner.chatId, `${copy.paired}\n\n${copy.help(this.deps.mainAgentName())}`);
  }

  /**
   * A one-time owner link for the Hub to show as a link and a QR code (decision 13). Only while the channel runs with a known bot
   * account and has no owner; a new link replaces the old one. The code stays in memory.
   */
  async ownerLink(): Promise<MessengerOwnerLinkAnswer> {
    await this.load();
    if (this.store.owner) return { unavailable: "hasOwner" };
    const username = this.store.account?.username;
    if (!this.adapter || !this.adapterCredential || this.connection.state !== "connected" || !username) return { unavailable: "notConnected" };
    const link = this.pairing.issueLink();
    this.deps.audit.record({ action: "messenger.link", channel: this.channel });
    return { link: { url: `https://t.me/${username}?start=${link.code}`, expiresAt: new Date(link.expiresAtMs).toISOString() } };
  }

  async resetOwner(): Promise<void> {
    await this.load();
    const hadOwner = this.store.owner !== undefined;
    await this.store.setOwner(undefined);
    this.pairing.clear();
    this.dropQueue();
    this.dropIntake();
    this.closeQuestion();
    if (this.running) this.finishRunning();
    if (hadOwner) this.deps.audit.record({ action: "messenger.owner.reset", channel: this.channel });
    this.publish(true);
  }

  /* --------------------------------------------------------------- */
  /* Adapter                                                          */
  /* --------------------------------------------------------------- */

  private startAdapter(credential: string): void {
    this.adapterCredential = credential;
    const created = this.deps.createAdapter(credential);
    if ("invalid" in created) {
      this.connection = { state: "invalid" };
      return;
    }
    this.adapter = created;
    this.connection = { state: "connecting" };
    created.start(this.adapterHost(created));
  }

  private async stopAdapter(): Promise<void> {
    const adapter = this.adapter;
    const open = this.question;
    // Voice memos still being transcribed, and what waits behind them, are not sent either.
    const unsent = this.queue.length + (this.running ? 1 : 0) + this.intakePending;
    this.adapter = undefined;
    this.adapterCredential = undefined;
    this.connection = { state: "connecting" };
    this.pairing.clear();
    this.dropQueue();
    this.dropIntake();
    this.question = undefined;
    if (this.running) this.finishRunning();
    if (!adapter) return;
    await settleWithin(this.farewell(adapter, open, unsent), STOP_NOTICE_TIMEOUT_MS);
    await adapter.stop();
  }

  /** The last words of a stopping adapter: the open question closes, and messages that will not be sent are counted. */
  private async farewell(adapter: MessengerAdapter, open: OpenQuestion | undefined, unsent: number): Promise<void> {
    const owner = this.store.owner;
    const closing = open ? this.editQuestionWith(adapter, open, this.questionEnding(open, messengerCopy(open.language).questionClosed)) : Promise.resolve();
    const notice = owner && unsent > 0
      ? adapter.sendText(owner.chatId, { text: this.copy().messengerRestarted(unsent), format: "plain" }).catch((error: unknown) => {
        logGateway("messenger send failed", { channel: this.channel, error: errorMessage(error) });
      })
      : Promise.resolve();
    await Promise.all([closing, notice]);
  }

  private adapterHost(adapter: MessengerAdapter): MessengerAdapterHost {
    const current = () => this.adapter === adapter;
    return {
      account: async (account: MessengerAccount) => {
        if (!current()) return;
        const { changed } = await this.store.useAccount(account);
        if (!current()) return;
        if (changed) {
          this.pairing.clear();
          logGateway("messenger account changed", { channel: this.channel });
        }
        this.publish();
      },
      connection: (connection) => {
        if (!current()) return;
        this.connection = connection;
        this.publish();
      },
      readCursor: () => this.store.cursor,
      commandMenu: () => commandMenus(),
      // A stopped adapter must not move the position the next one starts from; the refusal also ends its loop.
      writeCursor: (cursor) => (current() ? this.store.setCursor(cursor) : Promise.reject(new Error("adapter stopped"))),
      receive: async (event) => {
        if (!current()) return;
        try {
          await this.receive(event);
        } catch (error) {
          logGateway("messenger receive failed", { channel: this.channel, error: errorMessage(error) });
        }
      },
    };
  }

  /* --------------------------------------------------------------- */
  /* Inbound                                                          */
  /* --------------------------------------------------------------- */

  async receive(event: MessengerInbound): Promise<void> {
    if (this.seenEvents.has(event.eventId)) return;
    this.seenEvents.add(event.eventId);
    if (this.seenEvents.size > DEDUPE_LIMIT) this.seenEvents.delete(this.seenEvents.values().next().value as string);

    const decision = classifyInbound(event, this.store.owner);
    if (decision.kind === "drop") {
      this.recordDrop(decision.reason, event.sender.id);
      return;
    }
    if (event.kind === "message" && this.isStale(event)) {
      await this.dropStale(event, decision.kind === "owner");
      return;
    }
    const language = messengerLanguage(event.sender.languageCode);
    if (decision.kind === "pairing") {
      if (event.kind !== "message") return;
      const payload = startPayload(event.text);
      if (payload !== undefined && (await this.redeemOwnerLink(event, payload))) return;
      await this.sendCode(event, language);
      return;
    }
    this.ownerLanguage = language;
    if (event.kind === "button") {
      await this.pressButton(event, language);
      return;
    }
    await this.ownerMessage(event, language);
  }

  private isStale(event: Extract<MessengerInbound, { kind: "message" }>): boolean {
    return event.sentAtMs !== undefined && this.now() - event.sentAtMs > this.timing.maxMessageAgeMs;
  }

  /** An old message is never run and never gets a code; the owner hears once that it was not run. */
  private async dropStale(event: Extract<MessengerInbound, { kind: "message" }>, fromOwner: boolean): Promise<void> {
    this.recordDrop("stale", event.sender.id);
    if (!fromOwner || this.staleNoticeSent) return;
    this.staleNoticeSent = true;
    await this.say(event.chatId, messengerCopy(messengerLanguage(event.sender.languageCode)).staleMessage);
  }

  /** `/start <code>` from an owner link. True when it made the sender the owner; a wrong code is not counted as a guess. */
  private async redeemOwnerLink(event: InboundMessage, payload: string): Promise<boolean> {
    if (!this.adapter || this.store.owner) return false;
    const outcome = this.pairing.redeemLink(payload);
    if (outcome.result !== "approved") {
      this.deps.audit.record({ action: "messenger.link.redeem", channel: this.channel, result: "refused", userId: event.sender.id });
      return false;
    }
    await this.makeOwner({
      userId: event.sender.id,
      chatId: event.chatId,
      name: event.sender.displayName,
      ...(event.sender.username ? { username: event.sender.username } : {}),
      ...(event.sender.languageCode ? { languageCode: event.sender.languageCode } : {}),
    }, "link");
    return true;
  }

  private async sendCode(event: Extract<MessengerInbound, { kind: "message" }>, language: MessengerLanguage): Promise<void> {
    if (!this.adapter) return;
    const issued = this.pairing.issue(event.sender, event.chatId);
    if (issued.kind === "quiet") return;
    if (!issued.repeated) this.deps.audit.record({ action: "messenger.code", channel: this.channel, userId: event.sender.id });
    const copy = messengerCopy(language);
    await this.say(event.chatId, issued.repeated ? copy.pairingRepeated(issued.display) : copy.pairingCode(issued.display, Math.round(OWNER_CODE_TTL_MS / 60_000)));
    this.publish();
    this.scheduleCandidateRefresh();
  }

  private async ownerMessage(event: InboundMessage, language: MessengerLanguage): Promise<void> {
    this.lastOwnerMessageMs = this.now();
    this.staleNoticeSent = false;
    const copy = messengerCopy(language);
    const text = event.text?.trim() ?? "";
    const voice = voiceOf(event);
    // A voice memo's caption is not a command; a command never waits behind a voice memo.
    if (!voice && text.startsWith("/") && !this.answersQuestion(text)) {
      await this.command(event.chatId, text, language);
      return;
    }
    const unsupported = attachmentRefusal(event, copy);
    if (unsupported) {
      await this.say(event.chatId, unsupported);
      return;
    }
    const wanted = this.intakeStillWanted(event);
    // Whether this answers a question is decided now: a question that opens while a voice memo is transcribed, or while a
    // message waits behind one, does not take it as its answer.
    const asked = this.question;
    if (voice || this.intakePending > 0) {
      // Transcribing takes a while and must not hold up the next update (a /stop, a button), but what the owner sent after
      // the memo goes in after it.
      this.intakePending += 1;
      const generation = this.intakeGeneration;
      // `/stop`, an owner reset, or a channel that stopped or changed bot meanwhile drops what was waiting, as it drops its queue.
      const step = async () => {
        if (!wanted()) return;
        if (voice) await this.voiceMessage(event, voice, text, language, wanted, asked);
        else await this.contentMessage(event, text, language, wanted, asked);
      };
      this.intake = this.intake.then(step).catch((error: unknown) => {
        logGateway("messenger receive failed", { channel: this.channel, error: errorMessage(error) });
      }).finally(() => {
        // A drop already reset the count for this generation.
        if (generation === this.intakeGeneration) this.intakePending -= 1;
      });
      return;
    }
    await this.contentMessage(event, text, language, wanted, asked);
  }

  /** Whether what `event` brings in may still be quoted and sent: nothing dropped intake since, and its sender is still the owner. */
  private intakeStillWanted(event: InboundMessage): () => boolean {
    const generation = this.intakeGeneration;
    const adapter = this.adapter;
    return () => generation === this.intakeGeneration && this.adapter === adapter && this.store.owner?.userId === event.sender.id;
  }

  /** Drops every voice memo and message still on its way in; returns how many there were. */
  private dropIntake(): number {
    const dropped = this.intakePending;
    this.intakeGeneration += 1;
    this.intakePending = 0;
    this.intake = Promise.resolve();
    return dropped;
  }

  /** Text and photos for `asked` (the question open when the message arrived) while it is still open, or the queue. */
  private async contentMessage(event: InboundMessage, text: string, language: MessengerLanguage, wanted: () => boolean, asked: OpenQuestion | undefined): Promise<void> {
    const copy = messengerCopy(language);
    const paths = await this.savePhotos(event);
    if (!wanted()) return;
    if (!paths) {
      await this.say(event.chatId, copy.photoFailed);
      return;
    }
    if (!text && paths.length === 0) return;
    if (asked && this.question === asked) {
      if (text && paths.length === 0) await this.applyQuestionEffect(asked, asked.session.text(text));
      else await this.say(event.chatId, asked.session.answerFirstNotice);
      return;
    }
    this.enqueue({ chatId: event.chatId, text: submissionTextWithAttachments(text, paths), language, queuedNoticeSent: false, ...replyOf(event) });
  }

  /**
   * A voice memo: the Mac transcribes it (`dictation.transcribe`, the phone's dictation path), the owner sees what was heard, and
   * the transcript goes on as if it had been typed. A transcript is never a command, even when it starts with `/`.
   */
  private async voiceMessage(event: InboundMessage, voice: VoiceAttachment, caption: string, language: MessengerLanguage, wanted: () => boolean, asked: OpenQuestion | undefined): Promise<void> {
    const copy = messengerCopy(language);
    if ((voice.durationSeconds ?? 0) > VOICE_MAX_SECONDS || (voice.bytes ?? 0) > VOICE_MAX_BYTES) {
      await this.say(event.chatId, copy.voiceTooLong);
      return;
    }
    if (!this.deps.hubConnected()) {
      await this.say(event.chatId, copy.macOffline);
      return;
    }
    // Transcribing can take a couple of minutes; "typing" shows the memo was received, so it is not sent again.
    const stopTyping = this.typingWhileTranscribing(event.chatId);
    let transcript: Awaited<ReturnType<MessengerChannel["transcribe"]>>;
    try {
      transcript = await this.transcribe(voice, copy);
    } finally {
      stopTyping();
    }
    if (!wanted()) return;
    if (transcript.kind === "failed") {
      await this.say(event.chatId, transcript.line);
      return;
    }
    const echo = [...transcript.text];
    await this.say(event.chatId, copy.voiceQuote(echo.length > VOICE_ECHO_MAX_CHARS ? `${echo.slice(0, VOICE_ECHO_MAX_CHARS - 1).join("")}…` : transcript.text));
    // A `/stop` or an owner reset can land while the quote is on its way.
    if (!wanted()) return;
    const text = caption ? `${transcript.text}\n\n${caption}` : transcript.text;
    if (asked && this.question === asked) {
      await this.applyQuestionEffect(asked, asked.session.text(text));
      return;
    }
    this.enqueue({ chatId: event.chatId, text, language, queuedNoticeSent: false, ...replyOf(event) });
  }

  /** Shows "typing" in `chatId` until the returned function is called, where the platform has it. */
  private typingWhileTranscribing(chatId: string): () => void {
    const adapter = this.adapter;
    if (!adapter?.capabilities.typingIndicator) return () => {};
    void adapter.sendTyping(chatId);
    const timer = setInterval(() => {
      if (this.adapter !== adapter) return;
      void adapter.sendTyping(chatId);
    }, this.timing.typingRefreshMs);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  private async transcribe(voice: VoiceAttachment, copy: MessengerCopy): Promise<{ kind: "text"; text: string } | { kind: "failed"; line: string }> {
    const adapter = this.adapter;
    if (!adapter) return { kind: "failed", line: copy.voiceFailed };
    let filePath: string | undefined;
    try {
      const download = await adapter.download(voice, VOICE_MAX_BYTES);
      const directory = dataPath(this.deps.dataDir, "tmp");
      await ensureDirectory(directory);
      filePath = join(directory, `${this.channel}-voice-${randomBytes(9).toString("base64url")}.ogg`);
      await writeFileAtomic(filePath, download.bytes);
      this.deps.audit.record({ action: "messenger.command", channel: this.channel, type: "dictation.transcribe", bytes: download.bytes.byteLength });
      const data = await this.deps.hubRequest(this.deviceId(), { type: "dictation.transcribe", filePath, mime: "audio/ogg" });
      const text = (data as { text?: unknown } | undefined)?.text;
      return typeof text === "string" && text.trim() ? { kind: "text", text: text.trim() } : { kind: "failed", line: copy.voiceNoSpeech };
    } catch (error) {
      logGateway("messenger voice failed", { channel: this.channel, error: errorMessage(error) });
      return { kind: "failed", line: voiceFailureLine(error, copy) };
    } finally {
      // The hub deletes the file when it is done; this covers a request that never went out or failed.
      if (filePath) await rm(filePath, { force: true }).catch(() => {});
    }
  }

  /** A `/...` text that is the answer to the open question rather than a command. */
  private answersQuestion(text: string): boolean {
    if (!this.question?.session.acceptsText()) return false;
    return !QUESTION_TIME_COMMANDS.has(commandName(text));
  }

  /** The photos' paths on the Mac, or undefined when one could not be received. */
  private async savePhotos(event: Extract<MessengerInbound, { kind: "message" }>): Promise<string[] | undefined> {
    const paths: string[] = [];
    for (const attachment of event.attachments) {
      if (attachment.kind !== "photo" || !this.adapter) continue;
      try {
        const download = await this.adapter.download(attachment, PHOTO_MAX_BYTES);
        const saved = await this.deps.saveUpload(download.bytes, download.name, download.mime);
        paths.push(saved.path);
      } catch (error) {
        logGateway("messenger photo failed", { channel: this.channel, error: errorMessage(error) });
        return undefined;
      }
    }
    return paths;
  }

  private recordDrop(reason: InboundDropReason | "stale", userId: string): void {
    this.deps.audit.record({ action: "messenger.drop", channel: this.channel, reason, userId });
  }

  /* --------------------------------------------------------------- */
  /* Commands                                                         */
  /* --------------------------------------------------------------- */

  private async command(chatId: string, text: string, language: MessengerLanguage): Promise<void> {
    const copy = messengerCopy(language);
    switch (commandName(text)) {
      case "start":
      case "help":
        await this.say(chatId, copy.help(this.deps.mainAgentName()), "plain");
        return;
      case "status": {
        const rooms = this.deps.rooms().filter((room) => room.id !== MAIN_ROOM_ID && !room.archived);
        await this.say(chatId, copy.status({
          mac: this.deps.hubConnected(),
          mainBusy: this.running !== undefined || !this.watcher.isIdle(),
          queued: this.queue.length,
          question: this.question !== undefined || this.deps.pendingMainQuestion() !== undefined,
          running: rooms.filter((room) => room.status === "running").length,
          waiting: rooms.filter((room) => room.pendingQuestion || room.status === "waiting_for_input").length,
          remoteLocked: this.deps.remoteLocked?.() === true,
        }), "plain");
        return;
      }
      case "stop":
        await this.stopCommand(chatId, copy);
        return;
      case "new":
        await this.newCommand(chatId, copy);
        return;
      case "lock":
        await this.lockCommand(chatId, copy);
        return;
      case "unlock":
        await this.say(chatId, copy.unlockMacOnly);
        return;
      default:
        await this.say(chatId, copy.unknownCommand);
    }
  }

  /**
   * Something of this channel is still on its way into the main conversation or out of it: a request running or being sent,
   * messages waiting, a voice memo or photo still coming in, a question shown here, or a turn the watcher has not seen end.
   * `/new` waits for it, and so does a new conversation from the phone (`GatewayCore.commandContext`).
   */
  get workUnderWay(): boolean {
    return this.running !== undefined || this.dispatching || this.queue.length > 0 || this.intakePending > 0 || this.question !== undefined
      || !this.watcher.isIdle();
  }

  /** `/lock`: one confirmation with buttons; the press locks (`pressLockButton`). Already locked or nothing to lock says so. */
  private async lockCommand(chatId: string, copy: MessengerCopy): Promise<void> {
    if (!this.deps.lockRemote) return void (await this.say(chatId, copy.unknownCommand));
    if (this.deps.remoteLocked?.()) return void (await this.say(chatId, copy.lockAlready));
    const buttons = this.lockConfirmations.offer(copy, this.now());
    await this.adapter?.sendText(chatId, { text: copy.lockConfirm, format: "plain", buttons })
      .catch((error: unknown) => logGateway("messenger lock confirm failed", { channel: this.channel, error: errorMessage(error) }));
  }

  private async pressLockButton(event: Extract<MessengerInbound, { kind: "button" }>, copy: MessengerCopy): Promise<void> {
    const press = this.lockConfirmations.press(event.data, this.now());
    let line = press === "stale" ? copy.lockStale : copy.lockCancelled;
    if (press === "confirm" && this.deps.lockRemote) {
      const outcome = await this.deps.lockRemote(this.channel, event.sender.id).catch(() => undefined);
      const lines = { locked: copy.locked, lockedUnsaved: copy.lockedUnsaved, already: copy.lockAlready, unavailable: copy.lockUnavailable, webOff: copy.lockWebOff } as const;
      line = outcome ? lines[outcome] : copy.lockFailed;
    }
    await this.adapter?.answerButton(event.callbackId).catch(() => {});
    if (press !== "stale" && event.messageId) {
      await this.adapter?.editText(event.chatId, event.messageId, { text: line, format: "plain", buttons: [] }).catch(() => this.say(event.chatId, line));
    } else await this.say(event.chatId, line);
  }

  /** Someone else (a device) locked the phone and web channel: the owner hears it here, since Telegram still works. */
  async notifyRemoteLocked(): Promise<void> {
    const owner = this.store.owner;
    if (owner) await this.say(owner.chatId, this.copy().remoteLockedElsewhere);
  }

  /** Starts a new main conversation, only while nothing from here or the Mac is under way. */
  private async newCommand(chatId: string, copy: MessengerCopy): Promise<void> {
    if (this.workUnderWay || this.deps.pendingMainQuestion() !== undefined) {
      await this.say(chatId, copy.newBusy);
      return;
    }
    if (!this.deps.hubConnected()) {
      await this.say(chatId, copy.macOffline);
      return;
    }
    try {
      this.deps.audit.record({ action: "messenger.command", channel: this.channel, type: "main.new" });
      await this.deps.hubRequest(this.deviceId(), { type: "main.new" });
    } catch (error) {
      logGateway("messenger new conversation failed", { channel: this.channel, error: errorMessage(error) });
      await this.say(chatId, copy.newFailed);
      return;
    }
    await this.say(chatId, copy.newStarted);
  }

  private async stopCommand(chatId: string, copy: MessengerCopy): Promise<void> {
    // Voice memos still being transcribed (and what waits behind them) count as waiting messages too.
    const dropped = this.queue.length + this.dropIntake();
    this.dropQueue();
    const mainBusy = this.running !== undefined || !this.watcher.isIdle();
    if (!mainBusy) {
      await this.say(chatId, dropped > 0 ? copy.stopped(dropped) : copy.nothingToStop);
      return;
    }
    if (!this.deps.hubConnected()) {
      await this.say(chatId, copy.macOffline);
      return;
    }
    try {
      this.deps.audit.record({ action: "messenger.command", channel: this.channel, type: "main.abort" });
      await this.deps.hubRequest(this.deviceId(), { type: "main.abort" });
    } catch (error) {
      logGateway("messenger stop failed", { channel: this.channel, error: errorMessage(error) });
      await this.say(chatId, copy.stopFailed);
      return;
    }
    this.closeQuestion();
    // The abort has no settle event of its own; the request ends here, with the line below as its answer.
    if (this.running) this.finishRunning();
    // The stopped turn, whoever started it, is not waited on any more.
    this.watcher.abandon();
    this.clearIdleTimer();
    this.deps.onMainSettled();
    await this.say(chatId, copy.stopped(dropped));
    this.pump();
  }

  /* --------------------------------------------------------------- */
  /* Main conversation                                                */
  /* --------------------------------------------------------------- */

  private enqueue(request: QueuedRequest): void {
    // Nothing reaches the Mac without an owner, whatever path brought it here.
    if (!this.store.owner) return;
    const copy = messengerCopy(request.language);
    if (this.queue.length >= MESSENGER_QUEUE_LIMIT) {
      void this.say(request.chatId, copy.queueFull);
      return;
    }
    this.queue.push(request);
    this.pump();
    this.scheduleRecheck();
  }

  /** Sends the next waiting message when the main conversation is free. */
  pump(): void {
    if (this.queue.length === 0) return;
    const blocked = this.dispatchBlocked();
    if (blocked) {
      // Waiting behind something the person would call a conversation: say so once. A settle wait is too short to mention.
      if (blocked !== "settling") this.announceQueued();
      if (blocked !== "running") this.scheduleRecheck();
      return;
    }
    const next = this.queue.shift();
    if (!next) return;
    void this.dispatch(next);
  }

  private dispatchBlocked(): "running" | "busy" | "settling" | undefined {
    if (this.dispatching || this.running) return "running";
    // Without the Host link the main conversation may still be working, and its reply could not be seen.
    if (!this.deps.hubConnected() || !this.deps.hostConnected() || !this.watcher.isIdle() || this.deps.pendingMainQuestion() !== undefined) return "busy";
    if (this.settleTimer) return "settling";
    return undefined;
  }

  private announceQueued(): void {
    for (const request of this.queue) {
      if (request.queuedNoticeSent) continue;
      request.queuedNoticeSent = true;
      void this.say(request.chatId, messengerCopy(request.language).queued);
    }
  }

  /** Holds dispatching for `DISPATCH_SETTLE_MS`; a turn event inside it opens the turn as usual. */
  private holdDispatch(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = undefined;
      this.pump();
    }, this.timing.dispatchSettleMs);
    this.settleTimer.unref?.();
  }

  private async dispatch(request: QueuedRequest): Promise<void> {
    if (!this.store.owner) {
      this.dropQueue();
      return;
    }
    this.dispatching = true;
    const contextId = this.newContextId();
    const running: RunningRequest = { ...request, contextId };
    this.running = running;
    // An idle check armed for an earlier turn must not judge this one.
    this.clearIdleTimer();
    this.watcher.begin(contextId);
    this.armQuietTimer();
    this.startTyping(running);
    this.deps.onMainSend();
    this.deps.audit.record({ action: "messenger.command", channel: this.channel, type: "main.send", textChars: request.text.length });
    try {
      await this.deps.hubRequest(this.deviceId(), { type: "main.send", text: request.text, contextId, channel: this.channel, ...replyOf(request) });
    } catch (error) {
      logGateway("messenger main send failed", { channel: this.channel, error: errorMessage(error) });
      if (this.running === running && error instanceof HubRequestError && error.code === "timeout") {
        // The Mac may have taken it anyway: keep waiting for its turn (the quiet limit still ends it).
        void this.say(request.chatId, messengerCopy(request.language).sendUnconfirmed);
      } else if (this.running === running) {
        this.finishRunning();
        // The Mac refused it, so no turn of it will come: the next message need not wait for one.
        this.watcher.abandon();
        this.deps.onMainSettled();
        const copy = messengerCopy(request.language);
        void this.say(request.chatId, this.deps.hubConnected() ? copy.sendFailed : copy.macOffline);
      }
    } finally {
      this.dispatching = false;
    }
    if (!this.running) this.pump();
  }

  /** A main event from the Host link, after `MainConversation` folded it. */
  handleMainEvent(event: { type: string; [key: string]: unknown }): void {
    const result = this.watcher.observe(event);
    if (result.turnEvent && this.running) this.armQuietTimer();
    if (result.disarmIdleCheck) this.clearIdleTimer();
    if (result.turnEnded) {
      this.clearIdleTimer();
      this.holdDispatch();
    }
    if (result.armIdleCheck) this.armIdleTimer();
    if (result.settled) this.settle(result.settled);
    if (result.foreignReply) void this.forwardForeignReply(result.foreignReply);
    if (event.type === "mainExtensionUiRequested") void this.offerQuestion(event.request as PickyExtensionUiRequest);
    if (event.type === "mainExtensionUiCancelled" && typeof event.requestId === "string") this.questionCancelled(event.requestId);
    this.pump();
  }

  /** The hub or the Host link went away or came back. */
  connectionChanged(connected: boolean): void {
    if (!connected) {
      this.disconnectedAtMs ??= this.now();
      this.watcher.reset();
      if (this.running) {
        const running = this.running;
        this.finishRunning();
        this.deps.onMainSettled();
        void this.say(running.chatId, messengerCopy(running.language).disconnected);
      }
      this.closeQuestion();
    } else {
      this.dropQueueAfterLongDisconnect();
      this.holdDispatch();
    }
    this.pump();
  }

  /** Messages queued before a long disconnect are as old as the ones Telegram kept meanwhile: not run, and said so once. */
  private dropQueueAfterLongDisconnect(): void {
    const since = this.disconnectedAtMs;
    this.disconnectedAtMs = undefined;
    if (since === undefined || this.now() - since <= this.timing.maxMessageAgeMs) return;
    // A voice memo that waited out the gap is as old as the queue.
    this.dropIntake();
    if (this.queue.length === 0) return;
    const dropped = this.queue;
    this.dropQueue();
    for (const request of dropped) this.recordDrop("stale", this.store.owner?.userId ?? request.chatId);
    this.staleNoticeSent = true;
    void this.say(dropped[0].chatId, messengerCopy(dropped[0].language).staleMessage);
  }

  private settle(outcome: MainTurnOutcome): void {
    const running = this.running;
    if (!running) return;
    this.finishRunning();
    const copy = messengerCopy(running.language);
    switch (outcome.kind) {
      case "reply":
        void this.deliver(running.chatId, replyText(outcome, running.language));
        break;
      case "noReply":
        void this.say(running.chatId, copy.noReply);
        break;
      case "interrupted":
        void this.say(running.chatId, copy.interrupted);
        break;
      case "stoppedOnMac":
        // No event of the daemon ends this turn, so the web's Picky room is told here.
        this.deps.onMainSettled();
        this.holdDispatch();
        void this.say(running.chatId, copy.stoppedOnMac);
        break;
    }
    this.pump();
  }

  /** Ends the running request's bookkeeping. The caller says what the person reads. */
  private finishRunning(): void {
    const running = this.running;
    if (!running) return;
    if (running.typingTimer) clearInterval(running.typingTimer);
    this.running = undefined;
    this.watcher.forget();
    this.clearIdleTimer();
    this.clearQuietTimer();
  }

  private startTyping(running: RunningRequest): void {
    const adapter = this.adapter;
    if (!adapter?.capabilities.typingIndicator) return;
    void adapter.sendTyping(running.chatId);
    running.typingTimer = setInterval(() => {
      if (this.running !== running || this.question) return;
      void adapter.sendTyping(running.chatId);
    }, this.timing.typingRefreshMs);
    running.typingTimer.unref?.();
  }

  private armIdleTimer(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      const outcome = this.watcher.idleCheck();
      if (outcome) {
        this.settle(outcome);
        return;
      }
      // A Mac turn went quiet without an end of its own: it was stopped there, and the queue may go.
      if (this.watcher.closeIfQuiet()) {
        this.holdDispatch();
        this.pump();
      }
    }, this.timing.idleGraceMs);
    this.idleTimer.unref?.();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  /** Ends a running request that nothing has been heard of for `RUNNING_QUIET_LIMIT_MS` while no activity shows. */
  private armQuietTimer(): void {
    this.clearQuietTimer();
    this.quietTimer = setTimeout(() => {
      this.quietTimer = undefined;
      if (!this.running) return;
      if (this.watcher.activityShown) {
        this.armQuietTimer();
        return;
      }
      const outcome = this.watcher.idleCheck();
      if (outcome) this.settle(outcome);
    }, this.timing.runningQuietLimitMs);
    this.quietTimer.unref?.();
  }

  private clearQuietTimer(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = undefined;
  }

  private scheduleRecheck(): void {
    if (this.recheckTimer || this.queue.length === 0) return;
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = undefined;
      this.pump();
    }, this.timing.queueRecheckMs);
    this.recheckTimer.unref?.();
  }

  private dropQueue(): void {
    this.queue = [];
  }

  /** A completion report the main agent wrote for work asked from here recently. Other Mac turns stay on the Mac. */
  private async forwardForeignReply(reply: ForeignReply): Promise<void> {
    const owner = this.store.owner;
    if (!owner || !this.adapter) return;
    if (reply.replyKind !== "pickleCompletion" && reply.replyKind !== "taskCompletion") return;
    if (!(await this.otherTurnBelongsHere())) return;
    await this.deliver(owner.chatId, replyText(reply, this.ownerLanguage));
  }

  /* --------------------------------------------------------------- */
  /* Questions                                                        */
  /* --------------------------------------------------------------- */

  private async offerQuestion(request: PickyExtensionUiRequest | undefined): Promise<void> {
    const owner = this.store.owner;
    if (!request || !owner || !this.adapter || !isQuestionRequest(request)) return;
    if (!this.running) {
      if (!(await this.otherTurnBelongsHere())) return;
      // The question may have been answered or closed on the Mac while presence was asked.
      if (this.cancelledUnshown.has(request.id) || this.deps.pendingMainQuestion()?.id !== request.id) return;
    }
    if (!this.adapter || this.question?.session.requestId === request.id) return;
    this.closeQuestion();
    const language = this.running?.language ?? this.ownerLanguage;
    const copy = messengerCopy(language);
    if (!isMessengerAnswerable(request)) {
      await this.say(owner.chatId, copy.questionUnsupported);
      return;
    }
    this.questionSerial += 1;
    const open: OpenQuestion = { session: questionSession(request, this.questionSerial, language), chatId: owner.chatId, language };
    this.question = open;
    const adapter = this.adapter;
    let shown = false;
    open.shown = adapter.sendText(owner.chatId, open.session.render()).then((sent) => {
      open.messageId = sent.messageId;
      shown = true;
    }, (error: unknown) => {
      logGateway("messenger question send failed", { channel: this.channel, error: errorMessage(error) });
    });
    await open.shown;
    // A question the owner never saw must not take their next message as its answer or hold it back.
    if (shown || this.question !== open) return;
    this.question = undefined;
    await this.say(owner.chatId, copy.questionUnsupported);
    this.pump();
  }

  /**
   * A question or completion report from a turn no request from here started (a Pickle or Task report) comes here
   * soon after a message from here, and only while nobody uses the Mac unless the Hub says to send anyway.
   */
  private async otherTurnBelongsHere(): Promise<boolean> {
    if (!isWithinMainReplyWindow(this.lastOwnerMessageMs, this.now())) return false;
    if (this.config.notifications.whileMacInUse) return true;
    const presence = await this.deps.macPresence().catch(() => undefined);
    return !isMacInUse(presence);
  }

  private async pressButton(event: Extract<MessengerInbound, { kind: "button" }>, language: MessengerLanguage): Promise<void> {
    const adapter = this.adapter;
    if (!adapter) return;
    if (isLockButton(event.data)) return void (await this.pressLockButton(event, messengerCopy(language)));
    const open = this.question;
    // A button on another message (an earlier question, one from before a restart) is never this question's.
    if (!open || (open.messageId !== undefined && event.messageId !== undefined && event.messageId !== open.messageId)) {
      await adapter.answerButton(event.callbackId, messengerCopy(language).questionStale);
      return;
    }
    await this.applyQuestionEffect(open, open.session.press(event.data), event.callbackId);
  }

  private async applyQuestionEffect(open: OpenQuestion, effect: QuestionEffect, callbackId?: string): Promise<void> {
    const adapter = this.adapter;
    if (!adapter) return;
    const copy = messengerCopy(open.language);
    switch (effect.kind) {
      case "stale":
        if (callbackId) await adapter.answerButton(callbackId, copy.questionStale);
        return;
      case "reject":
        if (callbackId) await adapter.answerButton(callbackId, effect.notice);
        else await this.say(open.chatId, effect.notice);
        return;
      case "render":
        if (callbackId) await adapter.answerButton(callbackId);
        await this.showQuestion(open, open.session.render());
        return;
      case "answer": {
        try {
          this.deps.audit.record({ action: "messenger.command", channel: this.channel, type: "main.answer" });
          await this.deps.hubRequest(this.deviceId(), { type: "main.answer", requestId: open.session.requestId, value: effect.value });
        } catch (error) {
          logGateway("messenger answer failed", { channel: this.channel, error: errorMessage(error) });
          if (open.closedElsewhere) {
            // The daemon closed it meanwhile: there is nothing left to answer.
            if (callbackId) await adapter.answerButton(callbackId);
            if (this.question === open) this.question = undefined;
            await this.showQuestion(open, this.questionEnding(open, copy.questionClosed));
            this.pump();
            return;
          }
          open.session.reopen();
          if (callbackId) await adapter.answerButton(callbackId, copy.questionAnswerFailed);
          else await this.say(open.chatId, copy.questionAnswerFailed);
          return;
        }
        if (callbackId) await adapter.answerButton(callbackId);
        if (this.question === open) this.question = undefined;
        await this.showQuestion(open, this.questionEnding(open, effect.skipped ? copy.questionSkipped : copy.questionAnswered(effect.summary)));
        this.pump();
        return;
      }
    }
  }

  /** The last state of a question's message: what was asked, then how it ended. */
  private questionEnding(open: OpenQuestion, line: string): MessengerOutbound {
    const title = open.session.title;
    return { text: title ? `${title}\n${line}` : line, format: "plain", buttons: [] };
  }

  /** Replaces the question's message where the platform can edit; sends a new one where it cannot. */
  private async showQuestion(open: OpenQuestion, message: MessengerOutbound): Promise<void> {
    const adapter = this.adapter;
    if (!adapter) return;
    await this.editQuestionWith(adapter, open, message);
  }

  private async editQuestionWith(adapter: MessengerAdapter, open: OpenQuestion, message: MessengerOutbound): Promise<void> {
    await open.shown;
    try {
      if (open.messageId && adapter.capabilities.editMessages) {
        await adapter.editText(open.chatId, open.messageId, message);
      } else {
        const sent = await adapter.sendText(open.chatId, message);
        open.messageId = sent.messageId;
      }
    } catch (error) {
      logGateway("messenger question update failed", { channel: this.channel, error: errorMessage(error) });
    }
  }

  private questionCancelled(requestId: string): void {
    const open = this.question;
    if (!open || open.session.requestId !== requestId) {
      // Not shown yet (or never here): remember it so a pending offer does not show a closed question.
      this.cancelledUnshown.add(requestId);
      if (this.cancelledUnshown.size > CANCELLED_UNSHOWN_LIMIT) this.cancelledUnshown.delete(this.cancelledUnshown.values().next().value as string);
      return;
    }
    // Our own answer closes it too, and its cancel often comes before the hub's reply: the answer branch writes the last line.
    if (open.session.isFinished) {
      open.closedElsewhere = true;
      return;
    }
    this.question = undefined;
    void this.showQuestion(open, this.questionEnding(open, messengerCopy(open.language).questionClosed));
  }

  private closeQuestion(): void {
    const open = this.question;
    if (!open) return;
    this.question = undefined;
    if (open.messageId || open.shown) void this.showQuestion(open, this.questionEnding(open, messengerCopy(open.language).questionClosed));
  }

  /* --------------------------------------------------------------- */
  /* Notifications                                                    */
  /* --------------------------------------------------------------- */

  /** Pickle transitions the web push also judged (`diffRoomPushEvents`). */
  async notifyRoomEvents(events: readonly PushEvent[]): Promise<void> {
    const owner = this.store.owner;
    if (!owner || !this.sendsNotifications || this.deps.notificationsRoutedHere?.() === false) return;
    const pickleEvents = events.filter((event) => event.roomId !== MAIN_ROOM_ID);
    if (pickleEvents.length === 0) return;
    if (!this.config.notifications.whileMacInUse && isMacInUse(await this.deps.macPresence())) return;
    const copy = messengerCopy(this.ownerLanguage);
    for (const event of pickleEvents) {
      if (!this.notifyThrottle.allow(event.roomId, this.now())) continue;
      const title = shownRoomTitle(event.roomTitle, event.roomKind, this.ownerLanguage);
      const line = event.kind === "completed" ? copy.notifyCompleted(title)
        : event.kind === "question" ? copy.notifyQuestion(title)
          : copy.notifyFailed(title);
      await this.say(owner.chatId, line, "plain");
    }
  }

  /**
   * An item that just reached the inbox (`inboxItemArrived`), under the same switches and presence rule as Pickle events. Only its
   * title and how many files it carries, as plain text, like a Pickle notification's "title and status only"
   * (docs/remote-messenger-plan.md, "알림"): the owner asks Picky here to read the rest.
   */
  async notifyInboxArrival(item: InboxItemSummary): Promise<void> {
    const owner = this.store.owner;
    if (!owner || !(await this.mayNotify())) return;
    const copy = messengerCopy(this.ownerLanguage);
    const head = [copy.inboxItem(item.title), ...(item.attachmentCount > 0 ? [copy.inboxAttachments(item.attachmentCount)] : [])];
    await this.say(owner.chatId, `${head.join("\n")}\n\n${copy.inboxWhere}`, "plain");
  }

  /** The alarm list (`alarmsUpdated`); each alarm that has just started ringing is sent once (`AlarmRingTracker`). */
  async notifyAlarms(alarms: readonly Alarm[]): Promise<void> {
    const fresh = this.alarmRings.fresh(alarms, this.now());
    const owner = this.store.owner;
    if (fresh.length === 0 || !owner || !(await this.mayNotify())) return;
    const copy = messengerCopy(this.ownerLanguage);
    for (const alarm of fresh) await this.say(owner.chatId, copy.alarmRang(alarmLine(alarm)));
  }

  /**
   * This channel would send Pickle notifications now: on, connected to its owner, and the Hub's switch on. The gateway reads it
   * to know whether two channels could tell the same thing (`alertRoutes`).
   */
  get sendsNotifications(): boolean {
    return this.store.owner !== undefined && this.adapter !== undefined && this.config.enabled && this.config.notifications.pickles;
  }

  /** Notifications are on, and the Mac is not in use unless the Hub says to send anyway. */
  private async mayNotify(): Promise<boolean> {
    if (!this.sendsNotifications || this.deps.notificationsRoutedHere?.() === false) return false;
    if (this.config.notifications.whileMacInUse) return true;
    return !isMacInUse(await this.deps.macPresence().catch(() => undefined));
  }

  /* --------------------------------------------------------------- */
  /* Outbound                                                         */
  /* --------------------------------------------------------------- */

  /** A reply, split to the platform's size and labelled when it takes more than one message. */
  private async deliver(chatId: string, text: string): Promise<void> {
    const adapter = this.adapter;
    if (!adapter) return;
    const pieces = labelPieces(splitMessageText(text, adapter.capabilities.chunkLength), this.copy().partLabel);
    for (const piece of pieces) {
      try {
        await adapter.sendText(chatId, { text: piece, format: "markdown" });
      } catch (error) {
        logGateway("messenger reply failed", { channel: this.channel, error: errorMessage(error), textChars: piece.length });
        return;
      }
    }
  }

  private async say(chatId: string, text: string, format: MessengerOutbound["format"] = "plain"): Promise<void> {
    const adapter = this.adapter;
    if (!adapter) return;
    try {
      await adapter.sendText(chatId, { text, format });
    } catch (error) {
      logGateway("messenger send failed", { channel: this.channel, error: errorMessage(error) });
    }
  }

  private copy(): MessengerCopy {
    return messengerCopy(this.ownerLanguage);
  }

  /** What hub requests carry as the "device": the channel, never a person's id. */
  private deviceId(): string {
    return `messenger:${this.channel}`;
  }

  /** Candidates expire on their own; the Hub list follows without waiting for another message. */
  private scheduleCandidateRefresh(): void {
    if (this.candidateTimer) clearTimeout(this.candidateTimer);
    const next = this.pairing.nextExpiryMs();
    if (next === undefined) return;
    this.candidateTimer = setTimeout(() => {
      this.candidateTimer = undefined;
      this.publish();
      this.scheduleCandidateRefresh();
    }, Math.max(0, next - this.now()) + 50);
    this.candidateTimer.unref?.();
  }

  private clearTimers(): void {
    this.clearIdleTimer();
    this.clearQuietTimer();
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = undefined;
    if (this.candidateTimer) clearTimeout(this.candidateTimer);
    this.candidateTimer = undefined;
  }

  /** For tests and `/status`: how many messages wait. */
  get queuedCount(): number {
    return this.queue.length;
  }

  get failureCode(): MessengerFailureCode | undefined {
    return this.status().failure?.code;
  }
}

/** The line for a voice memo the Mac could not transcribe, by the hub's error code. */
function voiceFailureLine(error: unknown, copy: MessengerCopy): string {
  const code = error instanceof HubRequestError ? error.code : (error as { code?: unknown } | undefined)?.code;
  switch (code) {
    case "macPermission": return copy.voiceMacPermission;
    case "macService": return copy.voiceMacService;
    case "macUnavailable": return copy.voiceMacUnavailable;
    // Picky.app is closed while the Host keeps the Mac reachable (main-requests.ts): only the app transcribes.
    case "appClosed": return copy.voiceAppClosed;
    case "noSpeech": return copy.voiceNoSpeech;
    case "macOffline": return copy.macOffline;
    default: return copy.voiceFailed;
  }
}

/** The command menu in English (every other language) and Korean. */
function commandMenus(): MessengerCommandMenu[] {
  const menu = (copy: MessengerCopy) => [
    { name: "start", description: copy.menuStart },
    { name: "new", description: copy.menuNew },
    { name: "status", description: copy.menuStatus },
    { name: "stop", description: copy.menuStop },
    { name: "lock", description: copy.menuLock },
    { name: "help", description: copy.menuHelp },
  ];
  return [{ commands: menu(messengerCopy("en")) }, { language: "ko", commands: menu(messengerCopy("ko")) }];
}

/** A reply as it goes out. A failed turn sends what the agent had written, then Picky's sentence for the failure. */
function replyText(reply: Pick<ForeignReply, "text" | "failure" | "unfinished">, language: MessengerLanguage): string {
  if (!reply.failure) return reply.text;
  return [reply.unfinished, messengerFailureText(reply.failure, language)].filter(Boolean).join("\n\n");
}
