/**
 * The emergency lock over real sockets (docs/remote-pwa-plan.md decision 26, docs/remote-pwa-implementation.md 2.3 "Lock"):
 * a paired device locks, every phone socket closes with the lock code, every `/api` route, the socket and pairing answer
 * "locked", only the lock notice is pushed, devices stay, the lock outlives a restart and a damaged file, only the Mac turns
 * it back on and the same cookie then works at once, and an app that could not turn it back on keeps it from locking.
 */
import { createECDH, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterAll, describe, expect, it } from "vitest";
import { parseGatewayConfig } from "./config.js";
import { GatewayServer } from "./server.js";
import { CLOSE_REMOTE_LOCKED } from "./remote-lock.js";
import type { GatewayToHubMessage } from "../remote/hub-protocol.js";
import type { PushFetch } from "./push/sender.js";

const HUB_TOKEN = "hub-token";
const phoneKeys = createECDH("prime256v1");
phoneKeys.generateKeys();
/** The subscription's auth secret, made per run like the key pair. */
const phoneAuth = randomBytes(16).toString("base64url");

interface Harness {
  gateway: GatewayServer;
  origin: string;
  supportDir: string;
  hub?: WebSocket;
  heard: GatewayToHubMessage[];
  pushedTo: string[];
}

const started: Harness[] = [];

afterAll(async () => {
  for (const harness of started) {
    harness.hub?.close();
    await harness.gateway.stop();
  }
  for (const dir of new Set(started.map((harness) => harness.supportDir))) await rm(dir, { recursive: true, force: true });
});

async function startGateway(options: { supportDir?: string; features?: string[] | "none"; hub?: boolean; web?: boolean } = {}): Promise<Harness> {
  const supportDir = options.supportDir ?? await mkdtemp(join(tmpdir(), "picky-remote-lock-"));
  const pushedTo: string[] = [];
  const pushFetch: PushFetch = async (url) => {
    pushedTo.push(String(url));
    return new Response(null, { status: 201 });
  };
  const gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: {
        PICKY_GATEWAY_PORT: "0",
        PICKY_GATEWAY_HUB_TOKEN: HUB_TOKEN,
        PICKY_APP_SUPPORT_DIR: supportDir,
        PICKY_GATEWAY_WEB_ROOT: join(supportDir, "web"),
        ...(options.web === false ? { PICKY_GATEWAY_WEB: "0" } : {}),
      },
      entryDir: join(supportDir, "dist", "gateway"),
    }),
    pushFetch,
  });
  const port = await gateway.start();
  // Push is on once there is an address; with no app connected the Host's state file or the remembered one would give it.
  gateway.core.push.setSubject("https://mac.example.ts.net");
  const harness: Harness = { gateway, origin: `http://127.0.0.1:${port}`, supportDir, heard: [], pushedTo };
  started.push(harness);
  if (options.hub !== false) await connectHub(harness, options.features ?? ["pairingApproval", "remoteLock"]);
  return harness;
}

async function connectHub(harness: Harness, features: string[] | "none"): Promise<void> {
  const hub = new WebSocket(`${harness.origin.replace("http", "ws")}/hub`, { headers: { authorization: `Bearer ${HUB_TOKEN}` } });
  hub.on("message", (data) => harness.heard.push(JSON.parse(data.toString()) as GatewayToHubMessage));
  await new Promise<void>((resolve, reject) => {
    hub.once("open", () => resolve());
    hub.once("error", reject);
  });
  hub.send(JSON.stringify({ type: "hub.hello", protocolVersion: 3, appVersion: "test", macName: "Test Mac", ...(features === "none" ? {} : { features }) }));
  await until(() => harness.gateway.core.hub.hello !== undefined, "the gateway never read the hub's hello");
  harness.hub = hub;
}

