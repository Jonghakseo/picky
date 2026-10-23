/**
 * A Pickle that lives in its own child daemon, from the phone's side.
 *
 * This is the topology Picky.app actually runs (docs/per-pickle-daemon-topology.md):
 * every Pickle gets its own agentd, and the gateway has to attribute each
 * daemon's projection frames correctly while that child joins and after it is
 * released. Two bugs only appeared here: a child's bootstrap snapshot arrives
 * before the ack of its registration, and a released child's session is not in
 * the primary's memory, so nothing can re-seed it. The gateway sees all of it through the
 * Host's one session endpoint (docs/multi-platform-plan.md 6.3).
 *
 * Everything is throwaway: a Host with mock-runtime daemons on free ports and its own
 * temp support directory, a gateway on an ephemeral port. It never touches the
 * user's Picky (17631 / 17640) or `~/Library/Application Support/Picky`.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket, { WebSocketServer } from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REMOTE_PROTOCOL_VERSION } from "../remote/constants.js";
import { executeCommand } from "./command-executor.js";
import { parseGatewayConfig } from "./config.js";
import { derivePickleSessionId } from "./pickle-creation.js";
import { GatewayServer } from "./server.js";
import { HostControl, startDevHost, type DevHost } from "./dev/host-process.js";
import { StandInHub } from "./dev/stand-in-hub.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const hubToken = randomBytes(24).toString("base64url");
const daemonToken = randomBytes(24).toString("base64url");

let host: DevHost;
let hostProxy: HostProxy;
let gateway: GatewayServer;
let hub: StandInHub;
let daemonSupportDir: string;
let gatewaySupportDir: string;
let port = 0;
let origin = "";
let cookie = "";

beforeAll(async () => {
  daemonSupportDir = await mkdtemp(join(tmpdir(), "picky-child-e2e-agentd-"));
  gatewaySupportDir = await mkdtemp(join(tmpdir(), "picky-child-e2e-gateway-"));

  host = await startDevHost({
    packageRoot,
    token: daemonToken,
    supportDir: daemonSupportDir,
    hostPort: 0,
    cwd: daemonSupportDir,
  });

  gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: {
        PICKY_GATEWAY_PORT: "0",
        PICKY_GATEWAY_HUB_TOKEN: hubToken,
        PICKY_APP_SUPPORT_DIR: gatewaySupportDir,
        PICKY_GATEWAY_WEB_ROOT: join(gatewaySupportDir, "web"),
      },
      entryDir: join(packageRoot, "dist", "gateway"),
    }),
  });
  port = await gateway.start();
  origin = `http://127.0.0.1:${port}`;

  // The gateway reaches the Host through a pass-through proxy, so a test can close its socket with the
  // 4000 `membership-changed` code the way the Host does when membership shrinks.
  hostProxy = await HostProxy.start(host.url);
  hub = new StandInHub({
    gatewayUrl: `ws://127.0.0.1:${port}`,
    hubToken,
    host,
    gatewayHostUrl: hostProxy.url,
    daemonToken,
    cwd: daemonSupportDir,
    print: () => {},
  });
  await hub.start();
  await until(() => gateway.core.hub.connected, "the stand-in hub did not connect");

  hub.startPairing();
  await until(() => gateway.core.pairing.current() !== undefined, "no pairing code was issued");
  const response = await fetch(`${origin}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json", Origin: origin },
    body: JSON.stringify({ code: gateway.core.pairing.current()?.display ?? "", deviceName: "Child E2E iPhone" }),
  });
  cookie = (response.headers.get("set-cookie") ?? "").split(";")[0];
}, 180_000);

afterAll(async () => {
  hub?.stop();
  await gateway?.stop();
  await hostProxy?.stop();
  await host?.stop();
  await rm(daemonSupportDir, { recursive: true, force: true }).catch(() => {});
  await rm(gatewaySupportDir, { recursive: true, force: true }).catch(() => {});
});

describe("a Pickle created from the phone into its own child daemon", () => {
  it("starts, answers, and keeps its room after the child is released", async () => {
    const client = await openSocket();
    try {
      await client.waitFor((message) => message.type === "welcome");
      client.send({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR" });
      await client.waitFor((message) => message.type === "rooms");

      // 1. Create it with a first prompt. The gateway only answers `ok` once it
      //    holds the child's projection, which is the bug-1 contract: the
      //    child's bootstrap lands before its registration ack.
      const probe = `child daemon 테스트 ${randomBytes(4).toString("hex")}`;
      const createId = `cmd-${randomBytes(6).toString("hex")}`;
      client.send({
        type: "command",
        commandId: createId,
        command: { type: "pickle.create", cwd: daemonSupportDir, text: probe },
      });
      const created = await client.waitFor(
        (message) => message.type === "command.result" && message.commandId === createId,
        60_000,
      );
      expect(created.error ?? null).toBeNull();
      expect(created.ok).toBe(true);
      const sessionId = (created.data as { sessionId?: string } | undefined)?.sessionId ?? "";
      expect(sessionId).not.toBe("");
      // The gateway named it (the stand-in hub's ids are random version 4 UUIDs, a retry needs a name from the command).
      const deviceId = gateway.core.devices.list()[0]?.id ?? "";
      expect(sessionId).toBe(derivePickleSessionId(deviceId, createId));

      // The phone resends an unanswered command with the same id. Past the gateway's replay of a finished answer, the
      // Host refuses the id as taken and the gateway reports the Pickle that exists instead of making a second one.
      const again = await executeCommand(gateway.core.commandContext(), deviceId, { type: "pickle.create", cwd: daemonSupportDir }, createId);
      expect(again).toEqual({ sessionId });
      await until(() => gateway.core.rooms().rooms.some((room) => room.id === sessionId), "the new Pickle never reached the room list");
      expect(gateway.core.rooms().rooms.filter((room) => room.id === sessionId)).toHaveLength(1);

      // 2. Opening the room shows the prompt that created the Pickle. The mock
      //    runtime keeps a manual Pickle's first follow-up queued instead of
      //    starting a turn, so it counts wherever the daemon put it.
      client.send({ type: "room.open", roomId: sessionId });
      const snapshot = await client.waitFor((message) => message.type === "session.snapshot" && message.sessionId === sessionId);
      expect((snapshot.projection as { id?: string } | undefined)?.id).toBe(sessionId);
      expect(JSON.stringify(snapshot.projection)).toContain(probe);

      // 3. Live frames flow from the child too, not just its bootstrap: a
      //    follow-up from the phone reaches the child-hosted Pickle through
      //    the Host (the primary never owned it) and comes back as a
      //    transaction on the open room.
      const second = `child daemon 후속 ${randomBytes(4).toString("hex")}`;
      const sendId = `cmd-${randomBytes(6).toString("hex")}`;
      client.send({
        type: "command",
        commandId: sendId,
        command: { type: "session.send", sessionId, text: second, kind: "followUp" },
      });
      const sent = await client.waitFor(
        (message) => message.type === "command.result" && message.commandId === sendId,
        30_000,
      );
      expect(sent.ok).toBe(true);
      await client.waitFor(
        (message) => message.type === "session.transaction" && message.sessionId === sessionId
          && JSON.stringify(message).includes(second),
        30_000,
      );

      // 4. The phone's archive goes to the Host, whose owner archives it. The app (here the stand-in hub) sees the archived
      //    projection and releases the child daemon, exactly like the Mac does. The primary never learned this session. The
      //    room stays because the Host still lists the released child's session and the gateway keeps the projections it
      //    holds (bug 2).
      const archiveId = `cmd-${randomBytes(6).toString("hex")}`;
      client.send({
        type: "command",
        commandId: archiveId,
        command: { type: "session.archive", sessionId, archived: true },
      });
      const archived = await client.waitFor(
        (message) => message.type === "command.result" && message.commandId === archiveId,
        30_000,
      );
      expect(archived.ok).toBe(true);
      await client.waitFor(
        (message) => message.type === "rooms"
          && (message.rooms as Array<{ id: string; archived?: boolean }>).some((room) => room.id === sessionId && room.archived === true),
        30_000,
      );

      // The room is still there, still openable, still holding the
      // conversation. A second phone makes the first reply after `room.open`
      // unambiguous, instead of counting snapshots on the busy socket.
      expect(gateway.core.rooms().rooms.map((room) => room.id)).toContain(sessionId);
      const reopened = await openSocket();
      try {
        await reopened.waitFor((message) => message.type === "welcome");
        reopened.send({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR" });
        const rooms = await reopened.waitFor((message) => message.type === "rooms");
        expect((rooms.rooms as Array<{ id: string }>).map((room) => room.id)).toContain(sessionId);

        reopened.send({ type: "room.open", roomId: sessionId });
        const afterRelease = await reopened.waitFor(
          (message) => (message.type === "session.snapshot" || message.type === "session.unavailable")
            && message.sessionId === sessionId,
          30_000,
        );
        expect(afterRelease.type).toBe("session.snapshot");
        expect(JSON.stringify(afterRelease.projection)).toContain(second);
        // The mock never ran the queued first prompt, so after archiving it survives only as a log
        // line. The phone does not receive logs; the gateway still holds them for the released child.
        expect(JSON.stringify(gateway.core.daemons.projection(sessionId))).toContain(probe);
      } finally {
        reopened.close();
      }

      // 5. The app released the archived Pickle's child once the Host showed the archive. A restore from the phone starts a
      //    child again, and the phone is told the result only after that child has served it.
      const control = await HostControl.connect(host.url, daemonToken);
      try {
        const runningChildren = async (): Promise<string[]> =>
          ((await control.request({ type: "listPickleDaemons" })).children as Array<{ sessionId: string }>).map((child) => child.sessionId);
        let waited = 0;
        while ((await runningChildren()).includes(sessionId) && waited < 30_000) {
          await delay(100);
          waited += 100;
        }
        expect(await runningChildren()).not.toContain(sessionId);

        const restoreId = `cmd-${randomBytes(6).toString("hex")}`;
        client.send({ type: "command", commandId: restoreId, command: { type: "session.archive", sessionId, archived: false } });
        const restored = await client.waitFor((message) => message.type === "command.result" && message.commandId === restoreId, 60_000);
        expect(restored.error ?? null).toBeNull();
        expect(restored.ok).toBe(true);
        expect(await runningChildren()).toContain(sessionId);
        await until(
          () => gateway.core.rooms().rooms.some((room) => room.id === sessionId && room.archived !== true),
          "the restored Pickle never left the archived rooms",
        );
      } finally {
        control.close();
      }
    } finally {
      client.close();
    }
  }, 180_000);

  it("keeps every room's content when the Host closes the gateway's socket with 4000", async () => {
    const client = await openSocket();
    try {
      await client.waitFor((message) => message.type === "welcome");
      client.send({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR" });
      await client.waitFor((message) => message.type === "rooms");

      const probe = `4000 이후에도 남는 내용 ${randomBytes(4).toString("hex")}`;
      const createId = `cmd-${randomBytes(6).toString("hex")}`;
      client.send({ type: "command", commandId: createId, command: { type: "pickle.create", cwd: daemonSupportDir, text: probe } });
      const created = await client.waitFor((message) => message.type === "command.result" && message.commandId === createId, 60_000);
      expect(created.ok).toBe(true);
      const sessionId = (created.data as { sessionId?: string } | undefined)?.sessionId ?? "";
      expect(sessionId).not.toBe("");
      client.send({ type: "room.open", roomId: sessionId });
      await client.waitFor((message) => message.type === "session.snapshot" && message.sessionId === sessionId);

      await until(() => gateway.core.rooms().rooms.some((room) => room.id === sessionId), "the new Pickle never reached the room list");
      const roomIdsBefore = gateway.core.rooms().rooms.map((room) => room.id).sort();
      expect(roomIdsBefore).toContain(sessionId);
      const connectionsBefore = hostProxy.connections;
      const messagesBefore = client.count();

      hostProxy.closeGatewaySockets(4000, "membership-changed");
      await until(() => hostProxy.connections > connectionsBefore && gateway.core.daemons.host() !== undefined, "the gateway never came back to the Host", 30_000);

      // Nothing was reset: the same rooms, the open room kept its projection, and the phone was never
      // told the session went away.
      expect(gateway.core.rooms().rooms.map((room) => room.id).sort()).toEqual(roomIdsBefore);
      expect(JSON.stringify(gateway.core.session(sessionId))).toContain(probe);
      expect(client.messagesSince(messagesBefore).some((message) => message.type === "session.unavailable")).toBe(false);

      // A new phone opening the room after the reconnect still gets the whole conversation.
      const reopened = await openSocket();
      try {
        await reopened.waitFor((message) => message.type === "welcome");
        reopened.send({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR" });
        await reopened.waitFor((message) => message.type === "rooms");
        reopened.send({ type: "room.open", roomId: sessionId });
        const snapshot = await reopened.waitFor(
          (message) => (message.type === "session.snapshot" || message.type === "session.unavailable") && message.sessionId === sessionId,
          30_000,
        );
        expect(snapshot.type).toBe("session.snapshot");
        expect(JSON.stringify(snapshot.projection)).toContain(probe);
      } finally {
        reopened.close();
      }
    } finally {
      client.close();
    }
  }, 180_000);
});

/* ------------------------------------------------------------------ */

