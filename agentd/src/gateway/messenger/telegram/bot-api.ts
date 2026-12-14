/**
 * A dependency-free Telegram Bot API client (https://core.telegram.org/bots/api).
 *
 * The token is part of every URL (`/bot<token>/<method>`, `/file/bot<token>/<path>`),
 * so nothing here lets a URL escape: errors carry the method name, the HTTP
 * status, Telegram's `error_code`, its `description` (Telegram never echoes the
 * token there, and `redactToken` removes it anyway) and `retry_after`, never
 * the request URL or the underlying fetch error's message. A failed fetch keeps
 * only its error codes and the addresses it tried (`detail`), so a log can tell
 * a DNS failure from a refused, timed-out, or intercepted connection.
 */
import type { MessengerFailureCode } from "../../../remote/hub-protocol.js";

export type TelegramFetch = (url: string, init: { method: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
  headers?: { get(name: string): string | null };
}>;

export const TELEGRAM_API_ORIGIN = "https://api.telegram.org";
/** A call made without a signal of its own gives up after this long instead of hanging on a stuck connection. */
export const TELEGRAM_CALL_TIMEOUT_MS = 30_000;
/** `<digits>:<35ish url-safe characters>`, what BotFather hands out. */
export const TELEGRAM_TOKEN_PATTERN = /^\d{3,20}:[A-Za-z0-9_-]{20,100}$/;

export type TelegramErrorKind = "unauthorized" | "conflict" | "rateLimited" | "badRequest" | "network" | "server" | "aborted";

export class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    readonly kind: TelegramErrorKind,
    readonly status: number | undefined,
    readonly description: string,
    readonly retryAfterSeconds?: number,
    /** Why a fetch failed, from error codes and addresses only (`fetchFailureDetail`): never a message, so never the URL. */
    readonly detail?: string,
  ) {
    super(`telegram ${method} failed: ${kind}${status ? ` ${status}` : ""}${description ? ` (${description})` : ""}${detail ? ` [${detail}]` : ""}`);
    this.name = "TelegramApiError";
  }

  /** What the Hub shows for this failure. */
  get failureCode(): MessengerFailureCode {
    switch (this.kind) {
      case "unauthorized": return "unauthorized";
      case "conflict": return "conflict";
      case "rateLimited": return "rateLimited";
      case "network":
      case "server":
      case "aborted": return "network";
      case "badRequest": return "failed";
    }
  }

  get isParseError(): boolean {
    return this.kind === "badRequest" && /can't parse entities|can't find end of the entity|unsupported start tag/i.test(this.description);
  }

  get isNotModified(): boolean {
    return this.kind === "badRequest" && /message is not modified/i.test(this.description);
  }

  /** Worth trying again later: the network, Telegram's servers, or a rate limit. */
  get isTransient(): boolean {
    return this.kind === "network" || this.kind === "server" || this.kind === "rateLimited";
  }
}

export function redactToken(text: string, token: string): string {
  if (!token) return text;
  return text.split(token).join("<token>");
}

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface TelegramChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
}

export interface TelegramPhotoSize {
  file_id: string;
  file_size?: number;
  width: number;
  height: number;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  sender_chat?: TelegramChat;
  chat: TelegramChat;
  /** Unix seconds. */
  date?: number;
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  /** A voice memo: OGG Opus. */
  voice?: { file_id?: string; duration?: number; file_size?: number; mime_type?: string };
  audio?: unknown;
  video_note?: unknown;
  forward_origin?: unknown;
  forward_from?: unknown;
  forward_from_chat?: unknown;
  forward_date?: number;
  is_automatic_forward?: boolean;
  via_bot?: TelegramUser;
  /** The message this one replies to, in the same chat. Telegram sends it one level deep: its own `reply_to_message` is absent. */
  reply_to_message?: TelegramMessage;
  /** The part of `reply_to_message` the person quoted (Telegram `TextQuote`); `is_manual` when they picked it themselves. */
  quote?: { text?: string; position?: number; is_manual?: boolean };
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: { message_id: number; chat: TelegramChat };
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  channel_post?: TelegramMessage;
  edited_channel_post?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export class TelegramBotApi {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: TelegramFetch = defaultFetch,
    private readonly origin: string = TELEGRAM_API_ORIGIN,
  ) {}

