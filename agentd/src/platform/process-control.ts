/**
 * How one Picky process stops, force-kills, and recognizes another one, per operating system.
 *
 * POSIX has signals and `ps`; those calls are exactly what the Host and the daemons always used. Windows has neither:
 * `process.kill(pid, "SIGTERM")` is `TerminateProcess`, so no shutdown code runs, and there is no command line to read (audit HP-02,
 * HP-05). There, every Host, daemon, and Host-run gateway listens on a named pipe, opened at start and closed by the kernel when the
 * process dies. It says who runs behind it, and runs the shutdown SIGTERM runs elsewhere.
 *
 * The name. A pipe name is 128 random bits (the control id), chosen by whoever starts the process and recorded where only the user
 * writes: daemons and the gateway in `Host/daemons.json`, the Host beside its `host.pid`. So a pipe that exists under a recorded name is
 * the recorded process, even one too busy to answer, and a reused pid never is. A process that cannot listen under its name takes a new
 * one and reports it (`controlMovedLine`).
 *
 * The conversation, one JSON line each way at a time:
 *   asker  { v, nonce }
 *   server { v, identity, nonce, proof }     the proof covers both nonces and the identity (role, pid, start time)
 *   asker  { type: "terminate", proof }      only to stop it; bound to the same connection, so a captured one is worth nothing later
 *   server { ok, proof }
 * Proofs are HMACs with the support folder's control key (`control-key.ts`), which never travels. An answer without a valid proof is
 * nobody's answer: anyone can list pipe names and take one whose process has died.
 *
 * Who can connect: Node passes no security attributes for a pipe (libuv `pipe_alloc_accept`, CreateNamedPipeW with NULL), so Windows
 * applies its default: full control for the creating user, administrators, and LocalSystem; read only for everyone else. A reader cannot
 * send a request, and this server says nothing unasked. `readableAll`/`writableAll` would widen that and must stay unset. libuv does not
 * set PIPE_REJECT_REMOTE_CLIENTS either, so the same user could connect over SMB; the identity holds nothing secret.
 *
 * Open point: libuv connects without SECURITY_SQOS_PRESENT, so a program that serves a name we connect to and holds
 * SeImpersonatePrivilege (a service) could act as this user. Closing that needs a native client. The random names leave it only the name
 * of a process that has just died.
 *
 * This file imports Node built-ins only, so an entry point can open its endpoint before it loads anything else. The tests run it in plain
 * Node, which strips types and nothing more: no parameter properties or enums here.
 */
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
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
  pipePath?: (controlId: string) => string;
  timeoutMs?: number;
}

/** The bound `ps` has too. A process that is busy loading its modules answers late, not never. */
export const ANSWER_TIMEOUT_MS = 3_000;
const MAX_LINE_CHARS = 16_384;
const PROTOCOL = 1;
const LISTEN_ATTEMPTS = 5;

/**
 * The exit code of a process told to terminate before it had a handler (128 + 15). SIGTERM's default action ends such a process on
 * POSIX, which its parent sees as a signal; the launcher turns this code back into that (audit HP-04).
 */
export const TERMINATED_BEFORE_HANDLER_EXIT_CODE = 143;

// MARK: Names

/** Tells a process the control id its starter recorded. Taken out of the environment at once: a program it starts must not claim the name. */
export const CONTROL_ID_ENV = "PICKY_AGENTD_CONTROL_ID";

const CONTROL_ID = /^[0-9a-f]{32}$/;

export function newControlId(): string {
  return randomBytes(16).toString("hex");
}

export function controlPipePath(controlId: string): string {
  return `\\\\.\\pipe\\picky-agentd-${controlId}`;
}

/** Reads and removes the id this process was started with. */
export function takeControlId(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const id = env[CONTROL_ID_ENV];
  delete env[CONTROL_ID_ENV];
  return id !== undefined && CONTROL_ID.test(id) ? id : undefined;
}

/** What a process writes to its starter when it could not listen under the id it was given. */
export function controlMovedLine(controlId: string): string {
  return `picky-control moved ${controlId}`;
}

export function parseControlMovedLine(line: string): string | undefined {
  return /^picky-control moved ([0-9a-f]{32})$/.exec(line.trim())?.[1];
}

// MARK: This process

