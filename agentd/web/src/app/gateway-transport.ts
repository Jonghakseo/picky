/**
 * The real transport: one WebSocket to `/api/ws` plus the REST routes in
 * docs/remote-pwa-implementation.md 2.2. Everything is same origin, so the
 * device cookie rides along and no token is kept in JavaScript.
 */
import {
  REMOTE_CLIENT_IDLE_TIMEOUT_MS,
  REMOTE_OPENING_MAX_URL_CHARS,
  REMOTE_OPENING_PARAM,
  REMOTE_PING_INTERVAL_MS,
  REMOTE_PROTOCOL_VERSION,
} from "../../../src/remote/constants";
import type {
  RemoteClientMessage,
  RemoteDictationResponse,
  RemoteFileMetaResponse,
  RemoteMeResponse,
  RemotePairPendingResponse,
  RemotePushPreferences,
  RemotePushSubscription,
  RemoteServerMessage,
  RemoteUploadResponse,
} from "../../../src/remote/protocol";
import { phoneDiagnostics, type PhoneDiagnostics } from "./diagnostics";
import type { PairOutcome, Transport, TransportHandlers } from "./transport";
import { TransportError } from "./transport";

export const RECONNECT_MIN_MS = 500;
export const RECONNECT_MAX_MS = 15_000;
/**
 * How long a ping waits for the gateway to say anything (`pong` or any other message) before the
 * socket counts as dead. A network that dies without closing leaves a socket that is "open" forever.
 */
export const PONG_TIMEOUT_MS = 10_000;
// Bound foreground silence to 18s without changing the background cadence or the gateway idle limit.
export const VISIBLE_PING_INTERVAL_MS = 12_000;
const VISIBLE_PONG_TIMEOUT_MS = 6_000;
/**
 * The same wait when the app comes back to the foreground or the browser goes back online: the socket
 * held from before is likely dead then, and the user is looking at the screen.
 */
export const FOREGROUND_CHECK_TIMEOUT_MS = 3_000;
/** A connection attempt still not open after this long is replaced when asked to reconnect now. */
const STALLED_CONNECT_MS = FOREGROUND_CHECK_TIMEOUT_MS;
/**
 * A connection attempt still not open after this long counts as failed and is retried with the backoff.
 * A path that drops packets (a Mac asleep behind Tailscale) can leave the browser connecting for minutes.
 */
export const CONNECT_TIMEOUT_MS = 10_000;
/**
 * How long `/api/me` may go unanswered before it counts as "unreachable". A Mac asleep behind Tailscale drops the packets,
 * and the browser alone would wait tens of seconds, holding back the next check and the "can't reach" screen's Retry.
 */
export const ME_TIMEOUT_MS = 10_000;

/** Device revoked by the Mac: the gateway closes with this code and the cookie is dead. */
export const CLOSE_REVOKED = 4401;
/** Remote access locked: the cookie still works once the Mac turns it back on (`CLOSE_REMOTE_LOCKED` in the gateway). */
export const CLOSE_REMOTE_LOCKED = 4423;

/**
 * The socket's address with what the page sends first (`REMOTE_OPENING_PARAM`): `hello`, then the rooms' openings that
 * fit in `REMOTE_OPENING_MAX_URL_CHARS`. `rooms`: the rooms it carries; the others are opened on the socket.
 */
export function openingAddress(base: URL, hello: RemoteClientMessage, openings: readonly RemoteClientMessage[]): { url: URL; rooms: string[] } {
  const carried: RemoteClientMessage[] = [hello];
  const rooms: string[] = [];
  const address = (messages: RemoteClientMessage[]): URL => {
    const url = new URL(base);
    url.searchParams.set(REMOTE_OPENING_PARAM, JSON.stringify(messages));
    return url;
  };
  let url = address(carried);
  for (const opening of openings) {
    if (opening.type !== "room.open") continue;
    const next = address([...carried, opening]);
    if (next.href.length > REMOTE_OPENING_MAX_URL_CHARS) continue;
    carried.push(opening);
    rooms.push(opening.roomId);
    url = next;
  }
  return { url, rooms };
}

