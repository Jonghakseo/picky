/**
 * How one Picky process stops, force-kills, and recognizes another one, per operating system.
 *
 * POSIX has signals and `ps`; those calls are exactly what the Host and the daemons always used. Windows has neither:
 * `process.kill(pid, "SIGTERM")` is `TerminateProcess`, so no shutdown code runs, and there is no command line to read (audit HP-02,
 * HP-05). There, every Host, daemon, and gateway listens on a named pipe that carries its role and pid, opened at start and closed by the
 * kernel when the process dies. It answers one JSON line per connection: `identify` (who runs behind this pid) and `terminate` (runs
 * the shutdown SIGTERM runs elsewhere).
 *
 * Who can connect: Node passes no security attributes for a pipe (libuv `pipe_alloc_accept`, CreateNamedPipeW with NULL), so Windows
 * applies its default: full control for the creating user, administrators, and LocalSystem; read only for everyone else. A reader cannot
 * send a request, and this server says nothing unasked. `readableAll`/`writableAll` would widen that and must stay unset. libuv does not
 * set PIPE_REJECT_REMOTE_CLIENTS either, so the same user could connect over SMB; `identify` holds nothing secret, and `terminate`
 * needs the daemon token. The token itself never travels: a program that took the pipe's name first would otherwise be handed it.
 *
 * This file imports Node built-ins only, so an entry point can open its endpoint before it loads anything else.
 */
import { execFileSync } from "node:child_process";
import { createHmac, timingSafeEqual } from "node:crypto";
import { connect, createServer, type Server, type Socket } from "node:net";
import { performance } from "node:perf_hooks";

export type ProcessRole = "host" | "daemon" | "gateway";

/** What the POSIX code reads from `ps`, plus what tells a process from another one that was given its pid. */
export interface ProcessIdentity extends ProcessDetails {
  role: ProcessRole;
  pid: number;
  startedAt: string;
  /** The script Node runs. */
  entryPath: string;
  execPath: string;
}

export interface ProcessDetails {
  buildId?: string;
  /** Daemons only. */
  mode?: "primary" | "child";
  /** Children only. */
  sessionId?: string;
  supportDir?: string;
}

/** A synchronous answer on POSIX, a promise on Windows, where another process has to be asked. */
export type MaybePromise<T> = T | Promise<T>;

/** What tests replace: the platform, and where its pipes are (a Unix socket stands in for a named pipe). */
export interface ProcessControlSeams {
  platform?: NodeJS.Platform;
  pipePath?: (role: ProcessRole, pid: number) => string;
  timeoutMs?: number;
}

/** The bound `ps` has too. A process that is busy loading its modules answers late, not never. */
const ANSWER_TIMEOUT_MS = 3_000;
const MAX_REQUEST_CHARS = 4_096;

/**
 * The exit code of a process told to terminate before it had a handler (128 + 15). SIGTERM's default action ends such a process on
 * POSIX, which its parent sees as a signal; the launcher turns this code back into that (audit HP-04).
 */
export const TERMINATED_BEFORE_HANDLER_EXIT_CODE = 143;

export function controlPipePath(role: ProcessRole, pid: number): string {
  return `\\\\.\\pipe\\picky-agentd-${role}-${pid}`;
}

// MARK: This process

export interface ProcessControlOptions {
  role: ProcessRole;
  /** The shared daemon token. Read per request: a background Host learns it after its endpoint opened. */
  token: () => string | undefined;
  details: () => MaybePromise<ProcessDetails>;
  onError?: (error: Error) => void;
}

export interface ProcessControlEndpoint {
  close: () => void;
}

class PipeEndpoint implements ProcessControlEndpoint {
  private readonly server: Server;
  private readonly options: ProcessControlOptions;
  private handler: (() => void) | undefined;
  private terminating = false;

  constructor(options: ProcessControlOptions, path: string, timeoutMs: number) {
    this.options = options;
    this.server = createServer((socket) => this.serve(socket, timeoutMs));
    this.server.on("error", (error) => options.onError?.(error));
    this.server.listen(path);
    // Never what keeps the process up.
    this.server.unref();
  }

  close(): void {
    if (current === this) current = undefined;
    this.server.close();
  }

  handleTermination(handler: () => void): void {
    this.handler = handler;
  }

  private serve(socket: Socket, timeoutMs: number): void {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.setTimeout(timeoutMs, () => socket.destroy());
    socket.on("error", () => {});
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) {
        if (buffer.length > MAX_REQUEST_CHARS) socket.destroy();
        return;
      }
      socket.removeAllListeners("data");
      this.answer(socket, buffer.slice(0, newline)).catch(() => socket.destroy());
    });
  }

  private async answer(socket: Socket, line: string): Promise<void> {
    const request = parseObject(line);
    if (request?.type === "identify") {
      const identity: ProcessIdentity = { ...(await this.options.details()), role: this.options.role, pid: process.pid, startedAt: new Date(performance.timeOrigin).toISOString(), entryPath: process.argv[1] ?? "", execPath: process.execPath };
      socket.end(`${JSON.stringify({ ok: true, identity })}\n`);
      return;
    }
    if (request?.type === "terminate" && this.accepts(request.proof)) {
      // The answer is on its way before the shutdown starts; an asker that went away does not stop it.
      socket.end(`${JSON.stringify({ ok: true })}\n`, () => this.terminate());
      socket.once("close", () => this.terminate());
      return;
    }
    socket.end(`${JSON.stringify({ ok: false })}\n`);
  }

  private accepts(proof: unknown): boolean {
    const token = this.options.token();
    if (!token || typeof proof !== "string") return false;
    const expected = Buffer.from(terminationProof(token, this.options.role, process.pid));
    const given = Buffer.from(proof);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private terminate(): void {
    if (this.terminating) return;
    this.terminating = true;
    if (this.handler) this.handler();
    else process.exit(TERMINATED_BEFORE_HANDLER_EXIT_CODE);
  }
}

