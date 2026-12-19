/**
 * The gateway's single link to the Host: what survives a disconnect, what a
 * bootstrap completion prunes, and how a gap or a new epoch is repaired.
 *
 * The fake Host reproduces the real frame order: a registration's snapshots
 * arrive, then the completion, then the ack. A Pickle created in the HUD
 * runs in a child daemon, but the Host hides that, so the gateway only ever
 * sees one stream.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import type { PickyAgentSession } from "../protocol.js";
import { MAIN_ROOM_ID } from "../remote/constants.js";
import { InboxItemArrivedEventSchema } from "../host/inbox-protocol.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { DaemonPool, type DaemonPoolListener } from "./daemon-pool.js";
import { buildRoomList } from "./rooms.js";
import { remoteToolHistory } from "./tool-history.js";
import { parseGatewayConfig } from "./config.js";
import { GatewayCore } from "./core.js";

interface FakeHost {
  url: string;
  /** Sessions the Host lists in its next bootstrap. */
  sessions: Map<string, PickyAgentSession>;
  epoch: string;
  /** Commands the gateway sent, in order. */
  commands: Array<{ id: string; type: string; sessionId?: string; capabilities?: string[] }>;
  /** Overrides the id the next completion answers (default: the registration's id). */
  completeAs?: string;
  /** Marks the next completions partial, as a Host that could not hear from every daemon does. */
  partial?: boolean;
  /** Answers every command of this type with an error. */
  failCommand?: { type: string; code: string; message: string };
  revision: number;
  /** Closes every client socket from the Host side, like a restart or a 4000 close. */
  dropClients: (code?: number) => void;
  /** Sends a frame to every connected client. */
  broadcast: (frame: Record<string, unknown>) => void;
  close: () => Promise<void>;
}

async function startFakeHost(sessions: PickyAgentSession[], epoch = "host-1"): Promise<FakeHost> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((done) => server.once("listening", done));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  const host: FakeHost = {
    url: `ws://127.0.0.1:${port}`,
    sessions: new Map(sessions.map((item) => [item.id, item])),
    epoch,
    commands: [],
    revision: 1,
    dropClients: (code = 1012) => {
      for (const socket of server.clients) socket.close(code);
    },
    broadcast: (frame) => {
      for (const socket of server.clients) socket.send(JSON.stringify(frame));
    },
    close: () =>
      new Promise<void>((done) => {
        for (const socket of server.clients) socket.terminate();
        server.close(() => done());
      }),
  };

  const snapshot = (socket: WebSocket, sessionId: string, requestId?: string) => {
    const projection = host.sessions.get(sessionId);
    if (!projection) return;
    socket.send(JSON.stringify({
      type: "sessionProjectionSnapshot",
      ...(requestId ? { requestId } : {}),
      sessionId,
      epoch: host.epoch,
      revision: host.revision,
      complete: true,
      omittedFields: [],
      projection,
    }));
  };

  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ type: "hello" }));
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as { id: string; type: string; sessionId?: string; requestId?: string; capabilities?: string[] };
      host.commands.push({ id: message.id, type: message.type, ...(message.sessionId ? { sessionId: message.sessionId } : {}), ...(message.capabilities ? { capabilities: message.capabilities } : {}) });
      if (host.failCommand?.type === message.type) {
        socket.send(JSON.stringify({ type: "error", commandId: message.id, code: host.failCommand.code, message: host.failCommand.message }));
        return;
      }
      if (message.type === "registerAppCapabilities") {
        // The Host's order: every snapshot, then the completion, then the ack.
        for (const sessionId of host.sessions.keys()) snapshot(socket, sessionId);
        socket.send(JSON.stringify({
          type: "sessionProjectionBootstrapComplete",
          epoch: host.epoch,
          bootstrapId: host.completeAs ?? message.id,
          sessionIds: [...host.sessions.keys()],
          ...(host.partial ? { partial: true } : {}),
        }));
        socket.send(JSON.stringify({ type: "ack", commandId: message.id }));
        return;
      }
      if (message.type === "getSessionProjectionSnapshot" && message.sessionId) {
        snapshot(socket, message.sessionId, message.requestId);
        socket.send(JSON.stringify({ type: "ack", commandId: message.id }));
        return;
      }
      socket.send(JSON.stringify({ type: "ack", commandId: message.id }));
    });
  });

  return host;
}

