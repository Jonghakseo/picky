/**
 * The Telegram part of the Remote access page and `picky telegram-*` (docs/remote-messenger-plan.md): the bot's token, its owner, and the
 * confirmation the command line waits for. A port of "Telegram" in `PickyRemoteAccessController.swift` and of
 * `PickyRemoteMessengerControl.swift`.
 *
 * The token goes from the caller to the system's secret store and from there to the gateway's socket, and nowhere else: never into a log,
 * an error, or a snapshot. The command line hears only until when an owner link is good, never the link.
 */
import type { MessengerControlRequest, MessengerControlSnapshot, MessengerAppControlAction } from "../../features/app-control/schema.js";
import type { GatewayToHubMessage, HubToGatewayMessage, MessengerApprovalResult, MessengerChannelStatus, MessengerOwnerLink, MessengerOwnerLinkUnavailable } from "../../remote/hub-protocol.js";
import type { RemoteAccessState } from "../remote-access-protocol.js";
import { isPlausibleBotToken, isTelegramWebLink, readConnectionCode, telegramAppUrl } from "./telegram-text.js";

/** The bot token in the system's secret store. */
export interface TokenStore {
  read(): Promise<string | undefined>;
  /** Rejects when it was not kept. */
  write(token: string): Promise<void>;
  delete(): Promise<void>;
}

export interface TelegramSettings {
  enabled: boolean;
  notifyPickles: boolean;
  notifyWhileMacInUse: boolean;
}

/** How long each step waits. The daemon's limit for `messengerConnect` is six minutes, so the three waits of a connect stay under that. */
export interface TelegramTimeouts {
  confirmation: number;
  /** The gateway reaching the bot after the token or the switch changed. */
  channel: number;
  /** The gateway answering an owner link request, or a connection code. */
  answer: number;
  settings: number;
}
export const TELEGRAM_TIMEOUTS: TelegramTimeouts = { confirmation: 300_000, channel: 30_000, answer: 5_000, settings: 5_000 };

export interface TelegramChannelOptions {
  tokens: TokenStore;
  settings: () => TelegramSettings;
  /** Writes the switch the way the page does; the save comes back through `settingsChanged`. */
  setEnabled: (enabled: boolean) => Promise<void>;
  gateway: () => "running" | "failed" | "other";
  isHubConnected: () => boolean;
  send: (message: HubToGatewayMessage) => void;
  /** Brings the Remote access page forward; false when no desktop client is there to show it. */
  showPage: () => boolean;
  readClipboard: () => Promise<string | undefined>;
  /** Opens the link in the Telegram app of this computer; false when there is none. */
  openInApp: (url: string) => Promise<boolean>;
  onChange: () => void;
  timeouts?: Partial<TelegramTimeouts>;
}

type ConfirmationKind = "turnOn" | "replaceBot" | "replaceBotAndTurnOn";
type ConfirmationAnswer = "confirmed" | "declined" | "timedOut" | "saveFailed" | "superseded";
interface Confirmation {
  id: number;
  kind: ConfirmationKind;
  /** A secret: saved only once the user confirms. */
  token?: string;
  finish: (answer: ConfirmationAnswer) => void;
}

/** A refusal the command line prints; the texts are the Mac app's. */
export class TelegramControlError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export type SaveTokenResult = "saved" | "invalid" | "refused";

export class TelegramChannel {
  private hasToken = false;
  private status?: MessengerChannelStatus;
  private approval?: MessengerApprovalResult;
  private approvalTimer?: NodeJS.Timeout;
  private ownerLink?: MessengerOwnerLink;
  private linkExpiry?: NodeJS.Timeout;
  private linkUnavailable?: MessengerOwnerLinkUnavailable;
  private linkRequestTimer?: NodeJS.Timeout;
  private confirmation?: Confirmation;
  private confirmations = 0;
  private waiters: (() => void)[] = [];
  private sending: Promise<void> = Promise.resolve();
  private readonly timeouts: TelegramTimeouts;
  readonly ready: Promise<void>;

