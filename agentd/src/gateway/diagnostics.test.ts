/**
 * The gateway's counters behind the phone's "Connection diagnostics": what they report must be what the socket
 * actually carried, and the report must not hold anything a phone shows of a conversation (titles, paths, text,
 * device names). Driven through a real `ClientConnection` on a stand-in socket.
 */
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { REMOTE_PROTOCOL_VERSION } from "../remote/constants.js";
import type { RemoteClientMessage, RemoteGatewayDiagnostics, RemoteSentTally } from "../remote/protocol.js";
import { ClientConnection } from "./client-connection.js";
import { parseGatewayConfig } from "./config.js";
import { GatewayCore } from "./core.js";

/** The `ws` socket surface `ClientConnection` uses, keeping every frame exactly as sent. */
class PhoneSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  readonly frames: string[] = [];
  send(data: string): void {
    this.frames.push(data);
    // A socket that falls behind: the gateway keeps the largest backlog it saw.
    this.bufferedAmount = data.includes('"session.snapshot"') ? 4_096 : 0;
  }
  close(): void {
    this.readyState = 3;
    this.emit("close");
  }
  terminate(): void {
    this.close();
  }
  say(message: RemoteClientMessage): void {
    this.emit("message", Buffer.from(JSON.stringify(message)));
  }
  messages(): Array<{ type: string; queryId?: string; data?: unknown }> {
    return this.frames.map((frame) => JSON.parse(frame) as { type: string });
  }
}

const SECRET_TITLE = "Quarterly layoffs plan";
const SECRET_PATH = "/Users/someone/private-project";
const SECRET_TEXT = "the password is hunter2";
const DEVICE_NAME = "Jonghak's Galaxy Fold";

let supportDir: string;
let core: GatewayCore;

function pickle(): PickyAgentSession {
  return {
    id: "pickle-1",
    title: SECRET_TITLE,
    cwd: SECRET_PATH,
    status: "running",
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    messages: [{ id: "m1", role: "user", text: SECRET_TEXT, createdAt: "2026-11-01T00:00:00Z" }],
  } as unknown as PickyAgentSession;
}

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-diagnostics-"));
  core = new GatewayCore({
    config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
  });
  await core.devices.load();
  vi.spyOn(core.daemons, "sessionIds").mockImplementation(() => ["pickle-1"]);
  vi.spyOn(core.daemons, "projection").mockImplementation(() => pickle());
  vi.spyOn(core.daemons, "entry").mockImplementation(() => ({ state: {} as never, epoch: "e1", revision: 3, complete: true, contentVersion: 1, toolsComplete: true }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  core.stop();
  await rm(supportDir, { recursive: true, force: true, maxRetries: 3 });
});

async function connect(): Promise<{ socket: PhoneSocket; connection: ClientConnection }> {
  const { device } = await core.devices.add(DEVICE_NAME);
  const socket = new PhoneSocket();
  const connection = new ClientConnection(socket as unknown as WebSocket, device.id, device.name, core);
  return { socket, connection };
}

async function askDiagnostics(socket: PhoneSocket): Promise<RemoteGatewayDiagnostics> {
  const queryId = `q-${socket.frames.length}`;
  socket.say({ type: "query", queryId, query: { type: "gateway.diagnostics" } });
  await vi.waitFor(() => expect(socket.messages().some((message) => message.queryId === queryId)).toBe(true));
  const answer = socket.messages().find((message) => message.queryId === queryId) as unknown as { ok: boolean; data: RemoteGatewayDiagnostics };
  expect(answer.ok).toBe(true);
  return answer.data;
}

/** What the socket carried, tallied the way the gateway says it counts: UTF-8 bytes of each JSON frame. */
function tallyOf(frames: readonly string[]): Record<string, RemoteSentTally> {
  const tallies: Record<string, RemoteSentTally> = {};
  for (const frame of frames) {
    const type = (JSON.parse(frame) as { type: string }).type;
    const bytes = Buffer.byteLength(frame);
    const tally = (tallies[type] ??= { count: 0, bytes: 0, lastBytes: 0, maxBytes: 0 });
    tally.count += 1;
    tally.bytes += bytes;
    tally.lastBytes = bytes;
    tally.maxBytes = Math.max(tally.maxBytes, bytes);
  }
  return tallies;
}

