/**
 * The Host with real processes (mock runtime): it starts the primary, spawns and releases a Pickle
 * child on request, survives a `kill -9` with the daemons still running, adopts them again in a new
 * Host, and takes everything down on SIGTERM.
 *
 * Everything is throwaway: free ports, a temporary support directory, `PICKY_AGENTD_PARENT_PID` set
 * to this test process. It never touches the user's Picky (17631, 17640) or its support folder.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { isPidAlive } from "./process.js";
import { HostEventEnvelopeSchema, type HostEventEnvelope } from "./protocol.js";
import { registryPath } from "./registry.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const token = randomBytes(24).toString("base64url");

let supportDir: string;
/** What the app configures for the daemon: the Host listens here, the primary binds a free port of its own. */
let configuredPort: number;
const hosts: HostProcess[] = [];
const clients: HostClient[] = [];
const trackedPids = new Set<number>();

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-host-e2e-"));
  configuredPort = await freePort();
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const host of hosts.splice(0)) host.child.kill("SIGKILL");
  // The daemons outlive a killed Host on purpose, so reap them by pid.
  for (const pid of registryPids()) trackedPids.add(pid);
  for (const pid of trackedPids) killIfDaemon(pid);
  trackedPids.clear();
  await rm(supportDir, { recursive: true, force: true }).catch(() => {});
});

