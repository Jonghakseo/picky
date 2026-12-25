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
import { execFileSync } from "node:child_process";
import { logText, open as openHostClient, runCleanups, startHost, supportFolder, type RunningHost } from "../host/__tests__/background-host.js";

const deviceToken = randomBytes(32).toString("base64url");
const cookie = `picky_remote=${deviceToken}`;


let supportDir: string;
let runningHost: RunningHost;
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

  // HOME in the support folder: a Pickle started in a new worktree gets it under `~/.worktrees`, which must not be the user's.
  runningHost = await startHost(supportDir, { HOME: supportDir });
  await until(async () => (await hostState())?.gateway.state === "running", "the Host did not start the gateway", 60_000);
}, 180_000);

afterAll(async () => {
  await runCleanups();
});

describe("a phone while Picky.app is closed", () => {
  // parity: P21-223, P24-031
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

  // parity: P24-026, P24-030
  it("gives the phone the Mac Dock's groups and order and the New Pickle folders from the Host, and creates and pins with them", async () => {
    // A git checkout to start a Pickle in a new worktree of, and a plain folder.
    const repo = join(supportDir, "repo");
    const plain = join(supportDir, "plain");
    await mkdir(repo, { recursive: true });
    await mkdir(plain, { recursive: true });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    await writeFile(join(repo, "README.md"), "e2e\n");
    git("add", "README.md");
    git("-c", "user.email=e2e@example.com", "-c", "user.name=e2e", "commit", "-q", "-m", "init");

    // The app ran once and handed the Host its dock and folders (what it does at every start), then quit. No hub is connected
    // from here on: everything the phone gets comes from the Host.
    const app = await openHostClient(runningHost, supportDir);
    await app.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "dockLayout", "pickleFolders"], profile: "core" });
    const group = { id: "group-e2e", name: "Release", colorRaw: 2, memberSessionIDs: [phoneSessionId], isCollapsed: false };
    await app.request({ type: "seedDockLayout", layout: { entries: [{ kind: "group", group }] } });
    await app.request({ type: "seedPickleFolders", pinned: [], recent: [plain, repo] });
    app.close();

    const phone = await openSocket();
    try {
      phone.send({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR" });
      type Rooms = { rooms: Array<{ id: string; groupIds: string[]; cwd?: string }>; groups: Array<{ id: string; name: string; color: string }>; folders: { pinned: string[]; recent: string[]; repositories?: string[]; pinnable?: boolean } };
      // The `.git` check runs off the rebuild, so the folder is marked a repository in a later list.
      const listed = await phone.waitFor((message) => message.type === "rooms" && (message as unknown as Rooms).groups.length === 1 && ((message as unknown as Rooms).folders.repositories ?? []).length > 0, 15_000) as unknown as Rooms;
      expect(listed.groups).toEqual([{ id: "group-e2e", name: "Release", color: "blue" }]);
      expect(listed.rooms.find((room) => room.id === phoneSessionId)?.groupIds).toEqual(["group-e2e"]);
      expect(listed.folders).toMatchObject({ pinned: [], recent: [plain, repo], repositories: [repo], pinnable: true });

      const command = async (body: Record<string, unknown>): Promise<Message> => {
        const commandId = `cmd-${randomBytes(6).toString("hex")}`;
        phone.send({ type: "command", commandId, command: body });
        return phone.waitFor((message) => message.type === "command.result" && message.commandId === commandId, 90_000);
      };
      // An old page's request: no group, no worktree. The Host puts the Pickle at the bottom of the dock.
      const plainResult = await command({ type: "pickle.create", cwd: plain });
      expect(plainResult.ok).toBe(true);
      const plainId = (plainResult.data as { sessionId: string }).sessionId;
      // In the group, in a new worktree of the repository.
      const grouped = await command({ type: "pickle.create", cwd: repo, newWorktree: true, dockGroupId: "group-e2e" });
      expect(grouped.ok).toBe(true);
      const groupedId = (grouped.data as { sessionId: string }).sessionId;

      // Dock order, not creation order: the group's members together where the group sits, the ungrouped Pickle after it.
      const ordered = await phone.waitFor((message) => {
        if (message.type !== "rooms") return false;
        const ids = (message as unknown as Rooms).rooms.map((room) => room.id);
        return ids.includes(plainId) && ids.includes(groupedId);
      }, 30_000) as unknown as Rooms;
      // The Host puts a Pickle made in a group at the group's top (`placeNewSession`), as for the Mac's "Create Pickle in group".
      // Creation order would be the phone's first Pickle, the plain one, then the grouped one; the main agent's own Pickle from
      // the first test sits between them and is left out here.
      const ids = ordered.rooms.map((room) => room.id);
      expect(ids[0]).toBe("main");
      expect(ids.filter((id) => [phoneSessionId, groupedId, plainId].includes(id))).toEqual([groupedId, phoneSessionId, plainId]);
      const groupedRoom = ordered.rooms.find((room) => room.id === groupedId);
      expect(groupedRoom?.groupIds).toEqual(["group-e2e"]);
      // The Host made the worktree and started the Pickle in it.
      expect(groupedRoom?.cwd).toBeDefined();
      expect(groupedRoom?.cwd).not.toBe(repo);

      // Pinning goes to the Host, and the list it sends back reaches the phone.
      const pinMark = phone.mark();
      expect((await command({ type: "pickle.folder.pin", cwd: repo, pinned: true })).ok).toBe(true);
      await phone.waitFor((message) => message.type === "rooms" && (message as unknown as Rooms).folders.pinned.includes(repo), 10_000, pinMark);
      const unpinMark = phone.mark();
      expect((await command({ type: "pickle.folder.pin", cwd: repo, pinned: false })).ok).toBe(true);
      await phone.waitFor((message) => message.type === "rooms" && !(message as unknown as Rooms).folders.pinned.includes(repo), 10_000, unpinMark);
      // A folder the sheet does not list is refused.
      expect((await command({ type: "pickle.folder.pin", cwd: "/etc", pinned: true })).ok).toBe(false);
    } finally {
      phone.close();
    }
  }, 240_000);

  it("locks from the phone with the app closed, and the app that opens later is told and turns it back on", async () => {
    const phone = await openSocket();
    const closed = new Promise<void>((done) => phone.waitFor((message) => message.type === "remoteLocked", 10_000).then(() => done(), () => done()));
    const locked = await fetch(`${origin}/api/lock`, { method: "POST", headers: { cookie, origin } });
    expect(locked.status).toBe(423);
    await closed;
    phone.close();
    expect((await fetch(`${origin}/api/me`, { headers: { cookie } })).status).toBe(423);

    const token = (await readFile(hostRemoteHubTokenPath(supportDir), "utf8")).trim();
    const hub = new WebSocket(`ws://127.0.0.1:${gatewayPort}/hub`, { headers: { Authorization: `Bearer ${token}` } });
    const heard: Message[] = [];
    hub.on("message", (data) => heard.push(JSON.parse(data.toString()) as Message));
    try {
      await new Promise<void>((done, fail) => {
        hub.once("open", () => done());
        hub.once("error", fail);
      });
      hub.send(JSON.stringify({ type: "hub.hello", protocolVersion: HUB_PROTOCOL_VERSION, appVersion: "e2e", macName: "E2E Mac", features: ["remoteLock"] }));
      await until(async () => heard.some((message) => message.type === "gateway.remoteLock" && message.locked === true), "the app was not told", 10_000);
      expect(heard.find((message) => message.type === "gateway.remoteLock")).toMatchObject({ by: { kind: "device", deviceId: "device-e2e", deviceName: "E2E iPhone" } });
      hub.send(JSON.stringify({ type: "hub.remoteLock.release" }));
      await until(async () => (await fetch(`${origin}/api/me`, { headers: { cookie } })).status === 200, "not turned back on", 10_000);
      const again = await openSocket();
      again.close();
    } finally {
      hub.terminate();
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
