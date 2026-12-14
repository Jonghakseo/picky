/**
 * The Telegram adapter (docs/remote-messenger-plan.md): Bot API long polling,
 * so the Mac only ever opens outgoing HTTPS connections and needs no tunnel.
 *
 * Platform I/O only. It turns updates into `MessengerInbound` and hands them
 * over in order; who may talk, what a message means, and what to answer are
 * the common layer's (`MessengerChannel`).
 */
import { TELEGRAM_CALL_TIMEOUT_MS, TelegramApiError, TelegramBotApi, fetchFailureDetail, type TelegramCallbackQuery, type TelegramChat, type TelegramFetch, type TelegramMessage, type TelegramUpdate, type TelegramUser } from "./bot-api.js";
import { markdownToTelegramHtml } from "./format.js";
import { normalizeReplyExcerpt, type PickyReplyReference } from "../../../protocol-reply-reference.js";
import { withoutPieceLabel } from "../text.js";
import { errorMessage, logGateway } from "../../log.js";
import type {
  MessengerAdapter,
  MessengerAdapterHost,
  MessengerAttachment,
  MessengerCapabilities,
  MessengerChatType,
  MessengerDownload,
  MessengerDownloadable,
  MessengerInbound,
  MessengerOutbound,
  MessengerSender,
} from "../types.js";

export const TELEGRAM_POLL_TIMEOUT_SECONDS = 25;
export const TELEGRAM_MAX_TEXT = 4096;
export const TELEGRAM_BACKOFF_START_MS = 1_000;
export const TELEGRAM_BACKOFF_MAX_MS = 30_000;
export const TELEGRAM_SEND_ATTEMPTS = 5;
/** A long poll gets this long past its own `timeout` before it counts as a stuck connection (a half-open socket after sleep). */
export const TELEGRAM_POLL_GRACE_MS = 10_000;
/** Telegram bots may download files up to 20 MB. */
export const TELEGRAM_DOWNLOAD_MAX_BYTES = 20 * 1024 * 1024;
/** The same connection failure in a row is logged again after this many tries (about 10 minutes at the 30 s backoff). */
export const TELEGRAM_FAILURE_LOG_EVERY = 20;

export interface TelegramAdapterOptions {
  token: string;
  fetch?: TelegramFetch;
  /** Tests point this at a fake Bot API server. */
  apiOrigin?: string;
  /** Tests shorten the waits. */
  backoffStartMs?: number;
  backoffMaxMs?: number;
  pollTimeoutSeconds?: number;
  pollGraceMs?: number;
  callTimeoutMs?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  /** Tests read the connection log here. */
  log?: typeof logGateway;
}

export class TelegramAdapter implements MessengerAdapter {
  readonly channel = "telegram" as const;
  readonly capabilities: MessengerCapabilities = {
    buttons: true,
    editMessages: true,
    threads: false,
    files: true,
    typingIndicator: true,
    maxTextLength: TELEGRAM_MAX_TEXT,
    // HTML escaping and tags grow a piece; anything still too long is sent as plain text.
    chunkLength: 3500,
  };

  private readonly api: TelegramBotApi;
  private readonly abort = new AbortController();
  private loop?: Promise<void>;
  private host?: MessengerAdapterHost;
  private readonly backoffStartMs: number;
  private readonly backoffMaxMs: number;
  private readonly pollTimeoutSeconds: number;
  private readonly pollGraceMs: number;
  private readonly callTimeoutMs: number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  private readonly log: typeof logGateway;
  /** A send waiting out a rate limit says so in the Hub; the next success clears it. */
  private sendLimited = false;
  /** The connection failure logged last and how many times in a row it happened, so a stuck loop logs once, not every 30 s. */
  private failureStreak?: { signature: string; count: number };