type Message = Record<string, unknown> & { type: string };

interface TestClient {
  send: (message: Record<string, unknown>) => void;
  waitFor: (predicate: (message: Message) => boolean, timeoutMs?: number, skip?: number) => Promise<Message>;
  count: () => number;
  messagesSince: (index: number) => Message[];
  close: () => void;
}

async function openSocket(): Promise<TestClient> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/ws`, {
    headers: { Origin: origin, Host: `127.0.0.1:${port}`, Cookie: cookie },
  });
  const received: Message[] = [];
  socket.on("message", (data) => received.push(JSON.parse(data.toString()) as Message));
  await new Promise<void>((resolveOpen, rejectOpen) => {
    socket.once("open", () => resolveOpen());
    socket.once("unexpected-response", (_request, response) => rejectOpen(new Error(`upgrade refused: ${response.statusCode}`)));
    socket.once("error", (error) => rejectOpen(error));
  });

  return {
    send: (message) => socket.send(JSON.stringify(message)),
    waitFor: async (predicate, timeoutMs = 15_000, skip = 0) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const matches = received.filter(predicate);
        if (matches.length > skip) return matches[skip];
        await delay(50);
      }
      throw new Error(`no matching message within ${timeoutMs} ms (saw ${received.map((item) => item.type).join(", ")})`);
    },
    count: () => received.length,
    messagesSince: (index) => received.slice(index),
    close: () => socket.close(),
  };
}

/**
 * A pass-through WebSocket proxy in front of the Host's session endpoint. Frames go both ways
 * untouched; `closeGatewaySockets` ends the gateway-facing side with a chosen close code, which is
 * what the Host does on a membership change.
 */
class HostProxy {
  connections = 0;
  private readonly downstream = new Set<WebSocket>();

  private constructor(private readonly server: WebSocketServer, readonly url: string) {}

  static async start(hostUrl: string): Promise<HostProxy> {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolveListening) => server.once("listening", () => resolveListening()));
    const address = server.address();
    const proxy = new HostProxy(server, `ws://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
    server.on("connection", (socket, request) => {
      proxy.connections += 1;
      proxy.downstream.add(socket);
      const upstream = new WebSocket(hostUrl, { headers: { Authorization: request.headers.authorization ?? "" } });
      const queued: Array<{ data: WebSocket.RawData; isBinary: boolean }> = [];
      socket.on("message", (data, isBinary) => {
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
        else queued.push({ data, isBinary });
      });
      upstream.on("open", () => {
        for (const item of queued.splice(0)) upstream.send(item.data, { binary: item.isBinary });
      });
      upstream.on("message", (data, isBinary) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(data, { binary: isBinary });
      });
      upstream.on("error", () => socket.terminate());
      upstream.on("close", () => socket.close());
      socket.on("close", () => {
        proxy.downstream.delete(socket);
        upstream.terminate();
      });
      socket.on("error", () => upstream.terminate());
    });
    return proxy;
  }

  closeGatewaySockets(code: number, reason: string): void {
    for (const socket of this.downstream) socket.close(code, reason);
  }

  async stop(): Promise<void> {
    for (const socket of this.downstream) socket.terminate();
    await new Promise<void>((resolveClosed) => this.server.close(() => resolveClosed()));
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function until(condition: () => boolean, message: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await delay(50);
  }
  throw new Error(message);
}

