/**
 * The Host's dock layout with real processes (mock runtime): a client that registers `dockLayout` is given the stored
 * layout before the first session frame, hands its own copy over once, and then sees the Host append, keep, and drop
 * Pickles as they appear, are archived, and are deleted. A client that did not register the capability sees none of it.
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
import { dockLayoutPath } from "./dock-layout-store.js";
import { pickleFoldersPath } from "./pickle-folders-store.js";
import { registryPath } from "./registry.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const token = randomBytes(24).toString("base64url");

type Frame = Record<string, unknown> & { type: string };

let supportDir: string;
/** What the app configures for the daemon: the Host listens here. The primary binds a free port, read from its ready line. */
let configuredPort: number;
let primaryPort: number;
let host: ChildProcess | undefined;
const peers: Peer[] = [];

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-dock-layout-e2e-"));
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

const REGISTER_WITH_LAYOUT = { type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "dockLayout"], profile: "core" };

type LayoutEntry = { kind: "session"; id: string } | { kind: "group"; group: { id: string; memberSessionIDs: string[] } };

/** The newest layout this peer was given, top to bottom (a group is `G[members]`). */
function shape(peer: Peer): string[] {
  const latest = peer.frames.filter((frame) => frame.type === "dockLayoutSnapshot").at(-1);
  const entries = (latest?.layout as { entries: LayoutEntry[] } | undefined)?.entries ?? [];
  return entries.map((entry) => (entry.kind === "session" ? entry.id : `${entry.group.id}[${entry.group.memberSessionIDs.join(",")}]`));
}

async function eventually(check: () => void, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await delay(50);
    }
  }
}

describe("Host dock layout with a real primary", () => {
  it("gives the layout before the sessions, takes the seed once, and keeps it in step with the Pickles", async () => {
    const hostPort = await startHost();
    const url = `ws://127.0.0.1:${hostPort}`;

    // Two Pickles exist before anyone registers.
    const creator = await Peer.open(url);
    expect((await creator.request({ type: "createEmptyPickleSession", context: context("first") })).type).toBe("ack");
    expect((await creator.request({ type: "createEmptyPickleSession", context: context("second") })).type).toBe("ack");

    const plain = await Peer.open(url);
    await plain.request({ ...REGISTER_WITH_LAYOUT, capabilities: ["sessionProjectionV2"] }, 60_000);

    const app = await Peer.open(url);
    await app.request(REGISTER_WITH_LAYOUT, 60_000);
    // The ack is the primary's answer; the completion waits for every daemon, so it can arrive after the ack.
    await app.waitFor((frame) => frame.type === "sessionProjectionBootstrapComplete", 0, 60_000);
    const types = app.frames.map((frame) => frame.type);
    const firstSessionFrame = Math.min(...["sessionProjectionSnapshot", "sessionProjectionBootstrapComplete"].map((type) => types.indexOf(type)).filter((index) => index >= 0));
    expect(types.indexOf("dockLayoutSnapshot")).toBeGreaterThan(-1);
    expect(types.indexOf("dockLayoutSnapshot")).toBeLessThan(firstSessionFrame);
    expect(app.frames.find((frame) => frame.type === "dockLayoutSnapshot")).toMatchObject({ revision: 0, seeded: false, layout: { entries: [] } });
    const known = (app.frames.find((frame) => frame.type === "sessionProjectionBootstrapComplete") as Frame).sessionIds as string[];
    expect(known).toHaveLength(2);
    const [firstId, secondId] = known as [string, string];

    // Before the seed, commands are refused.
    await expect(app.request({ type: "createDockGroup", groupId: "G" })).rejects.toThrow(/dockLayoutNotSeeded/);

    // The seed carries the app's own arrangement, and a second offer changes nothing.
    expect((await app.request({ type: "seedDockLayout", layout: { entries: [{ kind: "session", id: secondId }, { kind: "session", id: firstId }] } })).type).toBe("ack");
    expect(shape(app)).toEqual([secondId, firstId]);
    expect((await app.request({ type: "seedDockLayout", layout: { entries: [] } })).type).toBe("ack");
    expect(shape(app)).toEqual([secondId, firstId]);

    // A Pickle made later joins at the bottom.
    const before = app.frames.length;
    await creator.request({ type: "createEmptyPickleSession", context: context("third") });
    const created = await app.waitFor((frame) => frame.type === "sessionProjectionSnapshot" && frame.sessionId !== firstId && frame.sessionId !== secondId, before, 30_000);
    const thirdId = created.sessionId as string;
    await eventually(() => expect(shape(app)).toEqual([secondId, firstId, thirdId]));

    // Group it, then archive and restore it: the Host moves nothing.
    await app.request({ type: "createDockGroup", groupId: "G", name: "Work", memberSessionIds: [thirdId] });
    expect(shape(app)).toEqual([secondId, firstId, `G[${thirdId}]`]);
    expect((await app.request({ type: "setSessionArchived", sessionId: thirdId, archived: true })).type).toBe("ack");
    // A client that registers now completes a bootstrap, which is a complete view: the daemon still lists the archived Pickle.
    const late = await Peer.open(url);
    await late.request({ ...REGISTER_WITH_LAYOUT, capabilities: ["sessionProjectionV2"] }, 60_000);
    expect(((await late.waitFor((frame) => frame.type === "sessionProjectionBootstrapComplete", 0, 60_000)).sessionIds as string[]).sort()).toEqual([firstId, secondId, thirdId].sort());
    expect((await app.request({ type: "seedDockLayout", layout: { entries: [] } })).type).toBe("ack");
    expect(shape(app)).toEqual([secondId, firstId, `G[${thirdId}]`]);
    expect((await app.request({ type: "setSessionArchived", sessionId: thirdId, archived: false })).type).toBe("ack");
    expect((await app.request({ type: "seedDockLayout", layout: { entries: [] } })).type).toBe("ack");
    expect(shape(app)).toEqual([secondId, firstId, `G[${thirdId}]`]);

    // A move that names a neighbour lands next to it.
    await app.request({ type: "moveDockGroup", groupId: "G", placement: { kind: "before", anchorId: firstId } });
    expect(shape(app)).toEqual([secondId, `G[${thirdId}]`, firstId]);

    // Deleting a Pickle for good takes it out of the layout at the daemon's ack.
    expect((await app.request({ type: "setSessionArchived", sessionId: firstId, archived: true })).type).toBe("ack");
    expect((await app.request({ type: "deleteSession", sessionId: firstId })).type).toBe("ack");
    await eventually(() => expect(shape(app)).toEqual([secondId, `G[${thirdId}]`]));

    // The file holds what the app saw, seeded; a client that did not register the capability saw none of it.
    const stored = JSON.parse(readFileSync(dockLayoutPath(supportDir), "utf8")) as { version: number; seeded: boolean; revision: number };
    expect(stored).toMatchObject({ version: 1, seeded: true });
    expect(stored.revision).toBe(app.frames.filter((frame) => frame.type === "dockLayoutSnapshot").at(-1)?.revision);
    expect(plain.frames.some((frame) => frame.type === "dockLayoutSnapshot")).toBe(false);
  }, 300_000);
});

