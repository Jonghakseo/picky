/**
 * The one connection to the Host's session endpoint (docs/per-pickle-daemon-topology.md), registered as `registration.ts` says.
 *
 * It finds the Host through the support folder's connection file, read again for every attempt because a restarted Host has a
 * new port and token. It checks the protocol version and the build before anything is sent, registers, matches answers to
 * commands, and connects again with the Mac app's waits (`Picky/PickyAgentClient.swift`). It never sends a command twice: a
 * command left without an answer ends as `HostNoAnswerError`, and its caller decides.
 *
 * Frames are not validated with the protocol's schemas: the peer is our own Host on loopback behind a token, and a bootstrap is
 * tens of megabytes. The fold checks the envelope of what it applies.
 */
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { PROTOCOL_VERSION } from "@src/protocol-base";
import type { HostConnectionStatus } from "../page/protocol";
import { errorMessage, silentLog, type Log } from "../log";
import { findHostEndpoint, type HostEndpoint, type VerifyHost } from "./connection-info";
import { HostCommandError, HostNoAnswerError, HostNotConnectedError } from "./errors";
import type { Registration } from "./registration";

/** The Host closes with this after sessions left its table: connect at once and take a new bootstrap. */
const MEMBERSHIP_CHANGED_CLOSE_CODE = 4000;
/** Events that answer a streamed command. A late one is dropped here and reaches nothing else. */
const STREAM_EVENT_TYPES: ReadonlySet<string> = new Set(["repositoryResult", "repositoryRemoteResult"]);
/** An answer with a secret goes to whoever asked and nowhere else, however late it comes. */
const PRIVATE_EVENT_TYPE = "appSecretValue";

export interface HostFrame {
  type: string;
  [key: string]: unknown;
}
export type HostCommand = HostFrame;

export interface HostClientHandlers {
  onStatus(status: HostConnectionStatus, endpoint?: HostEndpoint): void;
  /** The registration is about to leave under this id: only a bootstrap completion that names it counts. */
  onRegistering(bootstrapId: string): void;
  /** Every frame that is not an answer to a command, in the order the Host sent it. */
  onFrame(frame: HostFrame): void;
  /** A command is about to leave. */
  onCommand?(command: HostCommand): void;
}

export interface HostClientTiming {
  /** Until the first `hello`, for `startupWindowMs`: a Host that is still starting is found quickly. */
  startupRetryMs: number;
  startupWindowMs: number;
  /** Doubles with every failure in a row, up to the maximum. */
  retryMs: number;
  maxRetryMs: number;
  /** For a Host that is not there yet or still starts: looking is cheap and it will come, so these waits do not grow past this. */
  maxAbsentRetryMs: number;
  /** For the handshake, then for `hello`. */
  stepTimeoutMs: number;
  /**
   * Without any frame while registering. The primary acknowledges a registration only after every snapshot, which takes as long as
   * it takes; the Host itself waits 30 s for a silent daemon before it goes on without it (`bootstrapTimeoutMs`).
   */
  registrationIdleMs: number;
  commandTimeoutMs: number;
  /** How long a command waits for the `hello` of a connection that is being made. */
  readyTimeoutMs: number;
}

const DEFAULT_TIMING: HostClientTiming = {
  startupRetryMs: 250,
  startupWindowMs: 10_000,
  retryMs: 1_000,
  maxRetryMs: 30_000,
  maxAbsentRetryMs: 2_000,
  stepTimeoutMs: 10_000,
  registrationIdleMs: 40_000,
  commandTimeoutMs: 10_000,
  readyTimeoutMs: 5_000,
};
/** Refusals in a row after which the user is told. */
const REPORTED_REGISTRATION_REFUSALS = 3;