export interface ProcessControlOptions {
  role: ProcessRole;
  /** The id the starter recorded. Without one the process picks its own. */
  controlId?: string | undefined;
  /** The support folder's control key. Read per request: the first Host makes it after its endpoint opened. */
  key: () => string | undefined;
  details: () => MaybePromise<ProcessDetails>;
  /** It listens under another id than `controlId`; the starter's record has to follow. */
  onMoved?: (controlId: string) => void;
  onError?: (error: Error) => void;
}

export interface ProcessControlEndpoint {
  /** The id it listens under, once it does; undefined when it could not listen at all. */
  listening: Promise<string | undefined>;
  close: () => void;
}

class PipeEndpoint implements ProcessControlEndpoint {
  readonly listening: Promise<string | undefined>;
  private readonly server: Server;
  private readonly startedAt = new Date(performance.timeOrigin).toISOString();
  private handler: (() => void) | undefined;
  private terminating = false;
  private readonly options: ProcessControlOptions;
  private readonly seams: ProcessControlSeams;

  constructor(options: ProcessControlOptions, seams: ProcessControlSeams) {
    this.options = options;
    this.seams = seams;
    this.server = createServer((socket) => { this.serve(socket).catch(() => socket.destroy()); });
    this.listening = this.listen();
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

  private async listen(): Promise<string | undefined> {
    let failure: Error | undefined;
    for (let attempt = 0; attempt < LISTEN_ATTEMPTS; attempt += 1) {
      const id = attempt === 0 ? this.options.controlId ?? newControlId() : newControlId();
      failure = await new Promise<Error | undefined>((resolve) => {
        this.server.once("error", resolve);
        this.server.listen(pipePathOf(this.seams, id), () => {
          this.server.off("error", resolve);
          resolve(undefined);
        });
      });
      if (failure) continue;
      this.server.on("error", (error) => this.options.onError?.(error));
      if (this.options.controlId !== undefined && id !== this.options.controlId) this.options.onMoved?.(id);
      return id;
    }
    if (failure) this.options.onError?.(failure);
    return undefined;
  }

  private async serve(socket: Socket): Promise<void> {
    socket.setTimeout(this.seams.timeoutMs ?? ANSWER_TIMEOUT_MS, () => socket.destroy());
    const lines = new Lines(socket);
    const hello = parseObject(await lines.next());
    const key = this.options.key();
    // Silence, not a refusal: without the key this process cannot prove that the refusal is its own.
    if (hello?.v !== PROTOCOL || typeof hello.nonce !== "string" || key === undefined) {
      socket.destroy();
      return;
    }
    const identity: ProcessIdentity = { ...(await this.options.details()), role: this.options.role, pid: process.pid, startedAt: this.startedAt, entryPath: process.argv[1] ?? "", execPath: process.execPath };
    const proofs = new Proofs(key, identity, hello.nonce, newNonce());
    // As text: the asker checks the proof over exactly these characters.
    const text = JSON.stringify(identity);
    socket.write(`${JSON.stringify({ v: PROTOCOL, identity: text, nonce: proofs.serverNonce, proof: proofs.of("identity", text) })}\n`);

    const request = parseObject(await lines.next());
    if (!request) return;
    if (request.type !== "terminate" || !proofs.accepts("terminate", request.proof)) {
      socket.end(`${JSON.stringify({ ok: false })}\n`);
      return;
    }
    // The answer is on its way before the shutdown starts; an asker that went away does not stop it.
    socket.end(`${JSON.stringify({ ok: true, proof: proofs.of("terminating") })}\n`, () => this.terminate());
    socket.once("close", () => this.terminate());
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
  current = new PipeEndpoint(options, seams);
  return current;
}

/** The id this process can be asked under: undefined where signals and `ps` do the job, or when it could not listen. */
export async function ownControlId(): Promise<string | undefined> {
  return current?.listening;
}

/**
 * `handler` runs when this process is asked to stop: SIGINT or SIGTERM, or on Windows a `terminate` request, Ctrl+C, Ctrl+Break, or the
 * console window closing (SIGHUP, after which Windows ends the process within about 10 s whatever it does).
 */
export function installTerminationHandler(handler: () => void, seams: ProcessControlSeams = {}): void {
  if (usesPipes(seams)) current?.handleTermination(handler);
  for (const signal of usesPipes(seams) ? (["SIGINT", "SIGBREAK", "SIGHUP"] as const) : (["SIGINT", "SIGTERM"] as const)) process.on(signal, handler);
}

// MARK: Another process

/** A process as its starter recorded it. `controlId` and `key` are only used on Windows. */
export interface ControlledProcess {
  role: ProcessRole;
  pid: number;
  /** Undefined: nothing recorded, so there is nothing to ask. */
  controlId?: string | undefined;
  /** The support folder's control key (`control-key.ts`). */
  key?: string | undefined;
}

/**
 * - `delivered`: the signal was sent, or the process proved itself and said it is stopping.
 * - `no-endpoint`: nothing to ask. The process is gone, or (Windows) has not opened its pipe.
 * - `refused`: something answered that is not this process, or that does not share this folder's key.
 * - `unanswered`: it has a pipe and did not answer in time.
 */
export type TerminationResult = "delivered" | "no-endpoint" | "refused" | "unanswered";

/** Asks a process to shut down. Never throws. Sent before this returns on POSIX. */
export function requestTermination(target: ControlledProcess, seams: ProcessControlSeams = {}): MaybePromise<TerminationResult> {
  if (!usesPipes(seams)) {
    try {
      process.kill(target.pid, "SIGTERM");
      return "delivered";
    } catch {
      return "no-endpoint";
    }
  }
  return converse(target, seams, async (lines, proofs, send) => {
    send({ type: "terminate", proof: proofs.of("terminate") });
    const reply = parseObject(await lines.next());
    if (!reply) return "unanswered" as const;
    return reply.ok === true && proofs.accepts("terminating", reply.proof) ? "delivered" as const : "refused" as const;
  }).then((outcome) => (outcome === "unverified" ? "refused" : outcome));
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

/**
 * Windows only: who runs behind a recorded control id.
 * - `no-endpoint`: no pipe of that name, so the recorded process is gone or has not opened it yet. Answered at once.
 * - `unanswered`: the pipe is there and says nothing in time. It is the recorded process, busy or hung.
 * - `unverified`: something else answered under the name, or denied the connection.
 */
export function identifyProcess(target: ControlledProcess, seams: ProcessControlSeams = {}): Promise<ProcessIdentity | "no-endpoint" | "unanswered" | "unverified"> {
  return converse(target, seams, async (_lines, _proofs, _send, identity) => identity);
}

const HOST_ENTRY = /[/\\]host[/\\]index\.(?:js|ts)(?:\s|$)/;

/** POSIX only: whether a live pid runs a Host entry, of any build: `host/index.js` (built) or `host/index.ts` (tsx). */
export function runsHostEntry(pid: number): boolean {
  const command = processCommand(pid);
  return command !== undefined && HOST_ENTRY.test(command);
}

// MARK: Internals

/** POSIX can signal a whole process group through its negative id; Windows has no such group, so callers walk their own records. */
export function hasSignalableProcessGroups(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== "win32";
}

export function usesPipes(seams: ProcessControlSeams): boolean {
  return (seams.platform ?? process.platform) === "win32";
}

function pipePathOf(seams: ProcessControlSeams, controlId: string): string {
  return (seams.pipePath ?? controlPipePath)(controlId);
}

function newNonce(): string {
  return randomBytes(16).toString("base64url");
}

/** The proofs of one connection: each is bound to its purpose, the process, and the nonces both sides chose. */
class Proofs {
  readonly serverNonce: string;
  private readonly key: string;
  private readonly process: Pick<ProcessIdentity, "role" | "pid" | "startedAt">;
  private readonly clientNonce: string;

  constructor(key: string, process: Pick<ProcessIdentity, "role" | "pid" | "startedAt">, clientNonce: string, serverNonce: string) {
    this.key = key;
    this.process = process;
    this.clientNonce = clientNonce;
    this.serverNonce = serverNonce;
  }

  of(purpose: "identity" | "terminate" | "terminating", content = ""): string {
    const { role, pid, startedAt } = this.process;
    return createHmac("sha256", this.key).update(JSON.stringify([PROTOCOL, purpose, role, pid, startedAt, this.clientNonce, this.serverNonce, content])).digest("base64url");
  }

  accepts(purpose: "identity" | "terminate" | "terminating", proof: unknown, content = ""): boolean {
    if (typeof proof !== "string") return false;
    const expected = Buffer.from(this.of(purpose, content));
    const given = Buffer.from(proof);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}

type NoConversation = "no-endpoint" | "unanswered" | "unverified";

/** Connects, checks that the recorded process is who answers, and goes on with `next`. One bound covers all of it. */
function converse<T extends string | ProcessIdentity>(
  target: ControlledProcess,
  seams: ProcessControlSeams,
  next: (lines: Lines, proofs: Proofs, send: (message: Record<string, unknown>) => void, identity: ProcessIdentity) => Promise<T>,
): Promise<T | NoConversation> {
  const { controlId, key } = target;
  if (controlId === undefined) return Promise.resolve("no-endpoint");
  return new Promise((resolve) => {
    const socket = connect(pipePathOf(seams, controlId));
    const finish = (outcome: T | NoConversation): void => {
      clearTimeout(timer);
      resolve(outcome);
      socket.destroy();
    };
    const timer = setTimeout(() => finish("unanswered"), seams.timeoutMs ?? ANSWER_TIMEOUT_MS);
    const send = (message: Record<string, unknown>): void => { socket.write(`${JSON.stringify(message)}\n`); };
    socket.on("error", (error: NodeJS.ErrnoException) => finish(connectFailure(error.code)));
    const lines = new Lines(socket);
    const clientNonce = newNonce();
    socket.on("connect", () => send({ v: PROTOCOL, nonce: clientNonce }));
    const talk = async (): Promise<T | NoConversation> => {
      const line = await lines.next();
      if (line === undefined) return lines.overflowed ? "unverified" : "unanswered";
      // Without the key nobody's answer can be checked; the pipe is still the recorded one.
      if (key === undefined) return "unanswered";
      const answer = parseObject(line);
      if (answer?.v !== PROTOCOL || typeof answer.identity !== "string" || typeof answer.nonce !== "string") return "unverified";
      const identity = parseObject(answer.identity) as ProcessIdentity | undefined;
      if (identity?.role !== target.role || identity.pid !== target.pid) return "unverified";
      const proofs = new Proofs(key, identity, clientNonce, answer.nonce);
      return proofs.accepts("identity", answer.proof, answer.identity) ? next(lines, proofs, send, identity) : "unverified";
    };
    talk().then(finish, () => finish("unverified"));
  });
}

function connectFailure(code: string | undefined): NoConversation {
  // ECONNREFUSED is a Unix socket file whose process died; a named pipe goes with its process.
  if (code === "ENOENT" || code === "ECONNREFUSED") return "no-endpoint";
  // Another account's pipe: whoever took the name is not what was recorded.
  return code === "EACCES" || code === "EPERM" ? "unverified" : "unanswered";
}

/** The lines of one socket, in order. `next` is undefined once the socket closed, or after a line too long to be one of ours. */
class Lines {
  overflowed = false;
  private buffer = "";
  private readonly ready: string[] = [];
  private ended = false;
  private waiting: ((line: string | undefined) => void) | undefined;

  constructor(socket: Socket) {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      if (this.ended) return;
      this.buffer += chunk;
      for (let newline = this.buffer.indexOf("\n"); newline !== -1; newline = this.buffer.indexOf("\n")) {
        this.ready.push(this.buffer.slice(0, newline));
        this.buffer = this.buffer.slice(newline + 1);
      }
      if (this.buffer.length > MAX_LINE_CHARS || this.ready.length > 4) {
        this.overflowed = true;
        this.end();
        socket.destroy();
      }
      this.deliver();
    });
    // A server socket has no other listener for it; `close` follows.
    socket.on("error", () => {});
    socket.on("close", () => this.end());
  }

  next(): Promise<string | undefined> {
    return new Promise((resolve) => {
      this.waiting = resolve;
      this.deliver();
    });
  }

  private end(): void {
    this.ended = true;
    this.deliver();
  }

  private deliver(): void {
    if (!this.waiting || (this.ready.length === 0 && !this.ended)) return;
    const waiting = this.waiting;
    this.waiting = undefined;
    waiting(this.ready.shift());
  }
}

function parseObject(line: string | undefined): Record<string, unknown> | undefined {
  if (line === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