describe("Host Pickle folders with a real primary", () => {
  it("gives the folders before the sessions, takes the seed once, and keeps every client's copy in step", async () => {
    const hostPort = await startHost();
    const url = `ws://127.0.0.1:${hostPort}`;
    const creator = await Peer.open(url);
    expect((await creator.request({ type: "createEmptyPickleSession", context: context("first") })).type).toBe("ack");

    const app = await Peer.open(url);
    await app.request({ ...REGISTER_WITH_LAYOUT, capabilities: ["sessionProjectionV2", "dockLayout", "pickleFolders"] }, 60_000);
    // The Pickle lives in its own child, whose snapshot comes over another upstream link and can arrive after the
    // registration's ack; the folders must still come before it.
    await eventually(() => expect(app.frames.some((frame) => frame.type === "sessionProjectionSnapshot")).toBe(true));
    const types = app.frames.map((frame) => frame.type);
    expect(types.indexOf("pickleFoldersSnapshot")).toBeGreaterThan(-1);
    expect(types.indexOf("pickleFoldersSnapshot")).toBeLessThan(types.indexOf("sessionProjectionSnapshot"));
    expect(app.frames.find((frame) => frame.type === "pickleFoldersSnapshot")).toMatchObject({ revision: 0, seeded: false, pinned: [], recent: [] });
    await expect(app.request({ type: "recordPickleFolder", cwd: "/tmp/early" })).rejects.toThrow(/pickleFoldersNotSeeded/);

    const phone = await Peer.open(url);
    await phone.request({ ...REGISTER_WITH_LAYOUT, capabilities: ["sessionProjectionV2", "pickleFolders"] }, 60_000);

    expect((await app.request({ type: "seedPickleFolders", pinned: ["/work/picky"], recent: ["/work/scratch"] })).type).toBe("ack");
    expect((await app.request({ type: "seedPickleFolders", pinned: [], recent: [] })).type).toBe("ack");
    expect((await app.request({ type: "recordPickleFolder", cwd: "/work/site/" })).type).toBe("ack");
    expect((await app.request({ type: "pinPickleFolder", cwd: "/work/scratch" })).type).toBe("ack");
    const latest = (peer: Peer): { pinned: string[]; recent: string[] } => {
      const frame = peer.frames.filter((item) => item.type === "pickleFoldersSnapshot").at(-1) as Frame;
      return { pinned: frame.pinned as string[], recent: frame.recent as string[] };
    };
    await eventually(() => expect(latest(phone)).toEqual({ pinned: ["/work/picky", "/work/scratch"], recent: ["/work/site"] }));
    expect(latest(app)).toEqual(latest(phone));

    const stored = JSON.parse(readFileSync(pickleFoldersPath(supportDir), "utf8")) as { version: number; seeded: boolean; folders: { pinned: string[] } };
    expect(stored).toMatchObject({ version: 1, seeded: true, folders: { pinned: ["/work/picky", "/work/scratch"] } });
  }, 300_000);
});