export interface GatewayTransportOptions {
  locale: string;
  isVisible(): boolean;
  onRevoked(): void;
  /** The gateway closed with `CLOSE_REMOTE_LOCKED`: the transport stops, and the app asks `/api/me` until it lifts. */
  onRemoteLocked?(): void;
  /** Where the browser's `online` event fires: `window` by default. */
  connectivity?: EventTarget;
  /** Where connection numbers go (settings' "Connection diagnostics"); the page's own by default. */
  diagnostics?: PhoneDiagnostics;
}

export class GatewayTransport implements Transport {
  private socket?: WebSocket;
  private handlers?: TransportHandlers;
  private reconnectDelay = RECONNECT_MIN_MS;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private pingTimer?: ReturnType<typeof setInterval>;
  private connectTimer?: ReturnType<typeof setTimeout>;
  private check?: { immediate: boolean; timer: ReturnType<typeof setTimeout> };
  private connectStartedAt = 0;
  /**
   * When this socket last carried anything to the gateway (epoch ms, which keeps counting while the page is suspended).
   * The gateway drops a socket silent for `REMOTE_CLIENT_IDLE_TIMEOUT_MS`, so one silent longer is closed whatever the
   * browser still says about it.
   */
  private lastSentAt = 0;
  /** The socket that just closed had opened: the first attempt after it goes at once, the backoff after that. */
  private retryAtOnce = false;
  /**
   * What the current socket's address carried (`openingAddress`), until the gateway's first message says whether it read
   * it. Until then the socket is not open to the store, and nothing the store sends is written.
   */
  private opening?: { hello: RemoteClientMessage & { type: "hello" }; rooms: string[] };
  private stopped = false;
  private readonly onOnline = (): void => this.reconnectNow();
  /**
   * `/api/me` and `/api/pair` run one at a time. A `/api/me` sent with a stale cookie
   * answers with a header that clears it; if that answer landed after a pairing's
   * new cookie, it would clear the new one.
   */
  private cookieRequests: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: GatewayTransportOptions) {}

  private get diagnostics(): PhoneDiagnostics {
    return this.options.diagnostics ?? phoneDiagnostics;
  }

  private get connectivity(): EventTarget | undefined {
    return this.options.connectivity ?? (typeof window === "undefined" ? undefined : window);
  }

  start(handlers: TransportHandlers): void {
    this.handlers = handlers;
    this.stopped = false;
    this.connectivity?.addEventListener("online", this.onOnline);
    this.open();
  }

  stop(): void {
    this.stopped = true;
    this.connectivity?.removeEventListener("online", this.onOnline);
    clearTimeout(this.reconnectTimer);
    const socket = this.socket;
    this.forget();
    socket?.close();
  }

  send(message: RemoteClientMessage): void {
    if (this.socket?.readyState !== WebSocket.OPEN || this.opening) return;
    // Checked before sending: a socket the gateway already dropped is replaced, not written to and probed.
    if (message.type === "visibility" && message.visible && this.silentTooLong()) return;
    this.write(message);
    if (message.type === "visibility") this.schedulePings();
  }

  private write(message: RemoteClientMessage): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify(message));
    this.lastSentAt = Date.now();
  }

  private hello(): RemoteClientMessage & { type: "hello" } {
    return {
      type: "hello",
      protocolVersion: REMOTE_PROTOCOL_VERSION,
      locale: this.options.locale,
      visible: this.options.isVisible(),
      // The store applies `rooms.update`, so the gateway can send only the rooms that changed.
      roomUpdates: true,
      // It also applies `session.snapshot.kept`, so a room it has open can be replaced with what changed.
      kept: true,
    };
  }

  /**
   * The gateway's first message on a socket (its `welcome`): when it read the address's opening (`welcome.opened`), the
   * rooms are on their way; otherwise `hello` goes now and the store opens its rooms on the socket.
   */
  private greet(first: RemoteServerMessage): void {
    const opening = this.opening;
    this.opening = undefined;
    if (!opening) return;
    const read = first.type === "welcome" && first.opened === true;
    if (!read) this.write(this.hello());
    else if (opening.hello.visible !== this.options.isVisible()) this.write({ type: "visibility", visible: this.options.isVisible() });
    this.handlers?.status("open", undefined, read ? opening.rooms : []);
  }

  private silentTooLong(): boolean {
    return Date.now() - this.lastSentAt >= REMOTE_CLIENT_IDLE_TIMEOUT_MS;
  }

  private open(): void {
    if (this.stopped) return;
    this.retryAtOnce = false;
    this.handlers?.status("connecting");
    const base = new URL("/api/ws", location.href);
    base.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const hello = this.hello();
    const { url, rooms } = openingAddress(base, hello, this.handlers?.opening?.() ?? []);
    const socket = new WebSocket(url);
    this.socket = socket;
    this.opening = { hello, rooms };
    this.connectStartedAt = Date.now();
    this.connectTimer = setTimeout(() => {
      if (this.socket !== socket || socket.readyState !== WebSocket.CONNECTING) return;
      this.forget();
      socket.close();
      if (this.stopped) return;
      this.handlers?.status("offline");
      this.scheduleReconnect();
    }, CONNECT_TIMEOUT_MS);

    // A socket given up on (`replace`) may still open, speak, or close later; it is ignored.
    socket.addEventListener("open", () => {
      if (this.socket !== socket) return;
      clearTimeout(this.connectTimer);
      this.reconnectDelay = RECONNECT_MIN_MS;
      this.retryAtOnce = true;
      this.lastSentAt = Date.now();
      this.diagnostics.socketOpened();
      // Open to the store with the gateway's `welcome`, which every gateway sends first (`greet`).
      this.schedulePings();
    });

    socket.addEventListener("message", (event) => {
      if (this.socket !== socket) return;
      clearTimeout(this.check?.timer);
      this.check = undefined;
      if (typeof event.data !== "string") return;
      const received = performance.now();
      let parsed: RemoteServerMessage;
      try {
        parsed = JSON.parse(event.data) as RemoteServerMessage;
      } catch {
        return;
      }
      const parsedAt = performance.now();
      if (parsed.type === "pong") this.diagnostics.roundTrip(Date.now() - parsed.t);
      // Before the store reads the welcome, as when the socket was open to it before the welcome came.
      if (this.opening) this.greet(parsed);
      this.handlers?.message(parsed);
      this.diagnostics.receivedMessage(parsed.type, event.data, parsedAt - received, performance.now() - parsedAt);
    });

    socket.addEventListener("close", (event) => {
      if (this.socket !== socket) return;
      this.forget();
      if (this.stopped) return;
      this.handlers?.status("offline");
      if (event.code === CLOSE_REVOKED || event.code === CLOSE_REMOTE_LOCKED) {
        this.stopped = true;
        if (event.code === CLOSE_REVOKED) this.options.onRevoked();
        else this.options.onRemoteLocked?.();
        return;
      }
      this.scheduleReconnect();
    });
  }

  /** Lets go of the current socket and its timers, without closing it. */
  private forget(): void {
    this.opening = undefined;
    clearInterval(this.pingTimer);
    clearTimeout(this.connectTimer);
    clearTimeout(this.check?.timer);
    this.check = undefined;
    this.socket = undefined;
  }

  /** A deadline from before suspension says nothing about the resumed connection. */
  private schedulePings(): void {
    clearInterval(this.pingTimer);
    clearTimeout(this.check?.timer);
    this.check = undefined;
    this.pingTimer = setInterval(() => this.checkAlive(false), this.options.isVisible() ? VISIBLE_PING_INTERVAL_MS : REMOTE_PING_INTERVAL_MS);
  }

  private checkAlive(immediate: boolean): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    // Online/resume gets a fresh probe, but repeated retries must not keep extending it.
    if (this.check && (!immediate || this.check.immediate)) return;
    clearTimeout(this.check?.timer);
    const visible = this.options.isVisible();
    const timeout = immediate ? FOREGROUND_CHECK_TIMEOUT_MS : visible ? VISIBLE_PONG_TIMEOUT_MS : PONG_TIMEOUT_MS;
    const timer = setTimeout(() => {
      if (this.socket !== socket || this.check?.timer !== timer) return;
      // A short resume probe only replaces a suspect socket. A full foreground timeout is itself a failure.
      this.replace(socket, !immediate && visible && this.options.isVisible() ? "pongTimeout" : undefined);
    }, timeout);
    this.check = { immediate, timer };
    // Written even before the welcome: a socket that says nothing at all is replaced the same way.
    this.write({ type: "ping", t: Date.now() });
  }

  /** Gives up on a socket that stopped answering and connects again right away. */
  private replace(socket: WebSocket, reason?: "pongTimeout"): void {
    if (this.socket !== socket) return;
    this.forget();
    socket.close();
    if (this.stopped) return;
    this.handlers?.status("offline", reason);
    clearTimeout(this.reconnectTimer);
    this.reconnectDelay = RECONNECT_MIN_MS;
    this.open();
  }

  private scheduleReconnect(): void {
    clearTimeout(this.reconnectTimer);
    // A connection that worked and dropped (the app back from the background, a network change) is tried again
    // right away; only attempts that fail wait, doubling.
    if (this.retryAtOnce) {
      this.retryAtOnce = false;
      this.reconnectTimer = setTimeout(() => this.open(), 0);
      return;
    }
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(delay * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => this.open(), delay);
  }

  /**
   * The app came back to the foreground, the browser went back online, or the user asked to retry:
   * don't make them wait out the backoff, and don't trust a socket held from before. An open socket
   * is checked with a short wait and replaced if it says nothing; an attempt stuck connecting is
   * replaced; no socket connects now.
   */
  reconnectNow(): void {
    if (this.stopped) return;
    const socket = this.socket;
    if (socket?.readyState === WebSocket.OPEN) {
      // Suspended past the gateway's idle limit (a phone asleep in a pocket): the gateway closed it, so waiting for a
      // reply that cannot come would only delay the new connection.
      if (this.silentTooLong()) this.replace(socket);
      else this.checkAlive(true);
      return;
    }
    if (socket?.readyState === WebSocket.CONNECTING && Date.now() - this.connectStartedAt < STALLED_CONNECT_MS) return;
    if (socket) {
      this.replace(socket);
      return;
    }
    clearTimeout(this.reconnectTimer);
    this.reconnectDelay = RECONNECT_MIN_MS;
    this.open();
  }

  /* ---- REST ---------------------------------------------------------- */

  async me(): Promise<RemoteMeResponse> {
    // The time limit starts when the request goes, not while it waits its turn. Only here: uploads may take longer.
    return await this.oneAtATime(() => requestJson<RemoteMeResponse>("/api/me", { method: "GET", signal: timeoutSignal(ME_TIMEOUT_MS) }));
  }

  async pair(code: string, deviceName: string): Promise<PairOutcome> {
    return await this.oneAtATime(() => this.sendPair(code, deviceName));
  }

  private oneAtATime<Value>(request: () => Promise<Value>): Promise<Value> {
    const next = this.cookieRequests.then(request, request);
    this.cookieRequests = next.catch(() => undefined);
    return next;
  }

  private async sendPair(code: string, deviceName: string): Promise<PairOutcome> {
    const response = await fetch("/api/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, deviceName }),
    });
    if (response.status === 202) return { ok: false, reason: "pending", approval: ((await response.json()) as RemotePairPendingResponse).approval };
    if (response.ok) return { ok: true };
    if (response.status === 429) {
      const retryAfterSeconds = await readRetryAfterSeconds(response);
      return { ok: false, reason: "locked", ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}) };
    }
    if (response.status === 503) return { ok: false, reason: "macOffline" };
    if ([400, 401, 403, 404, 409].includes(response.status)) {
      const reason = await readPairReason(response);
      return { ok: false, reason };
    }
    return { ok: false, reason: "failed" };
  }

  async unpair(): Promise<void> {
    await requestJson<unknown>("/api/unpair", { method: "POST" });
  }

  async lockRemote(): Promise<"locked" | "lockedUnsaved" | "unavailable" | "failed"> {
    try {
      const response = await fetch("/api/lock", { method: "POST", credentials: "same-origin" });
      if (response.status === 423) {
        // `notSaved`: locked now, but the Mac could not write it down, so a restart there could lift it.
        const body = (await response.json().catch(() => undefined)) as { error?: { reason?: string } } | undefined;
        return body?.error?.reason === "notSaved" ? "lockedUnsaved" : "locked";
      }
      return response.status === 409 ? "unavailable" : "failed";
    } catch {
      return "failed";
    }
  }

  async upload(file: Blob, name: string): Promise<RemoteUploadResponse> {
    return await requestJson<RemoteUploadResponse>("/api/uploads", {
      method: "POST",
      headers: { "content-type": file.type || "application/octet-stream", "x-file-name": encodeURIComponent(name) },
      body: file,
    });
  }

  uploadUrl(uploadId: string): string {
    return `/api/uploads/${encodeURIComponent(uploadId)}`;
  }

  async dictate(audio: Blob): Promise<RemoteDictationResponse> {
    const response = await fetch("/api/dictation", {
      method: "POST",
      headers: { "content-type": audio.type || "audio/webm" },
      body: audio,
    });
    if (response.status === 413) return { ok: false, reason: "tooLarge" };
    if (!response.ok) return { ok: false, reason: "failed" };
    return (await response.json()) as RemoteDictationResponse;
  }

  async fileMeta(roomId: string, path: string): Promise<RemoteFileMetaResponse> {
    const query = new URLSearchParams({ sessionId: roomId, path });
    return await requestJson<RemoteFileMetaResponse>(`/api/files/meta?${query.toString()}`, { method: "GET" });
  }

  fileUrl(roomId: string, path: string, meta?: RemoteFileMetaResponse): string {
    const query = new URLSearchParams({ sessionId: roomId, path });
    // Chrome may reuse a decoded image without revalidating even a no-cache response.
    if (meta) query.set("v", `${meta.modifiedAt ?? ""}:${meta.size}`);
    return `/api/files/raw?${query.toString()}`;
  }

  async pushSubscribe(subscription: RemotePushSubscription): Promise<void> {
    await requestJson<unknown>("/api/push/subscription", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(subscription),
    });
  }

  async pushUnsubscribe(endpoint?: string): Promise<void> {
    await requestJson<unknown>("/api/push/subscription", {
      method: "DELETE",
      ...(endpoint ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint }) } : {}),
    });
  }

  async pushTest(): Promise<void> {
    await requestJson<unknown>("/api/push/test", { method: "POST" });
  }

  async pushPreferences(): Promise<RemotePushPreferences> {
    return await requestJson<RemotePushPreferences>("/api/push/preferences", { method: "GET" });
  }

  async setPushPreferences(preferences: RemotePushPreferences): Promise<RemotePushPreferences> {
    return await requestJson<RemotePushPreferences>("/api/push/preferences", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(preferences),
    });
  }
}

