/**
 * Releasing a Pickle's child with real processes (mock runtime with async tracking): a Host, a primary,
 * and one Pickle child. A child with writes in flight gets `commitRuntimeRelease` through the Host's
 * session endpoint, or a SIGTERM, and the session file must hold the last write once the process is gone.
 *
 * The writes in flight are hundreds of renames sent without waiting for their acks: the child saves
 * them one after another, so a few hundred milliseconds of writes are still queued when it is told to go.
 *
 * Everything is throwaway: free ports, a temporary support directory, `PICKY_AGENTD_PARENT_PID` set to
 * this test process. It never touches the user's Picky (17631, 17640) or its support folder.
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
const WRITES = 300;

type Frame = Record<string, unknown> & { type: string };

let supportDir: string;
let configuredPort: number;
let host: ChildProcess | undefined;
const peers: Peer[] = [];

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-release-commit-e2e-"));
  configuredPort = await freePort();
});

afterEach(async () => {
  for (const peer of peers.splice(0)) peer.close();
  host?.kill("SIGKILL");
  host = undefined;
  for (const pid of registryPids()) killIfDaemon(pid);
  await rm(supportDir, { recursive: true, force: true }).catch(() => {});
});

describe("releasing a Pickle's child with writes in flight", () => {
  it("acks a committed release only after the child's process is gone, and the last write is on disk", async () => {
    const hostPort = await startHost();
    const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
    const client = await Peer.open(`ws://127.0.0.1:${hostPort}`);
    // Registered the way the app does: the Host holds a session's commands until its child has reported the session, and
    // the child reports it to a client that asked for projections. Renames need the app's capability.
    await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"] });
    // The Host starts the Pickle's child for the creation command; nobody spawns it.
    await client.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: context("context-1") }, 120_000);
    const childPid = await runningChildPid(control);
    expect(isPidAlive(childPid)).toBe(true);

    // Archive the tracked Pickle and have the child approve its own release, as the app does.
    const owner = await client.asyncContext();
    expect(owner.releasesRuntime).toBe(true); // the app releases a runtime only when its owner says it does
    const prepared = await client.asyncCommand(owner, "prepareSessionArchive", { archiveIntentId: "intent-1" });
    const archived = await client.asyncCommand(await client.asyncContext(), "executeSessionArchive", { archiveIntentId: "intent-1", preparationId: prepared.preparationId, mode: "continue" });
    expect(archived.outcome).toBe("settled");
    const released = await client.asyncCommand(await client.asyncContext(), "prepareRuntimeRelease", { archiveIntentId: "intent-1" });
    expect(released.outcome).toBe("settled");
    const approval = released.releaseApproval as { releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string };

    // Writes in flight, and right behind them the commit, on the same connection.
    for (let index = 0; index < WRITES; index += 1) client.fire({ type: "renameSession", sessionId: SESSION_ID, title: `title-${index}` });
    const commitId = client.fire({ type: "commitRuntimeRelease", sessionId: SESSION_ID, releaseToken: approval.releaseToken, daemonInstanceId: approval.daemonInstanceId, runtimeInstanceId: approval.runtimeInstanceId });
    const reply = await client.waitFor((frame) => frame.commandId === commitId, 0, 60_000);
    expect(reply.type).toBe("ack");
    // The Host held the ack back until the process was gone.
    expect(isPidAlive(childPid)).toBe(false);
    const stored = readSession();
    expect(stored.title).toBe(`title-${WRITES - 1}`);
    expect(stored.archived).toBe(true);
    expect((stored.asyncControl as { releasePrepared?: { releaseToken: string } }).releasePrepared?.releaseToken).toBe(approval.releaseToken);

    // The child left by itself, not because the Host stopped it.
    expect(await control.waitFor((frame) => frame.type === "pickleDaemonExited" && frame.sessionId === SESSION_ID, 0, 30_000)).toMatchObject({ generation: 1, exitCode: 0, requested: false });
    // The app still releases it for its bookkeeping, and that answers at once.
    expect(await control.request({ type: "releasePickleDaemon", sessionId: SESSION_ID, generation: 1 }, 5_000)).toMatchObject({ type: "pickleDaemonReleased", generation: 1 });
  }, 300_000);

  it("rejects a release commit that does not match the approval, and the child keeps running", async () => {
    const hostPort = await startHost();
    const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
    const client = await Peer.open(`ws://127.0.0.1:${hostPort}`);
    await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"] });
    await client.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: context("context-1") }, 120_000);
    const childPid = await runningChildPid(control);
    const prepared = await client.asyncCommand(await client.asyncContext(), "prepareSessionArchive", { archiveIntentId: "intent-1" });
    await client.asyncCommand(await client.asyncContext(), "executeSessionArchive", { archiveIntentId: "intent-1", preparationId: prepared.preparationId, mode: "continue" });
    const released = await client.asyncCommand(await client.asyncContext(), "prepareRuntimeRelease", { archiveIntentId: "intent-1" });
    const approval = released.releaseApproval as { releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string };

    await expect(client.request({ type: "commitRuntimeRelease", sessionId: SESSION_ID, releaseToken: "not-the-token", daemonInstanceId: approval.daemonInstanceId, runtimeInstanceId: approval.runtimeInstanceId }, 30_000)).rejects.toThrow(/token/);
    await expect(client.request({ type: "commitRuntimeRelease", sessionId: SESSION_ID, releaseToken: approval.releaseToken, daemonInstanceId: "an-older-daemon", runtimeInstanceId: approval.runtimeInstanceId }, 30_000)).rejects.toThrow(/daemon instance/);
    await new Promise((done) => setTimeout(done, 500));
    expect(isPidAlive(childPid)).toBe(true);
    // The right request still works.
    expect((await client.request({ type: "commitRuntimeRelease", sessionId: SESSION_ID, ...approval }, 60_000)).type).toBe("ack");
    expect(isPidAlive(childPid)).toBe(false);
  }, 300_000);

  it("holds a command that arrives while the child commits its release, then runs it on a new child, not the one that is leaving", async () => {
    const hostPort = await startHost();
    const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
    const client = await Peer.open(`ws://127.0.0.1:${hostPort}`);
    const other = await Peer.open(`ws://127.0.0.1:${hostPort}`);
    await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"] });
    await other.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"] });
    await client.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: context("context-1") }, 120_000);
    const childPid = await runningChildPid(control);
    const approval = await archiveAndApproveRelease(client);

    // Writes queued ahead of the commit keep the child busy, so it acks well after the Host forwarded the commit.
    for (let index = 0; index < WRITES; index += 1) client.fire({ type: "renameSession", sessionId: SESSION_ID, title: `title-${index}` });
    const commitId = client.fire({ type: "commitRuntimeRelease", sessionId: SESSION_ID, ...approval });
    await delay(100);
    // The CLI's restore, sent by another client while the child is disposing its runtime.
    const restored = await other.requestRaw({ type: "setPickleArchived", sessionId: SESSION_ID, archived: false }, 120_000);
    expect((await client.waitFor((frame) => frame.commandId === commitId, 0, 60_000)).type).toBe("ack");
    expect(isPidAlive(childPid)).toBe(false);
    // The restore was not refused by the child that was leaving: it waited for the exit and ran on a new child. The mock runtime
    // cannot resume a released tracked Pickle (see cli-pickle-archive-e2e), so that new child answers with its own reason.
    expect(restored).toMatchObject({ type: "error", message: "Fresh async runtime owner unavailable; retained for reconciliation" });
    expect(readSession().archived).toBe(true);
    const listed = (await control.request({ type: "listPickleDaemons" })).children as Array<{ generation: number }>;
    expect(listed.map((entry) => entry.generation)).toEqual([2]);
  }, 300_000);

  it("keeps commands going to the child when its release commit is rejected", async () => {
    const hostPort = await startHost();
    const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
    const client = await Peer.open(`ws://127.0.0.1:${hostPort}`);
    const other = await Peer.open(`ws://127.0.0.1:${hostPort}`);
    await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"] });
    await other.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"] });
    await client.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: context("context-1") }, 120_000);
    const childPid = await runningChildPid(control);
    const approval = await archiveAndApproveRelease(client);

    await expect(client.request({ type: "commitRuntimeRelease", sessionId: SESSION_ID, ...approval, releaseToken: "not-the-token" }, 30_000)).rejects.toThrow();
    // The child refused the commit and lives on, so another client's command is answered by it at once.
    await other.request({ type: "renameSession", sessionId: SESSION_ID, title: "after-rejection" }, 15_000); // throws on an error reply
    expect(isPidAlive(childPid)).toBe(true);
    const listed = (await control.request({ type: "listPickleDaemons" })).children as Array<{ generation: number }>;
    expect(listed.map((entry) => entry.generation)).toEqual([1]);
  }, 300_000);

  it("leaves the last write on disk when a child with a long queue of writes gets a SIGTERM", async () => {
    // Each save takes at least 10 ms, as on a busy CI disk, so the queue outlasts the shutdown's first second of waiting. It is
    // short enough to leave a loaded machine, where a save takes several times longer, well inside the backlog's limit.
    const queued = 120;
    const hostPort = await startHost({ NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${slowRenames(10)}`.trim() });
    const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
    const spawned = await control.request({ type: "spawnPickleDaemon", sessionId: SESSION_ID, cwd: supportDir }, 120_000);
    const child = await Peer.open(`ws://127.0.0.1:${spawned.port as number}`);
    const childPid = child.hello.instance?.pid as number;
    await child.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: context("context-1") });
    await child.request({ type: "registerAppCapabilities", capabilities: ["externalEntry"] });

    let lastId = "";
    for (let index = 0; index < queued; index += 1) lastId = child.fire({ type: "renameSession", sessionId: SESSION_ID, title: `title-${index}` });
    // A child reads one connection's commands in order and answers this one without a write, so its answer says every rename was received.
    await child.request({ type: "getPickle", sessionId: SESSION_ID });
    expect(child.frames.some((frame) => frame.commandId === lastId)).toBe(false); // still queued
    const released = await control.request({ type: "releasePickleDaemon", sessionId: SESSION_ID, generation: 1 }, 60_000);
    expect(released).toMatchObject({ type: "pickleDaemonReleased" });
    expect(isPidAlive(childPid)).toBe(false);
    expect(readSession().title).toBe(`title-${queued - 1}`);
    // The child left by itself: the wait stayed inside the Host's grace.
    expect(await control.waitFor((frame) => frame.type === "pickleDaemonExited" && frame.sessionId === SESSION_ID, 0, 30_000)).toMatchObject({ generation: 1, exitCode: 0, requested: true });
  }, 300_000);
});

/* ------------------------------------------------------------------ */

