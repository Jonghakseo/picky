import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { HostEventEnvelopeSchema, PROTOCOL_VERSION, type HostEventEnvelope } from "./protocol.js";
import { HostServer } from "./server.js";
import { FakeDaemonLauncher } from "./__tests__/fake-process.js";
import { HostError, HostSupervisor } from "./supervisor.js";

const token = "host-test-token";
const launch = { piCodingAgentDir: "/pi", archivedPickleAutoDelete: false };

let server: HostServer;
let port: number;
const calls: string[] = [];
const sockets: WebSocket[] = [];

const supervisor = {
  async spawnPickleDaemon(request: { sessionId: string }) {
    calls.push(`spawn ${request.sessionId}`);
    if (request.sessionId === "dup") throw new HostError("pickleDaemonAlreadyRunning", "already");
    if (request.sessionId === "crashed") throw new HostError("pickleDaemonSpawnFailed", "exited", { exitCode: 7 });
    if (request.sessionId === "slow") throw new HostError("pickleDaemonSpawnTimeout", "late", { timeoutSeconds: 30 });
    return { generation: 2, port: 5001 };
  },
  async releasePickleDaemon(sessionId: string, generation: number) {
    calls.push(`release ${sessionId} ${generation}`);
    if (generation !== 2) throw new HostError("pickleDaemonGenerationMismatch", "stale");
  },
  async releaseAllPickleDaemons() { return [{ sessionId: "a", generation: 1 }]; },
  list() { return { primary: { pid: 9, port: 17631 }, children: [{ sessionId: "a", generation: 1, port: 5000, adopted: true }] }; },
};

beforeEach(async () => {
  calls.length = 0;
  server = new HostServer({ port: 0, token, supervisor });
  port = await server.start();
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await server.stop();
});

interface Client { events: HostEventEnvelope[]; send: (message: Record<string, unknown>) => void; next: (predicate: (event: HostEventEnvelope) => boolean) => Promise<HostEventEnvelope> }

