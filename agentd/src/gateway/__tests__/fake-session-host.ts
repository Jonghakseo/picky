/**
 * A socket that answers a gateway's Host link as the Host does, for tests of what phones are sent: registration snapshots,
 * then the completion, then the ack; `getSessionProjectionSnapshot` answered with a snapshot; transactions that continue
 * the Host's revision. With `connectedGateway`, a real `GatewayCore` and its `DaemonPool` on it.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import type { PickyAgentSession, PickySessionProjectionMutation } from "../../protocol.js";
import { parseGatewayConfig } from "../config.js";
import { GatewayCore } from "../core.js";

export interface FakeSessionHost {
  url: string;
  epoch: string;
  revision: number;
  sessions: Map<string, { projection: PickyAgentSession; omittedFields: string[] }>;
  /** Sessions asked for with `getSessionProjectionSnapshot`, in order. */
  snapshotRequests: string[];
  /** A transaction for `sessionId` that continues the Host's revision. */
  commit: (sessionId: string, mutations: PickySessionProjectionMutation[]) => void;
  /** Closes every link from the Host's side, as a restart does; the gateway connects again and takes new snapshots. */
  dropClients: () => void;
  close: () => Promise<void>;
}

export async function startFakeSessionHost(): Promise<FakeSessionHost> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((done) => server.once("listening", done));
  const address = server.address();
  const host: FakeSessionHost = {
    url: `ws://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`,
    epoch: "host-1",
    revision: 1,
    sessions: new Map(),
    snapshotRequests: [],
    commit: (sessionId, mutations) => {
      const frame = { type: "sessionProjectionTransaction", sessionId, epoch: host.epoch, baseRevision: host.revision, revision: host.revision + 1, mutations };
      host.revision += 1;
      for (const socket of server.clients) socket.send(JSON.stringify(frame));
    },
    dropClients: () => {
      for (const socket of server.clients) socket.close(1012);
    },
    close: () => new Promise<void>((done) => {
      for (const socket of server.clients) socket.terminate();
      server.close(() => done());
    }),
  };
  const snapshot = (sessionId: string, requestId?: string) => {
    const held = host.sessions.get(sessionId);
    return JSON.stringify({
      type: "sessionProjectionSnapshot",
      ...(requestId ? { requestId } : {}),
      sessionId,
      epoch: host.epoch,
      revision: host.revision,
      complete: held?.omittedFields.length === 0,
      omittedFields: held?.omittedFields ?? [],
      projection: held?.projection,
    });
  };
  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ type: "hello" }));
    socket.on("message", (data) => {
      const command = JSON.parse(data.toString()) as { id: string; type: string; sessionId?: string; requestId?: string };
      if (command.type === "registerAppCapabilities") {
        for (const sessionId of host.sessions.keys()) socket.send(snapshot(sessionId));
        socket.send(JSON.stringify({ type: "sessionProjectionBootstrapComplete", epoch: host.epoch, bootstrapId: command.id, sessionIds: [...host.sessions.keys()] }));
      } else if (command.type === "getSessionProjectionSnapshot" && command.sessionId) {
        host.snapshotRequests.push(command.sessionId);
        socket.send(snapshot(command.sessionId, command.requestId));
      }
      socket.send(JSON.stringify({ type: "ack", commandId: command.id }));
    });
  });
  return host;
}

export async function waitUntil(condition: () => boolean, label: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(label);
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** A gateway on a fake Host that holds `sessions`, once it holds them all. `stop` ends both. */
export async function connectedGateway(sessions: Array<{ projection: PickyAgentSession; omittedFields?: string[] }>): Promise<{ core: GatewayCore; host: FakeSessionHost; stop: () => Promise<void> }> {
  const host = await startFakeSessionHost();
  for (const entry of sessions) host.sessions.set(entry.projection.id, { projection: entry.projection, omittedFields: entry.omittedFields ?? [] });
  const supportDir = await mkdtemp(join(tmpdir(), "picky-room-gateway-"));
  const core = new GatewayCore({
    config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
  });
  core.daemons.setHost({ token: "t", url: host.url });
  const stop = async () => {
    core.stop();
    await host.close();
    await rm(supportDir, { recursive: true, force: true });
  };
  try {
    await waitUntil(() => sessions.every((entry) => core.daemons.entry(entry.projection.id) !== undefined), "the gateway never saw the sessions");
  } catch (error) {
    await stop();
    throw error;
  }
  return { core, host, stop };
}