function session(id: string, title: string, lastSummary?: string, logs: string[] = []): PickyAgentSession {
  return {
    id,
    title,
    status: "completed",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...(lastSummary ? { lastSummary } : {}),
    logs,
    tools: [],
    artifacts: [],
    changedFiles: [],
    messages: [],
  } as unknown as PickyAgentSession;
}

interface Recorder {
  inboxArrivals: unknown[];
  resets: string[];
  autoRetries: Array<[string, unknown]>;
  sessionsChanged: number;
  linkConnected: number;
}

function listener(recorder: Recorder): DaemonPoolListener {
  return {
    onSessionReset: (sessionId) => {
      recorder.resets.push(sessionId);
    },
    onSessionTransaction: () => {},
    onSessionsChanged: () => {
      recorder.sessionsChanged += 1;
    },
    onMainEvent: () => {},
    onInboxArrival: (item) => {
      recorder.inboxArrivals.push(item);
    },
    onAlarms: () => {},
    onAutoRetry: (sessionId, retry) => {
      recorder.autoRetries.push([sessionId, retry]);
    },
    onLinkConnected: () => {
      recorder.linkConnected += 1;
    },
    onConnectionChange: () => {},
  };
}

async function until(condition: () => boolean, message: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((done) => setTimeout(done, 20));
  }
  throw new Error(message);
}

const delay = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function roomIds(pool: DaemonPool): string[] {
  const sessions = new Map(pool.sessionIds().map((id) => [id, pool.projection(id)!]));
  return buildRoomList({
    sessions,
    main: { busy: false, pendingQuestion: false, pendingDecision: false, unread: false, backgroundTasks: 0 },
  }).rooms.map((room) => room.id);
}

async function connect(sessions: PickyAgentSession[], now?: () => number): Promise<{ host: FakeHost; pool: DaemonPool; recorder: Recorder }> {
  const host = await startFakeHost(sessions);
  const recorder: Recorder = { inboxArrivals: [], resets: [], autoRetries: [], sessionsChanged: 0, linkConnected: 0 };
  const pool = new DaemonPool(listener(recorder), now);
  cleanups.push(async () => {
    pool.stop();
    await host.close();
  });
  pool.setHost({ token: "t", url: host.url });
  await until(() => pool.host() !== undefined, "the pool never registered with the Host");
  return { host, pool, recorder };
}

describe("the Host link", () => {
  it("keeps the snapshots the Host sends before its registration ack", async () => {
    // A Pickle created in the HUD lives in a child daemon the gateway never
    // meets; the Host's bootstrap is the only way its room reaches the phone.
    const { pool, recorder } = await connect([session("s-hud-created", "from a child")]);

    expect(pool.projection("s-hud-created")?.title).toBe("from a child");
    expect(roomIds(pool)).toEqual([MAIN_ROOM_ID, "s-hud-created"]);
    expect(recorder.linkConnected).toBe(1);
  });

  it("sends every command through the one link and surfaces a Host refusal with its message", async () => {
    const { host, pool } = await connect([session("s1", "one")]);
    host.failCommand = { type: "followUp", code: "sessionOwnerUnavailable", message: "The daemon that owns this session is not reachable." };

    await expect(pool.host()!.send({ type: "followUp", sessionId: "s1", text: "hi" }))
      .rejects.toMatchObject({ message: "The daemon that owns this session is not reachable.", code: "sessionOwnerUnavailable" });
    await pool.host()!.send({ type: "markSessionRead", sessionId: "s1" });
    expect(host.commands.map((command) => command.type)).toEqual(["registerAppCapabilities", "followUp", "markSessionRead"]);
  });
});

describe("a Host that goes away", () => {
  it("keeps the projections and the rooms while the link is down, and reconnects", async () => {
    const { host, pool, recorder } = await connect([session("s1", "one"), session("s2", "two")]);
    const resetsBefore = recorder.resets.length;

    host.dropClients(4000);
    await until(() => pool.host() === undefined, "the link did not notice the close");

    // The rooms stay: nothing was reset for an open room, and the list is intact.
    expect(pool.projection("s1")?.title).toBe("one");
    expect(pool.projection("s2")?.title).toBe("two");
    expect(roomIds(pool)).toEqual([MAIN_ROOM_ID, "s1", "s2"]);
    expect(recorder.resets.length).toBe(resetsBefore);
    await expect(pool.refreshSnapshot("s1")).rejects.toThrow("not connected");

    await until(() => pool.host() !== undefined, "the link never reconnected");
    expect(recorder.linkConnected).toBe(2);
    expect(pool.projection("s1")?.title).toBe("one");
  });

  it("keeps the projections when the app reports no Host endpoint", async () => {
    const { pool } = await connect([session("s1", "one")]);

    pool.setHost({ token: "t" });

    expect(pool.host()).toBeUndefined();
    expect(pool.projection("s1")?.title).toBe("one");
  });
});