describe("Host with real daemons", () => {
  it("spawns and releases a child, survives a kill -9, adopts both daemons, and shuts everything down", async () => {
    // 1. Start: the Host announces itself before the primary's ready line.
    const first = startHost();
    const firstHostPort = await first.hostPort;
    expect(firstHostPort).toBe(configuredPort);
    const primaryPort = await first.primaryPort();
    expect(primaryPort).not.toBe(configuredPort);
    const primaryReady = first.lines.indexOf(`picky-agentd listening on 127.0.0.1:${primaryPort}`);
    expect(first.lines.indexOf(`picky-host listening on 127.0.0.1:${firstHostPort}`)).toBeLessThan(primaryReady);
    const client = await connectHost(firstHostPort);
    expect(client.hello).toMatchObject({ type: "hello", serverName: "picky-host" });

    // 2. Spawn a child: the Host consumes its ready line, and its hello names the process.
    const spawned = await client.request({ type: "spawnPickleDaemon", sessionId: "pickle-1", cwd: supportDir });
    expect(spawned).toMatchObject({ type: "pickleDaemonSpawned", sessionId: "pickle-1", generation: 1 });
    const childPort = spawned.type === "pickleDaemonSpawned" ? spawned.port : 0;
    const childInstance = await readDaemonInstance(childPort);
    expect(childInstance).toMatchObject({ mode: "child", sessionId: "pickle-1" });
    const childPid = childInstance?.pid ?? 0;
    trackedPids.add(childPid);
    expect(isPidAlive(childPid)).toBe(true);
    expect(first.lines).not.toContain(`picky-agentd listening on 127.0.0.1:${childPort}`);

    const file = registryPath(supportDir);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const recorded = JSON.parse(readFileSync(file, "utf8")) as { primary: { pid: number; port: number }; children: Array<{ pid: number; port: number; generation: number }> };
    expect(recorded.primary.port).toBe(primaryPort);
    expect(recorded.children).toMatchObject([{ pid: childPid, port: childPort, generation: 1 }]);
    const primaryPid = recorded.primary.pid;
    trackedPids.add(primaryPid);
    expect(readFileSync(file, "utf8")).not.toContain(token);

    // 3. Release: the answer comes after the process is really gone, and the exit is broadcast.
    const released = await client.request({ type: "releasePickleDaemon", sessionId: "pickle-1", generation: 1 });
    expect(released).toMatchObject({ type: "pickleDaemonReleased", sessionId: "pickle-1", generation: 1 });
    expect(isPidAlive(childPid)).toBe(false);
    expect(await client.waitForEvent((event) => event.type === "pickleDaemonExited")).toMatchObject({ sessionId: "pickle-1", generation: 1, requested: true });

    // 4. Releasing a generation that already exited answers at once and does nothing; spawning again gets the next generation.
    const stale = await client.request({ type: "releasePickleDaemon", sessionId: "pickle-1", generation: 1 });
    expect(stale).toMatchObject({ type: "pickleDaemonReleased", sessionId: "pickle-1", generation: 1 });
    const respawned = await client.request({ type: "spawnPickleDaemon", sessionId: "pickle-1", cwd: supportDir });
    expect(respawned).toMatchObject({ type: "pickleDaemonSpawned", generation: 2 });
    const secondChildPort = respawned.type === "pickleDaemonSpawned" ? respawned.port : 0;
    const secondChildPid = (await readDaemonInstance(secondChildPort))?.pid ?? 0;
    trackedPids.add(secondChildPid);
    expect(secondChildPid).not.toBe(childPid);

    // 5. kill -9 the Host: nothing it started stops, and the daemons' logs keep arriving on the
    // stdout they inherited from it (the test keeps draining that pipe, as the app would).
    client.close();
    first.child.kill("SIGKILL");
    await first.exited;
    const linesAtKill = first.lines.length;
    await delay(1_000);
    await readDaemonInstance(secondChildPort);
    // Connecting to the child makes it log; that line must reach the dead Host's stdout.
    await first.waitForLineMatching((line) => line.includes("picky-agentd ws connected"), linesAtKill);
    await delay(1_000);
    expect(isPidAlive(primaryPid)).toBe(true);
    expect(isPidAlive(secondChildPid)).toBe(true);

    // 6. A new Host adopts both and says so, including the primary's ready line for the launcher.
    const second = startHost();
    const secondHostPort = await second.hostPort;
    // A spawn sent while the Host is still adopting waits for it, then finds the child running.
    const adoptingClient = await connectHost(secondHostPort);
    const duringAdoption = await adoptingClient.request({ type: "spawnPickleDaemon", sessionId: "pickle-1", cwd: supportDir });
    expect(duringAdoption).toMatchObject({ type: "error", code: "pickleDaemonAlreadyRunning" });
    await second.waitForLine(`picky-agentd listening on 127.0.0.1:${primaryPort}`);
    const list = await adoptingClient.request({ type: "listPickleDaemons" });
    expect(list).toMatchObject({
      type: "pickleDaemonList",
      primary: { pid: primaryPid, port: primaryPort },
      children: [{ sessionId: "pickle-1", generation: 2, port: secondChildPort, adopted: true }],
    });
    // No second primary was started.
    expect(second.lines.filter((line) => line.startsWith("picky-agentd listening on"))).toEqual([`picky-agentd listening on 127.0.0.1:${primaryPort}`]);

    // 7. Releasing an adopted child waits for its real exit too.
    const adoptedRelease = await adoptingClient.request({ type: "releasePickleDaemon", sessionId: "pickle-1", generation: 2 }, 30_000);
    expect(adoptedRelease).toMatchObject({ type: "pickleDaemonReleased", generation: 2 });
    expect(isPidAlive(secondChildPid)).toBe(false);

    // 8. SIGTERM: every process is gone and the registry is empty.
    const thirdChild = await adoptingClient.request({ type: "spawnPickleDaemon", sessionId: "pickle-2", cwd: supportDir });
    const thirdChildPort = thirdChild.type === "pickleDaemonSpawned" ? thirdChild.port : 0;
    const thirdChildPid = (await readDaemonInstance(thirdChildPort))?.pid ?? 0;
    trackedPids.add(thirdChildPid);
    adoptingClient.close();
    const terminatedAt = Date.now();
    second.child.kill("SIGTERM");
    expect(await second.exited).toBe(0);
    // Swift gives a terminated Host 2 s before SIGKILL (docs/multi-platform-plan.md 6.5, 2b-2).
    expect(Date.now() - terminatedAt).toBeLessThan(2_000);
    expect(isPidAlive(primaryPid)).toBe(false);
    expect(isPidAlive(thirdChildPid)).toBe(false);
    const after = JSON.parse(readFileSync(file, "utf8")) as { primary?: unknown; children: unknown[]; generations: Record<string, number> };
    expect(after.primary).toBeUndefined();
    expect(after.children).toEqual([]);
    expect(after.generations).toMatchObject({ "pickle-1": 2, "pickle-2": 1 });
  }, 300_000);

  it("terminates a child that was still starting when the Host died, and never adopts it", async () => {
    const first = startHost();
    const firstHostPort = await first.hostPort;
    const primaryPort = await first.primaryPort();
    const client = await connectHost(firstHostPort);
    // Not awaited: the Host is killed while this child is still starting.
    client.send({ type: "spawnPickleDaemon", sessionId: "pickle-1", cwd: supportDir });
    const startingPid = await waitForRegistryChild();
    trackedPids.add(startingPid);
    first.child.kill("SIGKILL");
    await first.exited;
    client.close();
    // The registry was last written when the child had no port, whatever the child did since.
    const recorded = JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as { primary: { pid: number; ready: boolean }; children: Array<{ pid: number; port?: number }> };
    expect(recorded.children).toMatchObject([{ pid: startingPid }]);
    expect(recorded.children[0]?.port).toBeUndefined();
    trackedPids.add(recorded.primary.pid);

    const second = startHost();
    const secondHostPort = await second.hostPort;
    const secondClient = await connectHost(secondHostPort);
    // Commands wait for adoption, which includes waiting for the unready child to exit.
    const list = await secondClient.request({ type: "listPickleDaemons" });
    expect(list).toMatchObject({ type: "pickleDaemonList", primary: { pid: recorded.primary.pid, port: primaryPort }, children: [] });
    expect(isPidAlive(startingPid)).toBe(false);
    // The session starts clean, on the next generation.
    const respawned = await secondClient.request({ type: "spawnPickleDaemon", sessionId: "pickle-1", cwd: supportDir });
    expect(respawned).toMatchObject({ type: "pickleDaemonSpawned", generation: 2 });
    const respawnedPort = respawned.type === "pickleDaemonSpawned" ? respawned.port : 0;
    trackedPids.add((await readDaemonInstance(respawnedPort))?.pid ?? 0);
    secondClient.close();
    second.child.kill("SIGTERM");
    expect(await second.exited).toBe(0);
  }, 300_000);

  it("exits with the primary's exit code and leaves its children registered when the primary dies", async () => {
    const host = startHost();
    const hostPort = await host.hostPort;
    await host.primaryPort();
    const client = await connectHost(hostPort);
    const spawned = await client.request({ type: "spawnPickleDaemon", sessionId: "pickle-1", cwd: supportDir });
    const childPort = spawned.type === "pickleDaemonSpawned" ? spawned.port : 0;
    const childPid = (await readDaemonInstance(childPort))?.pid ?? 0;
    trackedPids.add(childPid);
    const primaryPid = (JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as { primary: { pid: number } }).primary.pid;
    trackedPids.add(primaryPid);

    process.kill(primaryPid, "SIGKILL");
    // Killed by a signal, so there is no code: the Host reports 1, the same as an unknown status.
    expect(await host.exited).toBe(1);
    expect(isPidAlive(childPid)).toBe(true);
    const recorded = JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as { primary?: unknown; children: Array<{ pid: number }> };
    expect(recorded.primary).toBeUndefined();
    expect(recorded.children.map((child) => child.pid)).toEqual([childPid]);
  }, 300_000);
});