/** A module for `node --import` that makes every file rename, the last step of a session save, take `ms` longer. */
function slowRenames(ms: number): string {
  const source = `import fs from "node:fs/promises"; import { syncBuiltinESMExports } from "node:module";
const rename = fs.rename; fs.rename = async (...args) => { await new Promise((done) => setTimeout(done, ${ms})); return rename(...args); }; syncBuiltinESMExports();`;
  return `data:text/javascript,${encodeURIComponent(source)}`;
}

function readSession(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(supportDir, "sessions", SESSION_ID, `${SESSION_ID}.json`), "utf8")) as Record<string, unknown>;
}

/** The pid of the one child the Host runs: a Host client cannot spawn one, so this is the child the Host started for a creation. */
async function runningChildPid(control: Peer): Promise<number> {
  const listed = (await control.request({ type: "listPickleDaemons" })).children as Array<{ port: number }>;
  return (await Peer.open(`ws://127.0.0.1:${listed[0]!.port}`)).hello.instance?.pid as number;
}

/** Archives the Pickle the way the app does and returns the child's release approval, which the caller commits. */
async function archiveAndApproveRelease(client: Peer): Promise<{ releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string }> {
  const prepared = await client.asyncCommand(await client.asyncContext(), "prepareSessionArchive", { archiveIntentId: "intent-1" });
  await client.asyncCommand(await client.asyncContext(), "executeSessionArchive", { archiveIntentId: "intent-1", preparationId: prepared.preparationId, mode: "continue" });
  const released = await client.asyncCommand(await client.asyncContext(), "prepareRuntimeRelease", { archiveIntentId: "intent-1" });
  return released.releaseApproval as { releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string };
}