export interface HostClientOptions {
  supportDir: string;
  /** Asked for every connection: what this client serves can change between two. */
  registration(): Registration;
  /** The Host build that belongs to this client. A Host of another build is not talked to. Absent: any build (development). */
  expectedBuildId?: string;
  /** Tests that stand in for the Host in their own process replace it. */
  verifyHost?: VerifyHost;
  handlers: HostClientHandlers;
  timing?: Partial<HostClientTiming>;
  log?: Log;
}

interface Pending {
  type: string;
  resolve(reply: HostFrame | undefined): void;
  reject(error: Error): void;
  timer?: NodeJS.Timeout;
  /** The event that answers the command; it comes before the `ack`. */
  matches?: (frame: HostFrame) => boolean;
  /** No `ack` follows that event. */
  endsWithReply?: boolean;
  reply?: HostFrame;
}

export interface HostStreamListener {
  onEvent(frame: HostFrame): void;
  /** The Host refused the command, or the connection was lost. The stream is over. */
  onFail(error: Error): void;
}

export interface HostStream {
  id: string;
  /** Stops listening; later parts are dropped. */
  close(): void;
}

export class HostClient {
  private readonly timing: HostClientTiming;
  private readonly log: Log;
  private readonly handlers: HostClientHandlers;
  private socket?: WebSocket;
  /** The registration left on this socket. Commands may follow it: the Host reads them in order. */
  private greeted = false;
  private registered = false;
  /** An attempt is under way: from the look for the Host to its `hello`. */
  private isConnecting = false;
  /** Commands given meanwhile, in their order. */
  private readonly waitingForHello = new Set<(socket?: WebSocket) => void>();
  private running = false;
  /** Grows whenever the current attempt is given up, so what an older one still does is ignored. */
  private attempt = 0;
  private retryTimer?: NodeJS.Timeout;
  private stepTimer?: NodeJS.Timeout;
  private failures = 0;
  private refusals = 0;
  private lastRunId?: string;
  private startedAt = 0;
  private everGreeted = false;
  private readonly pending = new Map<string, Pending>();
  /** Commands whose wait ran out on this connection, with what their acknowledgement still changes. */
  private readonly late = new Map<string, () => void>();
  private readonly streams = new Map<string, HostStreamListener>();

  constructor(private readonly options: HostClientOptions) {
    this.timing = { ...DEFAULT_TIMING, ...options.timing };
    this.log = options.log ?? silentLog;
    this.handlers = options.handlers;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.startedAt = Date.now();
    this.handlers.onStatus("connecting");
    void this.connect();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.abandon();
    this.handlers.onStatus("stopped");
  }

  /** Gives the connection up and makes a new one now, whose bootstrap replaces every session. */
  reconnect(reason: string): void {
    if (!this.running) return;
    this.log("host reconnect", { reason });
    this.failures = 0;
    this.abandon();
    this.handlers.onStatus("connecting");
    void this.connect();
  }

  /**
   * Says again what this client serves, on the same connection: the Host changes what it sends, and nothing on screen comes anew. Before
   * the first registration was taken it makes a new connection, whose registration is the new one.
   */
  registerAgain(reason: string): void {
    if (!this.running) return;
    const socket = this.readySocket();
    if (!socket || !this.registered) return this.reconnect(reason);
    this.log("host registration changes", { reason });
    this.exchange(socket, { type: "registerAppCapabilities", ...this.options.registration() }, {}).catch((error: unknown) => {
      this.log("host registration did not change", { error: errorMessage(error) });
      if (this.socket === socket) this.reconnect(reason);
    });
  }

  /** Resolves on the Host's `ack`. `onLateAck` runs when that comes on this connection after the time limit. */
  async send(command: HostCommand, options: { id?: string; timeoutMs?: number; onLateAck?: () => void } = {}): Promise<void> {
    await this.dispatch(command, options);
  }

  /** Resolves on the `ack` with the event that `matches`, or with undefined when none came. */
  async sendForOutcome(command: HostCommand, options: { id: string; timeoutMs?: number; matches: (frame: HostFrame) => boolean }): Promise<HostFrame | undefined> {
    return await this.dispatch(command, options);
  }