describe("Host with a real primary, the settings of a new Pickle's child", () => {
  it("starts each new Pickle's child with the Pickle model and thinking level the primary holds at that moment", async () => {
    const host = startHost();
    const hostPort = await host.hostPort;
    const primaryPort = await host.primaryPort();
    const client = await connectHost(hostPort);

    // The app edits core settings on the primary after the Host is up; the Host has never been told directly.
    const edit = await openPrimaryAsApp(primaryPort);
    await edit.update({ "pickleAgent.model": "provider/e2e-first", "pickleAgent.thinkingLevel": "high" });
    const first = await client.request({ type: "spawnPickleDaemon", sessionId: "pickle-1", cwd: supportDir }, 120_000);
    expect(first.type).toBe("pickleDaemonSpawned");
    const firstEnv = await childEnvironment(first.type === "pickleDaemonSpawned" ? first.port : 0);
    expect(firstEnv.PICKY_PICKLE_MODEL).toBe("provider/e2e-first");
    expect(firstEnv.PICKY_PICKLE_THINKING_LEVEL).toBe("high");
    expect(firstEnv.PICKY_ARCHIVED_PICKLE_AUTO_DELETE).toBe("0");
    expect(firstEnv.PI_CODING_AGENT_DIR).toBe(join(supportDir, "pi-agent"));

    // A change made right before the next spawn counts, and automatic means no thinking level at all.
    await edit.update({ "pickleAgent.model": "provider/e2e-second", "pickleAgent.thinkingLevel": "automatic" });
    const second = await client.request({ type: "spawnPickleDaemon", sessionId: "pickle-2", cwd: supportDir }, 120_000);
    const secondEnv = await childEnvironment(second.type === "pickleDaemonSpawned" ? second.port : 0);
    expect(secondEnv.PICKY_PICKLE_MODEL).toBe("provider/e2e-second");
    expect(secondEnv.PICKY_PICKLE_THINKING_LEVEL).toBeUndefined();
    edit.close();
  }, 300_000);
});