describe("live retry state", () => {
  const retrying = { attempt: 2, maxAttempts: 5, errorCode: "429", errorMessage: "rate limited" };

  it("passes a retry on and clears it when the model makes progress", async () => {
    const { host, pool, recorder } = await connect([session("s1", "one")]);

    host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "s1", retry: retrying });
    await until(() => pool.autoRetry("s1") !== undefined, "the retry never arrived");
    expect(pool.autoRetry("s1")).toEqual(retrying);

    host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "s1", retry: null });
    await until(() => pool.autoRetry("s1") === undefined, "the retry was never cleared");
    expect(recorder.autoRetries).toEqual([["s1", retrying], ["s1", undefined]]);
  });

  it("tells a phone the time left until the retry, measured on the Mac when it is sent", async () => {
    let now = Date.parse("2026-12-20T00:00:00.000Z");
    const { host, pool, recorder } = await connect([session("s1", "one")], () => now);

    host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "s1", retry: { ...retrying, retryAt: "2026-12-20T00:00:12.000Z" } });
    await until(() => pool.autoRetry("s1") !== undefined, "the retry never arrived");
    expect(recorder.autoRetries).toEqual([["s1", { ...retrying, retryInMs: 12_000 }]]);

    // A phone that opens the room later hears what is left then; once the moment passed, only the attempt.
    now += 4_500;
    expect(pool.autoRetry("s1")).toEqual({ ...retrying, retryInMs: 7_500 });
    now += 7_500;
    expect(pool.autoRetry("s1")).toEqual(retrying);
  });

  it("tells a phone the Mac is waiting for its network, with no attempt count", async () => {
    const { host, pool } = await connect([session("s1", "one")]);

    host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "s1", retry: { attempt: 0, maxAttempts: 0, errorMessage: "offline", waitingForNetwork: true } });
    await until(() => pool.autoRetry("s1") !== undefined, "the wait never arrived");

    expect(pool.autoRetry("s1")).toMatchObject({ waitingForNetwork: true, attempt: 0, maxAttempts: 0 });
  });

  it("does not keep a retry past the end of its session or of the link", async () => {
    const { host, pool, recorder } = await connect([session("s1", "one"), session("s2", "two")]);
    host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "s1", retry: retrying });
    host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "s2", retry: retrying });
    await until(() => pool.autoRetry("s2") !== undefined, "the retries never arrived");

    host.broadcast({ type: "sessionProjectionRemoved", sessionId: "s1" });
    await until(() => pool.autoRetry("s1") === undefined, "the removed session kept its retry");

    host.dropClients(4000);
    await until(() => pool.autoRetry("s2") === undefined, "the retry outlived the link");
    expect(recorder.autoRetries.filter(([, retry]) => retry === undefined).map(([id]) => id)).toEqual(["s1", "s2"]);
  });

  it("ignores a retry it cannot read", async () => {
    const { host, pool, recorder } = await connect([session("s1", "one"), session("s2", "two")]);
    host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "s1", retry: { attempt: "x" } });
    // A readable retry sent after it on the same socket: once it is held, the unreadable one was handled too.
    host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "s2", retry: { attempt: 1, maxAttempts: 5, errorMessage: "x" } });
    await until(() => pool.autoRetry("s2") !== undefined, "the sentinel retry never arrived");
    expect(pool.autoRetry("s1")).toBeUndefined();
    expect(recorder.autoRetries).toEqual([["s2", { attempt: 1, maxAttempts: 5, errorMessage: "x" }]]);
  });
});

