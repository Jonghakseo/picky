/**
 * Remote access with Picky.app closed (docs/host-background-mode.md U6), over real processes and sockets: a background
 * Host reads the app's remote access settings, starts the gateway itself, and a paired phone uses Pickles with no app
 * (hub) connected at all. What only the app runs (the main conversation, dictation) answers "the app is closed"
 * instead of hanging. An app that starts later connects with the hub token the Host keeps. Turning remote access off
 * makes the Host stop the gateway.
 *
 * Throwaway Host (mock runtime) with its own support folder and free ports; never the user's Picky.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REMOTE_PROTOCOL_VERSION } from "../remote/constants.js";
import { HUB_PROTOCOL_VERSION } from "../remote/hub-protocol.js";
import { hostRemoteAccessStatePath, hostRemoteHubTokenPath, parseHostRemoteAccessState, type HostRemoteAccessState } from "../remote/host-remote-access.js";
import { hashDeviceToken } from "./device-store.js";
import { freePort } from "./dev/host-process.js";
import { logText, runCleanups, startHost, supportFolder } from "../host/__tests__/background-host.js";

const deviceToken = randomBytes(32).toString("base64url");
const cookie = `picky_remote=${deviceToken}`;


let supportDir: string;
let gatewayPort = 0;
let origin = "";
let settingsWrites = 0;
/** The Pickle the phone created with no app, for the later steps. */
let phoneSessionId = "";

async function writeRemoteSettings(remoteAccess: Record<string, unknown>): Promise<void> {
  const path = join(supportDir, "Settings", "settings.json");
  await writeFile(path, JSON.stringify({ remoteAccess }));
  // The Host compares size and modification time; make each write look new even within one second.
  settingsWrites += 1;
  const stamp = new Date(Date.now() + settingsWrites * 1_000);
  await utimes(path, stamp, stamp);
}

async function hostState(): Promise<HostRemoteAccessState | undefined> {
  try {
    return parseHostRemoteAccessState(JSON.parse(await readFile(hostRemoteAccessStatePath(supportDir), "utf8")));
  } catch {
    return undefined;
  }
}

beforeAll(async () => {
  supportDir = await supportFolder();
  gatewayPort = await freePort();
  origin = `http://127.0.0.1:${gatewayPort}`;
  await mkdir(join(supportDir, "Settings"), { recursive: true });
  await writeRemoteSettings({ enabled: true, entrance: "localOnly", port: gatewayPort });
  // A phone paired earlier, while the app was open.
  await mkdir(join(supportDir, "Remote"), { recursive: true, mode: 0o700 });
  await writeFile(join(supportDir, "Remote", "devices.json"), JSON.stringify({
    version: 1,
    devices: [{ id: "device-e2e", name: "E2E iPhone", tokenHash: hashDeviceToken(deviceToken), createdAt: new Date().toISOString(), pushSubscriptions: [] }],
  }), { mode: 0o600 });

  await startHost(supportDir);
  await until(async () => (await hostState())?.gateway.state === "running", "the Host did not start the gateway", 60_000);
}, 180_000);

afterAll(async () => {
  await runCleanups();
});

