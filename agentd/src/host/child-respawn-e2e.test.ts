/**
 * The Host starts a Pickle's child again when a command needs it (step 2c-2a), with real processes (mock runtime):
 * a Host, a primary, and one Pickle child that is released or killed before a follow-up arrives.
 *
 * Everything is throwaway: free ports, a temporary support directory, `PICKY_AGENTD_PARENT_PID` set to this test
 * process. It never touches the user's Picky (17631, 17640) or its support folder.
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
import { isPidAlive } from "./process.js";
import { registryPath } from "./registry.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const token = randomBytes(24).toString("base64url");
const SESSION_ID = "pickle-1";

type Frame = Record<string, unknown> & { type: string };

let supportDir: string;
let configuredPort: number;
let host: ChildProcess | undefined;
const peers: Peer[] = [];

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-child-respawn-e2e-"));
  configuredPort = await freePort();
});

afterEach(async () => {
  for (const peer of peers.splice(0)) peer.close();
  host?.kill("SIGKILL");
  host = undefined;
  // Daemons outlive a killed Host on purpose, so reap them by the pids the Host recorded.
  for (const pid of registryPids()) killIfDaemon(pid);
  await rm(supportDir, { recursive: true, force: true }).catch(() => {});
});

/** A Host with a primary and a Pickle whose child the app spawned and registered a client for, as the app does. */
async function startWithPickle(): Promise<{ hostPort: number; control: Peer; client: Peer; firstPid: number }> {
  const hostPort = await startHost();
  const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
  const spawned = await control.request({ type: "spawnPickleDaemon", sessionId: SESSION_ID, cwd: supportDir, launch: launchOptions() }, 120_000);
  expect(spawned).toMatchObject({ type: "pickleDaemonSpawned", generation: 1 });
  const firstPid = (await Peer.open(`ws://127.0.0.1:${spawned.port as number}`)).hello.instance?.pid as number;
  const client = await Peer.open(`ws://127.0.0.1:${hostPort}`);
  await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
  expect((await client.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: context("context-1") })).type).toBe("ack");
  return { hostPort, control, client, firstPid };
}

/**
 * The mock runtime cannot resume a saved Pi session, so a follow-up the respawned child receives is refused with
 * `runtimeUnavailable`. Only a daemon that holds the session answers that way: the primary, which does not know a
 * session a child created after it started, would say `Unknown session`.
 */
const CHILD_REFUSES_RESUME = "runtimeUnavailable";

describe("the Host starts a Pickle's child again", () => {
  it("starts generation 2 for a follow-up after the app released the child, and the reply comes from it", async () => {
    const { control, client, firstPid } = await startWithPickle();
    const ownerBefore = await client.daemonInstanceId();
    expect(await control.request({ type: "releasePickleDaemon", sessionId: SESSION_ID, generation: 1 }, 60_000)).toMatchObject({ type: "pickleDaemonReleased" });
    expect(isPidAlive(firstPid)).toBe(false);

    const reply = await client.requestRaw({ type: "followUp", sessionId: SESSION_ID, text: "are you back?" }, 120_000);
    expect(reply).toMatchObject({ type: "error", code: CHILD_REFUSES_RESUME });
    const listed = await control.request({ type: "listPickleDaemons" });
    expect(listed.children).toMatchObject([{ sessionId: SESSION_ID, generation: 2 }]);
    expect(await pidOf(listed.children as Array<{ port: number }>)).not.toBe(firstPid);
    expect(registryChildSessions()).toEqual({ [SESSION_ID]: { cwd: supportDir } });

    // The session's owner is the new child: another daemon instance answers for it.
    expect(await client.daemonInstanceId()).not.toBe(ownerBefore);
  }, 300_000);

  it("delivers a follow-up sent right after the child was killed to the new child, not to the primary", async () => {
    const { control, client, firstPid } = await startWithPickle();
    process.kill(firstPid, "SIGKILL");
    // The moment the Host knows the child is gone: a command now must not fall back to the primary.
    await control.waitFor((frame) => frame.type === "pickleDaemonExited" && frame.sessionId === SESSION_ID, 0, 30_000);
    const reply = await client.requestRaw({ type: "followUp", sessionId: SESSION_ID, text: "after the crash" }, 120_000);
    expect(reply).toMatchObject({ type: "error", code: CHILD_REFUSES_RESUME });

    const listed = await control.request({ type: "listPickleDaemons" });
    expect(listed.children).toMatchObject([{ sessionId: SESSION_ID, generation: 2 }]);
  }, 300_000);

  it("starts one child for two clients that send follow-ups to the same released session at once", async () => {
    const { hostPort, control, client } = await startWithPickle();
    const phone = await Peer.open(`ws://127.0.0.1:${hostPort}`);
    await phone.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
    await control.request({ type: "releasePickleDaemon", sessionId: SESSION_ID, generation: 1 }, 60_000);

    const [fromApp, fromPhone] = await Promise.all([
      client.requestRaw({ type: "followUp", sessionId: SESSION_ID, text: "from the app" }, 120_000),
      phone.requestRaw({ type: "followUp", sessionId: SESSION_ID, text: "from the phone" }, 120_000),
    ]);
    expect([fromApp.code, fromPhone.code]).toEqual([CHILD_REFUSES_RESUME, CHILD_REFUSES_RESUME]);
    const listed = await control.request({ type: "listPickleDaemons" });
    expect(listed.children).toMatchObject([{ sessionId: SESSION_ID, generation: 2 }]);
    expect(readGenerations()[SESSION_ID]).toBe(2);
  }, 300_000);
});

