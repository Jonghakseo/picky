/**
 * The real transport: one WebSocket to `/api/ws` plus the REST routes in
 * docs/remote-pwa-implementation.md 2.2. Everything is same origin, so the
 * device cookie rides along and no token is kept in JavaScript.
 */
import { REMOTE_PROTOCOL_VERSION } from "../../../src/remote/constants";
import type {
  RemoteClientMessage,
  RemoteDictationResponse,
  RemoteFileMetaResponse,
  RemoteMeResponse,
  RemotePushPreferences,
  RemotePushSubscription,
  RemoteServerMessage,
  RemoteUploadResponse,
} from "../../../src/remote/protocol";
import type { PairOutcome, Transport, TransportHandlers } from "./transport";
import { TransportError } from "./transport";

const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 15_000;
const PING_INTERVAL_MS = 25_000;

/** Device revoked by the Mac: the gateway closes with this code and the cookie is dead. */
export const CLOSE_REVOKED = 4401;

export interface GatewayTransportOptions {
  locale: string;
  isVisible(): boolean;
  onRevoked(): void;
}

export class GatewayTransport implements Transport {
  private socket?: WebSocket;
  private handlers?: TransportHandlers;
  private reconnectDelay = RECONNECT_MIN_MS;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private pingTimer?: ReturnType<typeof setInterval>;
  private stopped = false;
  /**
   * `/api/me` and `/api/pair` run one at a time. A `/api/me` sent with a stale cookie
   * answers with a header that clears it; if that answer landed after a pairing's
   * new cookie, it would clear the new one.
   */
  private cookieRequests: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: GatewayTransportOptions) {}

  start(handlers: TransportHandlers): void {
    this.handlers = handlers;
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    this.socket?.close();
    this.socket = undefined;
  }

  send(message: RemoteClientMessage): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify(message));
  }

  private open(): void {
    if (this.stopped) return;
    this.handlers?.status("connecting");
    const url = new URL("/api/ws", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    this.socket = socket;

    socket.addEventListener("open", () => {
      this.reconnectDelay = RECONNECT_MIN_MS;
      this.send({
        type: "hello",
        protocolVersion: REMOTE_PROTOCOL_VERSION,
        locale: this.options.locale,
        visible: this.options.isVisible(),
        // The store applies `rooms.update`, so the gateway can send only the rooms that changed.
        roomUpdates: true,
      });
      this.handlers?.status("open");
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.send({ type: "ping", t: Date.now() }), PING_INTERVAL_MS);
    });

    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      let parsed: RemoteServerMessage;
      try {
        parsed = JSON.parse(event.data) as RemoteServerMessage;
      } catch {
        return;
      }
      this.handlers?.message(parsed);
    });

    socket.addEventListener("close", (event) => {
      clearInterval(this.pingTimer);
      if (this.socket === socket) this.socket = undefined;
      if (this.stopped) return;
      this.handlers?.status("offline");
      if (event.code === CLOSE_REVOKED) {
        this.stopped = true;
        this.options.onRevoked();
        return;
      }
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    clearTimeout(this.reconnectTimer);
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(delay * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => this.open(), delay);
  }

  /** Called when the app comes back to the foreground: don't make the user wait out the backoff. */
  reconnectNow(): void {
    if (this.stopped || this.socket) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectDelay = RECONNECT_MIN_MS;
    this.open();
  }

  /* ---- REST ---------------------------------------------------------- */

  async me(): Promise<RemoteMeResponse> {
    return await this.oneAtATime(() => requestJson<RemoteMeResponse>("/api/me", { method: "GET" }));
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

  fileUrl(roomId: string, path: string): string {
    const query = new URLSearchParams({ sessionId: roomId, path });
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

async function readPairReason(response: Response): Promise<"invalid" | "expired" | "exhausted" | "macOffline" | "failed"> {
  try {
    const body = (await response.json()) as { error?: { code?: string; message?: string; reason?: string } };
    const code = body.error?.code ?? "";
    const reason = body.error?.reason ?? "";
    if (code === "macOffline") return "macOffline";
    if (reason === "exhausted") return "exhausted";
    // `rejected` (409) is a code that expired, or none showing on the Mac: either way, show a new one.
    if (reason === "expired" || reason === "noCode" || code === "rejected" || code === "notFound") return "expired";
    return "invalid";
  } catch {
    return "invalid";
  }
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
