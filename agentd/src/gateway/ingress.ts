/**
 * Which entrance the phones come through (docs/remote-pwa-implementation.md 2.3, "Client IP").
 *
 * The app and the Host both start the gateway, and the user can switch the entrance while it runs (Tailscale Serve and
 * `cloudflared` are swapped in front of the same gateway). So the gateway does not take the entrance at launch: it reads
 * the user's choice from `Settings/settings.json` (`remoteAccess.entrance`), the file the app writes and the Host already
 * reads, at most once per `INGRESS_REFRESH_MS`. Undefined means unknown (no file, no field): the gateway then reads
 * headers as it always did.
 */
import type { IncomingMessage } from "node:http";
import { readRemoteEntrance, type RemoteEntrance, type RemoteGatewaySettings } from "../host/remote-access/settings.js";
import { clientIpOf, isLoopbackPeer, isLocalHost, requestHostOf } from "./http/request-context.js";

export type GatewayIngress = RemoteEntrance;

/** A switch in the app reaches the gateway within this long. */
export const INGRESS_REFRESH_MS = 5_000;

export class IngressReader {
  private known: GatewayIngress | undefined;
  private trusted = false;
  private vaultAlways = false;
  private readAt: number | undefined;

  constructor(
    private readonly read: () => RemoteGatewaySettings | undefined,
    private readonly now: () => number = () => Date.now(),
  ) {}

  static forAppSupport(appSupportDir: string): IngressReader {
    return new IngressReader(() => readRemoteEntrance(appSupportDir));
  }

  current(): GatewayIngress | undefined {
    this.refresh();
    return this.known;
  }

  /**
   * The user's "connect without confirming on the Mac on a trusted network" switch (`remoteAccess.trustedNetworkPairing`).
   * Off unless the file says exactly `true`; a file that cannot be read right now reads as off, so a damaged file never
   * skips a confirmation.
   */
  trustsNetworkPairing(): boolean {
    this.refresh();
    return this.trusted;
  }

  /**
   * The user's "let the phone app choose Always allow for Vault" switch (`remoteAccess.webVaultAlwaysAllow`, decision 15).
   * Off unless the file says exactly `true`, and off while the file cannot be read.
   */
  allowsWebVaultAlways(): boolean {
    this.refresh();
    return this.vaultAlways;
  }

  /** Reads the settings on the next question instead of trusting the last copy (a pairing decision, an "Always allow" answer). */
  refreshNow(): void {
    this.readAt = undefined;
  }

  private refresh(): void {
    const now = this.now();
    if (this.readAt !== undefined && now - this.readAt < INGRESS_REFRESH_MS) return;
    this.readAt = now;
    const result = this.read();
    // A file caught mid-write keeps the last entrance rather than falling back to "unknown".
    if (result) this.known = result.entrance;
    this.trusted = result?.trustedNetworkPairing === true;
    this.vaultAlways = result?.webVaultAlwaysAllow === true;
  }
}

/**
 * Headers only Cloudflare's edge or `cloudflared` adds. Any of them on a request means it crossed Cloudflare, whatever the
 * entrance setting says (a tunnel the user forgot to stop, a switch that has not reached the gateway yet).
 */
const CLOUDFLARE_HEADERS = ["cf-connecting-ip", "cf-ray", "cf-visitor", "cf-ipcountry", "cf-warp-tag-id", "cf-connecting-ipv6"];

function crossedCloudflare(request: IncomingMessage): boolean {
  if (CLOUDFLARE_HEADERS.some((name) => request.headers[name] !== undefined)) return true;
  const cdnLoop = request.headers["cdn-loop"];
  return (Array.isArray(cdnLoop) ? cdnLoop.join(",") : cdnLoop ?? "").toLowerCase().includes("cloudflare");
}

/** Tailscale's own addresses: 100.64.0.0/10 (CGNAT) and fd7a:115c:a1e0::/48. Tailscale Funnel brings public addresses. */
export function isTailnetAddress(address: string): boolean {
  const value = address.trim().toLowerCase().replace(/^::ffff:/, "");
  const v4 = value.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (v4) return Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) <= 127;
  return value.startsWith("fd7a:115c:a1e0:");
}

/** Why a pairing may skip the Mac's confirmation, or why it may not. */
export type PairingTrust =
  | { trusted: true; via: "local" | "tailscale" }
  | { trusted: false; reason: "switchOff" | "cloudflare" | "unknownEntrance" | "notTrustedPath" };

/**
 * Whether a pairing request comes from a network the user trusts (docs/remote-pwa-plan.md decision 25). Trusted only with
 * the switch on and:
 * - this Mac's own browser: a loopback peer with no forwarding header and a loopback host, while the entrance is
 *   Tailscale or this Mac only;
 * - or, with the Tailscale entrance, a request Tailscale Serve forwarded from a tailnet address.
 * Never with the Cloudflare entrance (an address the public internet reaches), never for a request carrying any
 * Cloudflare header, and never while the entrance is unknown.
 */
export function pairingTrust(request: IncomingMessage, entrance: GatewayIngress | undefined, switchOn: boolean): PairingTrust {
  if (!switchOn) return { trusted: false, reason: "switchOff" };
  if (entrance === undefined) return { trusted: false, reason: "unknownEntrance" };
  if (entrance === "cloudflare" || crossedCloudflare(request)) return { trusted: false, reason: "cloudflare" };
  if (isLoopbackPeer(request) && isLocalHost(requestHostOf(request)) && request.headers["x-forwarded-host"] === undefined) {
    return { trusted: true, via: "local" };
  }
  if (entrance === "tailscale" && request.headers["x-forwarded-for"] !== undefined && isTailnetAddress(clientIpOf(request, entrance))) {
    return { trusted: true, via: "tailscale" };
  }
  return { trusted: false, reason: "notTrustedPath" };
}

/** The way a request came in, as the Mac shows it: `local` for this Mac's own browser, else the entrance; undefined when unknown. */
export type RequestIngress = "local" | "tailscale" | "cloudflare";

export function requestIngress(request: IncomingMessage, entrance: GatewayIngress | undefined): RequestIngress | undefined {
  if (isLoopbackPeer(request) && isLocalHost(requestHostOf(request))) return "local";
  return entrance === "tailscale" || entrance === "cloudflare" ? entrance : undefined;
}
