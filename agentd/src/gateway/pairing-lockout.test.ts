/**
 * The per-IP lockout as a phone meets it, over a real socket: what counts as a
 * failure, how a stale cookie is dropped, how long a 429 says to wait, and a
 * new code on the Mac lifting the block (docs/remote-pwa-implementation.md 2.3).
 *
 * Each case uses its own client address (`X-Forwarded-For`), so the cases do
 * not share lockout state.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseGatewayConfig } from "./config.js";
import { LOCKOUT_DURATION_MS, LOCKOUT_THRESHOLD } from "./lockout.js";
import { GatewayServer } from "./server.js";

const HUB_TOKEN = "hub-token";
const STALE_COOKIE = "picky_remote=cookie-from-another-mac";

let gateway: GatewayServer;
let supportDir: string;
let port = 0;
let origin = "";
let hub: WebSocket;

beforeAll(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-pairing-lockout-"));
  gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: {
        PICKY_GATEWAY_PORT: "0",
        PICKY_GATEWAY_HUB_TOKEN: HUB_TOKEN,
        PICKY_APP_SUPPORT_DIR: supportDir,
        PICKY_GATEWAY_WEB_ROOT: join(supportDir, "web"),
      },
      entryDir: join(supportDir, "dist", "gateway"),
    }),
  });
  port = await gateway.start();
  origin = `http://127.0.0.1:${port}`;
  hub = new WebSocket(`ws://127.0.0.1:${port}/hub`, { headers: { authorization: `Bearer ${HUB_TOKEN}` } });
  await new Promise<void>((resolve, reject) => {
    hub.once("open", () => resolve());
    hub.once("error", reject);
  });
  // An app from before the pairing approval: the right code pairs at once, as these cases expect.
  hub.send(JSON.stringify({ type: "hub.hello", protocolVersion: 3, appVersion: "test", macName: "Test Mac" }));
  const deadline = Date.now() + 5_000;
  while (!gateway.core.hub.hello) {
    if (Date.now() > deadline) throw new Error("the gateway never read the hub's hello");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
});

afterAll(async () => {
  hub?.close();
  await gateway?.stop();
  await rm(supportDir, { recursive: true, force: true });
});

/** What the Mac's "Connect a device" does: ask the gateway for a fresh code. */
async function showCodeOnMac(): Promise<string> {
  const before = gateway.core.pairing.current()?.code;
  hub.send(JSON.stringify({ type: "hub.pairing.start" }));
  const deadline = Date.now() + 5_000;
  for (;;) {
    const current = gateway.core.pairing.current()?.code;
    if (current && current !== before) return current;
    if (Date.now() > deadline) throw new Error("the gateway issued no pairing code");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function me(ip: string, cookie?: string): Promise<Response> {
  return fetch(`${origin}/api/me`, { headers: { "x-forwarded-for": ip, ...(cookie ? { cookie } : {}) } });
}

function pair(ip: string, code: string): Promise<Response> {
  return fetch(`${origin}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json", Origin: origin, "x-forwarded-for": ip },
    body: JSON.stringify({ code, deviceName: "Test iPhone" }),
  });
}

function upgradeStatus(ip: string, cookie: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/ws`, { headers: { Origin: origin, cookie, "x-forwarded-for": ip } });
    socket.once("unexpected-response", (_request, response) => {
      resolve(response.statusCode ?? 0);
      socket.terminate();
    });
    socket.once("open", () => {
      socket.close();
      resolve(101);
    });
    socket.once("error", () => {});
    setTimeout(() => reject(new Error("upgrade did not answer")), 5_000);
  });
}

function wrongCodeFor(code: string): string {
  return code.startsWith("Z") ? "YYYYYYYY" : "ZZZZZZZZ";
}

describe("pairing with a stale cookie from another Mac", () => {
  it("does not lock the phone out when the app opens a few times and one code is mistyped", async () => {
    const ip = "203.0.113.10";
    // The code comes first: a new code clears the lockout, so showing it after the
    // launches would hide whether the stale cookie was counted once or four times.
    const code = await showCodeOnMac();
    for (let launch = 0; launch < LOCKOUT_THRESHOLD - 1; launch += 1) {
      expect((await me(ip, STALE_COOKIE)).status).toBe(200);
    }
    expect((await pair(ip, wrongCodeFor(code))).status).toBe(400);
    const paired = await pair(ip, code);
    expect(paired.status).toBe(200);
  });

  it("clears a cookie that matches no device and says the phone is not paired", async () => {
    const response = await me("203.0.113.11", STALE_COOKIE);
    expect(await response.json()).toMatchObject({ paired: false });
    expect(response.headers.get("set-cookie")).toMatch(/^picky_remote=;.*Max-Age=0/);
  });

  it("leaves no cookie header when the phone sent none", async () => {
    const response = await me("203.0.113.12");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("counts a stale cookie once however often the socket reconnects with it", async () => {
    const ip = "203.0.113.13";
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD + 2; attempt += 1) {
      expect(await upgradeStatus(ip, STALE_COOKIE)).toBe(401);
    }
    expect((await me(ip)).status).toBe(200);
  });
});

describe("what still counts as a guess", () => {
  it("blocks an address that sends a different unknown cookie each time", async () => {
    const ip = "203.0.113.20";
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD; attempt += 1) {
      await me(ip, `picky_remote=guess-${attempt}`);
    }
    const blocked = await me(ip);
    expect(blocked.status).toBe(429);
  });

  it("blocks after five wrong codes, and answers the fifth with how long to wait", async () => {
    const ip = "203.0.113.21";
    const code = await showCodeOnMac();
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD - 1; attempt += 1) {
      expect((await pair(ip, wrongCodeFor(code))).status).toBe(400);
    }
    const last = await pair(ip, wrongCodeFor(code));
    expect(last.status).toBe(429);
    const seconds = Number(last.headers.get("retry-after"));
    expect(seconds).toBeGreaterThan(LOCKOUT_DURATION_MS / 1000 - 5);
    expect(seconds).toBeLessThanOrEqual(LOCKOUT_DURATION_MS / 1000);
    const body = await last.json() as { error: { code: string; retryAfterSeconds: number } };
    expect(body.error).toMatchObject({ code: "rateLimited", retryAfterSeconds: seconds });

    // While blocked, every route says the same, the socket included.
    const meBlocked = await me(ip);
    expect(meBlocked.status).toBe(429);
    expect(Number(meBlocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await upgradeStatus(ip, STALE_COOKIE)).toBe(429);
  });

  it("does not count codes sent while no code is showing or after it expired", async () => {
    const ip = "203.0.113.22";
    gateway.core.pairing.cancel();
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD + 2; attempt += 1) {
      const response = await pair(ip, "ZZZZZZZZ");
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { reason: "noCode" } });
    }
    expect((await me(ip)).status).toBe(200);
  });
});

describe("a new code on the Mac", () => {
  it("lifts a block, so the phone can pair right away", async () => {
    const ip = "203.0.113.30";
    for (let attempt = 0; attempt < LOCKOUT_THRESHOLD; attempt += 1) {
      await me(ip, `picky_remote=typo-${attempt}`);
    }
    expect((await me(ip)).status).toBe(429);
    const code = await showCodeOnMac();
    expect((await pair(ip, code)).status).toBe(200);
  });
});
