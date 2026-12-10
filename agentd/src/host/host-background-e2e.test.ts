/**
 * A background Host (`PICKY_HOST_LIFETIME=background`, docs/host-background-mode.md) with real processes (mock runtime): it outlives the
 * app, adopts the daemons of its own build after a crash, leaves other builds alone, refuses to run twice, stops for the lifecycle
 * commands, and its daemons end by the orphan rule once no Host owns them.
 *
 * Everything is throwaway: free ports and a temporary support directory. It never touches the user's Picky (17631, 17640) or its
 * support folder, and registers nothing with launchd.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { contextPacket, Peer } from "./__tests__/real-host.js";
import { HOST_RETIRE_EXIT_CODE } from "./lifecycle-protocol.js";
import { HOST_ALREADY_RUNNING_EXIT_CODE, hostTokenPath, parseHostAlreadyRunningLine } from "./lifetime.js";
import { isPidAlive } from "./process.js";
import { registryPath } from "./registry.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DAEMON_ENTRY = join(packageRoot, "src", "index.ts");

interface RunningHost {
  process: ChildProcess;
  port: number;
  exitCode: Promise<number | null>;
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function supportFolder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "picky-background-host-e2e-"));
  const seen = new Set<number>();
  // Daemons outlive a killed Host on purpose: reap every daemon any Host of this test recorded.
  const reap = (): void => { for (const pid of registryPids(dir)) seen.add(pid); };
  const timer = setInterval(reap, 200);
  cleanups.push(async () => {
    clearInterval(timer);
    reap();
    for (const pid of seen) killIfDaemon(pid);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

function launch(supportDir: string, port: number, env: Record<string, string> = {}): RunningHost {
  const child = spawn("node", ["--import", "tsx", join(packageRoot, "src", "host", "index.ts")], {
    cwd: packageRoot,
    env: {
      ...withoutPickyIdentity(process.env),
      NODE_ENV: "development",
      PICKY_HOST_LIFETIME: "background",
      PICKY_AGENTD_RUNTIME: "mock",
      PICKY_AGENTD_PORT: String(port),
      PICKY_APP_SUPPORT_DIR: supportDir,
      PICKY_DEFAULT_CWD: supportDir,
      PICKY_MAIN_AGENT_CWD: supportDir,
      PI_CODING_AGENT_DIR: join(supportDir, "pi-agent"),
      PICKY_ARCHIVED_PICKLE_AUTO_DELETE: "0",
      ...env,
    },
    // A background Host writes its own log files; nothing reads its standard streams.
    stdio: "ignore",
  });
  const exitCode = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
  cleanups.push(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
  return { process: child, port, exitCode };
}

/** Starts a background Host and waits until it and its primary listen, reading the Host's log file. */
async function startHost(supportDir: string, env: Record<string, string> = {}, port?: number): Promise<RunningHost> {
  const from = logText(supportDir).length;
  const host = launch(supportDir, port ?? await freePort(), env);
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const text = logText(supportDir).slice(from);
    if (text.includes(`picky-host listening on 127.0.0.1:${host.port}`) && /picky-agentd listening on 127\.0\.0\.1:\d+/.test(text)) return host;
    if (host.process.exitCode !== null) throw new Error(`the Host exited (${host.process.exitCode}) before it was ready\n${text.slice(-2000)}`);
    await delay(100);
  }
  throw new Error(`the Host did not become ready\n${logText(supportDir).slice(from).slice(-2000)}`);
}

function token(supportDir: string): string {
  return readFileSync(hostTokenPath(supportDir), "utf8").trim();
}

function open(host: RunningHost, supportDir: string, path = ""): Promise<Peer> {
  return Peer.open(`ws://127.0.0.1:${host.port}${path}`, token(supportDir)).then((peer) => {
    cleanups.push(() => peer.close());
    return peer;
  });
}

async function createPickle(host: RunningHost, supportDir: string, sessionId: string, work = false): Promise<number> {
  const client = await open(host, supportDir);
  await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
  expect((await client.request({ type: "createEmptyPickleSession", sessionId, context: contextPacket(`context-${sessionId}`, supportDir) }, 120_000)).type).toBe("ack");
  // The mock runtime never ends a follow-up's turn by itself: the Pickle stays at work.
  if (work) await client.request({ type: "followUp", sessionId, text: "keep working" }, 60_000);
  client.close();
  return childPid(supportDir, sessionId);
}

