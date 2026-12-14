/**
 * An in-process stand-in for the Telegram Bot API, for tests only.
 *
 * It answers the calls the adapter makes the way Telegram documents them
 * (`getMe`, long-polling `getUpdates` with `offset`, `sendMessage`,
 * `editMessageText`, `answerCallbackQuery`, `sendChatAction`, `setMyCommands`,
 * `getFile`, file downloads) and records every call. Failures are queued per method. Nothing
 * here touches the network.
 */
import type { TelegramFetch, TelegramUpdate } from "../telegram/bot-api.js";

export interface FakeCall {
  method: string;
  params: Record<string, unknown>;
  /** The id `sendMessage` gave the message it sent. */
  sentMessageId?: number;
}

export interface FakeFailure {
  status: number;
  description?: string;
  retryAfter?: number;
  /** Throw from fetch itself, as a dropped connection does. The message quotes the URL, as undici's do. */
  network?: boolean;
}

export interface FakeUser {
  id: number;
  first_name: string;
  username?: string;
  is_bot?: boolean;
  language_code?: string;
}

export class FakeTelegram {
  readonly origin = "https://api.telegram.org";
  readonly calls: FakeCall[] = [];
  readonly offsets: Array<number | undefined> = [];
  bot = { id: 777000111, is_bot: true, first_name: "Picky Bot", username: "picky_test_bot" };
  /** The clock `message.date` is read from; tests share the channel's fake clock. */
  now: () => number = () => Date.now();
  /** Calls of these methods never answer; only their abort signal ends them, as with a stuck connection. */
  readonly hanging = new Set<string>();
  /** When set, getUpdates ignores `offset` and hands everything over again, as a confused server would. */
  redeliver = false;
  /** Runs before a call is answered; a promise it returns holds the answer until it settles. */
  beforeAnswer?: (call: FakeCall) => Promise<void> | void;
  private updates: TelegramUpdate[] = [];
  private nextUpdateId = 500;
  private nextMessageId = 1;
  private readonly failures = new Map<string, FakeFailure[]>();
  private readonly files = new Map<string, { path: string; bytes: Buffer }>();
  private waiters: Array<() => void> = [];

  constructor(readonly token: string) {}

  readonly fetch: TelegramFetch = async (url, init) => {
    const fileMatch = url.startsWith(`${this.origin}/file/bot`) ? url.slice(`${this.origin}/file/bot`.length) : undefined;
    if (fileMatch !== undefined) return this.downloadFile(fileMatch);
    const prefix = `${this.origin}/bot`;
    if (!url.startsWith(prefix)) throw new Error(`unexpected url ${url}`);
    const rest = url.slice(prefix.length);
    const slash = rest.lastIndexOf("/");
    const token = rest.slice(0, slash);
    const method = rest.slice(slash + 1);
    const params = init.body ? JSON.parse(init.body) as Record<string, unknown> : {};
    const call: FakeCall = { method, params };
    this.calls.push(call);
    const failure = this.failures.get(method)?.shift();
    if (failure?.network) throw new TypeError(`fetch failed for ${url}`);
    if (this.hanging.has(method)) await hangUntilAborted(init.signal);
    if (token !== this.token) return reply(401, { ok: false, error_code: 401, description: "Unauthorized" });
    if (failure) {
      return reply(failure.status, {
        ok: false,
        error_code: failure.status,
        description: failure.description ?? "failure",
        ...(failure.retryAfter !== undefined ? { parameters: { retry_after: failure.retryAfter } } : {}),
      });
    }
    // Only a held call waits: an extra tick on every call would change the order other tests rely on.
    const held = this.beforeAnswer?.(call);
    if (held) await held;
    const result = await this.answer(method, params, init.signal);
    if (method === "sendMessage") call.sentMessageId = (result as { message_id: number }).message_id;
    return reply(200, { ok: true, result });
  };

  /** The next `count` calls of `method` fail like this. */
  failNext(method: string, failure: FakeFailure, count = 1): void {
    const queue = this.failures.get(method) ?? [];
    for (let index = 0; index < count; index += 1) queue.push(failure);
    this.failures.set(method, queue);
  }

  addFile(fileId: string, path: string, bytes: Buffer): void {
    this.files.set(fileId, { path, bytes });
  }

  /** A private message from `from`. `chat` defaults to the private chat with that user. `extra.date` (Unix seconds) sends an old one. */
  message(from: FakeUser, text: string | undefined, extra: Record<string, unknown> = {}, chat: { id: number; type: string } = { id: from.id, type: "private" }): number {
    return this.push({
      message: {
        message_id: this.nextMessageId++,
        from: { is_bot: false, ...from },
        chat,
        date: Math.floor(this.now() / 1000),
        ...(text !== undefined ? { text } : {}),
        ...extra,
      },
    });
  }

  /**
   * A reply from `from` to an earlier message of this chat: the bot's (`original.from` is `bot`) or the person's own. `quote` is
   * the part they picked (Telegram `TextQuote`).
   */
  reply(from: FakeUser, text: string, original: { from: FakeUser | FakeTelegram["bot"]; text?: string; caption?: string }, quote?: { text: string; position?: number; is_manual?: boolean }): number {
    const replied = {
      message_id: this.nextMessageId++,
      from: { is_bot: false, ...original.from },
      chat: { id: from.id, type: "private" },
      date: Math.floor(this.now() / 1000) - 60,
      ...(original.text !== undefined ? { text: original.text } : {}),
      ...(original.caption !== undefined ? { caption: original.caption } : {}),
    };
    return this.message(from, text, { reply_to_message: replied, ...(quote ? { quote } : {}) });
  }