function launchOptions() {
  return { piCodingAgentDir: join(supportDir, "pi-agent"), archivedPickleAutoDelete: false };
}

function registryChildSessions(): Record<string, { cwd: string }> | undefined {
  return (JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as { childSessions?: Record<string, { cwd: string }> }).childSessions;
}

function readGenerations(): Record<string, number> {
  return (JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as { generations: Record<string, number> }).generations;
}

async function pidOf(children: Array<{ port: number }>): Promise<number> {
  const peer = await Peer.open(`ws://127.0.0.1:${children[0]?.port}`);
  return peer.hello.instance?.pid as number;
}

function context(id: string): Record<string, unknown> {
  return { id, source: "text", capturedAt: new Date().toISOString(), cwd: supportDir, screenshots: [], inkMarks: [], warnings: [] };
}

/** A WebSocket peer that records every frame it receives. */
class Peer {
  readonly frames: Frame[] = [];
  hello!: Frame & { instance?: { pid: number } };
  closeCode?: number;

  private constructor(private readonly socket: WebSocket) {}

  static async open(url: string): Promise<Peer> {
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
    const peer = new Peer(socket);
    peers.push(peer);
    socket.on("message", (data) => peer.frames.push(JSON.parse(data.toString()) as Frame));
    socket.on("close", (code) => { peer.closeCode = code; });
    await new Promise<void>((done, fail) => { socket.once("open", () => done()); socket.once("error", fail); });
    peer.hello = await peer.waitFor((frame) => frame.type === "hello", 0, 60_000) as Frame & { instance?: { pid: number } };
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

  /** Which daemon instance answers for the session now (the id the app compares owners by). */
  async daemonInstanceId(): Promise<string> {
    const from = this.frames.length;
    await this.request({ type: "getAsyncControlContext", sessionId: SESSION_ID }, 120_000);
    const context = await this.waitFor((frame) => frame.type === "asyncControlContext", from, 30_000);
    return context.daemonInstanceId as string;
  }

  /** Like `request`, but an `error` is returned instead of thrown. */
  async requestRaw(command: Record<string, unknown>, timeoutMs = 60_000): Promise<Frame> {
    const id = `cmd-${randomBytes(6).toString("hex")}`;
    const from = this.frames.length;
    this.socket.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...command }));
    return this.waitFor((frame) => frame.commandId === id, from, timeoutMs);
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
      PICKY_AGENTD_PORT: String(configuredPort),
      PICKY_AGENTD_TOKEN: token,
      PICKY_APP_SUPPORT_DIR: supportDir,
      PICKY_DEFAULT_CWD: supportDir,
      PICKY_MAIN_AGENT_CWD: supportDir,
      PI_CODING_AGENT_DIR: join(supportDir, "pi-agent"),
      PICKY_AGENTD_PARENT_PID: String(process.pid),
      PICKY_APP_RUN_ID: "e2e-app-run",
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
  while (Date.now() < deadline) {
    const hostLine = lines.map((line) => /^picky-host listening on 127\.0\.0\.1:(\d+)$/.exec(line)).find(Boolean);
    const primaryReady = lines.some((line) => /^picky-agentd listening on 127\.0\.0\.1:\d+$/.test(line));
    if (hostLine && primaryReady) return Number(hostLine[1]);
    if (child.exitCode !== null) throw new Error(`the Host exited (${child.exitCode}) before it was ready\n${stderr.join("")}`);
    await delay(50);
  }
  throw new Error(`the Host did not become ready (saw ${lines.slice(-5).join(" | ")})\n${stderr.join("")}`);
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