/** A client of the primary that registers the way the app does for settings (`settingsControl`), so it may edit core settings. */
async function openPrimaryAsApp(port: number): Promise<{ update: (value: Record<string, unknown>) => Promise<void>; close: () => void }> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Authorization: `Bearer ${token}` } });
  const frames: Array<Record<string, unknown>> = [];
  socket.on("message", (data) => frames.push(JSON.parse(data.toString()) as Record<string, unknown>));
  await new Promise<void>((done, fail) => { socket.once("open", () => done()); socket.once("error", fail); });
  const send = async (id: string, command: Record<string, unknown>, answered: (frame: Record<string, unknown>) => boolean): Promise<void> => {
    socket.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...command }));
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (frames.some(answered)) return;
      await delay(10);
    }
    throw new Error(`the primary did not answer ${String(command.type)}`);
  };
  await send("register", { type: "registerAppCapabilities", capabilities: ["settingsControl"] }, (frame) => frame.commandId === "register");
  return {
    update: (value) => {
      const id = `update-${randomBytes(4).toString("hex")}`;
      return send(id, { type: "updateCoreSettings", value }, (frame) => frame.type === "coreSettingsSnapshot" && frame.commandId === id);
    },
    close: () => socket.terminate(),
  };
}

/** The environment a running child was started with, read from the OS (macOS `ps -E`, Linux `/proc`). */
async function childEnvironment(port: number): Promise<Record<string, string>> {
  const pid = (await readDaemonInstance(port))?.pid;
  if (pid === undefined) throw new Error(`no daemon answered on port ${port}`);
  trackedPids.add(pid);
  const raw = process.platform === "linux"
    ? readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").join(" ")
    : execFileSync("ps", ["-Eww", "-p", String(pid), "-o", "command="], { encoding: "utf8" });
  const environment: Record<string, string> = {};
  for (const match of raw.matchAll(/(?:^|\s)(PICKY_PICKLE_MODEL|PICKY_PICKLE_THINKING_LEVEL|PICKY_ARCHIVED_PICKLE_AUTO_DELETE|PI_CODING_AGENT_DIR)=(\S+)/g)) environment[match[1] as string] = match[2] as string;
  return environment;
}

/* ------------------------------------------------------------------ */


/** Only ever kills a process that is still one of this test's daemons, never a pid the OS reused. */
function killIfDaemon(pid: number): void {
  try {
    const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    if (command.includes(join(packageRoot, "src", "index.ts"))) process.kill(pid, "SIGKILL");
  } catch {
    // ps found nothing: already gone.
  }
}

/** The pid of the first child recorded without a port, as soon as the Host writes it. */
async function waitForRegistryChild(timeoutMs = 60_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const parsed = JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as { children?: Array<{ pid: number; port?: number }> };
      const starting = parsed.children?.find((child) => child.port === undefined);
      if (starting) return starting.pid;
    } catch {
      // Not written yet.
    }
    await delay(5);
  }
  throw new Error("no starting child was recorded");
}

function registryPids(): number[] {
  try {
    const parsed = JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as { primary?: { pid: number }; children?: Array<{ pid: number }> };
    return [...(parsed.primary ? [parsed.primary.pid] : []), ...(parsed.children ?? []).map((child) => child.pid)];
  } catch {
    return [];
  }
}

interface HostProcess {
  child: ChildProcess;
  lines: string[];
  hostPort: Promise<number>;
  /** The port the primary bound, from its ready line (it is never the configured one). */
  primaryPort: () => Promise<number>;
  exited: Promise<number | null>;
  waitForLine: (line: string, timeoutMs?: number) => Promise<number>;
  /** Waits for a line after index `from`, which may arrive after the Host itself is gone. */
  waitForLineMatching: (predicate: (line: string) => boolean, from: number, timeoutMs?: number) => Promise<string>;
}