  constructor(private readonly options: TelegramChannelOptions) {
    this.timeouts = { ...TELEGRAM_TIMEOUTS, ...options.timeouts };
    this.ready = this.readToken().then((token) => { this.hasToken = token !== undefined; });
  }

  view(): RemoteAccessState["telegram"] {
    const { status, ownerLink } = this;
    return {
      hasToken: this.hasToken,
      ...(status ? {
        status: {
          state: status.state,
          candidates: status.candidates.map(person),
          ...(status.account ? { account: person(status.account) } : {}),
          ...(status.owner ? { owner: { ...person(status.owner), approvedAt: Date.parse(status.owner.approvedAt) } } : {}),
          ...(status.failure ? { failure: status.failure.code, ...(status.failure.retryAt ? { retryAt: Date.parse(status.failure.retryAt) } : {}) } : {}),
        },
      } : {}),
      ...(ownerLink ? { ownerLink: { url: ownerLink.url, expiresAt: Date.parse(ownerLink.expiresAt) } } : {}),
      isRequestingLink: this.linkRequestTimer !== undefined,
      ...(this.linkUnavailable ? { linkUnavailable: this.linkUnavailable } : {}),
      isApproving: this.approvalTimer !== undefined,
      ...(this.approval ? { approval: this.approval } : {}),
      ...(this.confirmation ? { confirmation: { id: this.confirmation.id, kind: this.confirmation.kind } } : {}),
    };
  }

  // MARK: What changed around it

  /** After the new settings are in force. */
  async settingsChanged(previous: TelegramSettings): Promise<void> {
    const { enabled } = this.options.settings();
    if (!enabled) this.clearLink();
    // An answer to a code typed while the channel was on means nothing once it is off.
    if (previous.enabled && !enabled) this.clearApproval();
    this.changed();
    // The switch itself answers a request that only asked to turn it on, and saves the token that came with it. A request for another bot
    // stays: the switch says nothing about the bot.
    const { confirmation } = this;
    if (!enabled || confirmation?.kind !== "turnOn") return;
    const isSaved = confirmation.token === undefined || (await this.saveToken(confirmation.token)) === "saved";
    if (this.confirmation === confirmation) confirmation.finish(isSaved ? "confirmed" : "saveFailed");
  }

  /** The gateway stopped or was replaced: nothing it said holds any more. */
  gatewayStopped(): void {
    this.status = undefined;
    this.clearApproval();
    this.clearLink();
    this.changed();
  }

  /** The gateway or its connection changed state. */
  noteGateway(): void {
    this.changed();
  }

  /** The channel's settings with the token read at that moment. Sent on every connection and change, so the gateway keeps nothing itself. */
  sendConfig(): Promise<void> {
    // One after the other: a slow read must not put an older token behind a newer one.
    this.sending = this.sending.then(async () => {
      if (!this.options.isHubConnected()) return;
      const token = this.options.settings().enabled ? await this.readToken() : undefined;
      const { enabled, notifyPickles, notifyWhileMacInUse } = this.options.settings();
      this.options.send({
        type: "hub.messenger.config",
        channel: "telegram",
        enabled,
        ...(enabled && token !== undefined ? { credential: token } : {}),
        notifications: { pickles: notifyPickles, whileMacInUse: notifyWhileMacInUse },
      });
    });
    return this.sending;
  }

  handle(message: Extract<GatewayToHubMessage, { type: `gateway.messenger.${string}` }>): void {
    switch (message.type) {
      case "gateway.messenger.status":
        if (message.status.channel !== "telegram") return;
        this.status = message.status;
        // A link is good only while the bot waits for its owner.
        if (message.status.state !== "awaitingOwner" || message.status.owner) this.clearLink();
        break;
      case "gateway.messenger.ownerLink":
        if (message.channel !== "telegram" || this.linkRequestTimer === undefined) return;
        this.finishLinkRequest();
        this.clearLink();
        if ("link" in message) this.showLink(message.link);
        else this.linkUnavailable = message.unavailable;
        break;
      case "gateway.messenger.approval":
        if (message.channel !== "telegram") return;
        this.clearApproval();
        this.approval = message.result;
        break;
    }
    this.changed();
  }