describe("a removal frame", () => {
  it("drops the session another client deleted and resets its room, without the link going down", async () => {
    const { host, pool, recorder } = await connect([session("kept", "kept"), session("deleted", "deleted")]);
    recorder.resets.length = 0;

    host.broadcast({ type: "sessionProjectionRemoved", sessionId: "deleted" });
    await until(() => pool.projection("deleted") === undefined, "the deleted session was never dropped");

    expect(pool.projection("kept")?.title).toBe("kept");
    expect(roomIds(pool)).toEqual([MAIN_ROOM_ID, "kept"]);
    expect(recorder.resets).toEqual(["deleted"]);
    expect(pool.host()).toBeDefined();
    expect(recorder.linkConnected).toBe(1);
  });

  it("ignores a removal for a session it does not hold", async () => {
    const { host, pool, recorder } = await connect([session("kept", "kept")]);
    recorder.resets.length = 0;

    host.broadcast({ type: "sessionProjectionRemoved", sessionId: "never-heard-of" });
    host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "kept", retry: { attempt: 1, maxAttempts: 5, errorMessage: "x" } });
    await until(() => pool.autoRetry("kept") !== undefined, "the sentinel retry never arrived");

    expect(pool.projection("kept")?.title).toBe("kept");
    expect(recorder.resets).toEqual([]);
  });
});

describe("a bootstrap completion", () => {
  it("drops the sessions the Host no longer lists and resets them for open rooms", async () => {
    const { host, pool, recorder } = await connect([session("kept", "kept"), session("deleted", "deleted")]);
    recorder.resets.length = 0;

    host.sessions.delete("deleted");
    host.dropClients();
    await until(() => pool.projection("deleted") === undefined, "the session the Host dropped was never pruned");

    expect(pool.projection("kept")?.title).toBe("kept");
    expect(roomIds(pool)).toEqual([MAIN_ROOM_ID, "kept"]);
    expect(recorder.resets).toContain("deleted");
  });

  it("prunes nothing when the Host marks the completion partial", async () => {
    const { host, pool, recorder } = await connect([session("kept", "kept"), session("child", "child")]);
    recorder.resets.length = 0;

    // The Host could not hear from the daemon that owns "child", so its list omits it.
    host.sessions.delete("child");
    host.partial = true;
    host.dropClients();
    await until(() => pool.host() === undefined, "the link did not notice the close");
    await until(() => pool.host() !== undefined, "the link never reconnected");
    await delay(100);

    expect(pool.sessionIds().sort()).toEqual(["child", "kept"]);
    expect(recorder.resets).not.toContain("child");
  });

  it("changes nothing when it answers a different registration", async () => {
    const { host, pool, recorder } = await connect([session("s1", "one"), session("s2", "two")]);
    recorder.resets.length = 0;

    // A completion for some other subscriber's registration, sent on this socket.
    host.broadcast({ type: "sessionProjectionBootstrapComplete", epoch: host.epoch, bootstrapId: "someone-else", sessionIds: [] });
    // And one that repeats this link's own id after its completion was already taken: it counts once.
    const registrationId = host.commands.find((command) => command.type === "registerAppCapabilities")!.id;
    host.broadcast({ type: "sessionProjectionBootstrapComplete", epoch: host.epoch, bootstrapId: registrationId, sessionIds: [] });
    host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "s1", retry: { attempt: 1, maxAttempts: 5, errorMessage: "x" } });
    await until(() => pool.autoRetry("s1") !== undefined, "the sentinel retry never arrived");

    expect(pool.sessionIds().sort()).toEqual(["s1", "s2"]);
    expect(recorder.resets).toEqual([]);
  });

  it("does not let a completion from the registration before a reconnect prune the new bootstrap", async () => {
    const { host, pool } = await connect([session("s1", "one"), session("s2", "two")]);

    // The next registration is answered with a stale id and an empty list: it must be ignored.
    host.completeAs = "an-earlier-registration";
    host.dropClients();
    await until(() => pool.host() === undefined, "the link did not notice the close");
    await until(() => pool.host() !== undefined, "the link never reconnected");
    await delay(100);

    expect(pool.sessionIds().sort()).toEqual(["s1", "s2"]);
  });
});