  /** Resolves with the event that answers the command: by default the one that carries its id as `requestId` or `commandId`. */
  async request(command: HostCommand, options: { id?: string; timeoutMs?: number | "none"; matches?: (frame: HostFrame) => boolean; endsWithReply?: boolean } = {}): Promise<HostFrame> {
    const id = options.id ?? randomUUID();
    const matches = options.matches ?? ((frame) => frame.commandId === id || frame.requestId === id);
    const reply = await this.dispatch(command, { ...options, id, matches });
    if (!reply) throw new HostCommandError(`The Host acknowledged ${command.type} without an answer.`, "noReply");
    return reply;
  }

  /** A command answered by a stream of events and no `ack` (the repository queries). Throws when not connected. */
  openStream(command: HostCommand, listener: HostStreamListener): HostStream {
    const socket = this.readySocket();
    if (!socket) throw new HostNotConnectedError();
    const id = randomUUID();
    this.streams.set(id, listener);
    this.write(socket, id, command);
    return { id, close: () => void this.streams.delete(id) };
  }

  /** A command the Host never answers (`cancelRepositoryQuery`). */
  sendUnanswered(command: HostCommand): void {
    const socket = this.readySocket();
    if (socket) this.write(socket, randomUUID(), command);
  }

  // MARK: Commands

  private readySocket(): WebSocket | undefined {
    return this.greeted && this.socket?.readyState === WebSocket.OPEN ? this.socket : undefined;
  }

  private dispatch(command: HostCommand, options: { id?: string; timeoutMs?: number | "none"; matches?: Pending["matches"]; endsWithReply?: boolean; onLateAck?: () => void }): Promise<HostFrame | undefined> {
    const socket = this.readySocket();
    if (socket) return this.exchange(socket, command, options);
    if (!this.isConnecting) return Promise.reject(new HostNotConnectedError());
    return new Promise((resolve, reject) => {
      const go = (ready?: WebSocket): void => {
        clearTimeout(timer);
        this.waitingForHello.delete(go);
        if (ready) this.exchange(ready, command, options).then(resolve, reject);
        else reject(new HostNotConnectedError());
      };
      const timer = setTimeout(go, this.timing.readyTimeoutMs);
      this.waitingForHello.add(go);
    });
  }

  private endWaiting(socket?: WebSocket): void {
    this.isConnecting = false;
    for (const go of [...this.waitingForHello]) go(socket);
  }

  private exchange(
    socket: WebSocket,
    command: HostCommand,
    { id = randomUUID(), timeoutMs = this.timing.commandTimeoutMs, matches, endsWithReply, onLateAck }: { id?: string; timeoutMs?: number | "none"; matches?: Pending["matches"]; endsWithReply?: boolean; onLateAck?: () => void },
  ): Promise<HostFrame | undefined> {
    return new Promise((resolve, reject) => {
      const timer = timeoutMs === "none" ? undefined : setTimeout(() => {
        this.pending.delete(id);
        if (onLateAck) this.late.set(id, onLateAck);
        reject(new HostNoAnswerError(`The Host did not answer ${command.type} in time.`, "timeout"));
      }, timeoutMs);
      this.pending.set(id, { type: command.type, resolve, reject, ...(timer ? { timer } : {}), ...(matches ? { matches } : {}), ...(endsWithReply ? { endsWithReply } : {}) });
      this.write(socket, id, command);
    });
  }

  private write(socket: WebSocket, id: string, command: HostCommand): void {
    this.handlers.onCommand?.(command);
    socket.send(JSON.stringify({ ...command, id, protocolVersion: PROTOCOL_VERSION }));
  }