function registry(supportDir: string): { hostLifetime?: string; hostBuildId?: string; primary?: { pid: number; buildId?: string }; children: Array<{ sessionId: string; pid: number; port?: number; buildId?: string }> } {
  return JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as ReturnType<typeof registry>;
}

function childPid(supportDir: string, sessionId: string): number {
  const entry = registry(supportDir).children.find((child) => child.sessionId === sessionId);
  if (!entry) throw new Error(`no child recorded for ${sessionId}`);
  return entry.pid;
}

async function waitUntil(condition: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await delay(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("a background Host", () => {
  it("stays up with its daemons when the app goes away", async () => {
    const supportDir = await supportFolder();
    const app = spawn("sleep", ["600"], { stdio: "ignore" });
    cleanups.push(() => { app.kill("SIGKILL"); });
    const host = await startHost(supportDir, { PICKY_AGENTD_PARENT_PID: String(app.pid), PICKY_APP_RUN_ID: "app-run" });
    const child = await createPickle(host, supportDir, "pickle-1");
    const primary = registry(supportDir).primary?.pid as number;

    app.kill("SIGKILL");
    await delay(3_000);

    expect([isPidAlive(host.process.pid as number), isPidAlive(primary), isPidAlive(child)]).toEqual([true, true, true]);
    expect(registry(supportDir)).toMatchObject({ hostLifetime: "background", hostBuildId: "dev", primary: { buildId: "dev" }, children: [{ sessionId: "pickle-1", buildId: "dev" }] });
    const connection = JSON.parse(readFileSync(join(supportDir, "agentd-connection.json"), "utf8")) as Record<string, unknown>;
    expect(connection).toMatchObject({ hostBuildId: "dev", hostLifetime: "background", pid: host.process.pid, port: host.port, token: token(supportDir) });
    expect(typeof connection.hostRunId).toBe("string");
    // The daemons write to the Host's log files.
    expect(logText(supportDir)).toContain("picky-agentd startup");

    const control = await open(host, supportDir, "/host");
    const status = await control.request({ type: "hostStatus" });
    expect(status).toMatchObject({ type: "hostStatusReport", buildId: "dev", lifetime: "background", pid: host.process.pid, retiring: false, work: { runningPickles: 0, mainTurnRunning: false, runningTasks: 0 } });
    expect(status.runId).toBe(connection.hostRunId);
  }, 300_000);

  it("adopts the primary and a working Pickle of its own build after it was killed, and the Pickle keeps working", async () => {
    const supportDir = await supportFolder();
    const first = await startHost(supportDir);
    const child = await createPickle(first, supportDir, "pickle-1", true);
    const primary = registry(supportDir).primary?.pid as number;

    first.process.kill("SIGKILL");
    await first.exitCode;
    const second = await startHost(supportDir, {}, first.port);

    const control = await open(second, supportDir, "/host");
    const listed = await control.request({ type: "listPickleDaemons" });
    expect(listed.children).toMatchObject([{ sessionId: "pickle-1", generation: 1, adopted: true }]);
    expect((listed.primary as { pid: number }).pid).toBe(primary);
    expect(isPidAlive(child)).toBe(true);
    expect(childPid(supportDir, "pickle-1")).toBe(child);
    expect((await control.request({ type: "hostStatus" })).work).toMatchObject({ runningPickles: 1 });
  }, 300_000);

  it("adopts nothing of another build, and stops its daemons that still run before it starts its own primary", async () => {
    const supportDir = await supportFolder();
    const first = await startHost(supportDir);
    const child = await createPickle(first, supportDir, "pickle-1");
    const primary = registry(supportDir).primary?.pid as number;
    first.process.kill("SIGKILL");
    await first.exitCode;
    // As if the Host that recorded them had been another build.
    const recorded = JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as Record<string, unknown> & { primary: Record<string, unknown>; children: Array<Record<string, unknown>> };
    recorded.hostBuildId = "other-build";
    recorded.primary.buildId = "other-build";
    for (const entry of recorded.children) entry.buildId = "other-build";
    writeFileSync(registryPath(supportDir), JSON.stringify(recorded));
    cleanups.push(() => { killIfDaemon(primary); killIfDaemon(child); });

    // A crash after a version change: the other build's primary would otherwise share the store with this Host's.
    const second = await startHost(supportDir, { PICKY_HOST_LINGERING_WAIT_MS: "500" }, first.port);

    const control = await open(second, supportDir, "/host");
    const listed = await control.request({ type: "listPickleDaemons" });
    expect(listed.children).toEqual([]);
    expect((listed.primary as { pid: number }).pid).not.toBe(primary);
    expect([isPidAlive(primary), isPidAlive(child)]).toEqual([false, false]);
    expect(logText(supportDir)).toContain("lingering daemon stopped");
  }, 300_000);

  it("lets a second Host exit with 0 without touching the first one's daemons or files", async () => {
    const supportDir = await supportFolder();
    const host = await startHost(supportDir);
    const child = await createPickle(host, supportDir, "pickle-1");
    const connectionBefore = hostIdentity(supportDir);
    const registryBefore = readFileSync(registryPath(supportDir), "utf8");

    const second = launch(supportDir, await freePort());
    expect(await Promise.race([second.exitCode, delay(60_000).then(() => "still running")])).toBe(0);

    expect(isPidAlive(child)).toBe(true);
    expect(hostIdentity(supportDir)).toEqual(connectionBefore);
    expect(readFileSync(registryPath(supportDir), "utf8")).toBe(registryBefore);
    expect(logText(supportDir)).toContain("picky-host host already running");
  }, 300_000);

  it("makes an app-lifetime Host beside it exit with its own code and a marker line, without opening anything", async () => {
    const supportDir = await supportFolder();
    const host = await startHost(supportDir);
    const connectionBefore = hostIdentity(supportDir);
    const registryBefore = readFileSync(registryPath(supportDir), "utf8");

    const beside = await runAppHost(supportDir, await freePort());
    expect(beside.code).toBe(HOST_ALREADY_RUNNING_EXIT_CODE);
    expect(beside.stdout).toBe("");
    expect(beside.stderr.split("\n").map(parseHostAlreadyRunningLine).find(Boolean)).toEqual({ pid: host.process.pid, lifetime: "background", buildId: "dev" });
    expect(hostIdentity(supportDir)).toEqual(connectionBefore);
    expect(readFileSync(registryPath(supportDir), "utf8")).toBe(registryBefore);
    expect(readFileSync(join(supportDir, "Host", "host.pid"), "utf8").trim()).toBe(String(host.process.pid));

    // Another program holds the port: the plain port conflict the app has always reported, and still nothing opened.
    const fresh = await supportFolder();
    const port = await freePort();
    const holder = createServer();
    await new Promise<void>((done) => holder.listen(port, "127.0.0.1", () => done()));
    cleanups.push(() => new Promise<void>((done) => holder.close(() => done())));
    const portOnly = await runAppHost(fresh, port);
    expect(portOnly.code).toBe(1);
    expect(portOnly.stderr).toContain(`EADDRINUSE: address already in use 127.0.0.1:${port}`);
    expect(portOnly.stderr).not.toContain("picky-host-already-running");
    expect(existsSync(join(fresh, "Host", "picky.db"))).toBe(false);
    expect(existsSync(join(fresh, "Host", "host.pid"))).toBe(false);
  }, 300_000);

  it("exits with 0 before opening anything when another process holds its port", async () => {
    const supportDir = await supportFolder();
    const port = await freePort();
    // A Host that takes no pid file (the app's own, or another build's) listens there.
    const holder = createServer();
    await new Promise<void>((done) => holder.listen(port, "127.0.0.1", () => done()));
    cleanups.push(() => new Promise<void>((done) => holder.close(() => done())));

    expect(await Promise.race([launch(supportDir, port).exitCode, delay(60_000).then(() => "still running")])).toBe(0);
    expect(existsSync(join(supportDir, "Host", "picky.db"))).toBe(false);
    expect(existsSync(join(supportDir, "Host", "host.pid"))).toBe(false);
    expect(existsSync(registryPath(supportDir))).toBe(false);
  }, 120_000);

  it("ends an idle daemon once no Host has owned it for the orphan time, and a working one only when its work ends", async () => {
    const supportDir = await supportFolder();
    const host = await startHost(supportDir, { PICKY_AGENTD_ORPHAN_EXIT_MS: "2000" });
    const idle = await createPickle(host, supportDir, "pickle-idle");
    const working = await createPickle(host, supportDir, "pickle-working", true);
    const primary = registry(supportDir).primary?.pid as number;
    const workingPort = registry(supportDir).children.find((entry) => entry.sessionId === "pickle-working")?.port as number;

    host.process.kill("SIGKILL");
    await host.exitCode;
    await waitUntil(() => !isPidAlive(idle) && !isPidAlive(primary), 120_000, "the idle child and the primary to end");
    await delay(3_000);
    expect(isPidAlive(working)).toBe(true);

    // The work ends: the child is idle now, and goes on the next round.
    const direct = await Peer.open(`ws://127.0.0.1:${workingPort}`, token(supportDir));
    cleanups.push(() => direct.close());
    await direct.request({ type: "abort", sessionId: "pickle-working", scope: "all" }, 60_000);
    await waitUntil(() => !isPidAlive(working), 120_000, "the working child to end after its work");
  }, 300_000);

  it("stops for stopHost with 0 and for retireHost now with 75, taking its daemons along", async () => {
    const supportDir = await supportFolder();
    const host = await startHost(supportDir);
    const child = await createPickle(host, supportDir, "pickle-1");
    const control = await open(host, supportDir, "/host");

    // A command meant for another run of the Host is refused; the right run is accepted.
    expect(await control.requestRaw({ type: "stopHost", runId: "an-earlier-run" })).toMatchObject({ type: "error", code: "hostRunMismatch" });
    const { runId } = await control.request({ type: "hostStatus" });
    expect(await control.request({ type: "stopHost", runId })).toMatchObject({ type: "hostStopping" });
    expect(await host.exitCode).toBe(0);
    await waitUntil(() => !isPidAlive(child), 10_000, "the child to stop");
    expect(existsSync(join(supportDir, "agentd-connection.json"))).toBe(false);
    expect(existsSync(join(supportDir, "Host", "host.pid"))).toBe(false);

    const next = await startHost(supportDir, {}, host.port);
    const nextControl = await open(next, supportDir, "/host");
    // Any protocol version: a newer app retires an older Host with it.
    expect(await nextControl.request({ type: "retireHost", when: "now", protocolVersion: "2099-01-01" })).toMatchObject({ type: "hostRetiring", when: "now" });
    expect(await next.exitCode).toBe(HOST_RETIRE_EXIT_CODE);
  }, 300_000);
});

/** An app-lifetime Host, as the app starts it; resolves with its exit code and output once it exits (or is killed after 60 s). */
async function runAppHost(supportDir: string, port: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn("node", ["--import", "tsx", join(packageRoot, "src", "host", "index.ts")], {
    cwd: packageRoot,
    env: {
      ...withoutPickyIdentity(process.env),
      NODE_ENV: "development",
      PICKY_AGENTD_RUNTIME: "mock",
      PICKY_AGENTD_PORT: String(port),
      PICKY_AGENTD_TOKEN: "app-host-token-0123456789abcdef",
      PICKY_AGENTD_PARENT_PID: String(process.pid),
      PICKY_APP_RUN_ID: "app-run",
      PICKY_APP_SUPPORT_DIR: supportDir,
      PICKY_DEFAULT_CWD: supportDir,
      PI_CODING_AGENT_DIR: join(supportDir, "pi-agent"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  cleanups.push(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
  const code = await new Promise<number | null>((done) => child.once("close", (exitCode) => done(exitCode)));
  clearTimeout(timer);
  return { code, stdout, stderr };
}

/** Who the connection file says the Host is. The file is written again as the primary reports its settings, so only these count. */
function hostIdentity(supportDir: string): Record<string, unknown> {
  const { pid, port, token: fileToken, hostRunId, hostBuildId, hostLifetime } = JSON.parse(readFileSync(join(supportDir, "agentd-connection.json"), "utf8")) as Record<string, unknown>;
  return { pid, port, token: fileToken, hostRunId, hostBuildId, hostLifetime };
}

function logText(supportDir: string): string {
  try {
    return readFileSync(join(supportDir, "Logs", "agentd.stdout.log"), "utf8");
  } catch {
    return "";
  }
}

/** A Host started from a Pickle's shell must not carry that Pickle's identity. */
function withoutPickyIdentity(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  for (const key of Object.keys(next)) if (key.startsWith("PICKY_")) delete next[key];
  return next;
}

function registryPids(supportDir: string): number[] {
  try {
    const parsed = registry(supportDir);
    return [...(parsed.primary ? [parsed.primary.pid] : []), ...parsed.children.map((entry) => entry.pid)];
  } catch {
    return [];
  }
}

function killIfDaemon(pid: number): void {
  try {
    const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    if (command.includes(DAEMON_ENTRY)) process.kill(pid, "SIGKILL");
  } catch {
    // Gone already.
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