  constructor(options: TelegramAdapterOptions) {
    this.api = new TelegramBotApi(options.token, options.fetch, options.apiOrigin);
    this.backoffStartMs = options.backoffStartMs ?? TELEGRAM_BACKOFF_START_MS;
    this.backoffMaxMs = options.backoffMaxMs ?? TELEGRAM_BACKOFF_MAX_MS;
    this.pollTimeoutSeconds = options.pollTimeoutSeconds ?? TELEGRAM_POLL_TIMEOUT_SECONDS;
    this.pollGraceMs = options.pollGraceMs ?? TELEGRAM_POLL_GRACE_MS;
    this.callTimeoutMs = options.callTimeoutMs ?? TELEGRAM_CALL_TIMEOUT_MS;
    this.sleep = options.sleep ?? abortableSleep;
    this.now = options.now ?? (() => Date.now());
    this.log = options.log ?? logGateway;
  }

  start(host: MessengerAdapterHost): void {
    if (this.loop) return;
    this.host = host;
    this.loop = this.run(host).catch((error: unknown) => {
      // Only a failing host callback (saving the bot account) gets here; the Hub stays on its last state.
      this.log("telegram receive loop ended", { error: errorMessage(error) });
    });
  }

  async stop(): Promise<void> {
    this.abort.abort();
    await this.loop;
  }

  private get stopped(): boolean {
    return this.abort.signal.aborted;
  }

  /** A send, edit, or download ends when the adapter stops, and on its own after `TELEGRAM_CALL_TIMEOUT_MS`. */
  private callSignal(): AbortSignal {
    return AbortSignal.any([this.abort.signal, AbortSignal.timeout(this.callTimeoutMs)]);
  }

  /** A long poll ends when the adapter stops, and as a network failure once it outlives its own timeout by `pollGraceMs`. */
  private pollSignal(): AbortSignal {
    return AbortSignal.any([this.abort.signal, AbortSignal.timeout(this.pollTimeoutSeconds * 1000 + this.pollGraceMs)]);
  }

  private async run(host: MessengerAdapterHost): Promise<void> {
    host.connection({ state: "connecting" });
    const me = await this.untilSuccess(host, () => this.api.call<TelegramUser>("getMe", {}, this.callSignal()));
    if (!me || this.stopped) return;
    this.noteRecovered("getMe");
    await host.account({ id: String(me.id), name: displayName(me), ...(me.username ? { username: me.username } : {}) });
    if (this.stopped) return;
    void this.setCommandMenu(host);
    let offset = parseCursor(host.readCursor());
    host.connection({ state: "connected" });
    let backoff = this.backoffStartMs;
    let failing = false;
    while (!this.stopped) {
      let updates: TelegramUpdate[];
      try {
        updates = await this.api.call<TelegramUpdate[]>("getUpdates", {
          ...(offset !== undefined ? { offset } : {}),
          timeout: this.pollTimeoutSeconds,
          allowed_updates: ["message", "edited_message", "callback_query", "channel_post"],
        }, this.pollSignal());
      } catch (error) {
        if (this.stopped || !(await this.waitAfterPollFailure(host, error, backoff))) return;
        failing = true;
        backoff = Math.min(backoff * 2, this.backoffMaxMs);
        continue;
      }
      if (failing) {
        failing = false;
        backoff = this.backoffStartMs;
        this.noteRecovered("getUpdates");
        host.connection({ state: "connected" });
      }
      if (!Array.isArray(updates)) continue;
      // Telegram drops what came before `offset`; an update older than that reaching here anyway was handled already.
      const floor = offset;
      updates = updates.filter((update) => Number.isSafeInteger(update.update_id) && (floor === undefined || update.update_id >= floor));
      if (updates.length === 0) continue;
      const next = Math.max(...updates.map((update) => update.update_id)) + 1;
      // Saved before handing anything over: a crash after this point loses these updates instead of running them twice.
      // Nothing is handed over until the position is saved, so trying again cannot run an update twice.
      if (!(await this.saveCursor(host, String(next)))) return;
      offset = next;
      for (const update of updates.sort((left, right) => left.update_id - right.update_id)) {
        if (this.stopped) return;
        const event = normalizeUpdate(update);
        if (event) await host.receive(event).catch(() => {});
      }
    }
  }