describe("a phone while Picky.app is closed", () => {
  it("uses Pickles through the gateway the Host started, and is told what needs the app", async () => {
    const state = await hostState();
    expect(state?.gateway).toEqual({ state: "running", port: gatewayPort });

    const phone = await openSocket();
    try {
      const welcome = await phone.waitFor((message) => message.type === "welcome");
      expect(welcome.device).toMatchObject({ id: "device-e2e" });
      phone.send({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR" });
      // No hub ever connected, yet the Mac is reachable; the app is not.
      const mac = (welcome.mac as { connected: boolean }).connected
        ? welcome.mac
        : (await phone.waitFor((message) => message.type === "mac" && (message.mac as { connected: boolean }).connected === true, 30_000)).mac;
      expect(mac).toMatchObject({ connected: true, app: false, dictation: { available: false, reason: "appClosed" } });

      // A new Pickle from the phone, created by the Host with no app.
      const createId = `cmd-${randomBytes(6).toString("hex")}`;
      phone.send({ type: "command", commandId: createId, command: { type: "pickle.create", cwd: supportDir } });
      const created = await phone.waitFor((message) => message.type === "command.result" && message.commandId === createId, 90_000);
      expect(created.ok).toBe(true);
      const sessionId = (created.data as { sessionId: string }).sessionId;
      phoneSessionId = sessionId;
      await phone.waitFor(
        (message) => (message.type === "rooms" || message.type === "rooms.update") && (message.rooms as Array<{ id: string }>).some((room) => room.id === sessionId),
        30_000,
      );

      // A follow-up reaches the Pickle's daemon and comes back in its room.
      phone.send({ type: "room.open", roomId: sessionId });
      await phone.waitFor((message) => message.type === "session.snapshot" && message.sessionId === sessionId, 30_000);
      const probe = `앱 없이 보낸 후속 지시 ${randomBytes(3).toString("hex")}`;
      const sendId = `cmd-${randomBytes(6).toString("hex")}`;
      phone.send({ type: "command", commandId: sendId, command: { type: "session.send", sessionId, text: probe, kind: "followUp" } });
      const sent = await phone.waitFor((message) => message.type === "command.result" && message.commandId === sendId, 30_000);
      expect(sent.ok).toBe(true);
      await phone.waitFor((message) => message.type === "session.transaction" && message.sessionId === sessionId && JSON.stringify(message.mutations).includes(probe), 30_000);

      // The main conversation goes straight to the primary through the Host, without screen context.
      const mainId = `cmd-${randomBytes(6).toString("hex")}`;
      phone.send({ type: "command", commandId: mainId, command: { type: "main.send", text: "앱 없이 보낸 메인 메시지" } });
      const main = await phone.waitFor((message) => message.type === "command.result" && message.commandId === mainId, 30_000);
      expect(main.ok).toBe(true);
      // The primary got the app's own command with a screenless context (the mock runtime has no main agent to answer it).
      await until(async () => /route requested [^\n]*source="text"[^\n]*screenshots=0/.test(logText(supportDir)), "the primary was not asked to route the message", 15_000);
    } finally {
      phone.close();
    }

    // Dictation is the app's too.
    const dictation = await fetch(`${origin}/api/dictation`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "audio/mp4" },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(await dictation.json()).toEqual({ ok: false, reason: "appClosed" });
  }, 180_000);

  it("lets the app connect later with the hub token the Host keeps", async () => {
    const token = (await readFile(hostRemoteHubTokenPath(supportDir), "utf8")).trim();
    const phone = await openSocket();
    const hub = new WebSocket(`ws://127.0.0.1:${gatewayPort}/hub`, { headers: { Authorization: `Bearer ${token}` } });
    try {
      await new Promise<void>((done, fail) => {
        hub.once("open", () => done());
        hub.once("unexpected-response", (_request, response) => fail(new Error(`hub refused: ${response.statusCode}`)));
        hub.once("error", fail);
      });
      hub.send(JSON.stringify({ type: "hub.hello", protocolVersion: HUB_PROTOCOL_VERSION, appVersion: "e2e", macName: "E2E Mac" }));
      const mac = await phone.waitFor((message) => message.type === "mac" && (message.mac as { app?: boolean; name?: string }).app === true && (message.mac as { name?: string }).name === "E2E Mac", 10_000);
      expect(mac.mac).toMatchObject({ connected: true, app: true, name: "E2E Mac" });
      // The app's dock says the phone's Pickle is archived (stale by the time the app quits, say it was restored on the phone).
      phone.send({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR" });
      hub.send(JSON.stringify({ type: "hub.overlay", activeSessionIds: [], archivedSessionIds: [phoneSessionId], groups: [], folders: { pinned: [], recent: [] } }));
      const archivedRoom = (message: Message) => message.type === "rooms" && (message.rooms as Array<{ id: string; archived?: boolean }>).some((room) => room.id === phoneSessionId && room.archived === true);
      await phone.waitFor(archivedRoom, 10_000);
      const beforeQuit = phone.mark();
      hub.close();
      // The app quits again: Pickles stay reachable.
      const after = await phone.waitFor((message) => message.type === "mac" && (message.mac as { app?: boolean }).app === false, 10_000);
      expect(after.mac).toMatchObject({ connected: true, app: false, name: "E2E Mac" });
      // With the app gone its dock no longer counts: the room follows the daemon again.
      await phone.waitFor(
        (message) => message.type === "rooms" && (message.rooms as Array<{ id: string; archived?: boolean }>).some((room) => room.id === phoneSessionId && room.archived !== true),
        10_000,
        beforeQuit,
      );
    } finally {
      hub.terminate();
      phone.close();
    }
  }, 60_000);

  it("stops the gateway when the user turns remote access off", async () => {
    await writeRemoteSettings({ enabled: false, entrance: "localOnly", port: gatewayPort });
    await until(async () => (await hostState())?.gateway.state === "stopped", "the Host did not stop the gateway", 15_000);
    await until(async () => !(await reachable()), "the gateway port is still open", 10_000);
  }, 40_000);
});

async function reachable(): Promise<boolean> {
  try {
    await fetch(`${origin}/api/me`, { signal: AbortSignal.timeout(1_000) });
    return true;
  } catch {
    return false;
  }
}

type Message = Record<string, unknown> & { type: string };

async function openSocket(): Promise<{ send: (message: unknown) => void; waitFor: (predicate: (message: Message) => boolean, timeoutMs?: number, from?: number) => Promise<Message>; mark: () => number; close: () => void }> {
  const socket = new WebSocket(`ws://127.0.0.1:${gatewayPort}/api/ws`, {
    headers: { Origin: origin, Host: `127.0.0.1:${gatewayPort}`, Cookie: cookie },
  });
  const received: Message[] = [];
  socket.on("message", (data) => received.push(JSON.parse(data.toString()) as Message));
  await new Promise<void>((done, fail) => {
    socket.once("open", () => done());
    socket.once("unexpected-response", (_request, response) => fail(new Error(`upgrade refused: ${response.statusCode}`)));
    socket.once("error", fail);
  });
  return {
    send: (message) => socket.send(JSON.stringify(message)),
    mark: () => received.length,
    waitFor: async (predicate, timeoutMs = 10_000, from = 0) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const found = received.slice(from).find(predicate);
        if (found) return found;
        await new Promise((done) => setTimeout(done, 50));
      }
      throw new Error(`no matching message within ${timeoutMs} ms (saw ${received.map((item) => item.type).join(", ")})`);
    },
    close: () => socket.close(),
  };
}

async function until(condition: () => Promise<boolean>, message: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(message);
}
