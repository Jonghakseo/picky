/**
 * The app's reachability check over a real socket (`reachability.ts`): the gateway repeats the nonce whatever state the
 * caller's address is in, and the check leaves no trace a phone could feel: no failure counted, no block lifted or
 * extended, no audit line.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

async function startGateway(options: { web?: boolean } = {}): Promise<{ gateway: GatewayServer; origin: string; supportDir: string }> {
  const supportDir = await mkdtemp(join(tmpdir(), "picky-reachability-"));
  const gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: {
        PICKY_GATEWAY_PORT: "0",
        PICKY_GATEWAY_HUB_TOKEN: "hub-token",
        PICKY_APP_SUPPORT_DIR: supportDir,
        PICKY_GATEWAY_WEB_ROOT: join(supportDir, "web"),
        ...(options.web === false ? { PICKY_GATEWAY_WEB: "0" } : {}),
      },
      entryDir: join(supportDir, "dist", "gateway"),
    }),
  });
  const port = await gateway.start();
  started.push({ gateway, supportDir });
  return { gateway, origin: `http://127.0.0.1:${port}`, supportDir };
}

/** What the check looks like after Cloudflare: the Mac's own public address in `CF-Connecting-IP`. */
function probe(origin: string, nonce: string, ip = "203.0.113.9"): Promise<Response> {
  return fetch(`${origin}/api/reachability?nonce=${nonce}`, {
    headers: { host: "calm-river.trycloudflare.com", "cf-connecting-ip": ip, "x-forwarded-for": ip, "cf-ray": "abc-ICN" },
  });
}

async function auditText(supportDir: string, gateway: GatewayServer): Promise<string> {
  await gateway.core.audit.flush();
  return readFile(join(supportDir, "Remote", "audit.jsonl"), "utf8").catch(() => "");
}

describe("GET /api/reachability", () => {
  it("repeats the nonce, even to an address a phone on the same network got blocked, and records nothing", async () => {
    const { gateway, origin, supportDir } = await startGateway();
    // A phone behind the same public address sent five stale cookies: that address is blocked.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await fetch(`${origin}/api/me`, { headers: { "cf-connecting-ip": "203.0.113.9", cookie: `picky_remote=stale-${attempt}` } });
    }
    expect(gateway.core.lockout.isBlocked("203.0.113.9")).toBe(true);
    const blockedUntil = gateway.core.lockout.blockedUntil("203.0.113.9");
    const auditBefore = await auditText(supportDir, gateway);
    const tableBefore = gateway.core.lockout.size;

    const response = await probe(origin, "0123456789abcdef0123456789abcdef");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ picky: "gateway", nonce: "0123456789abcdef0123456789abcdef" });

    // From a fresh address, many times over: still no failure counted and no new address noted.
    for (let attempt = 0; attempt < 8; attempt += 1) {
      expect((await probe(origin, `fedcba9876543210fedcba987654321${attempt}`, "198.51.100.7")).status).toBe(200);
    }
    expect(gateway.core.lockout.isBlocked("198.51.100.7")).toBe(false);
    expect(gateway.core.lockout.size).toBe(tableBefore);
    expect(gateway.core.lockout.blockedUntil("203.0.113.9")).toBe(blockedUntil);
    expect(await auditText(supportDir, gateway)).toBe(auditBefore);
  });

  it("still answers while remote access is locked", async () => {
    const { gateway, origin } = await startGateway();
    await gateway.core.remoteLock.lock({ kind: "messenger", channel: "telegram", userId: "1" });
    expect(gateway.core.remoteLock.locked).toBe(true);
    const response = await probe(origin, "0123456789abcdef0123456789abcdef");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ picky: "gateway", nonce: "0123456789abcdef0123456789abcdef" });
  });

  it("refuses a missing or malformed nonce without repeating it", async () => {
    const { origin } = await startGateway();
    for (const nonce of ["", "short", "<script>alert(1)</script>0123456789"]) {
      const response = await probe(origin, encodeURIComponent(nonce));
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain("script");
    }
  });

  it("is not there when only a messenger runs the gateway", async () => {
    const { origin } = await startGateway({ web: false });
    expect((await probe(origin, "0123456789abcdef0123456789abcdef")).status).toBe(404);
  });
});
