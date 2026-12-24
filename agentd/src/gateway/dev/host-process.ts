/**
 * A throwaway Host for the dev stack and the gateway end-to-end tests
 * (docs/multi-platform-plan.md 6.3): the same process the Mac app launches, in mock runtime, with its
 * own temporary support folder and free ports. The Host starts the primary and every Pickle child, and
 * its root path is the one daemon-like endpoint the gateway connects to.
 *
 * It never touches the user's Picky (17631, 17640) or `~/Library/Application Support/Picky`.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import WebSocket from "ws";
import { daemonIdentity } from "../../host/daemon-identity.js";
import { readHostControlId } from "../../host/lifetime.js";
import { RegistryStore, registryEntries, registryPath } from "../../host/registry.js";
import { readControlKey } from "../../platform/control-key.js";
import { forceKill, hasSignalableProcessGroups, requestTermination } from "../../platform/process-control.js";
import { processTiming } from "../../platform/process-timing.js";
import { isRunningPickyVariable } from "../../platform/running-picky-environment.js";
import { PROTOCOL_VERSION } from "../../protocol-base.js";
import { randomId } from "../storage.js";

export interface DevHostOptions {
  /** The agentd package root, the directory that holds `src/host/index.ts`. */
  packageRoot: string;
  token: string;
  /** Becomes the Host's app support folder, so the primary and every child share one session store. */
  supportDir: string;
  /** The port the Host listens on, where clients connect (the app's configured daemon port); 0 picks a free one. */
  hostPort: number;
  /** The default cwd of the primary and of the main agent. */
  cwd?: string;
  /** More of the mock runtime, by its `PICKY_AGENTD_MOCK_*` variables (`bootstrap.ts`). */
  env?: Record<string, string>;
  print?: (line: string) => void;
}

export interface DevHost {
  /** The Host's session endpoint, `ws://127.0.0.1:<hostPort>`. */
  url: string;
  hostPort: number;
  /** The free port the primary bound behind the Host, from its ready line. */
  primaryPort: number;
  /** Where a Pickle daemon's Pi session files live; part of every `spawnPickleDaemon`. */
  piCodingAgentDir: string;
  stop: () => Promise<void>;
}

const HOST_LINE = /^picky-host listening on 127\.0\.0\.1:(\d+)$/;
const PRIMARY_LINE = /^picky-agentd listening on 127\.0\.0\.1:(\d+)$/;
const START_TIMEOUT_MS = 120_000;

/**
 * The dev Host's environment: this shell's, without what a running Picky puts there, plus only what the dev Host needs.
 * A shell inside a Pickle (or under a background Host) carries `PICKY_HOST_LIFETIME=background`, the app's support folder,
 * token, and CLI caller context; a Host started with them writes its ready line to a log file instead of stdout and would
 * act on the user's Picky.
 */
export function devHostEnvironment(parent: NodeJS.ProcessEnv, own: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(parent)) {
    if (!isRunningPickyVariable(name)) env[name] = value;
  }
  return { ...env, ...own };
}

/** Starts a Host and resolves once it and its primary daemon are listening. */
export async function startDevHost(options: DevHostOptions): Promise<DevHost> {
  const print = options.print ?? (() => {});
  const configuredPort = options.hostPort === 0 ? await freePort() : options.hostPort;
  const cwd = options.cwd ?? options.supportDir;
  const piCodingAgentDir = join(options.supportDir, "pi-agent");
  const child = spawn("node", ["--import", "tsx", join(options.packageRoot, "src", "host", "index.ts")], {
    cwd: options.packageRoot,
    env: devHostEnvironment(process.env, {
      // Vitest sets NODE_ENV=test, which silences the lifecycle log lines the harness prints.
      NODE_ENV: "development",
      PICKY_AGENTD_RUNTIME: "mock",
      PICKY_AGENTD_PORT: String(configuredPort),
      PICKY_AGENTD_TOKEN: options.token,
      PICKY_APP_SUPPORT_DIR: options.supportDir,
      PICKY_DEFAULT_CWD: cwd,
      PICKY_MAIN_AGENT_CWD: cwd,
      PI_CODING_AGENT_DIR: piCodingAgentDir,
      PICKY_AGENTD_PARENT_PID: String(process.pid),
      ...options.env,
    }),
    // Its own process group, with the daemons it starts: a Host that never got ready is stopped together with them.
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const lines: string[] = [];
  let hostPort: number | undefined;
  let primaryPort: number | undefined;
  let buffer = "";
  const check = (): void => {
    for (let index = buffer.indexOf("\n"); index !== -1; index = buffer.indexOf("\n")) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      lines.push(line);
      print(`[host] ${line}`);
      const match = HOST_LINE.exec(line);
      if (match) hostPort = Number(match[1]);
      const primaryMatch = PRIMARY_LINE.exec(line);
      if (primaryMatch) primaryPort = Number(primaryMatch[1]);
    }
  };
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    check();
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => print(`[host!] ${chunk.trimEnd()}`));

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline && !(hostPort !== undefined && primaryPort !== undefined)) {
    if (child.exitCode !== null) {
      await killGroup(child, options);
      throw new Error(`the Host exited with code ${String(child.exitCode)} before it was ready`);
    }
    await new Promise((done) => setTimeout(done, 50));
  }
  if (hostPort === undefined || primaryPort === undefined) {
    await killGroup(child, options);
    throw new Error(`the Host did not become ready in time (saw ${lines.slice(-5).join(" | ")})`);
  }

  return {
    url: `ws://127.0.0.1:${hostPort}`,
    hostPort,
    primaryPort,
    piCodingAgentDir,
    stop: () => stopHost(child, options),
  };
}