async function readPairReason(response: Response): Promise<"invalid" | "expired" | "exhausted" | "macOffline" | "failed" | "taken"> {
  try {
    const body = (await response.json()) as { error?: { code?: string; message?: string; reason?: string } };
    const code = body.error?.code ?? "";
    const reason = body.error?.reason ?? "";
    if (code === "macOffline") return "macOffline";
    if (reason === "exhausted") return "exhausted";
    if (reason === "codeTaken") return "taken";
    // `rejected` (409) is a code that expired, or none showing on the Mac: either way, show a new one.
    if (reason === "expired" || reason === "noCode" || code === "rejected" || code === "notFound") return "expired";
    return "invalid";
  } catch {
    return "invalid";
  }
}

/** Undefined where `AbortSignal.timeout` is missing (Safari before 16): the browser's own limit applies there. */
function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined;
}

async function requestJson<Value>(path: string, init: RequestInit): Promise<Value> {
  const response = await fetch(path, { ...init, credentials: "same-origin" });
  if (!response.ok) {
    const retryAfterSeconds = response.status === 429 ? await readRetryAfterSeconds(response) : undefined;
    throw new TransportError(`${init.method ?? "GET"} ${path} failed`, response.status, retryAfterSeconds);
  }
  if (response.status === 204) return undefined as Value;
  return (await response.json()) as Value;
}

/**
 * How long the gateway's lockout has left: the body's `retryAfterSeconds`,
 * else the `Retry-After` header. Undefined from an older gateway that sends neither.
 */
export async function readRetryAfterSeconds(response: Response): Promise<number | undefined> {
  const fromHeader = positiveSeconds(Number(response.headers.get("retry-after")));
  try {
    const body = (await response.json()) as { error?: { retryAfterSeconds?: unknown } };
    return positiveSeconds(body.error?.retryAfterSeconds) ?? fromHeader;
  } catch {
    return fromHeader;
  }
}

function positiveSeconds(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.ceil(value) : undefined;
}