  /** A voice memo from `from`: an OGG file Telegram holds as `fileId`, `duration` seconds long. */
  voice(from: FakeUser, fileId: string, bytes: Buffer, duration = 4, extra: Record<string, unknown> = {}): number {
    this.addFile(fileId, `voice/${fileId}.oga`, bytes);
    return this.message(from, undefined, { voice: { file_id: fileId, duration, mime_type: "audio/ogg", file_size: bytes.byteLength }, ...extra });
  }

  edited(from: FakeUser, text: string): number {
    return this.push({ edited_message: { message_id: this.nextMessageId++, from: { is_bot: false, ...from }, chat: { id: from.id, type: "private" }, date: 0, text } });
  }

  channelPost(chatId: number, text: string): number {
    return this.push({ channel_post: { message_id: this.nextMessageId++, chat: { id: chatId, type: "channel" }, sender_chat: { id: chatId, type: "channel" }, date: 0, text } });
  }

  press(from: FakeUser, messageId: number, data: string): number {
    return this.push({
      callback_query: {
        id: `cb${this.nextUpdateId}`,
        from: { is_bot: false, ...from },
        message: { message_id: messageId, chat: { id: from.id, type: "private" } },
        data,
      },
    });
  }

  /** Puts an update back in the queue with the same id, as a redelivery would. */
  repeat(updateId: number): void {
    const original = this.allUpdates.find((update) => update.update_id === updateId);
    if (!original) throw new Error(`no update ${updateId}`);
    this.updates.push(original);
    this.wake();
  }

  private allUpdates: TelegramUpdate[] = [];

  /** Raw update bodies: tests send shapes the adapter's types do not describe (unknown fields, odd chats). */
  private push(update: Record<string, unknown>): number {
    const full = { update_id: this.nextUpdateId++, ...update } as TelegramUpdate;
    this.updates.push(full);
    this.allUpdates.push(full);
    this.wake();
    return full.update_id;
  }

  private wake(): void {
    for (const waiter of this.waiters.splice(0)) waiter();
  }

  /** Messages the bot sent (and edited), oldest first. */
  sent(chatId?: number): Array<{ text: string; parseMode?: string; buttons?: Array<Array<{ text: string; callback_data: string }>>; messageId?: number; method: string }> {
    return this.calls
      .filter((call) => call.method === "sendMessage" || call.method === "editMessageText")
      .filter((call) => chatId === undefined || String(call.params.chat_id) === String(chatId))
      .map((call) => ({
        method: call.method,
        text: String(call.params.text),
        ...(typeof call.params.parse_mode === "string" ? { parseMode: call.params.parse_mode } : {}),
        ...(call.params.reply_markup ? { buttons: (call.params.reply_markup as { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> }).inline_keyboard } : {}),
        ...(typeof call.params.message_id === "number" ? { messageId: call.params.message_id } : {}),
      }));
  }

  private async answer(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    switch (method) {
      case "getMe":
        return this.bot;
      case "getUpdates":
        return this.getUpdates(params, signal);
      case "sendMessage":
        return { message_id: this.nextMessageId++, chat: { id: params.chat_id }, text: params.text };
      case "editMessageText":
      case "answerCallbackQuery":
      case "sendChatAction":
      case "setMyCommands":
        return true;
      case "getFile": {
        const file = this.files.get(String(params.file_id));
        if (!file) throw new Error("unknown file");
        return { file_id: params.file_id, file_path: file.path, file_size: file.bytes.byteLength };
      }
      default:
        throw new Error(`unexpected method ${method}`);
    }
  }

  private async getUpdates(params: Record<string, unknown>, signal?: AbortSignal): Promise<TelegramUpdate[]> {
    const offset = typeof params.offset === "number" ? params.offset : undefined;
    this.offsets.push(offset);
    if (!this.redeliver && offset !== undefined) this.updates = this.updates.filter((update) => update.update_id >= offset);
    if (this.updates.length === 0) {
      // A short long-poll: wait for an update, the abort, or 40 ms.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 40);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
      if (signal?.aborted) {
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      }
    }
    const pending = this.redeliver || offset === undefined ? [...this.updates] : this.updates.filter((update) => update.update_id >= offset);
    if (this.redeliver) this.updates = [];
    return pending;
  }

  private downloadFile(rest: string): ReturnType<TelegramFetch> {
    const slash = rest.indexOf("/");
    const token = rest.slice(0, slash);
    const path = rest.slice(slash + 1);
    this.calls.push({ method: "downloadFile", params: { path } });
    const file = [...this.files.values()].find((candidate) => candidate.path === path);
    if (token !== this.token || !file) return Promise.resolve(reply(404, {}));
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({}),
      arrayBuffer: async () => file.bytes.buffer.slice(file.bytes.byteOffset, file.bytes.byteOffset + file.bytes.byteLength) as ArrayBuffer,
    });
  }
}

function hangUntilAborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      reject(error);
    }, { once: true });
  });
}

function reply(status: number, body: unknown): Awaited<ReturnType<TelegramFetch>> {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}