/** The Host and every daemon it started (they share its process group), even when the Host itself already exited. */
async function killGroup(child: ChildProcess, options: DevHostOptions): Promise<void> {
  if (child.pid === undefined) return;
  if (!hasSignalableProcessGroups()) return killRecorded(child.pid, options);
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group is already gone.
  }
}

/** Windows has no process group to signal: the Host, then the daemons it recorded that still are daemons of this support folder. */
async function killRecorded(hostPid: number, options: DevHostOptions): Promise<void> {
  forceKill(hostPid);
  const recorded = new RegistryStore(registryPath(options.supportDir)).read();
  const { isOurDaemon } = daemonIdentity({ daemonEntry: join(options.packageRoot, "src", "index.ts"), supportDir: options.supportDir });
  for (const entry of recorded ? registryEntries(recorded) : []) if (await isOurDaemon(entry)) forceKill(entry.pid);
}

/** SIGTERM (a request on Windows) lets the Host stop every daemon it started; SIGKILL to its process group is the fallback. */
async function stopHost(child: ChildProcess, options: DevHostOptions): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((done) => child.once("exit", () => done()));
  if (child.pid !== undefined) void requestTermination({ role: "host", pid: child.pid, controlId: readHostControlId(options.supportDir, child.pid), key: readControlKey(options.supportDir) });
  const timer = setTimeout(() => void killGroup(child, options), Math.max(5_000, processTiming().clientStopWaitMs));
  timer.unref?.();
  await exited;
  clearTimeout(timer);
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

/** The Host's lifecycle socket (`/host`): spawn and release Pickle daemons, one reply per command. */
export class HostControl {
  private readonly waiting = new Map<string, { resolve: (frame: Record<string, unknown>) => void; reject: (error: Error) => void }>();

  private constructor(private readonly socket: WebSocket) {
    socket.on("message", (data) => this.receive(data.toString()));
    socket.on("close", () => this.failAll(new Error("the Host control socket closed")));
  }

  static async connect(hostUrl: string, token: string): Promise<HostControl> {
    const socket = new WebSocket(`${hostUrl}/host`, { headers: { Authorization: `Bearer ${token}` } });
    const control = new HostControl(socket);
    await new Promise<void>((resolveOpen, rejectOpen) => {
      socket.once("open", () => resolveOpen());
      socket.once("error", rejectOpen);
    });
    return control;
  }

  /** Resolves with the Host's reply for this command, rejects on its `error`. */
  request(command: Record<string, unknown>, timeoutMs = 120_000): Promise<Record<string, unknown>> {
    const id = `host-${randomId(8)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`the Host did not answer ${String(command.type)} in time`));
      }, timeoutMs);
      timer.unref?.();
      this.waiting.set(id, {
        resolve: (frame) => {
          clearTimeout(timer);
          resolve(frame);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.socket.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...command }));
    });
  }

  close(): void {
    this.socket.terminate();
  }

  private receive(raw: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const commandId = typeof frame.commandId === "string" ? frame.commandId : undefined;
    const waiter = commandId ? this.waiting.get(commandId) : undefined;
    if (!commandId || !waiter) return;
    this.waiting.delete(commandId);
    if (frame.type === "error") waiter.reject(new Error(`${String(frame.code)}: ${String(frame.message)}`));
    else waiter.resolve(frame);
  }

  private failAll(error: Error): void {
    for (const [id, waiter] of this.waiting) {
      this.waiting.delete(id);
      waiter.reject(error);
    }
  }
}