function context(id: string): Record<string, unknown> {
  return { id, source: "text", capturedAt: new Date().toISOString(), cwd: supportDir, screenshots: [], inkMarks: [], warnings: [] };
}

/** A WebSocket peer that records every frame it receives. */
class Peer {
  readonly frames: Frame[] = [];
  hello!: Frame;
  closeCode?: number;

  private constructor(private readonly socket: WebSocket) {}

  static async open(url: string): Promise<Peer> {
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
    const peer = new Peer(socket);
    peers.push(peer);
    socket.on("message", (data) => peer.frames.push(JSON.parse(data.toString()) as Frame));
    socket.on("close", (code) => { peer.closeCode = code; });
    await new Promise<void>((done, fail) => { socket.once("open", () => done()); socket.once("error", fail); });
    peer.hello = await peer.waitFor((frame) => frame.type === "hello", 0, 60_000);
    return peer;
  }

  /** Sends a command and resolves with its `ack`, or throws on its `error`. A dock layout command is answered by a snapshot first, then the ack. */
  async request(command: Record<string, unknown>, timeoutMs = 60_000): Promise<Frame> {
    const id = `cmd-${randomBytes(6).toString("hex")}`;
    const from = this.frames.length;
    this.socket.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...command }));
    const reply = await this.waitFor((frame) => frame.commandId === id && (frame.type === "ack" || frame.type === "error"), from, timeoutMs);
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

async function startHost(options: { whileStarting?: (hostPort: number) => Promise<void> } = {}): Promise<number> {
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
  let probed = false;
  while (Date.now() < deadline && !(hostPort !== undefined && primaryReady)) {
    hostPort ??= portFromLines(lines, /^picky-host listening on 127\.0\.0\.1:(\d+)$/);
    if (hostPort !== undefined && !probed && options.whileStarting) {
      // The Host prints its own address before the primary is up: this is the window to probe.
      probed = true;
      await options.whileStarting(hostPort);
    }
    const seenPrimary = portFromLines(lines, /^picky-agentd listening on 127\.0\.0\.1:(\d+)$/);
    primaryReady = seenPrimary !== undefined;
    primaryPort = seenPrimary ?? primaryPort;
    if (child.exitCode !== null) throw new Error(`the Host exited (${child.exitCode}) before it was ready\n${stderr.join("")}`);
    await delay(50);
  }
  if (hostPort === undefined || !primaryReady) throw new Error(`the Host did not become ready (saw ${lines.slice(-5).join(" | ")})\n${stderr.join("")}`);
  // Clients keep connecting where they always did, and the primary is somewhere else.
  expect(hostPort).toBe(configuredPort);
  expect(primaryPort).not.toBe(configuredPort);
  return hostPort;
}

function portFromLines(lines: readonly string[], pattern: RegExp): number | undefined {
  const match = lines.map((line) => pattern.exec(line)).find(Boolean);
  return match ? Number(match[1]) : undefined;
}

/** The HTTP status a WebSocket upgrade on the Host gets: 101 when it is accepted. */
function upgradeStatus(hostPort: number, path: string): Promise<number> {
  return new Promise((resolveStatus) => {
    const socket = new WebSocket(`ws://127.0.0.1:${hostPort}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    socket.once("open", () => { socket.terminate(); resolveStatus(101); });
    socket.once("unexpected-response", (_request, response) => { socket.terminate(); resolveStatus(response.statusCode ?? 0); });
    socket.once("error", () => resolveStatus(-1));
  });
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
