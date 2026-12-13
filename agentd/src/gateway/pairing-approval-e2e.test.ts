/**
 * The last step of pairing over real sockets (docs/remote-pwa-implementation.md 2.3, "Pairing approval"): a right code
 * waits for Connect on the Mac, the phone's ticket opens nothing else, the Mac's answer, the clock and a new code each end
 * the request, an app that cannot ask pairs as before, and a trusted network the user chose skips the question.
 *
 * Each case uses its own client address (`X-Forwarded-For`) so the cases do not share lockout state.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterAll, describe, expect, it } from "vitest";
import { parseGatewayConfig } from "./config.js";
import { GatewayServer } from "./server.js";
import type { GatewayToHubMessage } from "../remote/hub-protocol.js";
import type { RemotePairPendingResponse, RemotePairWaitResponse } from "../remote/protocol.js";

const HUB_TOKEN = "hub-token";
const ANDROID_CHROME = "Mozilla/5.0 (Linux; Android 15; SM-F966N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36";

interface Harness {
  gateway: GatewayServer;
  origin: string;
  supportDir: string;
  hub: WebSocket;
  heard: GatewayToHubMessage[];
}

const harnesses: Harness[] = [];

afterAll(async () => {
  for (const harness of harnesses) {
    harness.hub.close();
    await harness.gateway.stop();
    await rm(harness.supportDir, { recursive: true, force: true });
  }
});

async function startGateway(options: { features?: string[]; ttlMs?: number; claimMs?: number; remoteAccess?: Record<string, unknown>; hello?: boolean } = {}): Promise<Harness> {
  const supportDir = await mkdtemp(join(tmpdir(), "picky-pairing-approval-"));
  if (options.remoteAccess) {
    await mkdir(join(supportDir, "Settings"), { recursive: true });
    await writeFile(join(supportDir, "Settings", "settings.json"), JSON.stringify({ remoteAccess: options.remoteAccess }));
  }
  const gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: {
        PICKY_GATEWAY_PORT: "0",
        PICKY_GATEWAY_HUB_TOKEN: HUB_TOKEN,
        PICKY_APP_SUPPORT_DIR: supportDir,
        PICKY_GATEWAY_WEB_ROOT: join(supportDir, "web"),
      },
      entryDir: join(supportDir, "dist", "gateway"),
    }),
    ...(options.ttlMs !== undefined ? { pairingApprovalTtlMs: options.ttlMs } : {}),
    ...(options.claimMs !== undefined ? { pairingApprovalClaimMs: options.claimMs } : {}),
  });
  const port = await gateway.start();
  const hub = new WebSocket(`ws://127.0.0.1:${port}/hub`, { headers: { authorization: `Bearer ${HUB_TOKEN}` } });
  const heard: GatewayToHubMessage[] = [];
  hub.on("message", (data) => heard.push(JSON.parse(data.toString()) as GatewayToHubMessage));
  await new Promise<void>((resolve, reject) => {
    hub.once("open", () => resolve());
    hub.once("error", reject);
  });
  if (options.hello !== false) hub.send(JSON.stringify({
    type: "hub.hello",
    protocolVersion: 3,
    appVersion: "test",
    macName: "Test Mac",
    ...(options.features ? { features: options.features } : {}),
  }));
  if (options.hello !== false) await until(() => gateway.core.hub.hello !== undefined, "the gateway never read the hub's hello");
  const harness = { gateway, origin: `http://127.0.0.1:${port}`, supportDir, hub, heard };
  harnesses.push(harness);
  return harness;
}

async function until(check: () => boolean, message: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function showCodeOnMac(harness: Harness): Promise<string> {
  const before = harness.gateway.core.pairing.current()?.code;
  harness.hub.send(JSON.stringify({ type: "hub.pairing.start" }));
  let code: string | undefined;
  await until(() => {
    code = harness.gateway.core.pairing.current()?.code;
    return code !== undefined && code !== before;
  }, "the gateway issued no pairing code");
  return code as string;
}

function post(harness: Harness, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${harness.origin}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", Origin: harness.origin, "user-agent": ANDROID_CHROME, ...headers },
    body: JSON.stringify(body),
  });
}

function pair(harness: Harness, code: string, ip: string, headers: Record<string, string> = {}): Promise<Response> {
  return post(harness, "/api/pair", { code, deviceName: "Fold" }, { "x-forwarded-for": ip, ...headers });
}

async function pending(harness: Harness, ip: string): Promise<{ ticket: string; confirmCode: string; approval: Extract<GatewayToHubMessage, { type: "gateway.pairing.approval" }> }> {
  const code = await showCodeOnMac(harness);
  const response = await pair(harness, code, ip);
  expect(response.status).toBe(202);
  expect(response.headers.get("set-cookie")).toBeNull();
  const body = (await response.json()) as RemotePairPendingResponse;
  let approval: Extract<GatewayToHubMessage, { type: "gateway.pairing.approval" }> | undefined;
  await until(() => {
    approval = harness.heard.filter((message): message is NonNullable<typeof approval> => message.type === "gateway.pairing.approval").at(-1);
    return approval?.confirmCode === body.approval.confirmCode;
  }, "the Mac was not asked");
  return { ticket: body.approval.ticket, confirmCode: body.approval.confirmCode, approval: approval as NonNullable<typeof approval> };
}

function wait(harness: Harness, ticket: string, ip: string): Promise<Response> {
  return post(harness, "/api/pair/wait", { ticket }, { "x-forwarded-for": ip });
}

async function auditLines(harness: Harness): Promise<Array<Record<string, unknown>>> {
  await harness.gateway.core.audit.flush();
  const text = await readFile(join(harness.supportDir, "Remote", "audit.jsonl"), "utf8").catch(() => "");
  return text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

function endedReasons(harness: Harness): string[] {
  return harness.heard.flatMap((message) => (message.type === "gateway.pairing.ended" ? [message.reason] : []));
}

function upgradeStatus(harness: Harness, cookie: string): Promise<number> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`${harness.origin.replace("http", "ws")}/api/ws`, { headers: { Origin: harness.origin, cookie } });
    socket.on("open", () => {
      socket.close();
      resolve(101);
    });
    socket.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
    socket.on("error", () => resolve(0));
  });
}

describe("pairing with an app that asks", () => {
  it("adds no device and sets no cookie for a right code, and the ticket opens nothing else", async () => {
    const harness = await startGateway({ features: ["pairingApproval"] });
    const { ticket, confirmCode, approval } = await pending(harness, "198.51.100.1");
    expect(confirmCode).toMatch(/^[1-9]\d$/);
    expect(approval).toMatchObject({ deviceName: "Fold", browser: "Chrome · Android", clientIp: "198.51.100.1", confirmCode });
    expect(harness.gateway.core.devices.list()).toHaveLength(0);

    const asCookie = `picky_remote=${ticket}`;
    const me = (await (await fetch(`${harness.origin}/api/me`, { headers: { cookie: asCookie, "x-forwarded-for": "198.51.100.1" } })).json()) as { paired: boolean };
    expect(me.paired).toBe(false);
    expect((await fetch(`${harness.origin}/api/push/key`, { headers: { cookie: asCookie, "x-forwarded-for": "198.51.100.1" } })).status).toBe(401);
    expect(await upgradeStatus(harness, asCookie)).toBe(401);
    // The request still waits for the Mac.
    expect(harness.gateway.core.pairingApprovals.pending()?.confirmCode).toBe(confirmCode);
  });

  it("adds the device and hands the cookie to the waiting phone when the Mac connects it, one device only", async () => {
    const harness = await startGateway({ features: ["pairingApproval"] });
    const { ticket, approval } = await pending(harness, "198.51.100.2");
    const held = wait(harness, ticket, "198.51.100.2");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(harness.gateway.core.devices.list()).toHaveLength(0);
    harness.hub.send(JSON.stringify({ type: "hub.pairing.decision", requestId: approval.requestId, approve: true }));
    const response = await held;
    const body = (await response.json()) as RemotePairWaitResponse;
    expect(body).toMatchObject({ state: "approved", device: { name: "Fold" } });
    const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(cookie).toMatch(/^picky_remote=/);
    expect(harness.gateway.core.devices.list().map((device) => device.name)).toEqual(["Fold"]);
    const me = (await (await fetch(`${harness.origin}/api/me`, { headers: { cookie } })).json()) as { paired: boolean };
    expect(me.paired).toBe(true);
    await until(() => endedReasons(harness).includes("paired"), "the Mac was not told it paired");

    // Asking again with the ticket hands out the same device, never a second one.
    const again = await wait(harness, ticket, "198.51.100.2");
    expect(again.headers.get("set-cookie")?.split(";")[0]).toBe(cookie);
    expect(harness.gateway.core.devices.list()).toHaveLength(1);
    const lines = await auditLines(harness);
    expect(lines.filter((line) => line.action === "pair.approval").map((line) => line.result)).toEqual(["pending", "approved"]);
    expect(lines.find((line) => line.action === "pair.approval")).toMatchObject({ ip: "198.51.100.2", browser: "Chrome · Android", deviceName: "Fold" });
    expect(lines.find((line) => line.action === "pair.success")).toMatchObject({ via: "macApproval", deviceName: "Fold" });
    expect(JSON.stringify(lines)).not.toContain(ticket);
  });

  it("makes one device for two waits held at once, and hands a lost answer out again", async () => {
    const harness = await startGateway({ features: ["pairingApproval"] });
    const { ticket, approval } = await pending(harness, "198.51.100.9");
    const first = wait(harness, ticket, "198.51.100.9");
    const second = wait(harness, ticket, "198.51.100.9");
    await new Promise((resolve) => setTimeout(resolve, 100));
    harness.hub.send(JSON.stringify({ type: "hub.pairing.decision", requestId: approval.requestId, approve: true }));
    const answers = await Promise.all([first, second]);
    const cookies = answers.map((response) => response.headers.get("set-cookie")?.split(";")[0]);
    expect(cookies[0]).toMatch(/^picky_remote=/);
    expect(cookies[1]).toBe(cookies[0]);
    // The phone missed the answer and asks again: the same device and cookie, not a second device or "cancelled".
    const again = await wait(harness, ticket, "198.51.100.9");
    expect(again.headers.get("set-cookie")?.split(";")[0]).toBe(cookies[0]);
    expect(harness.gateway.core.devices.list()).toHaveLength(1);
    expect(endedReasons(harness)).toEqual(["paired"]);
  });

  it("tells the phone and the Mac when the code of the waiting request is entered again", async () => {
    const harness = await startGateway({ features: ["pairingApproval"] });
    const code = await showCodeOnMac(harness);
    expect((await pair(harness, code, "198.51.100.12")).status).toBe(202);
    const second = await pair(harness, code, "198.51.100.13");
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: { reason?: string } }).error.reason).toBe("codeTaken");
    await until(() => harness.heard.some((message) => message.type === "gateway.pairing.approval" && message.contested === true), "the Mac was not told");
    // Another spent or wrong code is not that: a guess still reads as no code.
    const other = await pair(harness, "ABCD2345", "198.51.100.13");
    expect(((await other.json()) as { error: { reason?: string } }).error.reason).toBe("noCode");
    expect(harness.gateway.core.lockout.size).toBe(0);
    expect((await auditLines(harness)).some((line) => line.action === "pair.attempt" && line.reason === "codeTaken")).toBe(true);
  });

  it("removes an approved device nobody collected and connected, and tells a phone coming back late", async () => {
    const harness = await startGateway({ features: ["pairingApproval"], ttlMs: 200, claimMs: 300 });
    const { ticket, approval } = await pending(harness, "198.51.100.14");
    const held = wait(harness, ticket, "198.51.100.14");
    harness.hub.send(JSON.stringify({ type: "hub.pairing.decision", requestId: approval.requestId, approve: true }));
    // The answer was handed out but, as far as the phone knows, never arrived; it never connects.
    expect((await held).status).toBe(200);
    expect(harness.gateway.core.devices.list()).toHaveLength(1);
    await until(() => harness.gateway.core.devices.list().length === 0, "the uncollected device stayed");
    expect(await (await wait(harness, ticket, "198.51.100.14")).json()).toEqual({ state: "lapsed" });
    let lines: Array<Record<string, unknown>> = [];
    for (let tries = 0; tries < 50 && !lines.some((line) => line.action === "device.revoke"); tries += 1) {
      lines = await auditLines(harness);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(lines.some((line) => line.action === "device.revoke" && line.by === "unclaimed")).toBe(true);
    expect(lines.some((line) => line.action === "pair.approval" && line.result === "lapsed")).toBe(true);
  });

  it("lets a phone collect its device after the Mac showed a new code, and removes it only if it never connected", async () => {
    const harness = await startGateway({ features: ["pairingApproval"], ttlMs: 400, claimMs: 400 });
    // Two approvals collected but, as far as the phones know, never answered; then the Mac shows a new code.
    const lost = await pending(harness, "198.51.100.15");
    let held = wait(harness, lost.ticket, "198.51.100.15");
    harness.hub.send(JSON.stringify({ type: "hub.pairing.decision", requestId: lost.approval.requestId, approve: true }));
    const lostCookie = (await held).headers.get("set-cookie")?.split(";")[0];
    const kept = await pending(harness, "198.51.100.16");
    held = wait(harness, kept.ticket, "198.51.100.16");
    harness.hub.send(JSON.stringify({ type: "hub.pairing.decision", requestId: kept.approval.requestId, approve: true }));
    const keptCookie = (await held).headers.get("set-cookie")?.split(";")[0] ?? "";
    await showCodeOnMac(harness);
    // Within the lifetime the first phone still gets the same device and cookie.
    const again = await wait(harness, lost.ticket, "198.51.100.15");
    expect(again.headers.get("set-cookie")?.split(";")[0]).toBe(lostCookie);
    // The second phone connects; the first never does.
    const socket = new WebSocket(`${harness.origin.replace("http", "ws")}/api/ws`, { headers: { Origin: harness.origin, cookie: keptCookie } });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    await until(() => harness.gateway.core.devices.list().length === 1, "the uncollected device stayed after the new code");
    expect(await (await wait(harness, lost.ticket, "198.51.100.15")).json()).toEqual({ state: "lapsed" });
    let lines: Array<Record<string, unknown>> = [];
    for (let tries = 0; tries < 50 && !lines.some((line) => line.action === "device.revoke"); tries += 1) {
      lines = await auditLines(harness);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(lines.filter((line) => line.action === "device.revoke").map((line) => line.by)).toEqual(["unclaimed"]);
    socket.close();
  });

  it("ends the request on Decline, and the same code cannot make another", async () => {
    const harness = await startGateway({ features: ["pairingApproval"] });
    const code = await showCodeOnMac(harness);
    const first = (await (await pair(harness, code, "198.51.100.3")).json()) as RemotePairPendingResponse;
    const approval = harness.heard.filter((message) => message.type === "gateway.pairing.approval").at(-1) as { requestId: string };
    const again = await pair(harness, code, "198.51.100.3");
    expect(again.status).toBe(409);
    // No second request: the Mac's one is only marked, as another device entered its code.
    const asked = harness.heard.filter((message) => message.type === "gateway.pairing.approval");
    expect(new Set(asked.map((message) => message.type === "gateway.pairing.approval" ? message.requestId : ""))).toEqual(new Set([approval.requestId]));

    harness.hub.send(JSON.stringify({ type: "hub.pairing.decision", requestId: approval.requestId, approve: false }));
    expect(await (await wait(harness, first.approval.ticket, "198.51.100.3")).json()).toEqual({ state: "rejected" });
    // A Connect that arrives after the Decline changes nothing.
    harness.hub.send(JSON.stringify({ type: "hub.pairing.decision", requestId: approval.requestId, approve: true }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(harness.gateway.core.devices.list()).toHaveLength(0);
    expect(endedReasons(harness)).toEqual(["rejected"]);
    expect(harness.gateway.core.lockout.size).toBe(0);
    const results = (await auditLines(harness)).filter((line) => line.action === "pair.approval").map((line) => line.result);
    expect(results).toEqual(["pending", "rejected"]);
  });

  it("ends the request when the Mac does not answer in time", async () => {
    const harness = await startGateway({ features: ["pairingApproval"], ttlMs: 300 });
    const { ticket } = await pending(harness, "198.51.100.4");
    const answer = (await (await wait(harness, ticket, "198.51.100.4")).json()) as RemotePairWaitResponse;
    expect(answer).toEqual({ state: "timedOut" });
    expect(harness.gateway.core.devices.list()).toHaveLength(0);
    expect(endedReasons(harness)).toEqual(["approvalExpired"]);
    expect(harness.gateway.core.lockout.size).toBe(0);
    const results = (await auditLines(harness)).filter((line) => line.action === "pair.approval").map((line) => line.result);
    expect(results).toEqual(["pending", "timedOut"]);
  });

  it("drops the request when the Mac shows a new code, and when the phone cancels", async () => {
    const harness = await startGateway({ features: ["pairingApproval"] });
    const first = await pending(harness, "198.51.100.5");
    const second = await pending(harness, "198.51.100.5");
    expect(await (await wait(harness, first.ticket, "198.51.100.5")).json()).toEqual({ state: "cancelled" });
    // A decision for the dropped request does nothing.
    harness.hub.send(JSON.stringify({ type: "hub.pairing.decision", requestId: first.approval.requestId, approve: true }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(harness.gateway.core.devices.list()).toHaveLength(0);

    expect((await post(harness, "/api/pair/cancel", { ticket: second.ticket })).status).toBe(200);
    expect(await (await wait(harness, second.ticket, "198.51.100.5")).json()).toEqual({ state: "withdrawn" });
    await until(() => endedReasons(harness).includes("withdrawn"), "the Mac was not told the phone gave up");
    const results = (await auditLines(harness)).filter((line) => line.action === "pair.approval").map((line) => line.result);
    expect(results).toEqual(["pending", "cancelled", "pending", "withdrawn"]);
  });

  it("does not count waits with an unknown ticket against the address", async () => {
    const harness = await startGateway({ features: ["pairingApproval"] });
    for (let index = 0; index < 7; index += 1) {
      const response = await wait(harness, `not-a-ticket-${index}-0000000000000000`, "198.51.100.6");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ state: "unknown" });
    }
    expect(harness.gateway.core.lockout.size).toBe(0);
  });
});

describe("pairing during a version handover", () => {
  it("pairs at once with an app that does not say it can ask", async () => {
    const harness = await startGateway();
    const response = await pair(harness, await showCodeOnMac(harness), "198.51.100.7");
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toMatch(/^picky_remote=/);
    expect(harness.heard.some((message) => message.type === "gateway.pairing.approval")).toBe(false);
    expect((await auditLines(harness)).find((line) => line.action === "pair.success")).toMatchObject({ via: "notAsked" });
  });

  it("does not look at a code from an app that has not said hello yet", async () => {
    const harness = await startGateway({ features: ["pairingApproval"], hello: false });
    harness.gateway.core.pairing.start();
    const response = await pair(harness, harness.gateway.core.pairing.current()?.code ?? "", "198.51.100.10");
    expect(response.status).toBe(503);
    expect(harness.gateway.core.pairing.current()).toBeDefined();
    expect(harness.gateway.core.devices.list()).toHaveLength(0);
  });

  it("drops a request when the app comes back on a new socket", async () => {
    const harness = await startGateway({ features: ["pairingApproval"] });
    const { ticket } = await pending(harness, "198.51.100.11");
    const origin = new URL(harness.origin);
    const replacement = new WebSocket(`ws://127.0.0.1:${origin.port}/hub`, { headers: { authorization: `Bearer ${HUB_TOKEN}` } });
    await new Promise<void>((resolve, reject) => {
      replacement.once("open", () => resolve());
      replacement.once("error", reject);
    });
    expect(await (await wait(harness, ticket, "198.51.100.11")).json()).toEqual({ state: "cancelled" });
    // The new socket has said nothing yet: no feature list carries over from the old one, so a code is not looked at.
    expect(harness.gateway.core.hub.hello).toBeUndefined();
    harness.gateway.core.pairing.start();
    expect((await pair(harness, harness.gateway.core.pairing.current()?.code ?? "", "198.51.100.11")).status).toBe(503);
    replacement.close();
  });

  it("does not look at a code while no app is connected", async () => {
    const harness = await startGateway({ features: ["pairingApproval"] });
    const code = await showCodeOnMac(harness);
    harness.hub.close();
    await until(() => !harness.gateway.core.hub.connected, "the hub stayed connected");
    const response = await pair(harness, code, "198.51.100.8");
    expect(response.status).toBe(503);
    expect(harness.gateway.core.devices.list()).toHaveLength(0);
  });
});

describe("pairing from a trusted network", () => {
  const TAILNET = { "x-forwarded-host": "mac.tail1234.ts.net", "x-forwarded-proto": "https", Origin: "https://mac.tail1234.ts.net" };

  it("asks with the switch off, even from the tailnet", async () => {
    const harness = await startGateway({ features: ["pairingApproval"], remoteAccess: { entrance: "tailscale" } });
    expect((await pair(harness, await showCodeOnMac(harness), "100.101.102.103", TAILNET)).status).toBe(202);
  });

  it("pairs a tailnet device and this Mac's browser at once with the switch on, and logs that it did not ask", async () => {
    const harness = await startGateway({ features: ["pairingApproval"], remoteAccess: { entrance: "tailscale", trustedNetworkPairing: true } });
    const tailnet = await pair(harness, await showCodeOnMac(harness), "100.101.102.103", TAILNET);
    expect(tailnet.status).toBe(200);
    expect(tailnet.headers.get("set-cookie")).toMatch(/^picky_remote=/);
    const local = await post(harness, "/api/pair", { code: await showCodeOnMac(harness), deviceName: "Mac Chrome" });
    expect(local.status).toBe(200);
    expect(harness.heard.some((message) => message.type === "gateway.pairing.approval")).toBe(false);
    const successes = (await auditLines(harness)).filter((line) => line.action === "pair.success");
    expect(successes.map((line) => [line.via, line.ingress])).toEqual([["trustedNetwork", "tailscale"], ["trustedNetwork", "local"]]);
  });

  it("still asks with the switch on when the request crossed Cloudflare or the entrance is Cloudflare", async () => {
    const tailscale = await startGateway({ features: ["pairingApproval"], remoteAccess: { entrance: "tailscale", trustedNetworkPairing: true } });
    expect((await pair(tailscale, await showCodeOnMac(tailscale), "100.101.102.103", { ...TAILNET, "cf-ray": "8a1b2c3d4e5f-ICN" })).status).toBe(202);
    const cloudflare = await startGateway({ features: ["pairingApproval"], remoteAccess: { entrance: "cloudflare", trustedNetworkPairing: true } });
    expect((await pair(cloudflare, await showCodeOnMac(cloudflare), "203.0.113.9", { "cf-connecting-ip": "203.0.113.9" })).status).toBe(202);
  });

  it("asks right after the switch is turned off, without waiting for the settings to be read again", async () => {
    const harness = await startGateway({ features: ["pairingApproval"], remoteAccess: { entrance: "tailscale", trustedNetworkPairing: true } });
    expect((await post(harness, "/api/pair", { code: await showCodeOnMac(harness), deviceName: "Mac Chrome" })).status).toBe(200);
    await writeFile(join(harness.supportDir, "Settings", "settings.json"), JSON.stringify({ remoteAccess: { entrance: "tailscale", trustedNetworkPairing: false } }));
    expect((await post(harness, "/api/pair", { code: await showCodeOnMac(harness), deviceName: "Mac Chrome" })).status).toBe(202);
  });

  it("asks when the settings file is damaged", async () => {
    const harness = await startGateway({ features: ["pairingApproval"] });
    await mkdir(join(harness.supportDir, "Settings"), { recursive: true });
    await writeFile(join(harness.supportDir, "Settings", "settings.json"), "{ \"remoteAccess\": { \"trustedNetworkPairing\": true, ");
    const local = await post(harness, "/api/pair", { code: await showCodeOnMac(harness), deviceName: "Mac Chrome" });
    expect(local.status).toBe(202);
  });
});
