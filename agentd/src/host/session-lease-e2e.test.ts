/**
 * The write lease with real processes (step 2c-2b-2, mock runtime): a Host, its primary, and Pickle children. A session with a
 * child home (`sessions/<id>/`) is never run by the primary; the Host lends the lease to a child it starts for a runtime
 * command and takes it back when the child's process is gone.
 *
 * Everything is throwaway: free ports, a temporary support directory, `PICKY_AGENTD_PARENT_PID` set to this test process.
 * It never touches the user's Picky (17631, 17640) or its support folder.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasQuiescentReleasedAsyncOwner } from "../domain/session-supervisor-projection-policy.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { PickyAgentSession } from "../protocol.js";
import { SessionStore } from "../session-store.js";
import { isPidAlive } from "./process.js";
import { registryPath } from "./registry.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const token = randomBytes(24).toString("base64url");
const SESSION_ID = "pickle-1";

type Frame = Record<string, unknown> & { type: string };

let supportDir: string;
let configuredPort: number;
let host: ChildProcess | undefined;
let mockAsyncTracking = false;
const peers: Peer[] = [];

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-session-lease-e2e-"));
  configuredPort = await freePort();
  mockAsyncTracking = false;
});

afterEach(async () => {
  for (const peer of peers.splice(0)) peer.close();
  host?.kill("SIGKILL");
  host = undefined;
  // Daemons outlive a killed Host on purpose, so reap them by the pids the Host recorded.
  for (const pid of registryPids()) killIfDaemon(pid);
  await rm(supportDir, { recursive: true, force: true }).catch(() => {});
});

/** What an earlier app run's child left on disk: the session's own folder and file, with no child running. */
async function seedChildSession(id: string, overrides: Partial<PickyAgentSession> = {}): Promise<void> {
  const now = "2026-05-01T00:00:00.000Z";
  await new SessionStore(supportDir, { scopeSessionId: id }).save({
    id, revision: 0, title: "Earlier run", status: "completed", cwd: supportDir, createdAt: now, updatedAt: "2026-05-01T00:00:10.000Z",
    logs: ["manual pickle: waiting for first instruction", `manual pickle cwd: ${supportDir}`], tools: [], artifacts: [], changedFiles: [],
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...overrides,
  });
}

/** A client registered the way the app is: projections, and the app capability renames need. */
async function connectClient(hostPort: number): Promise<Peer> {
  const client = await Peer.open(`ws://127.0.0.1:${hostPort}`);
  await client.request({ type: "registerAppCapabilities", capabilities: ["pickleBridge", "sessionProjectionV2"], profile: "core" }, 60_000);
  return client;
}

/** The pid of the one child the Host runs (the Host started it for a creation command). */
async function runningChildPid(control: Peer): Promise<number> {
  const [child] = await children(control);
  return (await Peer.open(`ws://127.0.0.1:${child!.port}`)).hello.instance?.pid as number;
}

async function children(control: Peer): Promise<Array<{ sessionId: string; generation: number; port: number }>> {
  return (await control.request({ type: "listPickleDaemons" })).children as Array<{ sessionId: string; generation: number; port: number }>;
}

/**
 * The mock runtime cannot resume a saved Pi session, so a follow-up the child receives is refused with `runtimeUnavailable`.
 * Only a daemon that holds the session's runtime answers that way: the primary refuses a child session with its own code
 * (`session_runs_in_child`), and a primary that does not know the session says `Unknown session`.
 */
const CHILD_REFUSES_RESUME = "runtimeUnavailable";