  /** Lists the commands in Telegram's menu, once per start. A failure only means the menu stays as it was. */
  private async setCommandMenu(host: MessengerAdapterHost): Promise<void> {
    for (const menu of host.commandMenu()) {
      if (this.stopped) return;
      try {
        await this.api.call("setMyCommands", {
          commands: menu.commands.map((command) => ({ command: command.name, description: command.description })),
          ...(menu.language ? { language_code: menu.language } : {}),
        }, this.callSignal());
      } catch (error) {
        // TelegramApiError never carries the token or the URL.
        this.log("messenger command menu failed", { channel: this.channel, ...(menu.language ? { language: menu.language } : {}), error: errorMessage(error) });
      }
    }
  }

  /** Saves where receiving left off, trying again with backoff until it works or the adapter stops. */
  private async saveCursor(host: MessengerAdapterHost, cursor: string): Promise<boolean> {
    let backoff = this.backoffStartMs;
    let failed = false;
    while (!this.stopped) {
      try {
        await host.writeCursor(cursor);
        if (failed) host.connection({ state: "connected" });
        return true;
      } catch {
        if (this.stopped) return false;
        failed = true;
        host.connection({ state: "reconnecting", reason: "failed", retryAt: new Date(this.now() + backoff).toISOString() });
        await this.sleep(backoff, this.abort.signal).catch(() => {});
        backoff = Math.min(backoff * 2, this.backoffMaxMs);
      }
    }
    return false;
  }

  /** Says why polling stopped working and waits before the next try. False when trying again cannot help. */
  private async waitAfterPollFailure(host: MessengerAdapterHost, error: unknown, backoff: number): Promise<boolean> {
    const failure = asTelegramError("getUpdates", error);
    const waitMs = failure.kind === "rateLimited" && failure.retryAfterSeconds !== undefined ? failure.retryAfterSeconds * 1000 : backoff;
    this.noteFailure(failure, failure.kind === "unauthorized" ? undefined : waitMs);
    if (failure.kind === "unauthorized") {
      host.connection({ state: "failed", reason: "unauthorized" });
      return false;
    }
    host.connection({ state: "reconnecting", reason: failure.failureCode, retryAt: new Date(this.now() + waitMs).toISOString() });
    await this.sleep(waitMs, this.abort.signal).catch(() => {});
    return !this.stopped;
  }

  /** Repeats a call until it works, the token is refused, or the adapter stops. */
  private async untilSuccess<T>(host: MessengerAdapterHost, call: () => Promise<T>): Promise<T | undefined> {
    let backoff = this.backoffStartMs;
    while (!this.stopped) {
      try {
        return await call();
      } catch (error) {
        if (this.stopped) return undefined;
        const failure = asTelegramError("getMe", error);
        const gaveUp = failure.kind === "unauthorized" || failure.kind === "badRequest";
        const waitMs = failure.kind === "rateLimited" && failure.retryAfterSeconds !== undefined ? failure.retryAfterSeconds * 1000 : backoff;
        this.noteFailure(failure, gaveUp ? undefined : waitMs);
        if (gaveUp) {
          host.connection({ state: "failed", reason: failure.failureCode });
          return undefined;
        }
        host.connection({ state: "reconnecting", reason: failure.failureCode, retryAt: new Date(this.now() + waitMs).toISOString() });
        await this.sleep(waitMs, this.abort.signal).catch(() => {});
        backoff = Math.min(backoff * 2, this.backoffMaxMs);
      }
    }
    return undefined;
  }