async function connect(): Promise<Client> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/host`, { headers: { Authorization: `Bearer ${token}` } });
  sockets.push(socket);
  const events: HostEventEnvelope[] = [];
  socket.on("message", (data) => events.push(HostEventEnvelopeSchema.parse(JSON.parse(data.toString()))));
  await new Promise<void>((resolve, reject) => { socket.once("open", () => resolve()); socket.once("error", reject); });
  const next = async (predicate: (event: HostEventEnvelope) => boolean): Promise<HostEventEnvelope> => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const match = events.find(predicate);
      if (match) return match;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`no matching event (saw ${events.map((event) => event.type).join(", ")})`);
  };
  return { events, send: (message) => socket.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...message })), next };
}

describe("Host server", () => {
  it("greets an authorized client as picky-host", async () => {
    const client = await connect();
    const hello = await client.next((event) => event.type === "hello");
    expect(hello).toMatchObject({ serverName: "picky-host", supportedProtocolVersions: [PROTOCOL_VERSION] });
  });

  it("serves sessions on the root path, the Host protocol on /host, and refuses other paths", async () => {
    const upgradeStatus = (path: string, target = port) => new Promise<number>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${target}${path}`, { headers: { Authorization: `Bearer ${token}` } });
      sockets.push(socket);
      socket.once("open", () => resolve(101));
      socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
      socket.once("error", () => resolve(-1));
    });
    // This server was started without a session endpoint, so the root path has nothing to serve.
    expect(await upgradeStatus("/")).toBe(404);
    expect(await upgradeStatus("/agentd")).toBe(404);
    expect(await upgradeStatus("/host")).toBe(101);

    const accepted: string[] = [];
    let accepting = false;
    const withSessions = new HostServer({
      port: 0,
      token,
      supervisor,
      sessions: { connect: () => { accepted.push("session"); return { receive: () => {}, closed: () => {} }; }, stop: async () => {}, accepting: () => accepting },
    });
    const sessionPort = await withSessions.start();
    try {
      // Until the primary is ready a session upgrade is refused with 503, as a daemon that is not listening yet would refuse it; /host is unaffected.
      expect(await upgradeStatus("/", sessionPort)).toBe(503);
      expect(await upgradeStatus("/host", sessionPort)).toBe(101);
      expect(accepted).toEqual([]);
      accepting = true;
      expect(await upgradeStatus("/", sessionPort)).toBe(101);
      expect(await upgradeStatus("/?client=gateway", sessionPort)).toBe(101);
      expect(await upgradeStatus("/elsewhere", sessionPort)).toBe(404);
      expect(accepted).toEqual(["session", "session"]);
      accepting = false;
      expect(await upgradeStatus("/", sessionPort)).toBe(503);
    } finally {
      for (const socket of sockets.splice(0)) socket.terminate();
      await withSessions.stop();
    }
  });

  it("refuses a connection without the token", async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/host`);
    sockets.push(socket);
    const status = await new Promise<number>((resolve) => {
      socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
      socket.once("error", () => resolve(-1));
    });
    expect([401, -1]).toContain(status);
  });

  it("answers each command with the matching event and the command id", async () => {
    const client = await connect();
    client.send({ id: "c1", type: "spawnPickleDaemon", sessionId: "s1", cwd: "/w", launch });
    expect(await client.next((event) => event.type === "pickleDaemonSpawned")).toMatchObject({ commandId: "c1", sessionId: "s1", generation: 2, port: 5001 });
    client.send({ id: "c2", type: "releasePickleDaemon", sessionId: "s1", generation: 2 });
    expect(await client.next((event) => event.type === "pickleDaemonReleased")).toMatchObject({ commandId: "c2", sessionId: "s1", generation: 2 });
    client.send({ id: "c3", type: "releaseAllPickleDaemons" });
    expect(await client.next((event) => event.type === "allPickleDaemonsReleased")).toMatchObject({ commandId: "c3", released: [{ sessionId: "a", generation: 1 }] });
    client.send({ id: "c4", type: "listPickleDaemons" });
    expect(await client.next((event) => event.type === "pickleDaemonList")).toMatchObject({ commandId: "c4", primary: { pid: 9, port: 17631 }, children: [{ sessionId: "a", adopted: true }] });
  });

  it("turns supervisor failures into error events with their code", async () => {
    const client = await connect();
    client.send({ id: "e1", type: "spawnPickleDaemon", sessionId: "dup", cwd: "/w", launch });
    expect(await client.next((event) => event.type === "error" && event.commandId === "e1")).toMatchObject({ code: "pickleDaemonAlreadyRunning" });
    client.send({ id: "e2", type: "releasePickleDaemon", sessionId: "s1", generation: 1 });
    expect(await client.next((event) => event.type === "error" && event.commandId === "e2")).toMatchObject({ code: "pickleDaemonGenerationMismatch" });
  });

  it("sends the structured exit code and timeout of a spawn failure next to its message", async () => {
    const client = await connect();
    client.send({ id: "x1", type: "spawnPickleDaemon", sessionId: "crashed", cwd: "/w", launch });
    expect(await client.next((event) => event.type === "error" && event.commandId === "x1")).toMatchObject({ code: "pickleDaemonSpawnFailed", exitCode: 7 });
    client.send({ id: "x2", type: "spawnPickleDaemon", sessionId: "slow", cwd: "/w", launch });
    const timeout = await client.next((event) => event.type === "error" && event.commandId === "x2");
    expect(timeout).toMatchObject({ code: "pickleDaemonSpawnTimeout", timeoutSeconds: 30 });
    expect(timeout).not.toHaveProperty("exitCode");
  });

  it("rejects malformed and daemon-only commands without calling the supervisor", async () => {
    const client = await connect();
    client.send({ id: "bad1", type: "abort", sessionId: "s1" });
    client.send({ id: "bad2", type: "releasePickleDaemon", sessionId: "s1" });
    expect(await client.next((event) => event.type === "error" && event.commandId === "bad1")).toMatchObject({ code: "invalidCommand" });
    expect(await client.next((event) => event.type === "error" && event.commandId === "bad2")).toMatchObject({ code: "invalidCommand" });
    expect(calls).toEqual([]);
  });

  it("broadcasts a child exit to every connected client", async () => {
    const a = await connect();
    const b = await connect();
    await a.next((event) => event.type === "hello");
    await b.next((event) => event.type === "hello");
    server.broadcastChildExit({ sessionId: "s1", generation: 2, exitCode: 0, requested: true });
    for (const client of [a, b]) {
      expect(await client.next((event) => event.type === "pickleDaemonExited")).toMatchObject({ sessionId: "s1", generation: 2, exitCode: 0, requested: true });
    }
  });
});

describe("Host server while adoption is still running", () => {
  it("holds every command until adoption is done, so a spawn for an adopted child is refused instead of duplicating it", async () => {
    const launcher = new FakeDaemonLauncher();
    const real = new HostSupervisor({
      launcher,
      baseEnvironment: { PICKY_AGENTD_TOKEN: token },
      persist: () => {},
      announcePrimaryReady: () => {},
      hostPid: 1,
      parentPid: 2,
      onChildExited: () => {},
      onPrimaryExited: () => {},
    });
    let finishAdoption!: () => void;
    const adoption = new Promise<void>((resolve) => { finishAdoption = resolve; });
    const gated = new HostServer({ port: 0, token, supervisor: real, ready: adoption });
    const gatedPort = await gated.start();
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${gatedPort}/host`, { headers: { Authorization: `Bearer ${token}` } });
      sockets.push(socket);
      const events: HostEventEnvelope[] = [];
      socket.on("message", (data) => events.push(HostEventEnvelopeSchema.parse(JSON.parse(data.toString()))));
      await new Promise<void>((resolve, reject) => { socket.once("open", () => resolve()); socket.once("error", reject); });
      socket.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "during", type: "spawnPickleDaemon", sessionId: "s1", cwd: "/w", launch }));
      socket.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id: "list", type: "listPickleDaemons" }));

      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(events.some((event) => "commandId" in event)).toBe(false);
      expect(launcher.spawned).toHaveLength(0);

      // Adoption finds the session's child still running, then lets commands through.
      real.adoptChild({ sessionId: "s1", cwd: "/w", pid: 777, port: 5555, generation: 3 });
      finishAdoption();

      for (let attempt = 0; attempt < 200 && !events.some((event) => "commandId" in event && event.commandId === "during"); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(events.find((event) => "commandId" in event && event.commandId === "during")).toMatchObject({ type: "error", code: "pickleDaemonAlreadyRunning" });
      expect(events.find((event) => "commandId" in event && event.commandId === "list")).toMatchObject({ type: "pickleDaemonList", children: [{ sessionId: "s1", generation: 3, adopted: true }] });
      expect(launcher.spawned).toHaveLength(0);
    } finally {
      await gated.stop();
    }
  });
});
