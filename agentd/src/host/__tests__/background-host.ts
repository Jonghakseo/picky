/**
 * A background Host (`PICKY_HOST_LIFETIME=background`) with real processes (mock runtime) for end-to-end tests: free ports, a temporary
 * support directory, the Host's own token file and log files. It never touches the user's Picky (17631, 17640) or its support folder,
 * and registers nothing with launchd. A test file runs `runCleanups` after each test.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { killIfDaemon } from "./processes.js";
import { contextPacket, Peer } from "./real-host.js";
import { hostTokenPath } from "../lifetime.js";
import { registryPath } from "../registry.js";

export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export interface RunningHost {
  process: ChildProcess;
  port: number;
  exitCode: Promise<number | null>;
}

export const cleanups: Array<() => Promise<void> | void> = [];

export async function supportFolder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "picky-background-host-e2e-"));
  const seen = new Set<number>();
  // Daemons outlive a killed Host on purpose: reap every daemon any Host of this test recorded.
  const reap = (): void => { for (const pid of registryPids(dir)) seen.add(pid); };
  const timer = setInterval(reap, 200);
  cleanups.push(async () => {
    clearInterval(timer);
    reap();
    for (const pid of seen) await killIfDaemon(pid, dir);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

export function launch(supportDir: string, port: number, env: Record<string, string> = {}): RunningHost {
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
export async function startHost(supportDir: string, env: Record<string, string> = {}, port?: number): Promise<RunningHost> {
  const from = logText(supportDir).length;
  const host = launch(supportDir, port ?? await freePort(), env);
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const text = logText(supportDir).slice(from);
    if (text.includes(`picky-host listening on 127.0.0.1:${host.port}`) && /picky-agentd listening on 127\.0\.0\.1:\d+/.test(text) && recordedPrimaryReady(supportDir, host)) return host;
    if (host.process.exitCode !== null) throw new Error(`the Host exited (${host.process.exitCode}) before it was ready\n${text.slice(-2000)}`);
    await delay(100);
  }
  throw new Error(`the Host did not become ready\n${logText(supportDir).slice(from).slice(-2000)}`);
}

export function token(supportDir: string): string {
  return readFileSync(hostTokenPath(supportDir), "utf8").trim();
}

export function open(host: RunningHost, supportDir: string, path = ""): Promise<Peer> {
  return Peer.open(`ws://127.0.0.1:${host.port}${path}`, token(supportDir)).then((peer) => {
    cleanups.push(() => peer.close());
    return peer;
  });
}

export async function createPickle(host: RunningHost, supportDir: string, sessionId: string, work = false): Promise<number> {
  const client = await open(host, supportDir);
  await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
  expect((await client.request({ type: "createEmptyPickleSession", sessionId, context: contextPacket(`context-${sessionId}`, supportDir) }, 120_000)).type).toBe("ack");
  // The mock runtime never ends a follow-up's turn by itself: the Pickle stays at work.
  if (work) await client.request({ type: "followUp", sessionId, text: "keep working" }, 60_000);
  client.close();
  return childPid(supportDir, sessionId);
}

export function registry(supportDir: string): { hostPid: number; hostLifetime?: string; hostBuildId?: string; primary?: { pid: number; ready: boolean; buildId?: string }; children: Array<{ sessionId: string; pid: number; port?: number; buildId?: string }> } {
  return JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as ReturnType<typeof registry>;
}

/** The primary's line is in the log a moment before the Host has read it and written the registry. */
function recordedPrimaryReady(supportDir: string, host: RunningHost): boolean {
  try {
    const { hostPid, primary } = registry(supportDir);
    return hostPid === host.process.pid && primary?.ready === true;
  } catch {
    return false;
  }
}

export function childPid(supportDir: string, sessionId: string): number {
  const entry = registry(supportDir).children.find((child) => child.sessionId === sessionId);
  if (!entry) throw new Error(`no child recorded for ${sessionId}`);
  return entry.pid;
}

export async function waitUntil(condition: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await delay(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

export function logText(supportDir: string): string {
  try {
    return readFileSync(join(supportDir, "Logs", "agentd.stdout.log"), "utf8");
  } catch {
    return "";
  }
}

/** A Host started from a Pickle's shell must not carry that Pickle's identity. */
export function withoutPickyIdentity(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  for (const key of Object.keys(next)) if (key.startsWith("PICKY_")) delete next[key];
  return next;
}

export function registryPids(supportDir: string): number[] {
  try {
    const parsed = registry(supportDir);
    return [...(parsed.primary ? [parsed.primary.pid] : []), ...parsed.children.map((entry) => entry.pid)];
  } catch {
    return [];
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

export async function freePort(): Promise<number> {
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

export async function runCleanups(): Promise<void> {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}