let current: PipeEndpoint | undefined;

/** Opens this process's endpoint. Call it first thing at start; it does nothing where signals and `ps` do the job. */
export function openProcessControl(options: ProcessControlOptions, seams: ProcessControlSeams = {}): ProcessControlEndpoint | undefined {
  if (!usesPipes(seams)) return undefined;
  current = new PipeEndpoint(options, pipePathOf(seams, options.role, process.pid), seams.timeoutMs ?? ANSWER_TIMEOUT_MS);
  return current;
}

/** `handler` runs when this process is asked to stop: SIGINT or SIGTERM, or on Windows a `terminate` request, Ctrl+C, or Ctrl+Break. */
export function installTerminationHandler(handler: () => void, seams: ProcessControlSeams = {}): void {
  if (usesPipes(seams)) current?.handleTermination(handler);
  for (const signal of usesPipes(seams) ? (["SIGINT", "SIGBREAK"] as const) : (["SIGINT", "SIGTERM"] as const)) process.on(signal, handler);
}

// MARK: Another process

/**
 * - `delivered`: the signal was sent, or the process said it is stopping.
 * - `no-endpoint`: nothing to ask. The process is gone, or (Windows) has not opened its pipe.
 * - `refused`: the token is not the one it runs with.
 * - `unanswered`: it has a pipe and did not answer in time.
 */
export type TerminationResult = "delivered" | "no-endpoint" | "refused" | "unanswered";

/** Asks a process to shut down. Never throws. Sent before this returns on POSIX; `token` is only used on Windows. */
export function requestTermination(target: { role: ProcessRole; pid: number; token: string }, seams: ProcessControlSeams = {}): MaybePromise<TerminationResult> {
  const { role, pid, token } = target;
  if (!usesPipes(seams)) {
    try {
      process.kill(pid, "SIGTERM");
      return "delivered";
    } catch {
      return "no-endpoint";
    }
  }
  return ask(role, pid, { type: "terminate", proof: terminationProof(token, role, pid) }, seams).then((reply) => {
    if (typeof reply === "string") return reply;
    return reply.ok === true ? "delivered" : "refused";
  });
}

/** Ends a process at once, without its shutdown. Never throws: one that is already gone is not an error. */
export function forceKill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, we just may not signal it.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** POSIX only: the command line of a live pid, or undefined. */
export function processCommand(pid: number): string | undefined {
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
}

/** Windows only: who runs behind a pid. A pid that belongs to another program now has no pipe of that name, which answers at once. */
export async function identifyProcess(role: ProcessRole, pid: number, seams: ProcessControlSeams = {}): Promise<ProcessIdentity | "no-endpoint" | "unanswered"> {
  const reply = await ask(role, pid, { type: "identify" }, seams);
  if (typeof reply === "string") return reply;
  const identity = reply.identity as ProcessIdentity | undefined;
  return identity?.role === role && identity.pid === pid && typeof identity.entryPath === "string" ? identity : "unanswered";
}

const HOST_ENTRY = /[/\\]host[/\\]index\.(?:js|ts)(?:\s|$)/;

/** Whether a live pid runs a Host entry, of any build: `host/index.js` (built) or `host/index.ts` (tsx). */
export function isHostProcess(pid: number, seams: ProcessControlSeams = {}): MaybePromise<boolean> {
  if (!usesPipes(seams)) {
    const command = processCommand(pid);
    return command !== undefined && HOST_ENTRY.test(command);
  }
  // A Host too busy to answer is still a Host: only a live process holds that pipe name.
  return identifyProcess("host", pid, seams).then((identity) => identity !== "no-endpoint");
}

// MARK: Internals

/** POSIX can signal a whole process group through its negative id; Windows has no such group, so callers walk their own records. */
export function hasSignalableProcessGroups(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== "win32";
}

export function usesPipes(seams: ProcessControlSeams): boolean {
  return (seams.platform ?? process.platform) === "win32";
}

function pipePathOf(seams: ProcessControlSeams, role: ProcessRole, pid: number): string {
  return (seams.pipePath ?? controlPipePath)(role, pid);
}

/** Proves the asker knows the token, for this process only. */
function terminationProof(token: string, role: ProcessRole, pid: number): string {
  return createHmac("sha256", token).update(`terminate ${role} ${pid}`).digest("base64url");
}

function ask(role: ProcessRole, pid: number, request: Record<string, unknown>, seams: ProcessControlSeams): Promise<Record<string, unknown> | "no-endpoint" | "unanswered"> {
  return new Promise((resolve) => {
    const socket = connect(pipePathOf(seams, role, pid));
    let buffer = "";
    const finish = (reply: Record<string, unknown> | "no-endpoint" | "unanswered"): void => {
      clearTimeout(timer);
      resolve(reply);
      socket.destroy();
    };
    const timer = setTimeout(() => finish("unanswered"), seams.timeoutMs ?? ANSWER_TIMEOUT_MS);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline !== -1) finish(parseObject(buffer.slice(0, newline)) ?? "unanswered");
    });
    // ECONNREFUSED is a Unix socket file whose process died; a named pipe goes with its process.
    socket.on("error", (error: NodeJS.ErrnoException) => finish(error.code === "ENOENT" || error.code === "ECONNREFUSED" ? "no-endpoint" : "unanswered"));
    socket.on("close", () => finish("unanswered"));
  });
}

function parseObject(line: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