  // MARK: The page's actions

  async saveToken(raw: string): Promise<SaveTokenResult> {
    const token = raw.trim();
    if (!isPlausibleBotToken(token)) return "invalid";
    const isNew = (await this.readToken()) !== token;
    try {
      await this.options.tokens.write(token);
    } catch {
      return "refused";
    }
    this.hasToken = true;
    this.clearApproval();
    if (isNew) {
      // What the gateway said was about the old bot.
      this.status = undefined;
      this.clearLink();
    }
    this.changed();
    await this.sendConfig();
    return "saved";
  }

  /** False when the secret store refused. */
  async removeToken(): Promise<boolean> {
    this.clearLink();
    const isRemoved = await this.options.tokens.delete().then(() => true, () => false);
    this.hasToken = (await this.readToken()) !== undefined;
    this.clearApproval();
    this.changed();
    await this.sendConfig();
    return isRemoved;
  }

  /** Whether the code was sent. */
  approve(raw: string): boolean {
    if (!this.options.isHubConnected() || this.approvalTimer !== undefined) return false;
    const code = readConnectionCode(raw);
    if (code.kind === "unreadable") {
      this.approval = "wrongCode";
      this.changed();
    }
    if (code.kind !== "send") return false;
    this.approval = undefined;
    this.options.send({ type: "hub.messenger.approve", channel: "telegram", code: code.code });
    this.approvalTimer = later(this.timeouts.answer, () => {
      // No answer means that the code could not be checked; saying nothing would read as success.
      this.clearApproval();
      this.approval = "unavailable";
      this.changed();
    });
    this.changed();
    return true;
  }

  dismissApproval(): void {
    this.approval = undefined;
    this.changed();
  }

  disconnectOwner(): void {
    // Without the connection the request would be lost and the owner would silently stay.
    if (!this.options.isHubConnected()) return;
    this.approval = undefined;
    this.clearLink();
    this.options.send({ type: "hub.messenger.resetOwner", channel: "telegram" });
    this.changed();
  }

  requestLink(): void {
    if (!this.options.isHubConnected() || this.linkRequestTimer !== undefined) return;
    // The gateway voids the old link when it makes a new one, so the old code must not stay on screen.
    this.clearLink();
    this.linkRequestTimer = later(this.timeouts.answer, () => {
      this.finishLinkRequest();
      this.changed();
    });
    this.options.send({ type: "hub.messenger.ownerLink", channel: "telegram" });
    this.changed();
  }

  /** The owner link for the browser or the Telegram app, whichever the system picks; undefined when there is none to open. */
  linkToOpen(): string | undefined {
    return this.ownerLink && isTelegramWebLink(this.ownerLink.url) ? this.ownerLink.url : undefined;
  }

  async answerConfirmation(id: number, isConfirmed: boolean): Promise<void> {
    const { confirmation } = this;
    if (confirmation?.id !== id) return;
    if (!isConfirmed) return confirmation.finish("declined");
    if (confirmation.token !== undefined && (await this.saveToken(confirmation.token)) !== "saved") return confirmation.finish("saveFailed");
    // Saving takes a moment, in which a newer request may have taken over or the time may have run out.
    if (this.confirmation !== confirmation) return;
    if (confirmation.kind !== "replaceBot" && !this.options.settings().enabled) await this.options.setEnabled(true);
    confirmation.finish("confirmed");
  }

  stop(): void {
    this.confirmation?.finish("timedOut");
    this.clearApproval();
    this.finishLinkRequest();
    this.clearLink();
  }

  // MARK: `picky telegram-*`