describe("a child session the primary holds the lease of", () => {
  it("gets a child for a follow-up, and the reply comes from that child, not from the primary", async () => {
    await seedChildSession(SESSION_ID, { cwd: supportDir });
    const hostPort = await startHost();
    const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
    const client = await connectClient(hostPort);
    expect(await children(control)).toEqual([]);
    const primaryOwner = await client.daemonInstanceId();

    const reply = await client.requestRaw({ type: "followUp", sessionId: SESSION_ID, text: "are you back?" }, 120_000);

    expect(reply).toMatchObject({ type: "error", code: CHILD_REFUSES_RESUME });
    expect(await children(control)).toMatchObject([{ sessionId: SESSION_ID, generation: 1 }]);
    // The session's owner is the child now: another daemon instance answers for it.
    expect(await client.daemonInstanceId()).not.toBe(primaryOwner);
    expect(registryChildSessions()).toEqual({ [SESSION_ID]: { cwd: supportDir } });

    // The child's process goes: the primary takes the lease back and answers a record command with no new child.
    const [child] = await children(control);
    expect(await control.request({ type: "releasePickleDaemon", sessionId: SESSION_ID, generation: child!.generation }, 60_000)).toMatchObject({ type: "pickleDaemonReleased" });
    expect(await client.daemonInstanceId()).toBe(primaryOwner);
    expect(await children(control)).toEqual([]);
  }, 300_000);

  it("answers a read mark, a notification toggle, a rename, and a git summary without starting a child", async () => {
    await seedChildSession(SESSION_ID, { cwd: supportDir });
    const hostPort = await startHost();
    const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
    const client = await connectClient(hostPort);

    await client.request({ type: "markSessionRead", sessionId: SESSION_ID });
    await client.request({ type: "setNotifyMainOnCompletion", sessionId: SESSION_ID, enabled: true });
    await client.request({ type: "renameSession", sessionId: SESSION_ID, title: "A name from the primary" });
    await client.request({ type: "getSessionGitSummary", sessionId: SESSION_ID, requestId: "git-1" });
    // A runtime-assuming request that reaches the primary ends clearly, without a child: an abort with nothing to stop succeeds.
    await client.request({ type: "abort", sessionId: SESSION_ID, scope: "response" });
    await expect(client.request({ type: "answerExtensionUi", sessionId: SESSION_ID, requestId: "q1", value: "yes" })).rejects.toThrow(/expired/);

    expect(await children(control)).toEqual([]);
    expect(readSession()).toMatchObject({ title: "A name from the primary", notifyMainOnCompletion: true });
    // Written in place: no flat copy beside the child's file.
    expect(existsSync(join(supportDir, "sessions", `${SESSION_ID}.json`))).toBe(false);
  }, 300_000);

  it("restores the way the app does: context, unarchive, context, with the second context from the new child", async () => {
    // Archived just now: an older archive would be purged at the primary's startup.
    await seedChildSession(SESSION_ID, { archived: true, archivedAt: new Date().toISOString() });
    const hostPort = await startHost();
    const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
    const client = await connectClient(hostPort);

    const before = await client.daemonInstanceId();
    await client.request({ type: "setSessionArchived", sessionId: SESSION_ID, archived: false }, 120_000);
    const afterRestore = await client.daemonInstanceId();
    const afterAgain = await client.daemonInstanceId();

    expect(afterRestore).not.toBe(before);
    expect(afterAgain).toBe(afterRestore);
    expect(await children(control)).toMatchObject([{ sessionId: SESSION_ID, generation: 1 }]);
    expect(readSession()).toMatchObject({ archived: false });
  }, 300_000);

  it("deletes a released child Pickle through the primary, and its folder is gone", async () => {
    mockAsyncTracking = true;
    const hostPort = await startHost();
    const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
    // The Host starts the child for the creation command; it archives the tracked Pickle and releases itself (`commitRuntimeRelease`).
    const client = await connectClient(hostPort);
    await client.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: context("context-1") }, 120_000);
    const childPid = await runningChildPid(control);
    const prepared = await client.asyncCommand(await client.asyncContext(), "prepareSessionArchive", { archiveIntentId: "intent-1" });
    await client.asyncCommand(await client.asyncContext(), "executeSessionArchive", { archiveIntentId: "intent-1", preparationId: prepared.preparationId, mode: "continue" });
    const released = await client.asyncCommand(await client.asyncContext(), "prepareRuntimeRelease", { archiveIntentId: "intent-1" });
    const approval = released.releaseApproval as { releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string };
    expect((await client.request({ type: "commitRuntimeRelease", sessionId: SESSION_ID, ...approval }, 60_000)).type).toBe("ack");
    expect(isPidAlive(childPid)).toBe(false);

    // The lease went back to the primary, which reloaded the released archive and kept its release evidence.
    expect(hasQuiescentReleasedAsyncOwner(readSession() as unknown as PickyAgentSession)).toBe(true);
    await client.request({ type: "getSessionGitSummary", sessionId: SESSION_ID, requestId: "git-1" });
    expect(await children(control)).toEqual([]);

    await client.request({ type: "deleteSession", sessionId: SESSION_ID }, 60_000);
    expect(existsSync(join(supportDir, "sessions", SESSION_ID))).toBe(false);
    expect(await children(control)).toEqual([]);
    // It stays deleted for the primary, so a restart cannot bring it back.
    await expect(client.request({ type: "getSessionGitSummary", sessionId: SESSION_ID, requestId: "git-2" })).rejects.toThrow(/Unknown session/);
  }, 300_000);

  it("deletes a Pickle whose child is running: the child is stopped, the primary forgets the session, and the folder is gone", async () => {
    const hostPort = await startHost();
    const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
    const client = await connectClient(hostPort);
    await client.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: context("context-1") }, 120_000);
    const childPid = await runningChildPid(control);
    await client.request({ type: "setSessionArchived", sessionId: SESSION_ID, archived: true });
    await client.request({ type: "deleteSession", sessionId: SESSION_ID }, 60_000);

    await control.waitFor((frame) => frame.type === "pickleDaemonExited" && frame.sessionId === SESSION_ID, 0, 30_000);
    expect(isPidAlive(childPid)).toBe(false);
    // The lease returned to the primary, which found no file and dropped what it remembered.
    await waitUntil(() => !existsSync(join(supportDir, "sessions", SESSION_ID)));
    await expect(client.request({ type: "getSessionGitSummary", sessionId: SESSION_ID, requestId: "git-1" })).rejects.toThrow(/Unknown session/);
    expect(await children(control)).toEqual([]);
  }, 300_000);

  it("gives the lease back after a Host restart for a child that died while no Host watched, even when the registry never recorded the session", async () => {
    await seedChildSession(SESSION_ID, { cwd: supportDir });
    const firstPort = await startHost();
    const control = await Peer.open(`ws://127.0.0.1:${firstPort}/host`);
    const client = await connectClient(firstPort);
    await client.requestRaw({ type: "followUp", sessionId: SESSION_ID, text: "start a child" }, 120_000);
    const [child] = await children(control);
    const childPid = (await Peer.open(`ws://127.0.0.1:${child!.port}`)).hello.instance?.pid as number;

    // The Host dies (daemons stay up), then the child dies while no Host watches: the primary still has the session lent.
    // A child that never became ready is not in the registry's list, so the registry cannot be what returns the lease.
    const dyingHost = host!;
    dyingHost.kill("SIGKILL");
    await new Promise<void>((done) => { if (dyingHost.exitCode !== null) done(); else dyingHost.once("exit", () => done()); });
    process.kill(childPid, "SIGKILL");
    await waitUntil(() => !isPidAlive(childPid));
    const registry = JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as Record<string, unknown>;
    delete registry.childSessions;
    writeFileSync(registryPath(supportDir), JSON.stringify(registry));
    for (const peer of peers.splice(0)) peer.close();

    const secondPort = await startHost();
    const second = await connectClient(secondPort);
    const secondControl = await Peer.open(`ws://127.0.0.1:${secondPort}/host`);
    // A write the primary refuses while the lease is lent: it works once the new Host gave the lease back.
    await second.request({ type: "setNotifyMainOnCompletion", sessionId: SESSION_ID, enabled: true }, 120_000);
    expect(readSession()).toMatchObject({ notifyMainOnCompletion: true });
    expect(await children(secondControl)).toEqual([]);
  }, 300_000);

  it("takes in a Pickle its child created after the primary started: it is listed and its toggles work after the child's release", async () => {
    const hostPort = await startHost();
    const control = await Peer.open(`ws://127.0.0.1:${hostPort}/host`);
    const client = await connectClient(hostPort);
    await client.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: context("context-1") }, 120_000);
    const [started] = await children(control);
    // The primary never knew this session. Its child goes away: the lease returns and the primary loads the file.
    await control.request({ type: "releasePickleDaemon", sessionId: SESSION_ID, generation: started!.generation }, 60_000);

    await client.request({ type: "setNotifyMainOnCompletion", sessionId: SESSION_ID, enabled: true });
    expect(readSession()).toMatchObject({ notifyMainOnCompletion: true });
    expect(await children(control)).toEqual([]);
  }, 300_000);
});