describe("gateway diagnostics", () => {
  it("counts exactly the messages and bytes this connection sent, per kind", async () => {
    const { socket } = await connect();
    socket.say({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR" });
    await vi.waitFor(() => expect(socket.messages().some((message) => message.type === "push.muted")).toBe(true));
    socket.say({ type: "room.open", roomId: "pickle-1" });
    await vi.waitFor(() => expect(socket.messages().some((message) => message.type === "session.snapshot")).toBe(true));
    socket.say({ type: "ping", t: 1 });
    await vi.waitFor(() => expect(socket.messages().some((message) => message.type === "pong")).toBe(true));

    const sentBefore = [...socket.frames];
    const report = await askDiagnostics(socket);
    const self = report.connections.find((connection) => connection.self);
    expect(self?.sent).toEqual(tallyOf(sentBefore));
    expect(self?.maxBufferedBytes).toBe(4_096);
    expect(report.snapshots).toEqual({
      count: 1,
      lastBytes: Buffer.byteLength(sentBefore.find((frame) => frame.includes('"session.snapshot"')) ?? ""),
      maxBytes: Buffer.byteLength(sentBefore.find((frame) => frame.includes('"session.snapshot"')) ?? ""),
    });

    // The answer itself is counted too, so a second report includes it.
    const second = await askDiagnostics(socket);
    const frames = socket.frames.slice(0, -1);
    expect(second.connections.find((connection) => connection.self)?.sent).toEqual(tallyOf(frames));
    expect(second.sent).toEqual(tallyOf(frames));
  });

  it("keeps a closed connection in the totals only", async () => {
    const first = await connect();
    first.socket.say({ type: "ping", t: 1 });
    await vi.waitFor(() => expect(first.socket.messages().some((message) => message.type === "pong")).toBe(true));
    const firstFrames = [...first.socket.frames];
    first.socket.close();

    const second = await connect();
    const report = await askDiagnostics(second.socket);
    expect(report.connections).toHaveLength(1);
    expect(report.connections[0].self).toBe(true);
    expect(report.sent.pong).toEqual(tallyOf(firstFrames).pong);
  });

  it("counts room list rebuilds and Host frames", async () => {
    const { socket } = await connect();
    core.rebuildRooms();
    core.rebuildRooms();
    const report = await askDiagnostics(socket);
    expect(report.roomRebuilds.count).toBe(2);
    expect(report.projections).toBe(1);
    expect(report.rooms).toBe(2);
    expect(report.memory.rssBytes).toBeGreaterThan(0);
  });

  it("holds no room title, path, message text or device name", async () => {
    const { socket } = await connect();
    core.main.replaceMessages([{ role: "assistant", text: `${SECRET_TEXT} [f](${SECRET_PATH}/a.md)`, createdAt: "2026-11-01T00:00:00Z" }] as never);
    core.rebuildRooms();
    socket.say({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR" });
    socket.say({ type: "room.open", roomId: "pickle-1" });
    socket.say({ type: "room.open", roomId: "main" });
    await vi.waitFor(() => expect(socket.messages().some((message) => message.type === "main.state")).toBe(true));
    await vi.waitFor(() => expect(socket.messages().some((message) => message.type === "session.snapshot")).toBe(true));
    await vi.waitFor(() => expect(socket.messages().some((message) => message.type === "push.muted")).toBe(true));
    // Those strings did cross the socket, so their absence below is the report's doing.
    expect(socket.frames.join("")).toContain(SECRET_TITLE);

    const text = JSON.stringify(await askDiagnostics(socket));
    for (const secret of [SECRET_TITLE, SECRET_PATH, SECRET_TEXT, DEVICE_NAME, "pickle-1"]) expect(text).not.toContain(secret);
  });
});
