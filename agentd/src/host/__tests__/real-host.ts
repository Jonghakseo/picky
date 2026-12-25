/**
 * A real Host for end-to-end tests (mock runtime): its primary and Pickle children are real processes, started on free ports
 * in a temporary support directory, with `PICKY_AGENTD_PARENT_PID` set to the test process. It never touches the user's Picky
 * (17631, 17640) or its support folder. Used by the tests that need no Swift: a Node client that talks to the Host the way the
 * app does.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { PROTOCOL_VERSION } from "../../protocol-base.js";
import { registryPath } from "../registry.js";
import { killIfDaemon, terminate } from "./processes.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export type Frame = Record<string, unknown> & { type: string };

export interface RealHost {
  /** The port clients connect to: its root path is the session endpoint, `/host` the lifecycle socket. */
  port: number;
  supportDir: string;
  token: string;
  /** Opens a connection to the session endpoint (`path` empty) or the lifecycle socket (`/host`). */
  open(path?: string): Promise<Peer>;
  /** Stops the Host, reaps every daemon it started, and deletes the support directory. */
  stop(): Promise<void>;
  /** The Host's process id. */
  pid: number;
  /** Everything the Host and the daemons it started wrote to stdout so far, one string. */
  output(): string;
  /** Asks the Host to shut down the way the app does (SIGTERM) and resolves once it has exited, leaving the support directory in place for `stop`. */
  terminate(): Promise<void>;
  /** Settles when the Host process exits, with its exit code (or the signal that ended it). */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

export interface AsyncOwner {
  releasesRuntime?: boolean;
  /** The intent of the archive that is in force: the id a release prepared for it must carry. */
  archiveIntentId?: string;
  daemonInstanceId: string;
  runtimeInstanceId: string;
  workRevision: number;
  controlGeneration: number;
}

/** A WebSocket peer that records every frame it receives. */
export class Peer {
  readonly frames: Frame[] = [];
  hello!: Frame & { instance?: { pid: number } };
  closeCode?: number;

  private constructor(private readonly socket: WebSocket) {}

  static async open(url: string, token: string): Promise<Peer> {
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
    const peer = new Peer(socket);
    socket.on("message", (data) => peer.frames.push(JSON.parse(data.toString()) as Frame));
    socket.on("close", (code) => { peer.closeCode = code; });
    await new Promise<void>((done, fail) => { socket.once("open", () => done()); socket.once("error", fail); });
    peer.hello = await peer.waitFor((frame) => frame.type === "hello", 0, 60_000);
    return peer;
  }

  /** Sends a command without waiting; returns its id. */
  fire(command: Record<string, unknown>): string {
    const id = `cmd-${randomBytes(6).toString("hex")}`;
    this.socket.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...command }));
    return id;
  }

  /** Resolves with the first frame that carries the command's id (an `ack`, or a Host reply), or throws on its `error`. */
  async request(command: Record<string, unknown>, timeoutMs = 60_000): Promise<Frame> {
    const reply = await this.requestRaw(command, timeoutMs);
    if (reply.type === "error") throw new Error(`${String(command.type)} failed: ${String(reply.message)}`);
    return reply;
  }

  /** Like `request`, but an `error` is returned instead of thrown. */
  async requestRaw(command: Record<string, unknown>, timeoutMs = 60_000): Promise<Frame> {
    const from = this.frames.length;
    const id = this.fire(command);
    return this.waitFor((frame) => frame.commandId === id, from, timeoutMs);
  }

  /** The async-control owner of a session: which daemon holds it, and whether that daemon releases its own runtime (only a child does). */
  async asyncContext(sessionId: string): Promise<AsyncOwner> {
    const from = this.frames.length;
    const reply = await this.request({ type: "getAsyncControlContext", sessionId });
    return asyncOwner(await this.waitFor((frame) => frame.type === "asyncControlContext" && frame.requestId === reply.commandId, from, 30_000));
  }

  /** Runs one async-control command against the owner the context describes; the result carries the owner's outcome. */
  async asyncCommand(owner: AsyncOwner, sessionId: string, type: string, fields: Record<string, unknown>): Promise<Record<string, unknown>> {
    const from = this.frames.length;
    const requestId = `${type}-${randomBytes(4).toString("hex")}`;
    await this.request({ type: "asyncTaskCommand", command: { type, requestId, sessionId, daemonInstanceId: owner.daemonInstanceId, runtimeInstanceId: owner.runtimeInstanceId, workRevision: owner.workRevision, controlGeneration: owner.controlGeneration, ...fields } });
    const result = await this.waitFor((frame) => frame.type === "asyncTaskCommandResult" && (frame.result as { requestId: string }).requestId === requestId, from, 30_000);
    return result.result as Record<string, unknown>;
  }

  async waitFor(predicate: (frame: Frame) => boolean, from: number, timeoutMs: number): Promise<Frame & { instance?: { pid: number } }> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const match = this.frames.slice(from).find(predicate);
      if (match) return match;
      await delay(10);
    }
    throw new Error(`no matching frame (saw ${this.frames.slice(from).slice(-8).map((frame) => frame.type).join(", ")})`);
  }

  close(): void {
    this.socket.terminate();
  }
}