/* ------------------------------------------------------------------ */

function readSession(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(supportDir, "sessions", SESSION_ID, `${SESSION_ID}.json`), "utf8")) as Record<string, unknown>;
}

function registryChildSessions(): Record<string, { cwd: string }> | undefined {
  return (JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as { childSessions?: Record<string, { cwd: string }> }).childSessions;
}

async function waitUntil(predicate: () => boolean, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for a condition");
    await delay(50);
  }
}

function context(id: string): Record<string, unknown> {
  return { id, source: "text", capturedAt: new Date().toISOString(), cwd: supportDir, screenshots: [], inkMarks: [], warnings: [] };
}


interface AsyncOwner { daemonInstanceId: string; runtimeInstanceId: string; workRevision: number; controlGeneration: number }

/** A WebSocket peer that records every frame it receives. */
class Peer {
  readonly frames: Frame[] = [];
  hello!: Frame & { instance?: { pid: number } };

  private constructor(private readonly socket: WebSocket) {}

  /**
   * Connects as a client does: a Host that has printed its primary's line may still be adopting it after a restart, and it
   * refuses a session connection with 503 until it is done, so a refused connection is tried again (30 s at most).
   */
  static async open(url: string): Promise<Peer> {
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        return await Peer.openOnce(url);
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("503") || Date.now() > deadline) throw error;
        await delay(100);
      }
    }
  }

  private static async openOnce(url: string): Promise<Peer> {
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
    const peer = new Peer(socket);
    socket.on("message", (data) => peer.frames.push(JSON.parse(data.toString()) as Frame));
    await new Promise<void>((done, fail) => { socket.once("open", () => done()); socket.once("error", fail); });
    peers.push(peer);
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

  /** Like `request`, but an `error` is returned instead of thrown. */
  async requestRaw(command: Record<string, unknown>, timeoutMs = 60_000): Promise<Frame> {
    const from = this.frames.length;
    const id = this.fire(command);
    return this.waitFor((frame) => frame.commandId === id, from, timeoutMs);
  }

  /** Which daemon instance answers for the session now (the id the app compares owners by). */
  async daemonInstanceId(): Promise<string> {
    return (await this.asyncContext() as unknown as { daemonInstanceId: string }).daemonInstanceId;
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

async function startHost(): Promise<number> {
  const child = spawn("node", ["--import", "tsx", join(packageRoot, "src", "host", "index.ts")], {
    cwd: packageRoot,
    env: {
      ...process.env,
      NODE_ENV: "development",
      PICKY_AGENTD_RUNTIME: "mock",
      ...(mockAsyncTracking ? { PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1" } : {}),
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