  private failWaiting(): void {
    const pending = [...this.pending.values()];
    const streams = [...this.streams.values()];
    this.pending.clear();
    this.late.clear();
    this.streams.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      entry.reject(new HostNoAnswerError(`The connection was lost before the Host answered ${entry.type}.`, "disconnected"));
    }
    for (const stream of streams) stream.onFail(new HostNoAnswerError("The connection was lost before the Host finished its answer.", "disconnected"));
  }

  // MARK: Connecting

  private abandon(): void {
    this.attempt += 1;
    clearTimeout(this.retryTimer);
    clearTimeout(this.stepTimer);
    const socket = this.socket;
    this.socket = undefined;
    this.greeted = false;
    this.registered = false;
    if (socket) {
      socket.removeAllListeners();
      // A socket closed while it connects still emits an error.
      socket.on("error", () => {});
      socket.terminate();
    }
    this.failWaiting();
    this.endWaiting();
  }

  private async connect(): Promise<void> {
    const attempt = this.attempt;
    this.isConnecting = true;
    const found = await findHostEndpoint(this.options.supportDir, this.options.verifyHost);
    if (attempt !== this.attempt) return;
    if (found.kind === "missing") return this.retry("hostMissing");
    const { endpoint } = found;
    // What an earlier run did says nothing about this one.
    if (endpoint.hostRunId !== this.lastRunId) this.failures = 0;
    this.lastRunId = endpoint.hostRunId;
    if (found.kind === "otherProtocol") return this.retry("protocolMismatch", endpoint);
    if (this.options.expectedBuildId !== undefined && endpoint.hostBuildId !== this.options.expectedBuildId) return this.retry("buildMismatch", endpoint);
    this.open(endpoint);
  }

  private open(endpoint: HostEndpoint): void {
    const socket = new WebSocket(endpoint.url, {
      headers: { Authorization: `Bearer ${endpoint.token}` },
      handshakeTimeout: this.timing.stepTimeoutMs,
      // The Host is on loopback: compression would only cost time.
      perMessageDeflate: false,
    });
    this.socket = socket;
    let refusal: HostConnectionStatus = "connecting";
    const lost = (status: HostConnectionStatus, immediately = false): void => {
      if (this.socket !== socket) return;
      this.abandon();
      this.retry(status, endpoint, immediately);
    };
    socket.on("unexpected-response", (_request, response) => {
      refusal = response.statusCode === 503 ? "hostStarting" : response.statusCode === 401 ? "unauthorized" : "connecting";
      response.resume();
      lost(refusal);
    });
    socket.on("open", () => {
      this.expectFrame(this.timing.stepTimeoutMs, lost);
    });
    socket.on("message", (data) => {
      if (this.socket !== socket) return;
      const frame = readFrame(data.toString());
      if (!frame) return this.log("host frame unreadable");
      if (frame.type === "hello") return this.greet(socket, endpoint, frame, lost);
      if (!this.registered) this.expectFrame(this.timing.registrationIdleMs, lost);
      this.receive(frame);
    });
    socket.on("error", (error) => {
      this.log("host socket error", { error: errorMessage(error) });
      lost(refusal);
    });
    socket.on("close", (code) => {
      this.log("host socket closed", { code });
      lost("connecting", code === MEMBERSHIP_CHANGED_CLOSE_CODE && this.registered);
    });
  }

  /** Gives this attempt up when nothing arrives in time. Every frame starts the wait again. */
  private expectFrame(timeoutMs: number, lost: (status: HostConnectionStatus) => void): void {
    clearTimeout(this.stepTimer);
    this.stepTimer = setTimeout(() => lost("connecting"), timeoutMs);
  }

  private greet(socket: WebSocket, endpoint: HostEndpoint, hello: HostFrame, lost: (status: HostConnectionStatus) => void): void {
    this.expectFrame(this.timing.registrationIdleMs, lost);
    const supported = Array.isArray(hello.supportedProtocolVersions) ? (hello.supportedProtocolVersions as unknown[]) : [];
    if (!supported.includes(PROTOCOL_VERSION)) return lost("protocolMismatch");
    this.everGreeted = true;
    const id = randomUUID();
    this.handlers.onRegistering(id);
    const command = { type: "registerAppCapabilities", ...this.options.registration() };
    const answered = this.exchange(socket, command, { id, timeoutMs: "none" });
    this.greeted = true;
    this.endWaiting(socket);
    answered.then(
      () => {
        if (this.socket !== socket) return;
        clearTimeout(this.stepTimer);
        this.registered = true;
        this.failures = 0;
        this.refusals = 0;
        this.handlers.onStatus("connected", endpoint);
      },
      // Only the Host's own refusal gets here: a lost connection and a silent Host give the socket up first.
      (error: unknown) => {
        if (this.socket !== socket) return;
        this.log("host registration failed", { error: errorMessage(error) });
        this.refusals += 1;
        lost(this.refusals >= REPORTED_REGISTRATION_REFUSALS ? "registrationRejected" : "connecting");
      },
    );
  }

  private retry(status: HostConnectionStatus, endpoint?: HostEndpoint, immediately = false): void {
    this.endWaiting();
    if (!this.running) return;
    this.handlers.onStatus(status, endpoint);
    const attempt = this.attempt;
    this.retryTimer = setTimeout(() => {
      if (attempt === this.attempt) void this.connect();
    }, immediately ? 0 : this.retryDelay(status));
  }

  private retryDelay(status: HostConnectionStatus): number {
    const { startupRetryMs, startupWindowMs, retryMs, maxRetryMs, maxAbsentRetryMs } = this.timing;
    if (!this.everGreeted && Date.now() - this.startedAt < startupWindowMs) return startupRetryMs;
    const delay = Math.min(retryMs * 2 ** Math.min(this.failures, 20), maxRetryMs);
    // Waiting for a Host to come up is no failure, and must not make the first real one wait long.
    if (status === "hostMissing" || status === "hostStarting") return Math.min(delay, maxAbsentRetryMs);
    this.failures += 1;
    return delay;
  }

  // MARK: Frames

  private receive(frame: HostFrame): void {
    const commandId = typeof frame.commandId === "string" ? frame.commandId : undefined;
    if (STREAM_EVENT_TYPES.has(frame.type)) {
      if (commandId) this.streams.get(commandId)?.onEvent(frame);
      return;
    }
    // An error without a command is news of the daemon's own, for whoever listens.
    if (frame.type === "ack" || (frame.type === "error" && commandId !== undefined)) return this.settle(frame, commandId);
    for (const [id, pending] of this.pending) {
      if (pending.reply || !pending.matches?.(frame)) continue;
      pending.reply = frame;
      if (pending.endsWithReply) {
        this.pending.delete(id);
        clearTimeout(pending.timer);
        pending.resolve(frame);
      }
      break;
    }
    if (frame.type !== PRIVATE_EVENT_TYPE) this.handlers.onFrame(frame);
  }

  private settle(frame: HostFrame, commandId: string | undefined): void {
    const error = frame.type === "error"
      ? new HostCommandError(typeof frame.message === "string" ? frame.message : "The Host refused the command.", typeof frame.code === "string" ? frame.code : "failed")
      : undefined;
    const stream = commandId ? this.streams.get(commandId) : undefined;
    if (commandId && stream && error) {
      this.streams.delete(commandId);
      stream.onFail(error);
      return;
    }
    const pending = commandId ? this.pending.get(commandId) : undefined;
    if (!commandId || !pending) {
      const onLateAck = commandId ? this.late.get(commandId) : undefined;
      if (commandId) this.late.delete(commandId);
      if (!error) onLateAck?.();
      if (error) this.log("host error without a waiting command", { code: error.code });
      return;
    }
    this.pending.delete(commandId);
    clearTimeout(pending.timer);
    if (error) pending.reject(error);
    else pending.resolve(pending.reply);
  }
}

function readFrame(text: string): HostFrame | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && typeof (value as HostFrame).type === "string" ? (value as HostFrame) : undefined;
  } catch {
    return undefined;
  }
}