async function until(check: () => boolean, message: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function pairDevice(harness: Harness, name: string, endpoint: string): Promise<{ id: string; cookie: string }> {
  const { device, token } = await harness.gateway.core.devices.add(name);
  await harness.gateway.core.devices.addSubscription(device.id, { endpoint, keys: { p256dh: phoneKeys.getPublicKey("base64url"), auth: phoneAuth } });
  return { id: device.id, cookie: `picky_remote=${token}` };
}

function request(harness: Harness, path: string, cookie: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${harness.origin}${path}`, {
    ...init,
    headers: { Origin: harness.origin, cookie, "x-forwarded-for": "198.51.100.7", ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) },
  });
}

/** Opens a phone socket; resolves `opened` when the gateway welcomed it, and reports how it closed. */
function openSocket(harness: Harness, cookie: string, ip?: string): { opened: Promise<boolean>; closed: Promise<number>; socket: WebSocket } {
  const socket = new WebSocket(`${harness.origin.replace("http", "ws")}/api/ws`, { headers: { Origin: harness.origin, cookie, ...(ip ? { "x-forwarded-for": ip } : {}) } });
  const opened = new Promise<boolean>((resolve) => {
    socket.on("message", (data) => {
      if ((JSON.parse(data.toString()) as { type: string }).type === "welcome") resolve(true);
    });
    socket.on("close", () => resolve(false));
    socket.on("unexpected-response", () => resolve(false));
  });
  const closed = new Promise<number>((resolve) => {
    socket.on("close", (code) => resolve(code));
    socket.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
  });
  return { opened, closed, socket };
}

async function errorCode(response: Response): Promise<string | undefined> {
  return ((await response.json()) as { error?: { code?: string } }).error?.code;
}

async function auditLines(harness: Harness): Promise<Array<Record<string, unknown>>> {
  await harness.gateway.core.audit.flush();
  const text = await readFile(join(harness.supportDir, "Remote", "audit.jsonl"), "utf8").catch(() => "");
  return text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

function lockMessages(harness: Harness): Array<Extract<GatewayToHubMessage, { type: "gateway.remoteLock" }>> {
  return harness.heard.filter((message): message is Extract<GatewayToHubMessage, { type: "gateway.remoteLock" }> => message.type === "gateway.remoteLock");
}

describe("locking from a paired device", () => {
  it("closes every phone socket, answers every route and pairing as locked, pushes only the notice, and keeps the devices", async () => {
    const harness = await startGateway();
    const fold = await pairDevice(harness, "Fold", "https://fcm.googleapis.com/fcm/send/fold");
    const laptop = await pairDevice(harness, "Laptop", "https://fcm.googleapis.com/fcm/send/laptop");
    const foldSocket = openSocket(harness, fold.cookie);
    const laptopSocket = openSocket(harness, laptop.cookie);
    expect(await foldSocket.opened).toBe(true);
    expect(await laptopSocket.opened).toBe(true);
    // A code on the Mac's screen ends with the lock.
    harness.hub?.send(JSON.stringify({ type: "hub.pairing.start" }));
    await until(() => harness.gateway.core.pairing.current() !== undefined, "no code");

    const locked = await request(harness, "/api/lock", fold.cookie, { method: "POST" });
    expect(locked.status).toBe(423);
    expect(await errorCode(locked)).toBe("remoteLocked");
    expect(await foldSocket.closed).toBe(CLOSE_REMOTE_LOCKED);
    expect(await laptopSocket.closed).toBe(CLOSE_REMOTE_LOCKED);

    for (const [path, init] of [["/api/me", {}], ["/api/push/key", {}], ["/api/unpair", { method: "POST" }], ["/api/pair", { method: "POST", body: JSON.stringify({ code: "ABCD-EFGH", deviceName: "Thief" }) }]] as const) {
      const response = await request(harness, path, fold.cookie, init);
      expect(response.status, path).toBe(423);
      expect(await errorCode(response), path).toBe("remoteLocked");
    }
    expect(await openSocket(harness, laptop.cookie).closed).toBe(CLOSE_REMOTE_LOCKED);
    expect(harness.gateway.core.pairing.current()).toBeUndefined();
    harness.hub?.send(JSON.stringify({ type: "hub.pairing.start" }));
    await until(() => harness.heard.filter((message) => message.type === "gateway.pairing.ended").length >= 2, "the Mac's new code was not refused");
    expect(harness.gateway.core.pairing.current()).toBeUndefined();

    // The other device heard once; the one that locked already knows.
    await until(() => harness.pushedTo.length === 1, "no lock notice");
    expect(harness.pushedTo).toEqual(["https://fcm.googleapis.com/fcm/send/laptop"]);
    // An inbox item would be pushed at once to a device that takes pushes while the Mac is in use; not while locked.
    await harness.gateway.core.devices.setPushWhileMacInUse(laptop.id, true);
    await harness.gateway.core.handleInboxArrival({ id: "item-1", title: "Milk", source: { kind: "cli" } } as never);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(harness.pushedTo).toHaveLength(1);

    expect(harness.gateway.core.devices.list().map((device) => device.name)).toEqual(["Fold", "Laptop"]);
    await until(() => lockMessages(harness).some((message) => message.locked), "the Mac was not told");
    expect(lockMessages(harness).at(-1)).toMatchObject({ locked: true, by: { kind: "device", deviceId: fold.id, deviceName: "Fold", ip: "198.51.100.7" } });
    const lock = (await auditLines(harness)).find((line) => line.action === "remote.lock");
    expect(lock).toMatchObject({ by: "device", deviceId: fold.id, deviceName: "Fold", ip: "198.51.100.7" });
    expect(lock?.refused).toBeUndefined();
  });

  it("drops what an open socket sends once locked, before its close completes", async () => {
    const harness = await startGateway();
    const fold = await pairDevice(harness, "Fold", "https://fcm.googleapis.com/fcm/send/fold");
    const open = openSocket(harness, fold.cookie);
    expect(await open.opened).toBe(true);
    // Locked in memory (the file still being written): the socket is not closed yet.
    await harness.gateway.core.remoteLock.lock({ kind: "device", deviceId: fold.id, deviceName: "Fold", ip: "198.51.100.7" });
    open.socket.send(JSON.stringify({ type: "command", commandId: "cmd-after-lock", command: { type: "push.mute", roomId: "main", muted: true } }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(harness.gateway.core.devices.get(fold.id)?.mutedRoomIds).toBeUndefined();
    expect((await auditLines(harness)).some((line) => line.action === "push.mute")).toBe(false);
    open.socket.close();
  });

  it("stays locked after a restart, and only the Mac turns it back on, after which the same cookie works at once", async () => {
    const first = await startGateway();
    const fold = await pairDevice(first, "Fold", "https://fcm.googleapis.com/fcm/send/fold");
    expect((await request(first, "/api/lock", fold.cookie, { method: "POST" })).status).toBe(423);
    // Nothing a phone sends turns it back on: there is no such route, and the hub socket takes only the hub token.
    expect((await request(first, "/api/unlock", fold.cookie, { method: "POST" })).status).toBe(423);
    first.hub?.close();
    await first.gateway.stop();

    const second = await startGateway({ supportDir: first.supportDir });
    expect((await request(second, "/api/me", fold.cookie)).status).toBe(423);
    await until(() => lockMessages(second).at(-1)?.locked === true, "the Mac did not hear the lock after hello");

    second.hub?.send(JSON.stringify({ type: "hub.remoteLock.release" }));
    await until(() => lockMessages(second).at(-1)?.locked === false, "not turned back on");
    const me = await request(second, "/api/me", fold.cookie);
    expect(me.status).toBe(200);
    expect(((await me.json()) as { paired: boolean }).paired).toBe(true);
    expect(await openSocket(second, fold.cookie).opened).toBe(true);
    expect((await auditLines(second)).map((line) => line.action)).toContain("remote.unlock");
  });

  it("locks with no app connected, as a gateway the background Host runs while Picky is closed", async () => {
    const harness = await startGateway({ hub: false });
    const fold = await pairDevice(harness, "Fold", "https://fcm.googleapis.com/fcm/send/fold");
    expect((await request(harness, "/api/lock", fold.cookie, { method: "POST" })).status).toBe(423);
    expect(harness.gateway.core.remoteLock.locked).toBe(true);
    // The app opening later is told at once.
    await connectHub(harness, ["remoteLock"]);
    await until(() => lockMessages(harness).at(-1)?.locked === true, "the app was not told on hello");
  });

  it("refuses to lock while an app that cannot turn it back on is connected", async () => {
    const harness = await startGateway({ features: ["pairingApproval"] });
    const fold = await pairDevice(harness, "Fold", "https://fcm.googleapis.com/fcm/send/fold");
    const response = await request(harness, "/api/lock", fold.cookie, { method: "POST" });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { reason?: string } }).error.reason).toBe("lockUnavailable");
    expect(harness.gateway.core.remoteLock.locked).toBe(false);
    expect((await request(harness, "/api/me", fold.cookie)).status).toBe(200);
    expect((await auditLines(harness)).find((line) => line.action === "remote.lock")).toMatchObject({ refused: "unavailable" });
  });

  it("keeps a lock it could not save, says so to whoever locked and to the Mac, and saves it when it can", async () => {
    const harness = await startGateway();
    const fold = await pairDevice(harness, "Fold", "https://fcm.googleapis.com/fcm/send/fold");
    // A directory where the file goes: the write's final rename fails, as on a full disk or a folder that is not writable.
    const blocker = join(harness.supportDir, "Remote", "remote-lock.json");
    await mkdir(join(blocker, "in-the-way"), { recursive: true });
    const locked = await request(harness, "/api/lock", fold.cookie, { method: "POST" });
    expect(locked.status).toBe(423);
    expect(((await locked.json()) as { error: { reason?: string } }).error.reason).toBe("notSaved");
    expect(harness.gateway.core.remoteLock.locked).toBe(true);
    expect((await request(harness, "/api/me", fold.cookie)).status).toBe(423);
    await until(() => lockMessages(harness).at(-1)?.unsaved === true, "the Mac was not told it is not saved");
    expect((await auditLines(harness)).find((line) => line.action === "remote.lock.unsaved")).toMatchObject({ locked: true });

    // The way clears; the hourly maintenance writes it and the Mac hears it is saved.
    await rm(blocker, { recursive: true, force: true });
    await harness.gateway.core.runMaintenance();
    await until(() => lockMessages(harness).at(-1)?.locked === true && lockMessages(harness).at(-1)?.unsaved === undefined, "not saved on retry");
    harness.hub?.close();
    await harness.gateway.stop();
    const restarted = await startGateway({ supportDir: harness.supportDir });
    expect((await request(restarted, "/api/me", fold.cookie)).status).toBe(423);
  });

  it("tells the Mac when turning it back on could not be saved, so a restart would lock it again", async () => {
    const harness = await startGateway();
    const fold = await pairDevice(harness, "Fold", "https://fcm.googleapis.com/fcm/send/fold");
    expect((await request(harness, "/api/lock", fold.cookie, { method: "POST" })).status).toBe(423);
    const file = join(harness.supportDir, "Remote", "remote-lock.json");
    await rm(file, { force: true });
    await mkdir(join(file, "in-the-way"), { recursive: true });
    harness.hub?.send(JSON.stringify({ type: "hub.remoteLock.release" }));
    await until(() => lockMessages(harness).at(-1)?.locked === false && lockMessages(harness).at(-1)?.unsaved === true, "the Mac was not told");
    expect((await request(harness, "/api/me", fold.cookie)).status).toBe(200);
    await rm(file, { recursive: true, force: true });
    await harness.gateway.core.runMaintenance();
    await until(() => lockMessages(harness).at(-1)?.unsaved === undefined, "not saved on retry");
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ locked: false });
  });

  it("reads a damaged state file as locked, and the Mac's turn back on replaces it", async () => {
    const supportDir = await mkdtemp(join(tmpdir(), "picky-remote-lock-"));
    const seed = await startGateway({ supportDir, hub: false });
    const fold = await pairDevice(seed, "Fold", "https://fcm.googleapis.com/fcm/send/fold");
    await seed.gateway.stop();
    await writeFile(join(supportDir, "Remote", "remote-lock.json"), "{\"version\": 1, \"locked\": tr");

    const harness = await startGateway({ supportDir });
    expect((await request(harness, "/api/me", fold.cookie)).status).toBe(423);
    await until(() => lockMessages(harness).at(-1)?.unreadable === true, "the Mac was not told the details are lost");
    harness.hub?.send(JSON.stringify({ type: "hub.remoteLock.release" }));
    await until(() => lockMessages(harness).at(-1)?.locked === false, "not turned back on");
    expect((await request(harness, "/api/me", fold.cookie)).status).toBe(200);
    expect(JSON.parse(await readFile(join(supportDir, "Remote", "remote-lock.json"), "utf8"))).toMatchObject({ version: 1, locked: false });
  });
});

describe("what the Mac's activity list reads", () => {
  it("puts the device's address on its lines and notes an address it has not used before, once", async () => {
    const harness = await startGateway();
    const { device, token } = await harness.gateway.core.devices.add("Fold", { ip: "198.51.100.7" });
    const cookie = `picky_remote=${token}`;
    const home = openSocket(harness, cookie, "198.51.100.7");
    expect(await home.opened).toBe(true);
    home.socket.send(JSON.stringify({ type: "command", commandId: "cmd-mute-1", command: { type: "push.mute", roomId: "main", muted: true } }));
    await until(() => harness.gateway.core.devices.get(device.id)?.mutedRoomIds?.includes("main") === true, "not muted");
    home.socket.close();
    await request(harness, "/api/push/preferences", cookie, { method: "POST", body: JSON.stringify({ whileMacInUse: true }) });

    const away = openSocket(harness, cookie, "203.0.113.9");
    expect(await away.opened).toBe(true);
    away.socket.close();
    const again = openSocket(harness, cookie, "203.0.113.9");
    expect(await again.opened).toBe(true);
    again.socket.close();
    // A mobile carrier moving the phone within the same /24 is not a new address.
    const nearby = openSocket(harness, cookie, "203.0.113.77");
    expect(await nearby.opened).toBe(true);
    nearby.socket.close();
    await until(() => harness.gateway.core.devices.get(device.id)?.lastIp === "203.0.113.77", "last address not kept");
    // `lastIp` changes before its save ends, and a new address is recorded after its save. Saves run in order, so once this
    // later one ends every connection above has recorded what it was going to.
    await harness.gateway.core.devices.touch(device.id);

    const lines = await auditLines(harness);
    expect(lines.find((line) => line.action === "push.mute")).toMatchObject({ deviceId: device.id, ip: "198.51.100.7" });
    expect(lines.find((line) => line.action === "push.preferences")).toMatchObject({ deviceId: device.id, ip: "198.51.100.7" });
    expect(lines.filter((line) => line.action === "device.newAddress")).toEqual([
      expect.objectContaining({ deviceId: device.id, deviceName: "Fold", ip: "203.0.113.9" }),
    ]);
    const toldLastIp = () => harness.heard.filter((message): message is Extract<GatewayToHubMessage, { type: "gateway.devices" }> => message.type === "gateway.devices")
      .at(-1)?.devices.find((entry) => entry.id === device.id)?.lastIp;
    await until(() => toldLastIp() === "203.0.113.77", "the Mac was not told the last address");
  });

  it("starts quietly for a device paired before addresses were kept", async () => {
    const harness = await startGateway();
    const { device, token } = await harness.gateway.core.devices.add("Old phone");
    expect(await openSocket(harness, `picky_remote=${token}`, "192.0.2.44").opened).toBe(true);
    await until(() => harness.gateway.core.devices.get(device.id)?.lastIp === "192.0.2.44", "last address not kept");
    expect((await auditLines(harness)).some((line) => line.action === "device.newAddress")).toBe(false);
  });
});