  async control(action: MessengerAppControlAction, request: MessengerControlRequest): Promise<MessengerControlSnapshot> {
    await this.ready;
    switch (action) {
      case "messengerStatus": return this.snapshot();
      case "messengerOwnerLink": return this.linkSnapshot(request.openLinkOnMac === true);
      case "messengerOff":
        if (this.options.settings().enabled) {
          await this.options.setEnabled(false);
          await this.until(this.timeouts.settings, () => !this.options.settings().enabled);
        }
        return this.snapshot();
      case "messengerConnect": return this.connect(request);
    }
  }

  private async connect({ token: given, tokenFromClipboard, openLinkOnMac }: MessengerControlRequest): Promise<MessengerControlSnapshot> {
    const token = await this.tokenToConnect(given, tokenFromClipboard === true);
    const { enabled } = this.options.settings();
    const saved = token === undefined ? undefined : await this.readToken();
    const isOther = token !== undefined && token !== saved;
    // Everything the command line changes waits for a click here: turning Telegram on, and any other bot.
    const kind: ConfirmationKind | undefined = enabled ? (isOther ? "replaceBot" : undefined) : isOther && this.hasToken ? "replaceBotAndTurnOn" : "turnOn";
    if (kind) await this.confirm(kind, token);
    await this.until(this.timeouts.channel, () => ["awaitingOwner", "connected", "failed"].includes(this.snapshot().state));
    return this.snapshot().state === "awaitingOwner" ? this.linkSnapshot(openLinkOnMac === true) : this.snapshot();
  }

  private async tokenToConnect(given: string | undefined, fromClipboard: boolean): Promise<string | undefined> {
    if (given === undefined && !fromClipboard) {
      if (this.hasToken) return undefined;
      throw new TelegramControlError("MESSENGER_TOKEN_REQUIRED", "No Telegram bot token is saved. Copy the token BotFather sent, then run picky telegram-connect --from-clipboard.");
    }
    const token = (given ?? (await this.options.readClipboard()))?.trim() ?? "";
    if (isPlausibleBotToken(token)) return token;
    throw new TelegramControlError("MESSENGER_TOKEN_INVALID", given === undefined
      ? "The clipboard does not hold a Telegram bot token. Copy the token BotFather sent and try again."
      : "That is not a Telegram bot token.");
  }

  /** One request waits at a time: a newer one takes the confirmation over. Resolves once the user confirmed. */
  private async confirm(kind: ConfirmationKind, token: string | undefined): Promise<void> {
    if (!this.options.showPage()) throw new TelegramControlError("APP_CONTROL_UNAVAILABLE", "Picky is not open, so nobody can confirm this. Open Picky and try again.");
    this.confirmation?.finish("superseded");
    const answer = await new Promise<ConfirmationAnswer>((resolve) => {
      const timer = later(this.timeouts.confirmation, () => confirmation.finish("timedOut"));
      const confirmation: Confirmation = {
        id: (this.confirmations += 1),
        kind,
        ...(token === undefined ? {} : { token }),
        finish: (result) => {
          clearTimeout(timer);
          if (this.confirmation === confirmation) this.confirmation = undefined;
          resolve(result);
          this.changed();
        },
      };
      this.confirmation = confirmation;
      this.changed();
    });
    const subject = { turnOn: "turn Telegram on", replaceBot: "replace the Telegram bot", replaceBotAndTurnOn: "replace the Telegram bot and turn Telegram on" }[kind];
    switch (answer) {
      case "confirmed": return;
      case "declined": throw new TelegramControlError("MESSENGER_NOT_CONFIRMED", `The user did not ${subject}.`);
      case "timedOut": throw new TelegramControlError("MESSENGER_CONFIRM_TIMEOUT", `Nobody answered the Telegram confirmation in Picky's Hub within 5 minutes, so Picky did not ${subject}.`);
      case "saveFailed": throw new TelegramControlError("MESSENGER_TOKEN_SAVE_FAILED", "Picky could not save the token in the system's secret store. Try again.");
      case "superseded": throw new TelegramControlError("MESSENGER_SUPERSEDED", "A newer picky telegram-connect took over this confirmation.");
    }
  }

