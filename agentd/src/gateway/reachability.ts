/**
 * The answer Picky.app checks a temporary Cloudflare address with (docs/remote-pwa-implementation.md 3.1, "Reachability").
 *
 * Once `cloudflared` says the address is registered, the app asks `GET <address>/api/reachability?nonce=<random>` and
 * counts the address as reaching Picky only when the body names this gateway and repeats the nonce it sent: a 404 from a
 * rule in someone's `cloudflared` config, Cloudflare's own 502/530 page, or another program on the port cannot.
 *
 * Open without a cookie, so it says nothing a stranger could use: no version, no device, no Mac name, only that a Picky
 * gateway answers here (the web app at `/` says that already) and the nonce the caller sent. It answers before the lockout,
 * the lock, and the audit log: the app's request comes back in from the Mac's own public address, the address a phone on
 * the same Wi-Fi shares, so it must neither count as a failure, be turned away by a block that phone earned, nor show as
 * activity or as a new address for a device.
 */
import type { ServerResponse } from "node:http";
import { remoteError, sendError, sendJson } from "./http/responses.js";

export const REACHABILITY_PATH = "/api/reachability";
/** What the app sends: 16 to 128 URL-safe characters (it sends 32 hex digits). */
const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export interface ReachabilityAnswer {
  picky: "gateway";
  nonce: string;
}

export function sendReachability(response: ServerResponse, url: URL): void {
  const nonce = url.searchParams.get("nonce") ?? "";
  if (!NONCE_PATTERN.test(nonce)) {
    sendError(response, remoteError("invalid", "A nonce of 16 to 128 URL-safe characters is required."));
    return;
  }
  sendJson(response, 200, { picky: "gateway", nonce } satisfies ReachabilityAnswer);
}