function context(id: string): Record<string, unknown> {
  return { id, source: "text", capturedAt: new Date().toISOString(), cwd: supportDir, screenshots: [], inkMarks: [], warnings: [] };
}


interface AsyncOwner { releasesRuntime?: boolean; daemonInstanceId: string; runtimeInstanceId: string; workRevision: number; controlGeneration: number }

/** A WebSocket peer that records every frame it receives. */
class Peer {
  readonly frames: Frame[] = [];
  hello!: Frame & { instance?: { pid: number } };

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

  /** Sends a command without waiting; returns its id. */
  fire(command: Record<string, unknown>): string {
    const id = `cmd-${randomBytes(6).toString("hex")}`;
    this.socket.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...command }));
    return id;
  }

  /** Resolves with the first frame that carries the command's id (an `ack`, or a Host reply), or throws on its `error`. */
  async request(command: Record<string, unknown>, timeoutMs = 60_000): Promise<Frame> {
    const from = this.frames.length;
    const id = this.fire(command);
    const reply = await this.waitFor((frame) => frame.commandId === id, from, timeoutMs);
    if (reply.type === "error") throw new Error(`${String(command.type)} failed: ${String(reply.message)}`);
    return reply;
  }

  /** Like `request`, but an `error` reply is returned instead of thrown. */
  async requestRaw(command: Record<string, unknown>, timeoutMs = 60_000): Promise<Frame> {
    const from = this.frames.length;
    const id = this.fire(command);
    return await this.waitFor((frame) => frame.commandId === id, from, timeoutMs);
  }

  async asyncContext(): Promise<AsyncOwner> {
    const from = this.frames.length;
    const reply = await this.request({ type: "getAsyncControlContext", sessionId: SESSION_ID });
    return await this.waitFor((frame) => frame.type === "asyncControlContext" && frame.requestId === reply.commandId, from, 30_000) as unknown as AsyncOwner;
  }

  /** Runs one async-control command against the owner the context describes; the result carries the child's outcome. */
  async asyncCommand(owner: AsyncOwner, type: string, fields: Record<string, unknown>): Promise<Record<string, unknown>> {
    const from = this.frames.length;
    const requestId = `${type}-${randomBytes(4).toString("hex")}`;
    await this.request({ type: "asyncTaskCommand", command: { type, requestId, sessionId: SESSION_ID, daemonInstanceId: owner.daemonInstanceId, runtimeInstanceId: owner.runtimeInstanceId, workRevision: owner.workRevision, controlGeneration: owner.controlGeneration, ...fields } });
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

async function startHost(env: Record<string, string> = {}): Promise<number> {
  const child = spawn("node", ["--import", "tsx", join(packageRoot, "src", "host", "index.ts")], {
    cwd: packageRoot,
    env: {
      ...process.env,
      NODE_ENV: "development",
      PICKY_AGENTD_RUNTIME: "mock",
      PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1",
      PICKY_AGENTD_PORT: String(configuredPort),
      PICKY_AGENTD_TOKEN: token,
      PICKY_APP_SUPPORT_DIR: supportDir,
      PICKY_DEFAULT_CWD: supportDir,
      PICKY_MAIN_AGENT_CWD: supportDir,
      PI_CODING_AGENT_DIR: join(supportDir, "pi-agent"),
      PICKY_AGENTD_PARENT_PID: String(process.pid),
      PICKY_APP_RUN_ID: "e2e-app-run",
      ...env,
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
    return [...(parsed.primary ? [parsed.primary.pid] : []), ...(parsed.children ?? []).map((entry) => entry.pid)];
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