describe("keeping the fold honest", () => {
  it("asks for a fresh snapshot when a transaction does not continue the held revision", async () => {
    const { host, pool } = await connect([session("s1", "one", "first")]);
    expect(pool.entry("s1")?.revision).toBe(1);

    // The Host moved on to revision 5 and the gateway missed 2 to 4.
    host.sessions.set("s1", session("s1", "one", "third"));
    host.revision = 5;
    host.broadcast({
      type: "sessionProjectionTransaction",
      sessionId: "s1",
      epoch: host.epoch,
      baseRevision: 4,
      revision: 5,
      mutations: [{ type: "metaPatch", patch: { lastSummary: "third" } }],
    });

    await until(() => pool.entry("s1")?.revision === 5, "the gap was never repaired");
    expect(pool.projection("s1")?.lastSummary).toBe("third");
    expect(host.commands.some((command) => command.type === "getSessionProjectionSnapshot" && command.sessionId === "s1")).toBe(true);
  });

  it("applies the transaction that continues the held revision and forwards it", async () => {
    const recorderFrames: number[] = [];
    const host = await startFakeHost([session("s1", "one", "first")]);
    const recorder: Recorder = { inboxArrivals: [], resets: [], autoRetries: [], sessionsChanged: 0, linkConnected: 0 };
    const pool = new DaemonPool({ ...listener(recorder), onSessionTransaction: (frame) => recorderFrames.push(frame.revision) });
    cleanups.push(async () => {
      pool.stop();
      await host.close();
    });
    pool.setHost({ token: "t", url: host.url });
    await until(() => pool.host() !== undefined, "the pool never registered with the Host");

    host.broadcast({
      type: "sessionProjectionTransaction",
      sessionId: "s1",
      epoch: host.epoch,
      baseRevision: 1,
      revision: 2,
      mutations: [{ type: "metaPatch", patch: { lastSummary: "second" } }],
    });

    await until(() => pool.entry("s1")?.revision === 2, "the transaction was not applied");
    expect(pool.projection("s1")?.lastSummary).toBe("second");
    expect(recorderFrames).toEqual([2]);
  });

  it("replaces its state when the Host comes back with a new epoch", async () => {
    const { host, pool } = await connect([session("s1", "before the restart", "old")]);
    expect(pool.entry("s1")?.epoch).toBe("host-1");

    // A restarted Host: new epoch, new content, revisions start over.
    host.epoch = "host-2";
    host.revision = 1;
    host.sessions.set("s1", session("s1", "after the restart", "new"));
    host.dropClients();

    await until(() => pool.projection("s1")?.title === "after the restart", "the new epoch never replaced the state");
    expect(pool.entry("s1")).toMatchObject({ epoch: "host-2", revision: 1 });
    expect(pool.projection("s1")?.lastSummary).toBe("new");

    // A straggler from the old epoch no longer continues anything and is repaired, not folded.
    const snapshotRequests = () => host.commands.filter((command) => command.type === "getSessionProjectionSnapshot" && command.sessionId === "s1").length;
    const snapshotRequestsBefore = snapshotRequests();
    host.broadcast({
      type: "sessionProjectionTransaction",
      sessionId: "s1",
      epoch: "host-1",
      baseRevision: 1,
      revision: 2,
      mutations: [{ type: "metaPatch", patch: { lastSummary: "stale" } }],
    });
    await until(() => snapshotRequests() > snapshotRequestsBefore, "the old-epoch straggler was not repaired");
    expect(pool.projection("s1")?.lastSummary).toBe("new");
  });
});

describe("log lines", () => {
  it("holds none, and a frame of only log lines moves the revision without asking for a room list rebuild", async () => {
    const forwarded: Array<{ revision: number; logOnly: boolean }> = [];
    const host = await startFakeHost([session("s1", "one", undefined, ["from the snapshot"])]);
    const recorder: Recorder = { inboxArrivals: [], resets: [], autoRetries: [], sessionsChanged: 0, linkConnected: 0 };
    const pool = new DaemonPool({ ...listener(recorder), onSessionTransaction: (frame, logOnly) => forwarded.push({ revision: frame.revision, logOnly }) });
    cleanups.push(async () => {
      pool.stop();
      await host.close();
    });
    pool.setHost({ token: "t", url: host.url });
    await until(() => pool.entry("s1") !== undefined, "the snapshot never arrived");
    expect(pool.projection("s1")?.logs).toEqual([]);
    await delay(50);
    const changedBefore = recorder.sessionsChanged;
    const versionBefore = pool.entry("s1")?.contentVersion;

    for (let revision = 2; revision <= 6; revision += 1) {
      host.broadcast({
        type: "sessionProjectionTransaction",
        sessionId: "s1",
        epoch: host.epoch,
        baseRevision: revision - 1,
        revision,
        mutations: [{ type: "logAppend", line: `tick ${revision}` }],
      });
    }
    await until(() => pool.entry("s1")?.revision === 6, "the log frames were not applied");
    expect(recorder.sessionsChanged).toBe(changedBefore);
    expect(pool.entry("s1")?.contentVersion).toBe(versionBefore);
    expect(pool.projection("s1")?.logs).toEqual([]);
    // Still forwarded, so an open room's revision chain holds.
    expect(forwarded).toEqual([2, 3, 4, 5, 6].map((revision) => ({ revision, logOnly: true })));

    // A frame that changes what the list shows asks for a rebuild, log lines in it or not.
    host.broadcast({
      type: "sessionProjectionTransaction",
      sessionId: "s1",
      epoch: host.epoch,
      baseRevision: 6,
      revision: 7,
      mutations: [{ type: "logAppend", line: "done" }, { type: "metaPatch", patch: { title: "renamed" } }],
    });
    await until(() => pool.entry("s1")?.revision === 7, "the title frame was not applied");
    expect(recorder.sessionsChanged).toBe(changedBefore + 1);
    expect(pool.entry("s1")?.contentVersion).not.toBe(versionBefore);
    expect(pool.projection("s1")?.title).toBe("renamed");
    expect(pool.projection("s1")?.logs).toEqual([]);
  });
});