  /** A send that keeps failing for a transient reason is retried with backoff; anything else throws at once. */
  private async withRetry<T>(method: string, call: () => Promise<T>): Promise<T> {
    let backoff = this.backoffStartMs;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const result = await call();
        if (this.sendLimited) {
          this.sendLimited = false;
          this.host?.connection({ state: "connected" });
        }
        return result;
      } catch (error) {
        const failure = asTelegramError(method, error);
        if (!failure.isTransient || attempt >= TELEGRAM_SEND_ATTEMPTS || this.stopped) throw failure;
        const waitMs = failure.kind === "rateLimited" && failure.retryAfterSeconds !== undefined ? failure.retryAfterSeconds * 1000 : backoff;
        if (failure.kind === "rateLimited") {
          this.sendLimited = true;
          this.host?.connection({ state: "reconnecting", reason: "rateLimited", retryAt: new Date(this.now() + waitMs).toISOString() });
        }
        await this.sleep(waitMs, this.abort.signal).catch(() => {});
        backoff = Math.min(backoff * 2, this.backoffMaxMs);
      }
    }
  }

  /**
   * Logs why getMe or getUpdates failed: the first time, whenever the reason changes, and every
   * `TELEGRAM_FAILURE_LOG_EVERY` tries in a row. The Hub only says "network"; this line says which network failure.
   */
  private noteFailure(failure: TelegramApiError, retryInMs: number | undefined): void {
    // Codes only: the addresses tried and a rate limit's seconds change from try to try without the reason changing.
    const signature = [failure.method, failure.kind, failure.status ?? "", (failure.detail ?? "").replace(/ [0-9A-Fa-f.:]+:\d+/g, ""), failure.kind === "rateLimited" ? "" : failure.description].join("|");
    const streak = this.failureStreak?.signature === signature ? this.failureStreak : { signature, count: 0 };
    streak.count += 1;
    this.failureStreak = streak;
    if (streak.count !== 1 && streak.count % TELEGRAM_FAILURE_LOG_EVERY !== 0) return;
    this.log("telegram call failed", {
      method: failure.method,
      kind: failure.kind,
      status: failure.status,
      detail: failure.detail,
      description: failure.description || undefined,
      inARow: streak.count,
      retryInMs,
    });
  }

  /** Logs that Telegram answered again after logged failures. */
  private noteRecovered(method: string): void {
    const streak = this.failureStreak;
    if (!streak) return;
    this.failureStreak = undefined;
    this.log("telegram reachable again", { method, failedInARow: streak.count });
  }

  async sendText(chatId: string, message: MessengerOutbound): Promise<{ messageId: string }> {
    const markup = replyMarkup(message);
    const sent = await this.sendFormatted(message, (rendered) => this.withRetry("sendMessage", () => this.api.call<{ message_id: number }>("sendMessage", {
      chat_id: chatId,
      ...rendered,
      ...(markup ? { reply_markup: markup } : {}),
      link_preview_options: { is_disabled: true },
    }, this.callSignal())));
    return { messageId: String(sent.message_id) };
  }

  async editText(chatId: string, messageId: string, message: MessengerOutbound): Promise<void> {
    const markup = replyMarkup(message) ?? { inline_keyboard: [] };
    try {
      await this.sendFormatted(message, (rendered) => this.withRetry("editMessageText", () => this.api.call<unknown>("editMessageText", {
        chat_id: chatId,
        message_id: Number(messageId),
        ...rendered,
        reply_markup: markup,
        link_preview_options: { is_disabled: true },
      }, this.callSignal())));
    } catch (error) {
      if (error instanceof TelegramApiError && error.isNotModified) return;
      throw error;
    }
  }

  /** Markdown goes out as Telegram HTML; a piece Telegram cannot parse, or that grew past the limit, goes again as plain text. */
  private async sendFormatted<T>(message: MessengerOutbound, send: (rendered: { text: string; parse_mode?: "HTML" }) => Promise<T>): Promise<T> {
    if (message.format === "plain") return send({ text: message.text });
    const html = markdownToTelegramHtml(message.text);
    if ([...html].length > TELEGRAM_MAX_TEXT) return send({ text: message.text });
    try {
      return await send({ text: html, parse_mode: "HTML" });
    } catch (error) {
      if (error instanceof TelegramApiError && error.isParseError) return send({ text: message.text });
      throw error;
    }
  }

  async answerButton(callbackId: string, notice?: string): Promise<void> {
    await this.api.call("answerCallbackQuery", { callback_query_id: callbackId, ...(notice ? { text: notice } : {}) }, this.callSignal()).catch(() => {});
  }

  async sendTyping(chatId: string): Promise<void> {
    await this.api.call("sendChatAction", { chat_id: chatId, action: "typing" }, this.callSignal()).catch(() => {});
  }

  async download(attachment: MessengerDownloadable, maxBytes: number): Promise<MessengerDownload> {
    const limit = Math.min(maxBytes, TELEGRAM_DOWNLOAD_MAX_BYTES);
    const file = await this.withRetry("getFile", () => this.api.call<{ file_path?: string; file_size?: number }>("getFile", { file_id: attachment.ref }, this.callSignal()));
    if (!file.file_path) throw new TelegramApiError("getFile", "badRequest", undefined, "no file path");
    if (file.file_size !== undefined && file.file_size > limit) throw new TelegramApiError("getFile", "badRequest", undefined, "file too large");
    const bytes = await this.api.downloadFile(file.file_path, limit, this.callSignal());
    const name = file.file_path.split("/").pop();
    return { bytes, ...(name ? { name } : {}), mime: attachment.kind === "voice" ? "audio/ogg" : mimeFor(file.file_path) };
  }
}

