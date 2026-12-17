/**
 * Opening a room again from a phone that still holds it: over a tunnel a long Pickle's snapshot takes seconds, so a
 * phone that names what it holds gets only what it missed, and must end exactly where a phone that never left ends.
 *
 * The gateway runs with its real daemon pool against a socket that answers as the Host does (registration snapshots,
 * then the completion, then the ack; `getSessionProjectionSnapshot` answered with a snapshot).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import type { PickyAgentSession, PickySessionMessage, PickySessionProjectionMutation } from "../protocol.js";
import type { RemoteServerMessage } from "../remote/protocol.js";
import {
  applySessionProjectionSnapshot,
  applySessionProjectionTransaction,
  materializeSessionProjection,
  type SessionProjectionState,
} from "../domain/session-projection-reducer.js";
import { parseGatewayConfig } from "./config.js";
import { GatewayCore, type ClientHandle } from "./core.js";

interface FakeHost {
  url: string;
  epoch: string;
  revision: number;
  sessions: Map<string, { projection: PickyAgentSession; omittedFields: string[] }>;
  snapshotRequests: string[];
  /** A transaction for `sessionId` that continues the Host's revision. */
  commit: (sessionId: string, mutations: PickySessionProjectionMutation[]) => void;
  dropClients: () => void;
  close: () => Promise<void>;
}