describe("whether the gateway holds a session's whole tool list", () => {
  it("stays incomplete after a snapshot without tools through single calls, until a full list arrives", async () => {
    const { host, pool } = await connect([session("s1", "big")]);
    await until(() => pool.entry("s1") !== undefined, "the snapshot never arrived");
    expect(pool.entry("s1")?.toolsComplete).toBe(true);
    const call = (id: string) => ({ toolCallId: id, name: "bash", status: "succeeded", startedAt: "2026-01-01T00:01:00Z" });
    const frame = (revision: number, frameBody: Record<string, unknown>) => host.broadcast({ sessionId: "s1", epoch: host.epoch, revision, ...frameBody });
    const answer = () => remoteToolHistory(pool.projection("s1")!, {}, pool.entry("s1")!.toolsComplete);

    // Too large for one frame: the daemon's snapshot leaves the tools out.
    frame(2, { type: "sessionProjectionSnapshot", complete: false, omittedFields: ["tools"], projection: { ...session("s1", "big"), tools: [] } });
    await until(() => pool.entry("s1")?.revision === 2, "the snapshot without tools was not applied");
    expect(pool.entry("s1")?.toolsComplete).toBe(false);

    // A new call arrives on its own: the shared reducer loads the section with it, but the list is still not whole.
    frame(3, { type: "sessionProjectionTransaction", baseRevision: 2, mutations: [{ type: "toolUpsert", tool: call("late") }] });
    await until(() => pool.entry("s1")?.revision === 3, "the upsert was not applied");
    expect(pool.entry("s1")?.state.sections.tools.state).toBe("loaded");
    expect(pool.entry("s1")?.toolsComplete).toBe(false);
    expect(answer()).toMatchObject({ toolsIncomplete: true, entries: [{ toolCallId: "late" }] });

    // A full list restated by the daemon makes it whole.
    frame(4, { type: "sessionProjectionTransaction", baseRevision: 3, mutations: [{ type: "toolsSet", tools: [call("early"), call("late")] }] });
    await until(() => pool.entry("s1")?.revision === 4, "the full list was not applied");
    expect(pool.entry("s1")?.toolsComplete).toBe(true);
    expect(answer()).not.toHaveProperty("toolsIncomplete");

    // So does a snapshot that carries the list, after another one that left it out.
    frame(5, { type: "sessionProjectionSnapshot", complete: false, omittedFields: ["tools"], projection: { ...session("s1", "big"), tools: [] } });
    await until(() => pool.entry("s1")?.toolsComplete === false, "the second snapshot without tools was not applied");
    frame(6, { type: "sessionProjectionSnapshot", complete: true, omittedFields: [], projection: { ...session("s1", "big"), tools: [call("early")] } });
    await until(() => pool.entry("s1")?.revision === 6, "the full snapshot was not applied");
    expect(pool.entry("s1")?.toolsComplete).toBe(true);
  });
});

function eventBase(): { id: string; protocolVersion: typeof PROTOCOL_VERSION; timestamp: string } {
  return { id: "event-1", protocolVersion: PROTOCOL_VERSION, timestamp: "2026-12-10T09:00:00.000Z" };
}

