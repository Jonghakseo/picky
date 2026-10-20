/**
 * The Host's session endpoint (its root path) with real processes (mock runtime): a primary and one Pickle
 * child started by a Host, one client that talks to all of them through a single connection.
 *
 * Everything is throwaway: free ports, a temporary support directory, `PICKY_AGENTD_PARENT_PID` set
 * to this test process. It never touches the user's Picky (17631, 17640) or its support folder.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { registryPath } from "./registry.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const token = randomBytes(24).toString("base64url");

type Frame = Record<string, unknown> & { type: string };

let supportDir: string;
let primaryPort: number;
let host: ChildProcess | undefined;
const peers: Peer[] = [];

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-session-endpoint-e2e-"));
  primaryPort = await freePort();
});

afterEach(async () => {
  for (const peer of peers.splice(0)) peer.close();
  host?.kill("SIGKILL");
  host = undefined;
  // Daemons outlive a killed Host on purpose, so reap them by the pids the Host recorded.
  for (const pid of registryPids()) killIfDaemon(pid);
  await rm(supportDir, { recursive: true, force: true }).catch(() => {});
});

describe("Host session endpoint with real daemons", () => {
  it("merges a primary and a child behind one connection, routes commands, and keeps a released child's session", async () => {
    const hostPort = await startHost();
    const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
    const spawned = await control.request({ type: "spawnPickleDaemon", sessionId: "pickle-1", cwd: supportDir, launch: { piCodingAgentDir: join(supportDir, "pi-agent"), archivedPickleAutoDelete: false } }, 120_000);
    expect(spawned).toMatchObject({ type: "pickleDaemonSpawned", sessionId: "pickle-1", generation: 1 });
    const childPort = spawned.port as number;

    // One Pickle on the child (its only session) and one on the primary, created on the daemons directly.
    const child = await Peer.open(`ws://127.0.0.1:${childPort}`);
    // A child hosts exactly the session id it was spawned for.
    const childSessionId = "pickle-1";
    expect((await child.request({ type: "createEmptyPickleSession", context: context("child-context") })).type).toBe("ack");
    const primary = await Peer.open(`ws://127.0.0.1:${primaryPort}`);
    expect((await primary.request({ type: "createEmptyPickleSession", context: context("primary-context") })).type).toBe("ack");

    // A client of the Host: the Host answers as a daemon, and registration bootstraps both sessions under one epoch.
    const client = await Peer.open(`ws://127.0.0.1:${hostPort}/?ignored=1`);
    expect(client.hello).toMatchObject({ type: "hello", serverName: "picky-agentd" });
    expect(client.hello).not.toHaveProperty("instance");
    const registered = await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
    expect(registered.type).toBe("ack");
    const completion = client.frames.find((frame) => frame.type === "sessionProjectionBootstrapComplete") as Frame;
    expect(completion.bootstrapId).toBe(registered.commandId);
    const listed = completion.sessionIds as string[];
    expect(listed).toHaveLength(2);
    expect(listed).toContain(childSessionId);
    const primarySessionId = listed.find((id) => id !== childSessionId) as string;
    const snapshots = client.frames.filter((frame) => frame.type === "sessionProjectionSnapshot");
    expect(snapshots.map((frame) => frame.sessionId).sort()).toEqual([childSessionId, primarySessionId].sort());
    expect(new Set([completion.epoch, ...snapshots.map((frame) => frame.epoch)]).size).toBe(1);
    expect(String(completion.epoch)).toMatch(/^host-/);
    const childSnapshot = snapshots.find((frame) => frame.sessionId === childSessionId) as Frame;

    // A follow-up for the child's session reaches the child: its projection changes.
    const before = client.frames.length;
    const followUp = await client.request({ type: "followUp", sessionId: childSessionId, text: "hello from the endpoint" });
    expect(followUp.type).toBe("ack");
    const transaction = await client.waitFor((frame) => frame.type === "sessionProjectionTransaction" && frame.sessionId === childSessionId, before, 60_000);
    expect(transaction.epoch).toBe(completion.epoch);
    expect(transaction.revision as number).toBeGreaterThan(childSnapshot.revision as number);

    // A command without a session goes to the primary.
    const beforeMain = client.frames.length;
    expect((await client.request({ type: "listMainMessages" })).type).toBe("ack");
    expect((await client.waitFor((frame) => frame.type === "mainMessagesSnapshot", beforeMain, 10_000)).type).toBe("mainMessagesSnapshot");

    // Releasing the child leaves its session listed: the Host keeps the last state it forwarded.
    const released = await control.request({ type: "releasePickleDaemon", sessionId: "pickle-1", generation: 1 }, 60_000);
    expect(released.type).toBe("pickleDaemonReleased");
    const later = await Peer.open(`ws://127.0.0.1:${hostPort}`);
    await later.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
    const laterCompletion = later.frames.find((frame) => frame.type === "sessionProjectionBootstrapComplete") as Frame;
    expect(laterCompletion.sessionIds as string[]).toContain(childSessionId);
    expect(laterCompletion.sessionIds as string[]).toContain(primarySessionId);
    expect(laterCompletion.epoch).toBe(completion.epoch);
  }, 300_000);
});

/* ------------------------------------------------------------------ */