/** A failure that is not a `TelegramApiError` (a bug, not the network) still retries as network, but keeps its name or code. */
function asTelegramError(method: string, error: unknown): TelegramApiError {
  if (error instanceof TelegramApiError) return error;
  return new TelegramApiError(method, "network", undefined, "", undefined, `unexpected ${fetchFailureDetail(undefined, error) ?? typeof error}`);
}

export function normalizeUpdate(update: TelegramUpdate): MessengerInbound | undefined {
  const eventId = `u${update.update_id}`;
  if (update.callback_query) return normalizeCallback(eventId, update.callback_query);
  const edited = update.edited_message ?? update.edited_channel_post;
  const message = update.message ?? update.channel_post ?? edited;
  if (!message) return undefined;
  const sender = message.from ? senderOf(message.from) : { id: String(message.sender_chat?.id ?? message.chat.id), displayName: "", isBot: false };
  return {
    kind: "message",
    eventId,
    chatId: String(message.chat.id),
    chatType: chatTypeOf(message.chat),
    sender,
    ...(textOf(message) !== undefined ? { text: textOf(message) } : {}),
    attachments: attachmentsOf(message),
    forwarded: isForwarded(message),
    edited: edited !== undefined,
    ...(typeof message.date === "number" && message.date > 0 ? { sentAtMs: message.date * 1000 } : {}),
    ...replyOf(message),
  };
}

/**
 * What a Telegram reply points at. A reply to the bot is the agent's message, with the piece label taken off; the quoted part,
 * when the person picked one, stands in for the whole message. Only the words travel: Picky keeps no map from Telegram message
 * ids to its sessions, so a reply to a Pickle notice still goes to the main conversation.
 */
function replyOf(message: TelegramMessage): { replyTo?: PickyReplyReference } {
  const original = message.reply_to_message;
  // Forwarding does not make third-party words the owner's, even for a manual quote.
  if (!original || isForwarded(original)) return {};
  const role = original.from?.is_bot === true ? "assistant" : "user";
  const quoted = typeof message.quote?.text === "string" && message.quote.text.trim() ? message.quote.text : undefined;
  const raw = quoted ?? textOf(original);
  if (!raw) return {};
  const excerpt = normalizeReplyExcerpt(role === "assistant" ? withoutPieceLabel(raw) : raw);
  return excerpt ? { replyTo: { role, excerpt, ...(quoted ? { partial: true } : {}) } } : {};
}

