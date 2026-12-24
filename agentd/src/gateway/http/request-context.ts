/**
 * What the gateway is allowed to believe about an incoming request
 * (docs/remote-pwa-implementation.md 2.3 and 2.4).
 *
 * The gateway binds loopback only, so anything whose host is not localhost
 * arrived through Tailscale Serve or a tunnel, which terminate TLS. That is why
 * a non-local host counts as https even without `X-Forwarded-Proto`.
 */
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import type { GatewayIngress } from "../ingress.js";

export const DEVICE_COOKIE_NAME = "picky_remote";
export const DEVICE_COOKIE_MAX_AGE_SECONDS = 31_536_000;

export interface RequestFacts {
  method: string;
  /** Path without the query string. */
  path: string;
  url: URL;
  host: string;
  secure: boolean;
  clientIp: string;
  headers: IncomingHttpHeaders;
}

function headerValue(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  if (Array.isArray(value)) return value[0];
  return value;
}

/** Tailscale's own addresses: 100.64.0.0/10 (CGNAT) and fd7a:115c:a1e0::/48. Tailscale Funnel brings public addresses. */
export function isTailnetAddress(address: string): boolean {
  const value = address.trim().toLowerCase().replace(/^::ffff:/, "");
  const v4 = value.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (v4) return Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) <= 127;
  return value.startsWith("fd7a:115c:a1e0:");
}

function lastForwardedFor(headers: IncomingHttpHeaders): string | undefined {
  return headerValue(headers, "x-forwarded-for")?.split(",").map((entry) => entry.trim()).filter(Boolean).at(-1);
}

/**
 * The request came in through Tailscale Serve, whatever the entrance setting says: a Serve left on after the user moved
 * to Cloudflare still forwards the tailnet to the gateway. Serve replaces `X-Forwarded-For` with the tailnet address
 * that connected (`addProxyForwardedHeaders` in tailscale `ipn/ipnlocal/serve.go`), so a device cannot choose it.
 * Cloudflare appends the address that reached its edge, which is never a tailnet one (100.64.0.0/10 and
 * fd7a:115c:a1e0::/48 are not routed on the internet), so a phone behind Cloudflare is never taken for one, and a client
 * that writes a tailnet address into its own `X-Forwarded-For` still ends with its real address after Cloudflare's.
 */
export function cameThroughTailscaleServe(request: IncomingMessage): boolean {
  const last = lastForwardedFor(request.headers);
  return last !== undefined && isTailnetAddress(last);
}

/**
 * `CF-Connecting-IP` first, then the right-most `X-Forwarded-For` entry, then
 * the socket. The gateway listens on loopback only, so the one hop in front of
 * it is the local tunnel: Cloudflare overwrites `CF-Connecting-IP` at its edge,
 * and Tailscale Serve appends the address it saw to `X-Forwarded-For`. Earlier
 * entries come from the client and can be forged, so they must not key the
 * lockout.
 *
 * `CF-Connecting-IP` is believed only behind Cloudflare. Through Tailscale (or
 * on this Mac alone) nothing overwrites it, so another device in the tailnet
 * could name any address and dodge its lockout. An unknown entrance (no
 * setting to read) keeps the old reading: behind Cloudflare without it, every
 * phone would share the tunnel's address and one person's typos would lock
 * everyone out. Nor is it believed on a request that came through Tailscale
 * Serve (`cameThroughTailscaleServe`), for the same reason as above.
 */
export function clientIpOf(request: IncomingMessage, ingress?: GatewayIngress): string {
  if ((ingress === undefined || ingress === "cloudflare") && !cameThroughTailscaleServe(request)) {
    const cloudflare = headerValue(request.headers, "cf-connecting-ip")?.trim();
    if (cloudflare) return cloudflare;
  }
  const last = lastForwardedFor(request.headers);
  if (last) return last;
  return request.socket.remoteAddress ?? "unknown";
}

export function requestHostOf(request: IncomingMessage): string {
  return (headerValue(request.headers, "x-forwarded-host") ?? headerValue(request.headers, "host") ?? "").trim();
}

export function isLocalHost(host: string): boolean {
  const hostname = host.replace(/^\[/, "").split("]")[0].split(":")[0].toLowerCase();
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "";
}

export function isSecureRequest(request: IncomingMessage): boolean {
  const proto = headerValue(request.headers, "x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (proto === "https") return true;
  if (proto === "http") return false;
  return !isLocalHost(requestHostOf(request));
}

export function requestFacts(request: IncomingMessage, ingress?: GatewayIngress): RequestFacts {
  const host = requestHostOf(request);
  const url = new URL(request.url ?? "/", `http://${host || "127.0.0.1"}`);
  return {
    method: (request.method ?? "GET").toUpperCase(),
    path: url.pathname,
    url,
    host,
    secure: isSecureRequest(request),
    clientIp: clientIpOf(request, ingress),
    headers: request.headers,
  };
}

export type OriginCheck = { ok: true } | { ok: false; reason: "origin" | "secFetchSite" };

/**
 * Same-origin gate for the WebSocket upgrade and every state-changing `/api`
 * call. A browser cannot forge either header, so this is the CSRF boundary.
 */
export function checkSameOrigin(request: IncomingMessage): OriginCheck {
  const site = headerValue(request.headers, "sec-fetch-site")?.trim().toLowerCase();
  if (site && site !== "same-origin" && site !== "none") return { ok: false, reason: "secFetchSite" };

  const origin = headerValue(request.headers, "origin")?.trim();
  if (!origin) return { ok: false, reason: "origin" };
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return { ok: false, reason: "origin" };
  }
  return originHost === requestHostOf(request) ? { ok: true } : { ok: false, reason: "origin" };
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      // Not one of ours: any server on this host name can set `theme=100%`.
    }
  }
  return cookies;
}

export function deviceTokenOf(request: IncomingMessage): string | undefined {
  return parseCookies(headerValue(request.headers, "cookie"))[DEVICE_COOKIE_NAME];
}

export function deviceCookie(token: string, secure: boolean): string {
  const attributes = [
    `${DEVICE_COOKIE_NAME}=${token}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${DEVICE_COOKIE_MAX_AGE_SECONDS}`,
  ];
  if (secure) attributes.push("Secure");
  return attributes.join("; ");
}

export function clearedDeviceCookie(secure: boolean): string {
  const attributes = [`${DEVICE_COOKIE_NAME}=`, "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=0"];
  if (secure) attributes.push("Secure");
  return attributes.join("; ");
}

/** The hub socket is loopback-only; a tunnel always sets a forwarding header. */
export function isLoopbackPeer(request: IncomingMessage): boolean {
  if (headerValue(request.headers, "x-forwarded-for") || headerValue(request.headers, "cf-connecting-ip")) return false;
  const address = request.socket.remoteAddress ?? "";
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}