function context(id: string): Record<string, unknown> {
  return { id, source: "text", capturedAt: new Date().toISOString(), cwd: supportDir, screenshots: [], inkMarks: [], warnings: [] };
}

/** A WebSocket peer that records every frame it receives. */
class Peer {
  readonly frames: Frame[] = [];
  hello!: Frame;

  private constructor(private readonly socket: WebSocket) {}

  static async open(url: string): Promise<Peer> {
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
    const peer = new Peer(socket);
    peers.push(peer);
    socket.on("message", (data) => peer.frames.push(JSON.parse(data.toString()) as Frame));
    await new Promise<void>((done, fail) => { socket.once("open", () => done()); socket.once("error", fail); });
    peer.hello = await peer.waitFor((frame) => frame.type === "hello", 0, 60_000);
    return peer;
  }

  /** Sends a command and resolves with the first frame that carries its id (an `ack`, or a Host reply), or throws on its `error`. */
  async request(command: Record<string, unknown>, timeoutMs = 60_000): Promise<Frame> {
    const id = `cmd-${randomBytes(6).toString("hex")}`;
    const from = this.frames.length;
    this.socket.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...command }));
    const reply = await this.waitFor((frame) => frame.commandId === id, from, timeoutMs);
    if (reply.type === "error") throw new Error(`${String(command.type)} failed: ${JSON.stringify(reply)}`);
    return reply;
  }

  async waitFor(predicate: (frame: Frame) => boolean, from: number, timeoutMs: number): Promise<Frame> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const match = this.frames.slice(from).find(predicate);
      if (match) return match;
      await delay(20);
    }
    throw new Error(`no matching frame (saw ${this.frames.slice(from).map((frame) => frame.type).join(", ")})`);
  }

  close(): void {
    this.socket.terminate();
  }
}

async function startHost(): Promise<number> {
  const child = spawn("node", ["--import", "tsx", join(packageRoot, "src", "host", "index.ts")], {
    cwd: packageRoot,
    env: {
      ...process.env,
      NODE_ENV: "development",
      PICKY_AGENTD_RUNTIME: "mock",
      PICKY_AGENTD_PORT: String(primaryPort),
      PICKY_AGENTD_TOKEN: token,
      PICKY_APP_SUPPORT_DIR: supportDir,
      PICKY_DEFAULT_CWD: supportDir,
      PICKY_MAIN_AGENT_CWD: supportDir,
      PI_CODING_AGENT_DIR: join(supportDir, "pi-agent"),
      PICKY_AGENTD_PARENT_PID: String(process.pid),
      PICKY_HOST_PORT: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  host = child;
  const lines: string[] = [];
  let buffer = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      lines.push(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
    }
  });
  const stderr: string[] = [];
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => stderr.push(chunk));

  const deadline = Date.now() + 120_000;
  let hostPort: number | undefined;
  let primaryReady = false;
  while (Date.now() < deadline && !(hostPort !== undefined && primaryReady)) {
    hostPort ??= lines.map((line) => /^picky-host listening on 127\.0\.0\.1:(\d+)$/.exec(line)).find(Boolean)?.map(Number)[1];
    primaryReady = lines.includes(`picky-agentd listening on 127.0.0.1:${primaryPort}`);
    if (child.exitCode !== null) throw new Error(`the Host exited (${child.exitCode}) before it was ready\n${stderr.join("")}`);
    await delay(50);
  }
  if (hostPort === undefined || !primaryReady) throw new Error(`the Host did not become ready (saw ${lines.slice(-5).join(" | ")})\n${stderr.join("")}`);
  return hostPort;
}

function registryPids(): number[] {
  try {
    const parsed = JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as { primary?: { pid: number }; children?: Array<{ pid: number }> };
    return [...(parsed.primary ? [parsed.primary.pid] : []), ...(parsed.children ?? []).map((child) => child.pid)];
  } catch {
    return [];
  }
}

/** Only ever kills a process that is still one of this test's daemons, never a pid the OS reused. */
function killIfDaemon(pid: number): void {
  try {
    const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    if (command.includes(join(packageRoot, "src", "index.ts"))) process.kill(pid, "SIGKILL");
  } catch {
    // ps found nothing: already gone.
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function freePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const probe = createServer();
    probe.once("error", rejectPort);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const found = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolvePort(found));
    });
  });
}