function normalizeCallback(eventId: string, query: TelegramCallbackQuery): MessengerInbound {
  return {
    kind: "button",
    eventId,
    callbackId: query.id,
    chatId: query.message ? String(query.message.chat.id) : "",
    chatType: query.message ? chatTypeOf(query.message.chat) : "other",
    sender: senderOf(query.from),
    ...(query.message ? { messageId: String(query.message.message_id) } : {}),
    data: typeof query.data === "string" ? query.data : "",
  };
}

function senderOf(user: TelegramUser): MessengerSender {
  return {
    id: String(user.id),
    displayName: displayName(user),
    ...(user.username ? { username: user.username } : {}),
    isBot: user.is_bot === true,
    ...(user.language_code ? { languageCode: user.language_code } : {}),
  };
}

function displayName(user: TelegramUser): string {
  return [user.first_name, user.last_name].filter((part) => typeof part === "string" && part.length > 0).join(" ").slice(0, 120);
}

function chatTypeOf(chat: TelegramChat): MessengerChatType {
  switch (chat.type) {
    case "private": return "private";
    case "group":
    case "supergroup": return "group";
    case "channel": return "channel";
    default: return "other";
  }
}

function textOf(message: TelegramMessage): string | undefined {
  const text = message.text ?? message.caption;
  return typeof text === "string" ? text : undefined;
}

function isForwarded(message: TelegramMessage): boolean {
  return message.forward_origin !== undefined || message.forward_from !== undefined || message.forward_from_chat !== undefined
    || message.forward_date !== undefined || message.is_automatic_forward === true;
}

function attachmentsOf(message: TelegramMessage): MessengerAttachment[] {
  if (Array.isArray(message.photo) && message.photo.length > 0) {
    const fitting = message.photo.filter((size) => size.file_size === undefined || size.file_size <= TELEGRAM_DOWNLOAD_MAX_BYTES);
    const largest = (fitting.length > 0 ? fitting : message.photo).reduce((best, size) => (size.width * size.height > best.width * best.height ? size : best));
    return [{ kind: "photo", ref: largest.file_id, ...(largest.file_size !== undefined ? { bytes: largest.file_size } : {}) }];
  }
  const voice = message.voice;
  if (voice && typeof voice.file_id === "string" && voice.file_id.length > 0) {
    return [{
      kind: "voice",
      ref: voice.file_id,
      ...(typeof voice.duration === "number" && voice.duration >= 0 ? { durationSeconds: voice.duration } : {}),
      ...(typeof voice.file_size === "number" && voice.file_size >= 0 ? { bytes: voice.file_size } : {}),
    }];
  }
  // Music files and round videos are not voice memos; the common layer says what it takes.
  if (message.voice !== undefined || message.audio !== undefined || message.video_note !== undefined) return [{ kind: "other" }];
  if (message.text === undefined) return [{ kind: "other" }];
  return [];
}

function replyMarkup(message: MessengerOutbound): { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> } | undefined {
  if (!message.buttons || message.buttons.length === 0) return undefined;
  return { inline_keyboard: message.buttons.map((row) => row.map((button) => ({ text: button.label, callback_data: button.data }))) };
}

function parseCursor(cursor: string | undefined): number | undefined {
  if (!cursor || !/^\d+$/.test(cursor)) return undefined;
  const value = Number(cursor);
  return Number.isSafeInteger(value) ? value : undefined;
}

function mimeFor(path: string): string {
  const extension = path.split(".").pop()?.toLowerCase();
  if (extension === "png") return "image/png";
  if (extension === "webp") return "image/webp";
  if (extension === "gif") return "image/gif";
  return "image/jpeg";
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