  /** Shows a new owner link on the page and, when asked, in the Telegram app here: never in a browser tab, which an agent could read. */
  private async linkSnapshot(openHere: boolean): Promise<MessengerControlSnapshot> {
    if (this.options.isHubConnected()) {
      this.requestLink();
      await this.until(this.timeouts.answer, () => this.linkRequestTimer === undefined);
    }
    const link = this.ownerLink;
    if (!link) return this.snapshot();
    this.options.showPage();
    const appUrl = openHere ? telegramAppUrl(link.url) : undefined;
    const openedOnMac = appUrl !== undefined && (await this.options.openInApp(appUrl));
    return this.snapshot({ expiresAt: link.expiresAt, openedOnMac });
  }

  /** The channel as the page's row reads it. With no report of the gateway yet, the settings and the secret store say what it is. */
  private snapshot(ownerLink?: { expiresAt: string; openedOnMac: boolean }): MessengerControlSnapshot {
    const { enabled } = this.options.settings();
    const { status } = this;
    const base = { channel: "telegram" as const, enabled, tokenSaved: this.hasToken, ...(status?.account ? { account: person(status.account) } : {}) };
    if (!enabled) return { ...base, state: "off" };
    if (!this.hasToken) return { ...base, state: "tokenRequired" };
    const gateway = this.options.gateway();
    if (gateway === "failed") return { ...base, state: "failed", failure: { code: "failed" } };
    if (gateway !== "running" || !status) return { ...base, state: "connecting" };
    // The gateway can be one message behind a token that was just saved.
    const isBehind = status.state === "off" || status.state === "tokenRequired" || (status.state === "connected" && !status.owner);
    const state = isBehind ? "connecting" : status.state;
    return {
      ...base,
      state,
      ...(status.owner ? { owner: { ...person(status.owner), approvedAt: status.owner.approvedAt } } : {}),
      ...(status.failure ? { failure: { code: status.failure.code, ...(status.failure.retryAt ? { retryAt: status.failure.retryAt } : {}) } } : {}),
      ...(state === "awaitingOwner" && ownerLink && Date.parse(ownerLink.expiresAt) > Date.now() ? { ownerLink } : {}),
    };
  }

  // MARK: Parts

  private readToken(): Promise<string | undefined> {
    return this.options.tokens.read().then((token) => token?.trim() || undefined, () => undefined);
  }

  private showLink(link: MessengerOwnerLink): void {
    this.ownerLink = link;
    this.linkExpiry = later(Math.max(0, Date.parse(link.expiresAt) - Date.now()), () => {
      this.clearLink();
      this.changed();
    });
  }

  private clearLink(): void {
    clearTimeout(this.linkExpiry);
    this.ownerLink = undefined;
    this.linkUnavailable = undefined;
  }

  private finishLinkRequest(): void {
    clearTimeout(this.linkRequestTimer);
    this.linkRequestTimer = undefined;
  }

  private clearApproval(): void {
    clearTimeout(this.approvalTimer);
    this.approvalTimer = undefined;
    this.approval = undefined;
  }

  private changed(): void {
    for (const check of [...this.waiters]) check();
    this.options.onChange();
  }

  /** Resolves when the condition holds after a change, or when the time is up. */
  private until(timeoutMs: number, condition: () => boolean): Promise<void> {
    if (condition()) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        this.waiters = this.waiters.filter((waiter) => waiter !== check);
        resolve();
      };
      const check = (): void => { if (condition()) finish(); };
      const timer = later(timeoutMs, finish);
      this.waiters.push(check);
    });
  }
}

const person = ({ name, username }: { name: string; username?: string }): { name: string; username?: string } => ({ name, ...(username ? { username } : {}) });

function later(ms: number, run: () => void): NodeJS.Timeout {
  // Node fires a longer timer at once.
  const timer = setTimeout(run, Math.min(ms, 2 ** 31 - 1));
  timer.unref();
  return timer;
}