async function startFakeHost(): Promise<FakeHost> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((done) => server.once("listening", done));
  const address = server.address();
  const host: FakeHost = {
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

function message(id: string, text: string): PickySessionMessage {
  return { id, kind: "agent_text", text, createdAt: "2026-12-17T10:00:00.000Z" } as PickySessionMessage;
}

function pickle(id: string): PickyAgentSession {
  return {
    id,
    title: `Pickle ${id}`,
    status: "running",
    cwd: "/tmp/work",
    createdAt: "2026-12-17T09:00:00.000Z",
    updatedAt: "2026-12-17T09:00:00.000Z",
    messages: [message(`${id}-m1`, "Looking at it")],
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
  } as unknown as PickyAgentSession;
}

/** A phone: what it was sent, and the room as it folds it with the same reducer the PWA uses. */
interface Phone extends ClientHandle {
  received: RemoteServerMessage[];
  rooms: Map<string, { epoch: string; revision: number; base?: string; state: SessionProjectionState }>;
}

function phone(): Phone {
  const received: RemoteServerMessage[] = [];
  const rooms: Phone["rooms"] = new Map();
  const fold = (incoming: RemoteServerMessage) => {
    if (incoming.type === "session.snapshot") {
      rooms.set(incoming.sessionId, {
        epoch: incoming.epoch,
        revision: incoming.revision,
        ...(incoming.base ? { base: incoming.base } : {}),
        state: applySessionProjectionSnapshot(undefined, { sessionId: incoming.sessionId, revision: incoming.revision, omittedFields: incoming.omittedFields, projection: incoming.projection }),
      });
    } else if (incoming.type === "session.transaction" || incoming.type === "session.resumed") {
      const room = rooms.get(incoming.sessionId);
      if (!room || room.revision !== incoming.baseRevision) throw new Error(`frame does not continue the phone's revision ${room?.revision}`);
      const state = applySessionProjectionTransaction(room.state, { sessionId: incoming.sessionId, revision: incoming.revision, mutations: incoming.mutations });
      if (!state) throw new Error("frame did not apply");
      rooms.set(incoming.sessionId, { ...room, revision: incoming.revision, state });
    }
  };
  return {
    deviceId: "device-1",
    visible: true,
    openRooms: new Set(),
    received,
    rooms,
    send: (incoming) => {
      received.push(incoming);
      fold(incoming);
    },
    close: () => {},
  };
}

function shown(target: Phone, sessionId: string): PickyAgentSession | undefined {
  const room = target.rooms.get(sessionId);
  return room ? materializeSessionProjection(room.state) : undefined;
}

function have(target: Phone, sessionId: string) {
  const room = target.rooms.get(sessionId)!;
  return { epoch: room.epoch, revision: room.revision, base: room.base! };
}

async function until(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(label);
    await new Promise((done) => setTimeout(done, 10));
  }
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function gatewayWith(sessions: Array<{ projection: PickyAgentSession; omittedFields?: string[] }>): Promise<{ core: GatewayCore; host: FakeHost }> {
  const host = await startFakeHost();
  for (const entry of sessions) host.sessions.set(entry.projection.id, { projection: entry.projection, omittedFields: entry.omittedFields ?? [] });
  const supportDir = await mkdtemp(join(tmpdir(), "picky-room-resume-"));
  const core = new GatewayCore({
    config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
  });
  cleanups.push(async () => {
    core.stop();
    await host.close();
    await rm(supportDir, { recursive: true, force: true });
  });
  core.daemons.setHost({ token: "t", url: host.url });
  return { core, host };
}

describe("a phone opening a room it already holds", () => {
  it("gets only what it missed, in one message, and ends where a phone that stayed ends", async () => {
    const { core, host } = await connected([{ projection: pickle("p1") }]);
    const stayed = phone();
    const returning = phone();
    core.addClient(stayed);
    core.addClient(returning);
    await core.openRoom(stayed, "p1");
    await core.openRoom(returning, "p1");
    expect(returning.received.map((entry) => entry.type)).toEqual(["session.snapshot"]);

    // Back to the room list, while the Pickle works on.
    returning.openRooms.delete("p1");
    host.commit("p1", [{ type: "metaPatch", patch: { lastSummary: "Reading files" } }]);
    host.commit("p1", [{ type: "toolUpsert", tool: { toolCallId: "t1", name: "read", status: "running", startedAt: "2026-12-17T10:00:01.000Z" } }]);
    host.commit("p1", [{ type: "logAppend", line: "noise" }]);
    host.commit("p1", [
      { type: "toolUpsert", tool: { toolCallId: "t1", name: "read", status: "succeeded", startedAt: "2026-12-17T10:00:01.000Z", endedAt: "2026-12-17T10:00:02.000Z" } },
      { type: "metaPatch", patch: { lastSummary: "Writing the answer" } },
    ]);
    host.commit("p1", [{ type: "messageAppend", message: message("p1-m2", "Found it") }]);
    await until(() => stayed.rooms.get("p1")?.revision === host.revision, "the staying phone never caught up");

    const sentBefore = returning.received.length;
    await core.openRoom(returning, "p1", false, have(returning, "p1"));

    const answers = returning.received.slice(sentBefore);
    expect(answers.map((entry) => entry.type)).toEqual(["session.resumed"]);
    expect(shown(returning, "p1")).toEqual(shown(stayed, "p1"));
    expect(shown(returning, "p1")?.messages?.map((entry) => entry.text)).toEqual(["Looking at it", "Found it"]);

    // Live frames continue from there.
    host.commit("p1", [{ type: "metaPatch", patch: { lastSummary: "Done" } }]);
    await until(() => returning.rooms.get("p1")?.revision === host.revision, "the resumed phone stopped receiving frames");
    expect(shown(returning, "p1")).toEqual(shown(stayed, "p1"));
  });

  it("is told it is current, with nothing to apply, when nothing changed", async () => {
    const { core } = await connected([{ projection: pickle("p1") }]);
    const returning = phone();
    core.addClient(returning);
    await core.openRoom(returning, "p1");
    returning.openRooms.delete("p1");

    await core.openRoom(returning, "p1", false, have(returning, "p1"));
    expect(returning.received.at(-1)).toMatchObject({ type: "session.resumed", sessionId: "p1", mutations: [] });
  });

  it("gets a snapshot when what it holds started before the gateway's newest snapshot", async () => {
    const { core, host } = await connected([{ projection: pickle("p1") }]);
    const returning = phone();
    core.addClient(returning);
    await core.openRoom(returning, "p1");
    returning.openRooms.delete("p1");
    const held = have(returning, "p1");

    // The Host comes back with a new epoch and new content.
    host.epoch = "host-2";
    host.sessions.set("p1", { projection: { ...pickle("p1"), title: "Renamed" }, omittedFields: [] });
    host.dropClients();
    await until(() => core.daemons.entry("p1")?.epoch === "host-2", "the new epoch never arrived");

    await core.openRoom(returning, "p1", false, held);
    expect(returning.received.at(-1)).toMatchObject({ type: "session.snapshot", epoch: "host-2" });
    expect(shown(returning, "p1")?.title).toBe("Renamed");
  });

  it("gets a snapshot with a base it never received", async () => {
    const { core } = await connected([{ projection: pickle("p1") }]);
    const returning = phone();
    core.addClient(returning);
    await core.openRoom(returning, "p1");
    returning.openRooms.delete("p1");

    await core.openRoom(returning, "p1", false, { ...have(returning, "p1"), base: "from-another-gateway" });
    expect(returning.received.at(-1)?.type).toBe("session.snapshot");
  });
});

describe("a room whose snapshot is cut to fit a frame", () => {
  it("asks the Host for it once per epoch, not on every opening", async () => {
    const { core, host } = await connected([{ projection: pickle("big"), omittedFields: ["tools", "subagentRuns"] }]);
    const viewer = phone();
    core.addClient(viewer);
    await core.openRoom(viewer, "big");
    viewer.openRooms.delete("big");
    await core.openRoom(viewer, "big");
    viewer.openRooms.delete("big");
    await core.openRoom(viewer, "big");

    expect(host.snapshotRequests).toEqual(["big"]);
    expect(viewer.received.filter((entry) => entry.type === "session.snapshot")).toHaveLength(3);
  });
});

async function connected(sessions: Array<{ projection: PickyAgentSession; omittedFields?: string[] }>): Promise<{ core: GatewayCore; host: FakeHost }> {
  const { core, host } = await gatewayWith(sessions);
  await until(() => sessions.every((entry) => core.daemons.entry(entry.projection.id) !== undefined), "the gateway never saw the sessions");
  return { core, host };
}