export interface StartRealHostOptions {
  /** Extra environment for the Host (and so for the primary and every child). */
  env?: Record<string, string>;
  /** Runs in the empty support directory before the Host starts: files the primary loads at start (a Pickle of its own home, for example). */
  seed?: (supportDir: string) => Promise<void>;
  /** Starts in this support directory instead of a new one, as a Host that follows an earlier one does. */
  supportDir?: string;
}

export async function startRealHost(options: StartRealHostOptions = {}): Promise<RealHost> {
  const supportDir = options.supportDir ?? await mkdtemp(join(tmpdir(), "picky-real-host-"));
  await options.seed?.(supportDir);
  const token = randomBytes(24).toString("base64url");
  const configuredPort = await freePort();
  const peers: Peer[] = [];
  const child: ChildProcess = spawn("node", ["--import", "tsx", join(packageRoot, "src", "host", "index.ts")], {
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
      PICKY_APP_RUN_ID: "real-host-run",
      // Seeded archives stay. With the default the primary purges archives older than 30 days when it starts, so a fixture
      // dated in the past would disappear as the clock moves on. A test of the purge passes its own value.
      PICKY_ARCHIVED_PICKLE_AUTO_DELETE: "0",
      ...options.env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => child.once("exit", (code, signal) => done({ code, signal })));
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

  const stop = async (): Promise<void> => {
    for (const peer of peers.splice(0)) peer.close();
    child.kill("SIGKILL");
    // Daemons outlive a killed Host on purpose, so reap them by the pids the Host recorded.
    for (const pid of registryPids(supportDir)) await killIfDaemon(pid, supportDir);
    await rm(supportDir, { recursive: true, force: true }).catch(() => {});
  };

  const deadline = Date.now() + 120_000;
  let port: number | undefined;
  while (Date.now() < deadline) {
    const hostLine = lines.map((line) => /^picky-host listening on 127\.0\.0\.1:(\d+)$/.exec(line)).find(Boolean);
    const primaryReady = lines.some((line) => /^picky-agentd listening on 127\.0\.0\.1:\d+$/.test(line));
    if (hostLine && primaryReady) { port = Number(hostLine[1]); break; }
    if (child.exitCode !== null) {
      await stop();
      throw new Error(`the Host exited (${child.exitCode}) before it was ready\n${stderr.join("")}`);
    }
    await delay(50);
  }
  if (port === undefined) {
    await stop();
    throw new Error(`the Host did not become ready (saw ${lines.slice(-5).join(" | ")})\n${stderr.join("")}`);
  }
  const hostPort = port;
  return {
    pid: child.pid as number,
    output: () => `${lines.join("\n")}\n${buffer}`,
    terminate: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise<void>((done) => child.once("exit", () => done()));
      await terminate("host", child, supportDir);
      await Promise.race([exited, delay(20_000)]);
    },
    exited,
    port: hostPort,
    supportDir,
    token,
    open: async (path = "") => {
      const peer = await Peer.open(`ws://127.0.0.1:${hostPort}${path}`, token);
      peers.push(peer);
      return peer;
    },
    stop,
  };
}

/** The owner an `asyncControlContext` frame describes. */
function asyncOwner(frame: Frame): AsyncOwner {
  const { daemonInstanceId, runtimeInstanceId, workRevision, controlGeneration, releasesRuntime, archiveIntentId } = frame;
  if (typeof daemonInstanceId !== "string" || typeof runtimeInstanceId !== "string" || typeof workRevision !== "number" || typeof controlGeneration !== "number") {
    throw new Error(`not an async control context: ${JSON.stringify(frame).slice(0, 200)}`);
  }
  return { daemonInstanceId, runtimeInstanceId, workRevision, controlGeneration, ...(typeof releasesRuntime === "boolean" ? { releasesRuntime } : {}), ...(typeof archiveIntentId === "string" ? { archiveIntentId } : {}) };
}

/** The context packet a client sends with a creation command. */
export function contextPacket(id: string, cwd: string): Record<string, unknown> {
  return { id, source: "text", capturedAt: new Date().toISOString(), cwd, screenshots: [], inkMarks: [], warnings: [] };
}

/**
 * A folder no Pickle can work in, on any system: its parent is a file. (The child of a new Pickle makes a folder that is not there yet, and
 * a user may make one at the root of a Windows drive, where `/nonexistent` is.)
 */
export async function folderNobodyCanMake(inside: string): Promise<string> {
  const file = join(inside, "a-file");
  await writeFile(file, "");
  return join(file, "folder");
}

function registryPids(supportDir: string): number[] {
  try {
    const parsed = JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as { primary?: { pid: number }; children?: Array<{ pid: number }> };
    return [...(parsed.primary ? [parsed.primary.pid] : []), ...(parsed.children ?? []).map((entry) => entry.pid)];
  } catch {
    return [];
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
