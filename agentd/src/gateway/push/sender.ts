/**
 * Delivering one encrypted push to one subscription.
 *
 * The endpoint allowlist is the point of this module: a subscription object
 * comes from the phone, and without the check a paired device could aim the
 * Mac's outbound requests at any host it likes.
 */
import type { RemotePushPayload, RemotePushSubscription } from "../../remote/protocol.js";
import { encryptPushPayload } from "./encryption.js";
import { signVapidToken, vapidAuthorizationHeader, vapidClaims, type VapidKeyPair } from "./vapid.js";

export const ALLOWED_PUSH_HOSTS: readonly string[] = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
];
export const ALLOWED_PUSH_HOST_SUFFIXES: readonly string[] = [".push.apple.com", ".notify.windows.com"];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let host: string;
  let protocol: string;
  try {
    const url = new URL(endpoint);
    host = url.hostname.toLowerCase();
    protocol = url.protocol;
  } catch {
    return false;
  }
  if (protocol !== "https:") return false;
  if (ALLOWED_PUSH_HOSTS.includes(host)) return true;
  return ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export type PushDelivery =
  | { ok: true; status: number }
  | { ok: false; status: number; gone: boolean; reason: string };

export type PushFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: Buffer; signal?: AbortSignal },
) => Promise<{ status: number }>;

/** RFC 8030 `Urgency`: a push service may hold back `normal` on a phone saving battery, never `high`. */
export type PushUrgency = "high" | "normal";

/** How long the push service keeps one push for a phone that is off, and how urgently it hands it over. */
export interface PushDeliveryClass {
  ttlSeconds: number;
  urgency: PushUrgency;
}

/** A question waiting for an answer: worth waking the phone for, and still worth seeing after hours off. */
export const URGENT_PUSH: PushDeliveryClass = { ttlSeconds: 24 * 60 * 60, urgency: "high" };
/** An alarm: worth waking the phone for, but a phone back after an hour would hear of a ring long since dismissed. */
export const ALARM_PUSH: PushDeliveryClass = { ttlSeconds: 60 * 60, urgency: "high" };
/** A report (finished, failed, a reply): old news an hour later, and nothing that has to wake the phone. */
export const REPORT_PUSH: PushDeliveryClass = { ttlSeconds: 60 * 60, urgency: "normal" };
/** An inbox item: kept as long as an urgent push, because it was written to be read later, but it does not wake the phone. */
export const INBOX_PUSH: PushDeliveryClass = { ttlSeconds: 24 * 60 * 60, urgency: "normal" };

/** One push service request gets this long; a service that does not answer must not hold up the other phones. */
export const PUSH_REQUEST_TIMEOUT_MS = 10_000;

export interface PushSenderOptions {
  keys: VapidKeyPair;
  /** `hub.config.publicUrl`; without it the gateway does not push at all. */
  subject: string;
  fetchImpl?: PushFetch;
  /** Tests shorten it. */
  requestTimeoutMs?: number;
}

export class PushSender {
  private readonly fetchImpl: PushFetch;

  constructor(private readonly options: PushSenderOptions) {
    this.fetchImpl = options.fetchImpl ?? defaultPushFetch;
  }

  async send(subscription: RemotePushSubscription, payload: RemotePushPayload, delivery: PushDeliveryClass = REPORT_PUSH): Promise<PushDelivery> {
    if (!isAllowedPushEndpoint(subscription.endpoint)) {
      return { ok: false, status: 0, gone: true, reason: "endpointNotAllowed" };
    }

    const encrypted = encryptPushPayload({
      payload: JSON.stringify(payload),
      userAgentPublicKey: Buffer.from(subscription.keys.p256dh, "base64url"),
      authSecret: Buffer.from(subscription.keys.auth, "base64url"),
    });
    const token = signVapidToken(vapidClaims(subscription.endpoint, this.options.subject), this.options.keys.privateJwk);

    const timeoutMs = this.options.requestTimeoutMs ?? PUSH_REQUEST_TIMEOUT_MS;
    const abort = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => {
        abort.abort();
        resolve("timeout");
      }, timeoutMs);
      timer.unref?.();
    });
    const request = this.fetchImpl(subscription.endpoint, {
      method: "POST",
      headers: {
        Authorization: vapidAuthorizationHeader(token, this.options.keys.publicKey),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "Content-Length": String(encrypted.body.byteLength),
        TTL: String(delivery.ttlSeconds),
        Urgency: delivery.urgency,
      },
      body: encrypted.body,
      signal: abort.signal,
    });
    // A fetch that ignores the signal still loses the race; its late rejection must not surface as unhandled.
    request.catch(() => {});
    const response = await Promise.race([request, timedOut]).finally(() => clearTimeout(timer));
    // Not gone: a slow push service says nothing about whether the phone still holds the subscription.
    if (response === "timeout") return { ok: false, status: 0, gone: false, reason: "timeout" };

    if (response.status >= 200 && response.status < 300) return { ok: true, status: response.status };
    // 404/410 mean the browser dropped the subscription; keeping it would retry forever.
    const gone = response.status === 404 || response.status === 410;
    return { ok: false, status: response.status, gone, reason: gone ? "subscriptionGone" : "pushServiceError" };
  }
}

const defaultPushFetch: PushFetch = async (url, init) => {
  const response = await fetch(url, { method: init.method, headers: init.headers, body: new Uint8Array(init.body), ...(init.signal ? { signal: init.signal } : {}) });
  return { status: response.status };
};
