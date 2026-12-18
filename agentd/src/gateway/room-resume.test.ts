/**
 * Opening a room again from a phone that still holds it: over a tunnel a long Pickle's snapshot takes seconds, so a
 * phone that names what it holds gets only what it missed, and must end exactly where a phone that never left ends.
 *
 * The gateway runs with its real daemon pool against a socket that answers as the Host does (registration snapshots,
 * then the completion, then the ack; `getSessionProjectionSnapshot` answered with a snapshot).
 */
import { afterEach, describe, expect, it } from "vitest";
import type { PickyAgentSession, PickySessionMessage } from "../protocol.js";
import type { RemoteServerMessage } from "../remote/protocol.js";
import {
  applySessionProjectionSnapshot,
  applySessionProjectionTransaction,
  materializeSessionProjection,
  type SessionProjectionState,
} from "../domain/session-projection-reducer.js";
import { knownOf, mergeKept } from "../remote/room-digest.js";
import type { ClientHandle, GatewayCore } from "./core.js";
import { connectedGateway, waitUntil as until, type FakeSessionHost } from "./__tests__/fake-session-host.js";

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
  /** Snapshots it could not use because they assumed what it does not hold: the PWA asks for `room.resync` then. */
  refused: string[];
}

function phone(): Phone {
  const received: RemoteServerMessage[] = [];
  const rooms: Phone["rooms"] = new Map();
  const refused: string[] = [];
  const fold = (incoming: RemoteServerMessage) => {
    if (incoming.type === "session.snapshot") {
      const held = rooms.get(incoming.sessionId);
      const projection = incoming.kept
        ? mergeKept(held ? materializeSessionProjection(held.state) : undefined, incoming.projection, incoming.kept)
        : incoming.projection;
      if (!projection) {
        refused.push(incoming.sessionId);
        return;
      }
      rooms.set(incoming.sessionId, {
        epoch: incoming.epoch,
        revision: incoming.revision,
        ...(incoming.base ? { base: incoming.base } : {}),
        state: applySessionProjectionSnapshot(undefined, { sessionId: incoming.sessionId, revision: incoming.revision, omittedFields: incoming.omittedFields, projection }),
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
    appliesKept: true,
    received,
    rooms,
    refused,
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

function known(target: Phone, sessionId: string) {
  return knownOf(shown(target, sessionId)!);
}

/** The room as the gateway would send it whole right now, for comparing with what a phone ended with. */
function macRoom(core: GatewayCore, sessionId: string): PickyAgentSession | undefined {
  const probe = phone();
  core.sendSessionSnapshot(probe, sessionId);
  return shown(probe, sessionId);
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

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

  it("is told it is current, with only the room's tool calls, when nothing changed", async () => {
    const { core } = await connected([{ projection: pickle("p1") }]);
    const returning = phone();
    core.addClient(returning);
    await core.openRoom(returning, "p1");
    returning.openRooms.delete("p1");

    await core.openRoom(returning, "p1", false, have(returning, "p1"));
    expect(returning.received.at(-1)).toMatchObject({ type: "session.resumed", sessionId: "p1", mutations: [{ type: "toolsSet", tools: [] }] });
  });

  it("gets back the tool previews a copy kept on the device leaves out", async () => {
    const { core, host } = await connected([{ projection: pickle("p1") }]);
    const returning = phone();
    core.addClient(returning);
    await core.openRoom(returning, "p1");
    host.commit("p1", [{ type: "toolUpsert", tool: { toolCallId: "t1", name: "bash", status: "running", startedAt: "2026-12-17T10:00:01.000Z", argsPreview: "npm test" } as never }]);
    await until(() => returning.rooms.get("p1")?.revision === host.revision, "the tool call never arrived");
    returning.openRooms.delete("p1");
    // What the device keeps: the call's name and status, not what it ran.
    const room = returning.rooms.get("p1")!;
    const stripped = { ...materializeSessionProjection(room.state)!, tools: [{ toolCallId: "t1", name: "bash", status: "running" } as never] };
    returning.rooms.set("p1", { ...room, state: applySessionProjectionSnapshot(undefined, { sessionId: "p1", revision: room.revision, omittedFields: ["logs"], projection: stripped }) });

    await core.openRoom(returning, "p1", false, have(returning, "p1"));
    expect(returning.received.at(-1)?.type).toBe("session.resumed");
    expect(shown(returning, "p1")?.tools).toEqual(macRoom(core, "p1")?.tools);
    expect(JSON.stringify(shown(returning, "p1")?.tools)).toContain("npm test");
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

  it("is not sent to a phone that closed the room while the Host answered", async () => {
    const { core, host } = await connected([{ projection: pickle("big"), omittedFields: ["tools", "subagentRuns"] }]);
    const viewer = phone();
    core.addClient(viewer);
    const opening = core.openRoom(viewer, "big");
    // `room.close` while the refresh is on its way.
    viewer.openRooms.delete("big");
    await opening;
    expect(host.snapshotRequests).toEqual(["big"]);
    expect(viewer.received.filter((entry) => entry.type === "session.snapshot")).toEqual([]);
  });

  it("is not asked for again when its daemon restarts and cuts it the same way, but is when the cut changes", async () => {
    const { core, host } = await connected([{ projection: pickle("big"), omittedFields: ["tools", "subagentRuns"] }]);
    const viewer = phone();
    core.addClient(viewer);
    const reopenAfterRestart = async (epoch: string, omittedFields: string[]) => {
      host.epoch = epoch;
      host.sessions.set("big", { projection: pickle("big"), omittedFields });
      host.dropClients();
      await until(() => core.daemons.entry("big")?.epoch === epoch, "the new epoch never arrived");
      viewer.openRooms.delete("big");
      await core.openRoom(viewer, "big");
    };
    await core.openRoom(viewer, "big");
    expect(host.snapshotRequests).toEqual(["big"]);

    await reopenAfterRestart("host-2", ["subagentRuns", "tools"]);
    expect(host.snapshotRequests).toEqual(["big"]);

    await reopenAfterRestart("host-3", ["tools"]);
    expect(host.snapshotRequests).toEqual(["big", "big"]);
    expect(shown(viewer, "big")).toEqual(macRoom(core, "big"));
  });
});

async function connected(sessions: Array<{ projection: PickyAgentSession; omittedFields?: string[] }>): Promise<{ core: GatewayCore; host: FakeSessionHost }> {
  const gateway = await connectedGateway(sessions);
  cleanups.push(gateway.stop);
  return gateway;
}

function longPickle(id: string, count: number): PickyAgentSession {
  return { ...pickle(id), messages: Array.from({ length: count }, (_, index) => message(`${id}-m${index}`, `reply ${index}`)) } as PickyAgentSession;
}

describe("a phone that holds a room the gateway can no longer resume", () => {
  it("gets only the messages after what it holds once the Pickle's daemon restarted", async () => {
    const before = longPickle("p1", 100);
    const { core, host } = await connected([{ projection: before }]);
    const returning = phone();
    core.addClient(returning);
    await core.openRoom(returning, "p1");
    returning.openRooms.delete("p1");
    const held = have(returning, "p1");
    const holds = known(returning, "p1");

    // The daemon slept and came back with a new epoch and one more reply.
    host.epoch = "host-2";
    host.sessions.set("p1", { projection: { ...before, messages: [...before.messages!, message("p1-new", "after the restart")] }, omittedFields: [] });
    host.dropClients();
    await until(() => core.daemons.entry("p1")?.epoch === "host-2", "the new epoch never arrived");

    await core.openRoom(returning, "p1", false, held, holds);
    const answer = returning.received.at(-1);
    expect(answer).toMatchObject({ type: "session.snapshot", epoch: "host-2", kept: { messages: { count: 100 } } });
    expect(answer?.type === "session.snapshot" ? answer.projection.messages?.map((entry) => entry.id) : undefined).toEqual(["p1-new"]);
    expect(shown(returning, "p1")).toEqual(macRoom(core, "p1"));
    expect(returning.refused).toEqual([]);
  });

  it("gets the replacement against what it holds when it had the room open", async () => {
    const before = longPickle("p1", 70);
    const { core, host } = await connected([{ projection: before }]);
    const watching = phone();
    core.addClient(watching);
    await core.openRoom(watching, "p1");
    host.commit("p1", [{ type: "messageAppend", message: message("p1-live", "while watching") }]);
    await until(() => watching.rooms.get("p1")?.revision === host.revision, "the live frame never arrived");

    host.epoch = "host-2";
    const after = { ...before, messages: [...before.messages!, message("p1-live", "while watching"), message("p1-next", "after the restart")] };
    host.sessions.set("p1", { projection: after, omittedFields: [] });
    const sentBefore = watching.received.length;
    host.dropClients();
    await until(() => watching.rooms.get("p1")?.epoch === "host-2", "the phone never got the new epoch");

    const pushed = watching.received.slice(sentBefore).filter((entry) => entry.type === "session.snapshot");
    expect(pushed).toHaveLength(1);
    // Everything it held matched, the last partial block included: only the new reply travels.
    expect(pushed[0]).toMatchObject({ kept: { messages: { count: 71 } } });
    expect(pushed[0]?.type === "session.snapshot" ? pushed[0].projection.messages?.map((entry) => entry.id) : []).toEqual(["p1-next"]);
    expect(shown(watching, "p1")).toEqual(macRoom(core, "p1"));
    expect(watching.refused).toEqual([]);
  });

  it("gets the whole room when it had the room open but is a page that does not apply kept", async () => {
    const before = longPickle("p1", 70);
    const { core, host } = await connected([{ projection: before }]);
    const older = { ...phone(), appliesKept: false };
    core.addClient(older);
    await core.openRoom(older, "p1");
    host.epoch = "host-2";
    host.sessions.set("p1", { projection: { ...before, messages: [...before.messages!, message("p1-next", "after the restart")] }, omittedFields: [] });
    const sentBefore = older.received.length;
    host.dropClients();
    await until(() => older.rooms.get("p1")?.epoch === "host-2", "the older page never got the new epoch");
    const pushed = older.received.slice(sentBefore).filter((entry) => entry.type === "session.snapshot");
    expect(pushed).toHaveLength(1);
    expect(pushed[0]?.type === "session.snapshot" ? pushed[0].kept : "none").toBeUndefined();
    expect(shown(older, "p1")).toEqual(macRoom(core, "p1"));
  });

  it("gets a whole snapshot when it lost track, whatever it says it holds", async () => {
    const { core } = await connected([{ projection: longPickle("p1", 40) }]);
    const lost = phone();
    core.addClient(lost);
    await core.openRoom(lost, "p1");

    await core.openRoom(lost, "p1", true, undefined, known(lost, "p1"));
    const answer = lost.received.at(-1);
    expect(answer?.type).toBe("session.snapshot");
    expect(answer?.type === "session.snapshot" ? answer.kept : "none").toBeUndefined();
  });

  it("gets its answer to the refresh of a room cut to fit a frame against what it holds, once", async () => {
    const before = longPickle("big", 90);
    const { core, host } = await connected([{ projection: before }]);
    const returning = phone();
    core.addClient(returning);
    await core.openRoom(returning, "big");
    returning.openRooms.delete("big");
    const holds = known(returning, "big");

    // The daemon came back with the room grown past one frame: its snapshot is cut, so the gateway asks for it first.
    host.epoch = "host-2";
    host.sessions.set("big", { projection: { ...before, messages: [...before.messages!, message("big-new", "new")] }, omittedFields: ["subagentRuns"] });
    host.dropClients();
    await until(() => core.daemons.entry("big")?.epoch === "host-2", "the new epoch never arrived");
    const sentBefore = returning.received.length;

    await core.openRoom(returning, "big", false, undefined, holds);
    expect(host.snapshotRequests).toEqual(["big"]);
    const answers = returning.received.slice(sentBefore).filter((entry) => entry.type === "session.snapshot");
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ kept: { messages: { count: 90 } } });
    expect(shown(returning, "big")).toEqual(macRoom(core, "big"));
  });
});