function startHost(): HostProcess {
  const child = spawn("node", ["--import", "tsx", join(packageRoot, "src", "host", "index.ts")], {
    cwd: packageRoot,
    env: {
      ...process.env,
      // Not "test": the daemons should log, so a dead Host's stdout pipe gets written to.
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
  const exited = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
  const waitForLine = async (line: string, timeoutMs = 120_000): Promise<number> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const index = lines.indexOf(line);
      if (index !== -1) return index;
      if (child.exitCode !== null) throw new Error(`the Host exited (${child.exitCode}) before printing ${JSON.stringify(line)}\n${stderr.join("")}`);
      await delay(50);
    }
    throw new Error(`the Host did not print ${JSON.stringify(line)} (saw ${lines.slice(-5).join(" | ")})\n${stderr.join("")}`);
  };
  const hostPort = (async () => {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      const match = lines.map((line) => /^picky-host listening on 127\.0\.0\.1:(\d+)$/.exec(line)).find(Boolean);
      if (match) return Number(match[1]);
      if (child.exitCode !== null) throw new Error(`the Host exited (${child.exitCode}) before listening\n${stderr.join("")}`);
      await delay(50);
    }
    throw new Error("the Host did not start in time");
  })();
  const primaryPort = async (): Promise<number> => {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      const match = lines.map((line) => /^picky-agentd listening on 127\.0\.0\.1:(\d+)$/.exec(line)).find(Boolean);
      if (match) return Number(match[1]);
      if (child.exitCode !== null) throw new Error(`the Host exited (${child.exitCode}) before the primary was ready\n${stderr.join("")}`);
      await delay(50);
    }
    throw new Error("the primary did not become ready in time");
  };
  // Keeps reading after the Host is killed: daemons it started still hold the other end of these
  // pipes and write their logs there until they exit, and an undrained pipe would fill up.
  const waitForLineMatching = async (predicate: (line: string) => boolean, from: number, timeoutMs = 30_000): Promise<string> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const match = lines.slice(from).find(predicate);
      if (match !== undefined) return match;
      await delay(50);
    }
    throw new Error(`no matching line arrived after index ${from} (saw ${lines.slice(from).slice(-5).join(" | ")})`);
  };
  const host: HostProcess = { child, lines, hostPort, primaryPort, exited, waitForLine, waitForLineMatching };
  hosts.push(host);
  return host;
}

interface HostClient {
  hello: HostEventEnvelope;
  request: (command: Record<string, unknown>, timeoutMs?: number) => Promise<HostEventEnvelope>;
  waitForEvent: (predicate: (event: HostEventEnvelope) => boolean, timeoutMs?: number) => Promise<HostEventEnvelope>;
  /** Fire and forget: the answer is not awaited. */
  send: (command: Record<string, unknown>) => void;
  close: () => void;
}

async function connectHost(port: number): Promise<HostClient> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/host`, { headers: { Authorization: `Bearer ${token}` } });
  const events: HostEventEnvelope[] = [];
  socket.on("message", (data) => events.push(HostEventEnvelopeSchema.parse(JSON.parse(data.toString()))));
  await new Promise<void>((done, fail) => { socket.once("open", () => done()); socket.once("error", fail); });
  const waitForEvent = async (predicate: (event: HostEventEnvelope) => boolean, timeoutMs = 60_000): Promise<HostEventEnvelope> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const match = events.find(predicate);
      if (match) return match;
      await delay(20);
    }
    throw new Error(`no matching Host event (saw ${events.map((event) => event.type).join(", ")})`);
  };
  const client: HostClient = {
    hello: await waitForEvent((event) => event.type === "hello"),
    request: async (command, timeoutMs = 60_000) => {
      const id = `cmd-${randomBytes(6).toString("hex")}`;
      socket.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...command }));
      return waitForEvent((event) => "commandId" in event && event.commandId === id, timeoutMs);
    },
    waitForEvent,
    send: (command) => socket.send(JSON.stringify({ id: `cmd-${randomBytes(6).toString("hex")}`, protocolVersion: PROTOCOL_VERSION, ...command })),
    close: () => socket.terminate(),
  };
  clients.push(client);
  return client;
}

/** The `instance` a daemon reports in its `hello`. */
async function readDaemonInstance(port: number): Promise<{ pid: number; mode: string; sessionId?: string } | undefined> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/host`, { headers: { Authorization: `Bearer ${token}` } });
  return new Promise((done) => {
    const timer = setTimeout(() => { socket.terminate(); done(undefined); }, 15_000);
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as { type?: string; instance?: { pid: number; mode: string; sessionId?: string } };
      if (message.type !== "hello") return;
      clearTimeout(timer);
      socket.terminate();
      done(message.instance);
    });
    socket.on("error", () => { clearTimeout(timer); done(undefined); });
  });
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
