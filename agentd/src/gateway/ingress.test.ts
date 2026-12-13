/**
 * The gateway learns the entrance from the user's own setting, so a switch in the app reaches a running gateway, and a
 * missing or damaged settings file never makes it guess.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IncomingMessage } from "node:http";
import { INGRESS_REFRESH_MS, IngressReader, isTailnetAddress, pairingTrust } from "./ingress.js";
import { readRemoteEntrance } from "../host/remote-access/settings.js";

let supportDir: string;
let clock: number;

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-ingress-"));
  await mkdir(join(supportDir, "Settings"), { recursive: true });
  clock = 1_000_000;
});

afterEach(async () => {
  await rm(supportDir, { recursive: true, force: true });
});

const settings = (text: string) => writeFile(join(supportDir, "Settings", "settings.json"), text);
const reader = () => new IngressReader(() => readRemoteEntrance(supportDir), () => clock);

describe("the entrance the gateway reads", () => {
  it("is unknown without a settings file or an entrance in it", async () => {
    expect(reader().current()).toBeUndefined();
    await settings(JSON.stringify({ remoteAccess: { enabled: true } }));
    expect(reader().current()).toBeUndefined();
  });

  it("follows a switch in the app within the refresh interval", async () => {
    await settings(JSON.stringify({ remoteAccess: { enabled: true, entrance: "tailscale" } }));
    const ingress = reader();
    expect(ingress.current()).toBe("tailscale");
    await settings(JSON.stringify({ remoteAccess: { enabled: true, entrance: "cloudflare" } }));
    clock += INGRESS_REFRESH_MS;
    expect(ingress.current()).toBe("cloudflare");
  });

  it("keeps the last entrance while the file cannot be parsed", async () => {
    await settings(JSON.stringify({ remoteAccess: { entrance: "tailscale" } }));
    const ingress = reader();
    expect(ingress.current()).toBe("tailscale");
    await settings("{ half-written");
    clock += INGRESS_REFRESH_MS;
    expect(ingress.current()).toBe("tailscale");
  });
});

describe("the trusted network switch the gateway reads", () => {
  it("is off without a file, without the field, with anything but true, and while the file cannot be parsed", async () => {
    expect(reader().trustsNetworkPairing()).toBe(false);
    for (const value of [undefined, "true", 1, null]) {
      await settings(JSON.stringify({ remoteAccess: { entrance: "tailscale", trustedNetworkPairing: value } }));
      expect(reader().trustsNetworkPairing(), String(value)).toBe(false);
    }
    await settings(JSON.stringify({ remoteAccess: { entrance: "tailscale", trustedNetworkPairing: true } }));
    const ingress = reader();
    expect(ingress.trustsNetworkPairing()).toBe(true);
    await settings("{ half-written");
    clock += INGRESS_REFRESH_MS;
    expect(ingress.trustsNetworkPairing()).toBe(false);
    // The entrance keeps its last answer, as before; only the switch falls back to off.
    expect(ingress.current()).toBe("tailscale");
  });
});

function request(headers: Record<string, string>, remoteAddress = "127.0.0.1"): IncomingMessage {
  return { headers: { host: "127.0.0.1:17640", ...headers }, socket: { remoteAddress } } as unknown as IncomingMessage;
}

const TAILNET_PHONE = { host: "mac.tail1234.ts.net", "x-forwarded-for": "100.101.102.103", "x-forwarded-host": "mac.tail1234.ts.net", "x-forwarded-proto": "https" };

describe("which pairing may skip the Mac's confirmation", () => {
  it.each([
    ["switch off, even from the tailnet", request(TAILNET_PHONE), "tailscale", false, { trusted: false, reason: "switchOff" }],
    ["switch off, even from this Mac's browser", request({}), "tailscale", false, { trusted: false, reason: "switchOff" }],
    ["a tailnet device through Tailscale Serve", request(TAILNET_PHONE), "tailscale", true, { trusted: true, via: "tailscale" }],
    ["a tailnet device on IPv6", request({ ...TAILNET_PHONE, "x-forwarded-for": "fd7a:115c:a1e0::1234" }), "tailscale", true, { trusted: true, via: "tailscale" }],
    ["a public address through Tailscale (Funnel)", request({ ...TAILNET_PHONE, "x-forwarded-for": "203.0.113.9" }), "tailscale", true, { trusted: false, reason: "notTrustedPath" }],
    ["the Cloudflare entrance, from the internet", request({ host: "x.trycloudflare.com", "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "203.0.113.9" }), "cloudflare", true, { trusted: false, reason: "cloudflare" }],
    ["the Cloudflare entrance, even from this Mac's browser", request({}), "cloudflare", true, { trusted: false, reason: "cloudflare" }],
    ["Tailscale chosen but the request crossed Cloudflare (Cf-Ray)", request({ ...TAILNET_PHONE, "cf-ray": "8a1b2c3d4e5f-ICN" }), "tailscale", true, { trusted: false, reason: "cloudflare" }],
    ["Tailscale chosen but the request names a Cloudflare client", request({ ...TAILNET_PHONE, "cf-connecting-ip": "100.101.102.103" }), "tailscale", true, { trusted: false, reason: "cloudflare" }],
    ["Tailscale chosen but Cloudflare's loop header is there", request({ ...TAILNET_PHONE, "cdn-loop": "cloudflare" }), "tailscale", true, { trusted: false, reason: "cloudflare" }],
    ["an unknown entrance", request(TAILNET_PHONE), undefined, true, { trusted: false, reason: "unknownEntrance" }],
    ["an unknown entrance, from this Mac's browser", request({}), undefined, true, { trusted: false, reason: "unknownEntrance" }],
    ["this Mac's browser with the Tailscale entrance", request({}), "tailscale", true, { trusted: true, via: "local" }],
    ["this Mac's browser with this Mac only", request({ host: "localhost:17640" }), "localOnly", true, { trusted: true, via: "local" }],
    ["a forwarded request with this Mac only", request(TAILNET_PHONE), "localOnly", true, { trusted: false, reason: "notTrustedPath" }],
    ["a loopback peer asking for another host", request({ "x-forwarded-host": "mac.tail1234.ts.net" }), "tailscale", true, { trusted: false, reason: "notTrustedPath" }],
    ["a device on the LAN", request({ host: "192.168.0.5:17640" }, "192.168.0.20"), "tailscale", true, { trusted: false, reason: "notTrustedPath" }],
  ] as const)("%s", (_name, incoming, entrance, switchOn, expected) => {
    expect(pairingTrust(incoming, entrance, switchOn)).toEqual(expected);
  });

  it("knows Tailscale's own addresses", () => {
    expect(["100.64.0.1", "100.127.255.254", "::ffff:100.100.1.1", "fd7a:115c:a1e0:ab12::1"].every(isTailnetAddress)).toBe(true);
    expect(["100.63.255.255", "100.128.0.1", "10.0.0.1", "203.0.113.9", "fd00::1", "::1"].some(isTailnetAddress)).toBe(false);
  });
});
