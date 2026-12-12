/**
 * A phone whose network died with the screen on still has an open socket on the gateway's side,
 * `visible` and with its room open. Once it has been silent for `REMOTE_CLIENT_IDLE_TIMEOUT_MS` it must
 * not count as looking at that room: the room's push goes out, and the Mac's unread mark stays.
 * Driven through the production path: a real `ClientConnection` on a stand-in socket (or a silent
 * client whose drop has not run yet), and a room-list rebuild that sees a Pickle finish.
 */
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { REMOTE_CLIENT_IDLE_TIMEOUT_MS, REMOTE_PING_INTERVAL_MS, REMOTE_PROTOCOL_VERSION } from "../remote/constants.js";
import type { RemoteClientMessage } from "../remote/protocol.js";
import { ClientConnection } from "./client-connection.js";
import { parseGatewayConfig } from "./config.js";
import { GatewayCore, type ClientHandle } from "./core.js";
import type { DaemonLink } from "./daemon-link.js";

/** The `ws` socket surface `ClientConnection` uses. */
class PhoneSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  terminated = false;
  readonly received: Array<{ type: string; sessionId?: string }> = [];
  send(data: string): void {
    this.received.push(JSON.parse(data) as { type: string; sessionId?: string });
  }
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close");
  }
  terminate(): void {
    this.terminated = true;
    this.close();
  }
  say(message: RemoteClientMessage): void {
    this.emit("message", Buffer.from(JSON.stringify(message)));
  }
}

let supportDir: string;
let core: GatewayCore;
let sessions: Map<string, PickyAgentSession>;
let pushes: string[][];
let hostCommands: Array<{ type: string; sessionId?: string }>;
let phoneId: string;

function pickle(status: PickyAgentSession["status"], unread: boolean): PickyAgentSession {
  return {
    id: "pickle-1",
    title: "Release notes",
    status,
    unread,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    messages: [],
  } as PickyAgentSession;
}

function finishPickle(): void {
  sessions.set("pickle-1", pickle("completed", true));
  core.rebuildRooms();
}

/** A phone on screen with the Pickle's room open. */
async function phoneLookingAtPickle(): Promise<PhoneSocket> {
  const socket = new PhoneSocket();
  new ClientConnection(socket as unknown as WebSocket, phoneId, "Fold", core);
  socket.say({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true });
  socket.say({ type: "room.open", roomId: "pickle-1" });
  // The room is open once the gateway answered it (no snapshot in these tests).
  await vi.waitFor(() => expect(socket.received.some((message) => message.type === "session.unavailable" && message.sessionId === "pickle-1")).toBe(true));
  return socket;
}

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-client-liveness-"));
  core = new GatewayCore({
    config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
  });
  await core.start();
  core.push.setSubject("https://mac.example");
  vi.useFakeTimers();

  sessions = new Map([["pickle-1", pickle("running", false)]]);
  pushes = [];
  hostCommands = [];
  vi.spyOn(core.daemons, "sessionIds").mockImplementation(() => [...sessions.keys()]);
  vi.spyOn(core.daemons, "projection").mockImplementation((sessionId) => sessions.get(sessionId));
  vi.spyOn(core.daemons, "refreshSnapshot").mockRejectedValue(new Error("no snapshot in this test"));
  const host = { send: async (command: { type: string; sessionId?: string }) => void hostCommands.push(command) } as unknown as DaemonLink;
  vi.spyOn(core.daemons, "host").mockImplementation(() => host);
  vi.spyOn(core.hub, "connected", "get").mockImplementation(() => true);
  // Nobody is using the Mac, so a Pickle push is not held back for that.
  vi.spyOn(core.hub, "request").mockResolvedValue({ idleSeconds: 600, locked: true });
  vi.spyOn(core.push, "notify").mockImplementation(async (deviceIds) => {
    pushes.push([...deviceIds]);
    return deviceIds.length;
  });

  const { device } = await core.devices.add("Fold");
  await core.devices.addSubscription(device.id, { endpoint: "https://fcm.googleapis.com/fcm/send/fold", keys: { p256dh: "p256dh-key", auth: "auth-key" } });
  phoneId = device.id;
  core.rebuildRooms();
});

afterEach(async () => {
  vi.useRealTimers();
  core.stop();
  vi.restoreAllMocks();
  await rm(supportDir, { recursive: true, force: true });
});

const marksRead = () => hostCommands.filter((command) => command.type === "markSessionRead");

describe("a phone looking at a Pickle's room", () => {
  it("keeps the push away and marks the room read while it keeps pinging", async () => {
    const socket = await phoneLookingAtPickle();
    for (let elapsed = 0; elapsed < 2 * REMOTE_CLIENT_IDLE_TIMEOUT_MS; elapsed += REMOTE_PING_INTERVAL_MS) {
      await vi.advanceTimersByTimeAsync(REMOTE_PING_INTERVAL_MS);
      socket.say({ type: "ping", t: Date.now() });
    }
    finishPickle();
    await vi.waitFor(() => expect(marksRead()).toEqual([{ type: "markSessionRead", sessionId: "pickle-1" }]));
    expect(pushes).toEqual([]);
    expect(socket.terminated).toBe(false);
  });

  it("gets the push and leaves the room unread once it has gone silent", async () => {
    const socket = await phoneLookingAtPickle();
    await vi.advanceTimersByTimeAsync(REMOTE_CLIENT_IDLE_TIMEOUT_MS);
    finishPickle();
    await vi.waitFor(() => expect(pushes).toEqual([[phoneId]]));
    expect(marksRead()).toEqual([]);
    expect(socket.terminated).toBe(true);
  });

  it("gets the push and leaves the room unread when silent but not dropped yet", async () => {
    // A late idle timer, as right after the Mac wakes: the client is still connected, only silent.
    const silent: ClientHandle = {
      deviceId: phoneId,
      visible: true,
      openRooms: new Set(["pickle-1"]),
      lastHeardAt: Date.now() - REMOTE_CLIENT_IDLE_TIMEOUT_MS - 1_000,
      send: () => {},
      close: () => {},
    };
    core.addClient(silent);
    finishPickle();
    await vi.waitFor(() => expect(pushes).toEqual([[phoneId]]));
    expect(marksRead()).toEqual([]);
  });
});