  async call<T>(method: string, params: Record<string, unknown> = {}, signal: AbortSignal = AbortSignal.timeout(TELEGRAM_CALL_TIMEOUT_MS)): Promise<T> {
    let response: Awaited<ReturnType<TelegramFetch>>;
    try {
      response = await this.fetchImpl(`${this.origin}/bot${this.token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        signal,
      });
    } catch (error) {
      // The fetch error message can quote the URL, which holds the token. Only its kind and codes leave.
      throw new TelegramApiError(method, fetchFailureKind(signal, error), undefined, "", undefined, fetchFailureDetail(signal, error));
    }
    let body: { ok?: boolean; result?: unknown; error_code?: number; description?: string; parameters?: { retry_after?: number } } | undefined;
    try {
      body = await response.json() as typeof body;
    } catch {
      body = undefined;
    }
    if (response.ok && body?.ok === true) return body.result as T;
    const status = body?.error_code ?? response.status;
    const description = redactToken(typeof body?.description === "string" ? body.description.slice(0, 300) : "", this.token);
    throw new TelegramApiError(method, errorKind(status), status, description, body?.parameters?.retry_after);
  }

  async downloadFile(filePath: string, maxBytes: number, signal: AbortSignal = AbortSignal.timeout(TELEGRAM_CALL_TIMEOUT_MS)): Promise<Buffer> {
    if (!/^[A-Za-z0-9_./-]{1,512}$/.test(filePath) || filePath.includes("..")) throw new TelegramApiError("downloadFile", "badRequest", undefined, "unexpected file path");
    let response: Awaited<ReturnType<TelegramFetch>>;
    try {
      response = await this.fetchImpl(`${this.origin}/file/bot${this.token}/${filePath}`, { method: "GET", signal });
    } catch (error) {
      throw new TelegramApiError("downloadFile", fetchFailureKind(signal, error), undefined, "", undefined, fetchFailureDetail(signal, error));
    }
    if (!response.ok) throw new TelegramApiError("downloadFile", errorKind(response.status), response.status, "");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new TelegramApiError("downloadFile", "badRequest", undefined, "file too large");
    return bytes;
  }
}

/** A timed-out call is a network failure (worth retrying); a call stopped on purpose is aborted. */
function fetchFailureKind(signal: AbortSignal, error: unknown): TelegramErrorKind {
  const reason: unknown = signal.reason;
  if (signal.aborted && reason instanceof Error && reason.name === "TimeoutError") return "network";
  if (signal.aborted || (error instanceof Error && error.name === "AbortError")) return "aborted";
  return "network";
}

const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const MAX_ATTEMPTS_LISTED = 4;

/**
 * What made a fetch fail, built only from `code`, `name`, `address`, and `port` fields, which never hold the URL:
 * `timeout` for the call's own deadline, `ECONNREFUSED 149.154.166.110:443`, `UND_ERR_CONNECT_TIMEOUT`,
 * `ETIMEDOUT [ETIMEDOUT 149.154.166.110:443, EHOSTUNREACH 2001:67c:4e8:f004::9:443]` (Node trying each address in turn),
 * `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`, or the error's name when it has no code.
 */
export function fetchFailureDetail(signal: AbortSignal | undefined, error: unknown): string | undefined {
  const reason: unknown = signal?.reason;
  if (signal?.aborted && reason instanceof Error && reason.name === "TimeoutError") return "timeout";
  // undici wraps the real reason as `TypeError("fetch failed", { cause })`.
  const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
  return describeFailure(cause) ?? describeFailure(error);
}

function describeFailure(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const fields = value as { code?: unknown; name?: unknown; errors?: unknown };
  const label = typeof fields.code === "string" && ERROR_CODE.test(fields.code)
    ? fields.code
    : typeof fields.name === "string" && ERROR_NAME.test(fields.name) ? fields.name : undefined;
  if (!label) return undefined;
  if (Array.isArray(fields.errors) && fields.errors.length > 0) {
    const attempts = fields.errors.slice(0, MAX_ATTEMPTS_LISTED).map((attempt) => describeAttempt(attempt)).filter((text): text is string => text !== undefined);
    if (attempts.length > 0) return `${label} [${attempts.join(", ")}${fields.errors.length > MAX_ATTEMPTS_LISTED ? ", ..." : ""}]`;
  }
  return describeAttempt(value) ?? label;
}

function describeAttempt(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const fields = value as { code?: unknown; name?: unknown; address?: unknown; port?: unknown };
  const label = typeof fields.code === "string" && ERROR_CODE.test(fields.code)
    ? fields.code
    : typeof fields.name === "string" && ERROR_NAME.test(fields.name) ? fields.name : undefined;
  if (!label) return undefined;
  const address = typeof fields.address === "string" && /^[0-9A-Fa-f.:]{2,45}$/.test(fields.address) ? fields.address : undefined;
  const port = typeof fields.port === "number" && Number.isInteger(fields.port) ? fields.port : undefined;
  return address ? `${label} ${address}${port !== undefined ? `:${port}` : ""}` : label;
}

function errorKind(status: number): TelegramErrorKind {
  if (status === 401 || status === 404) return "unauthorized";
  if (status === 409) return "conflict";
  if (status === 429) return "rateLimited";
  if (status >= 500) return "server";
  return "badRequest";
}

const defaultFetch: TelegramFetch = (url, init) => fetch(url, init);
