/**
 * A Tailscale Serve left on after the user chose the Cloudflare entrance (docs/remote-pwa-implementation.md 2.3, "Client
 * IP"): a device in the tailnet that writes its own `CF-Connecting-IP` is still counted, and blocked, by the tailnet
 * address Serve put in `X-Forwarded-For`; phones behind Cloudflare keep their own counts (#60).
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseGatewayConfig } from "./config.js";
import { GatewayServer } from "./server.js";

const started: Array<{ gateway: GatewayServer; supportDir: string }> = [];

afterAll(async () => {
  for (const { gateway, supportDir } of started) {
    await gateway.stop();
    await rm(supportDir, { recursive: true, force: true });
  }
});

async function startGateway(): Promise<{ gateway: GatewayServer; origin: string }> {
  const supportDir = await mkdtemp(join(tmpdir(), "picky-serve-leftover-"));
  await mkdir(join(supportDir, "Settings"), { recursive: true });
  await writeFile(join(supportDir, "Settings", "settings.json"), JSON.stringify({ remoteAccess: { enabled: true, entrance: "cloudflare" } }));
  const gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: {
        PICKY_GATEWAY_PORT: "0",
        PICKY_GATEWAY_HUB_TOKEN: "hub-token",
        PICKY_APP_SUPPORT_DIR: supportDir,
        PICKY_GATEWAY_WEB_ROOT: join(supportDir, "web"),
      },
      entryDir: join(supportDir, "dist", "gateway"),
    }),
  });
  const port = await gateway.start();
  started.push({ gateway, supportDir });
  return { gateway, origin: `http://127.0.0.1:${port}` };
}

/** A guess: a cookie no device has, each one new so every request counts. */
function guess(origin: string, headers: Record<string, string>, attempt: number): Promise<Response> {
  return fetch(`${origin}/api/me`, { headers: { ...headers, cookie: `picky_remote=guess-${attempt}` } });
}

describe("a Tailscale Serve left on behind the Cloudflare entrance", () => {
  it("blocks a tailnet device by its tailnet address whatever CF-Connecting-IP it writes", async () => {
    const { gateway, origin } = await startGateway();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      // What Serve hands the gateway: the device's own headers, with X-Forwarded-For replaced by the device's address.
      await guess(origin, { host: "mac.tail1234.ts.net", "x-forwarded-for": "100.101.4.22", "cf-connecting-ip": `203.0.113.${attempt + 1}` }, attempt);
    }
    expect(gateway.core.lockout.isBlocked("100.101.4.22")).toBe(true);
    const next = await guess(origin, { host: "mac.tail1234.ts.net", "x-forwarded-for": "100.101.4.22", "cf-connecting-ip": "203.0.113.200" }, 99);
    expect(next.status).toBe(429);
  });

  it("keeps counting phones behind Cloudflare one by one, even one that wrote a tailnet address into X-Forwarded-For", async () => {
    const { gateway, origin } = await startGateway();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      // What Cloudflare hands the gateway: the client's own entry, then the address that reached the edge.
      await guess(origin, { host: "calm-river.trycloudflare.com", "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "100.101.4.22, 203.0.113.9", "cf-ray": "a-ICN" }, attempt);
    }
    expect(gateway.core.lockout.isBlocked("203.0.113.9")).toBe(true);
    expect(gateway.core.lockout.isBlocked("100.101.4.22")).toBe(false);
    // Another phone, also through the same tunnel, is not locked out by the first one's guesses.
    const other = await fetch(`${origin}/api/me`, {
      headers: { host: "calm-river.trycloudflare.com", "cf-connecting-ip": "198.51.100.7", "x-forwarded-for": "198.51.100.7", "cf-ray": "b-ICN" },
    });
    expect(other.status).not.toBe(429);
  });
});