describe("inbox arrivals", () => {
  it("registers for live arrivals only and hands on the summary the Host sends", async () => {
    const { host, recorder } = await connect([]);
    const registration = host.commands.find((command) => command.type === "registerAppCapabilities");
    // `inbox` would take the snapshot and the arrivals the Host keeps for the app while it is quit.
    expect(registration?.capabilities).toContain("inboxArrivals");
    expect(registration?.capabilities).not.toContain("inbox");

    // The frame the Host's relay sends (`inboxItemArrived` with `InboxItemSummary`): no body, no files.
    const summary = {
      id: "inbox-1",
      title: "오늘 배포 결과",
      source: { kind: "main", sessionId: "picky" },
      state: "new",
      createdAt: "2026-12-10T09:00:00.000Z",
      updatedAt: "2026-12-10T09:00:00.000Z",
      deliveredAt: "2026-12-10T09:00:00.000Z",
      attachmentCount: 2,
      updates: 0,
    };
    expect(InboxItemArrivedEventSchema.safeParse({ type: "inboxItemArrived", ...eventBase(), item: summary }).success).toBe(true);
    host.broadcast({ type: "inboxItemArrived", ...eventBase(), item: summary });
    await until(() => recorder.inboxArrivals.length === 1, "the arrival never reached the listener");
    expect(recorder.inboxArrivals[0]).toEqual(summary);
  });
});

describe("the Host's dock layout and folders", () => {
  it("registers for both and keeps the newest of each, across a dropped link", async () => {
    const { host, pool } = await connect([]);
    const registration = host.commands.find((command) => command.type === "registerAppCapabilities");
    expect(registration?.capabilities).toEqual(expect.arrayContaining(["dockLayout", "pickleFolders"]));

    const layout = { entries: [{ kind: "session", id: "s1" }] };
    host.broadcast({ type: "dockLayoutSnapshot", ...eventBase(), revision: 3, seeded: true, layout });
    host.broadcast({ type: "pickleFoldersSnapshot", ...eventBase(), revision: 2, seeded: true, pinned: ["/p"], recent: ["/r"], frequent: [] });
    // A frame that does not parse changes nothing.
    host.broadcast({ type: "dockLayoutSnapshot", ...eventBase(), revision: 4, seeded: true, layout: { entries: [{ kind: "folder" }] } });
    await until(() => pool.dockLayout() !== undefined && pool.pickleFolders() !== undefined, "the snapshots never arrived");
    await delay(50);
    expect(pool.dockLayout()).toEqual({ seeded: true, layout });
    expect(pool.pickleFolders()).toEqual({ seeded: true, pinned: ["/p"], recent: ["/r"], frequent: [] });

    host.dropClients(4000);
    await until(() => pool.host() === undefined, "the link did not notice the close");
    expect(pool.dockLayout()).toEqual({ seeded: true, layout });
  });
});

describe("a room's muted pushes when its Pickle leaves the list", () => {
  async function gatewayOn(host: FakeHost): Promise<{ core: GatewayCore; phone: string }> {
    const supportDir = await mkdtemp(join(tmpdir(), "picky-pool-mute-"));
    const core = new GatewayCore({
      config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
    });
    await core.start();
    cleanups.push(async () => {
      core.stop();
      await rm(supportDir, { recursive: true, force: true });
    });
    const { device } = await core.devices.add("Phone");
    await core.setRoomMuted(device.id, "deleted", true);
    core.daemons.setHost({ token: "t", url: host.url });
    await until(() => core.daemons.projection("deleted") !== undefined, "the gateway never saw the Pickle");
    return { core, phone: device.id };
  }

  it("are forgotten when the Host says the Pickle was deleted", async () => {
    const host = await startFakeHost([session("kept", "kept"), session("deleted", "deleted")]);
    cleanups.push(() => host.close());
    const { core, phone } = await gatewayOn(host);
    host.broadcast({ type: "sessionProjectionRemoved", sessionId: "deleted" });
    await until(() => core.mutedRooms(phone).length === 0, "the deleted Pickle stayed muted");
  });

  it("are kept when a bootstrap only leaves the Pickle out, as a restarted Host can for a while", async () => {
    const host = await startFakeHost([session("kept", "kept"), session("deleted", "deleted")]);
    cleanups.push(() => host.close());
    const { core, phone } = await gatewayOn(host);
    host.sessions.delete("deleted");
    host.dropClients();
    await until(() => core.daemons.projection("deleted") === undefined, "the bootstrap never pruned the Pickle");
    await delay(50);
    expect(core.mutedRooms(phone)).toEqual(["deleted"]);
  });
});
