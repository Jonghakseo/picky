/**
 * The WebSocket to the Host's session endpoint, which behaves like one agentd
 * (docs/remote-pwa-implementation.md 2.5, docs/multi-platform-plan.md 6.3).
 *
 * The gateway registers as a `core` client with `sessionProjectionV2`, so the
 * Host bootstraps it with snapshots and then streams transactions, exactly
 * like the Mac app. Frames are not re-validated with the protocol zod schemas:
 * the peer is our own daemon on loopback behind a bearer token, and parsing a
 * full session snapshot twice per frame is the one cost this path cannot pay.
 */
import WebSocket from "ws";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { PickyAgentSession, PickySessionProjectionMutation } from "../protocol.js";
import { errorMessage, logGateway } from "./log.js";
import { randomId } from "./storage.js";

export const DAEMON_COMMAND_TIMEOUT_MS = 10_000;
/** What a link registers for unless its owner asks for more: the projection stream every core client gets. */
const DEFAULT_CAPABILITIES: readonly string[] = ["sessionProjectionV2"];
const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 10_000;

/**
 * A command left on the socket and no answer will come: its wait ran out, the link dropped or reconnected, or the gateway is
 * stopping. The other side may still have carried it out. `reason` says which; the message stays as it always read.
 */
export class DaemonNoAnswerError extends Error {
  constructor(message: string, readonly reason: "timeout" | "disconnected" | "stopped") {
    super(message);
    this.name = "DaemonNoAnswerError";
  }
}

/** A daemon (or the Host, for a command it could not deliver) answered a command with an `error` event. */
export class DaemonCommandError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = "DaemonCommandError";
  }
}

export type DaemonSnapshotFrame = {
  type: "sessionProjectionSnapshot";
  requestId?: string;
  sessionId: string;
  epoch: string;
  revision: number;
  complete: boolean;
  omittedFields: string[];
  projection: PickyAgentSession;
};

export type DaemonTransactionFrame = {
  type: "sessionProjectionTransaction";
  sessionId: string;
  epoch: string;
  baseRevision: number;
  revision: number;
  mutations: PickySessionProjectionMutation[];
};

/** The end of a bootstrap: the sessions the Host holds for the registration that asked. */
export type DaemonBootstrapCompleteFrame = {
  type: "sessionProjectionBootstrapComplete";
  epoch: string;
  bootstrapId: string;
  sessionIds: string[];
  /** Only a Host sets it: it could not hear from every daemon, so `sessionIds` may omit live sessions. */
  partial?: boolean;
};

export interface DaemonEvent {
  type: string;
  [key: string]: unknown;
}

export interface DaemonLinkHandlers {
  onSnapshot: (frame: DaemonSnapshotFrame) => void;
  onTransaction: (frame: DaemonTransactionFrame) => void;
  /**
   * The completion that answers this link's current registration, once. A completion for any
   * other id (an earlier registration, another subscriber) never reaches the handler.
   */
  onBootstrapComplete?: (frame: DaemonBootstrapCompleteFrame) => void;
  /** Another client deleted this session for good; the Host keeps the connection and says so. */
  onSessionRemoved?: (sessionId: string) => void;
  onEvent: (event: DaemonEvent) => void;
  onConnectionChange: (connected: boolean) => void;
}

export interface DaemonCommand {
  type: string;
  [key: string]: unknown;
}

/**
 * A command the Host answers with events that carry the command's id and no `ack` (the repository queries): the events
 * go to the listener, and the stream ends when the Host answers the command with an `error`, when the link drops, or when
 * the owner closes it. An `error` that comes after the stream ended is dropped here and reaches nothing else.
 */
export interface DaemonStreamListener {
  onEvent: (event: DaemonEvent) => void;
  /** The Host's `error` for this command, or the link dropping. The stream is over. */
  onFail: (error: Error) => void;
}

export interface DaemonStream {
  /** The command's id, for a follow-up command that names it (`cancelRepositoryQuery`). */
  id: string;
  /** Stops listening. Later events and errors for the id are dropped. */
  close: () => void;
}

/** Events that answer a stream's command and that no other listener of the link ever sees. */
const STREAM_EVENT_TYPES: ReadonlySet<string> = new Set(["repositoryResult", "repositoryRemoteResult"]);

/**
 * Some daemon commands correlate their reply through a `requestId` that must
 * equal the command id (`getSessionProjectionSnapshot`), so a builder gets the
 * generated id.
 */
export type DaemonCommandInput = DaemonCommand | ((commandId: string) => DaemonCommand);

interface PendingCommand {
  resolve: (event: DaemonEvent | undefined) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  /** When set, the command resolves on this event rather than on `ack`. */
  match?: (event: DaemonEvent) => boolean;
  matched?: DaemonEvent;
}

export class DaemonLink {
  private socket?: WebSocket;
  private reconnectTimer?: NodeJS.Timeout;
  private reconnectDelayMs = RECONNECT_MIN_MS;
  private stopped = false;
  private registered = false;
  /** The command id of the registration on the current socket; its completion is the only one that counts. */
  private registrationId?: string;
  private readonly pending = new Map<string, PendingCommand>();
  private readonly streams = new Map<string, DaemonStreamListener>();

  constructor(
    readonly url: string,
    private token: string,
    private readonly handlers: DaemonLinkHandlers,
    private readonly label: string,
    /** Named in the registration. The Host's own capabilities (`pickleFolders`) ride along with `sessionProjectionV2`. */
    private readonly capabilities: readonly string[] = DEFAULT_CAPABILITIES,
  ) {}

  get connected(): boolean {
    return this.registered && this.socket?.readyState === WebSocket.OPEN;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  /** A new `hub.host` can rotate the shared token without changing the url. */
  updateToken(token: string): void {
    if (this.token === token) return;
    this.token = token;
    this.reconnect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.failPending(new DaemonNoAnswerError("daemon link stopped", "stopped"));
    const socket = this.socket;
    this.socket = undefined;
    this.registered = false;
    this.registrationId = undefined;
    socket?.removeAllListeners();
    socket?.close();
  }

  /** Resolves on the daemon's `ack`, rejects on its `error` for this command. */
  async send(command: DaemonCommandInput, timeoutMs = DAEMON_COMMAND_TIMEOUT_MS): Promise<void> {
    await this.dispatch(command, undefined, timeoutMs);
  }

  /** Resolves with the correlated reply event (runtime options, diff, snapshot). */
  async request(
    command: DaemonCommandInput,
    match: (event: DaemonEvent) => boolean,
    timeoutMs = DAEMON_COMMAND_TIMEOUT_MS,
  ): Promise<DaemonEvent> {
    const event = await this.dispatch(command, match, timeoutMs);
    if (!event) throw new Error("daemon returned no reply");
    return event;
  }

  /**
   * Sends a command whose answer is a stream of events (see `DaemonStream`). Throws when the link is not connected, so a
   * caller that is told "not connected" knows nothing was sent.
   */
  openStream(input: DaemonCommandInput, listener: DaemonStreamListener): DaemonStream {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || !this.registered) {
      throw new Error(`daemon ${this.label} is not connected`);
    }
    const id = randomId(9);
    const command = typeof input === "function" ? input(id) : input;
    this.streams.set(id, listener);
    socket.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...command }));
    return { id, close: () => void this.streams.delete(id) };
  }

  /** Sends a command the Host never answers (`cancelRepositoryQuery`). Does nothing when the link is not connected. */
  sendUnanswered(command: DaemonCommand): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ id: randomId(9), protocolVersion: PROTOCOL_VERSION, ...command }));
  }

  private dispatch(
    input: DaemonCommandInput,
    match: ((event: DaemonEvent) => boolean) | undefined,
    timeoutMs: number,
  ): Promise<DaemonEvent | undefined> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`daemon ${this.label} is not connected`));
    }
    const id = randomId(9);
    const command = typeof input === "function" ? input(id) : input;
    return new Promise<DaemonEvent | undefined>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new DaemonNoAnswerError(`daemon ${this.label} timed out on ${command.type}`, "timeout"));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, ...(match ? { match } : {}) });
      socket.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...command }));
    });
  }

  private connect(): void {
    if (this.stopped) return;
    const socket = new WebSocket(this.url, { headers: { Authorization: `Bearer ${this.token}` } });
    this.socket = socket;
    this.registered = false;
    this.registrationId = undefined;

    socket.on("open", () => logGateway("daemon socket open", { daemon: this.label }));
    socket.on("message", (data) => this.handleMessage(socket, data.toString()));
    socket.on("error", (error) => logGateway("daemon socket error", { daemon: this.label, error: errorMessage(error) }));
    socket.on("close", () => {
      if (this.socket !== socket) return;
      const wasConnected = this.registered;
      this.registered = false;
      this.registrationId = undefined;
      this.socket = undefined;
      this.failPending(new DaemonNoAnswerError(`daemon ${this.label} disconnected`, "disconnected"));
      if (wasConnected) this.handlers.onConnectionChange(false);
      this.scheduleReconnect();
    });
  }

  private reconnect(): void {
    this.socket?.removeAllListeners();
    this.socket?.close();
    this.socket = undefined;
    this.registered = false;
    this.registrationId = undefined;
    this.failPending(new DaemonNoAnswerError(`daemon ${this.label} reconnecting`, "disconnected"));
    this.connect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(delay * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private handleMessage(socket: WebSocket, raw: string): void {
    let event: DaemonEvent;
    try {
      event = JSON.parse(raw) as DaemonEvent;
    } catch {
      return;
    }
    if (typeof event?.type !== "string") return;

    if (event.type === "hello") {
      void this.register(socket);
      return;
    }
    if (this.routeStreamMessage(event)) return;
    if (event.type === "ack" || event.type === "error") {
      this.settle(event);
      return;
    }
    this.resolveMatching(event);

    // Frames from our own daemon are trusted without re-validation (see the file header).
    if (event.type === "sessionProjectionSnapshot") {
      this.handlers.onSnapshot(event as DaemonSnapshotFrame);
      return;
    }
    if (event.type === "sessionProjectionTransaction") {
      this.handlers.onTransaction(event as DaemonTransactionFrame);
      return;
    }
    if (event.type === "sessionProjectionRemoved") {
      if (typeof event.sessionId === "string") this.handlers.onSessionRemoved?.(event.sessionId);
      return;
    }
    if (event.type === "sessionProjectionBootstrapComplete") {
      if (this.registrationId === undefined || event.bootstrapId !== this.registrationId) return;
      this.registrationId = undefined;
      this.handlers.onBootstrapComplete?.(event as DaemonBootstrapCompleteFrame);
      return;
    }
    this.handlers.onEvent(event);
  }

  private async register(socket: WebSocket): Promise<void> {
    try {
      // The completion can arrive before the ack (the Host acks as soon as the primary does), so the id has to be known when the command leaves.
      await this.send((commandId) => {
        this.registrationId = commandId;
        return { type: "registerAppCapabilities", capabilities: [...this.capabilities], profile: "core" };
      });
      if (this.socket !== socket) return;
      this.registered = true;
      this.reconnectDelayMs = RECONNECT_MIN_MS;
      logGateway("daemon registered", { daemon: this.label });
      this.handlers.onConnectionChange(true);
    } catch (error) {
      logGateway("daemon registration failed", { daemon: this.label, error: errorMessage(error) });
      socket.close();
    }
  }

  private resolveMatching(event: DaemonEvent): void {
    for (const [id, pending] of this.pending) {
      if (!pending.match || pending.matched || !pending.match(event)) continue;
      pending.matched = event;
      // The daemon sends the reply event before the ack; `settle` finishes it so
      // a command that silently produced no reply still fails instead of hanging.
      this.pending.set(id, pending);
      return;
    }
  }

  private settle(event: DaemonEvent): void {
    const commandId = typeof event.commandId === "string" ? event.commandId : undefined;
    if (!commandId) return;
    const pending = this.pending.get(commandId);
    if (!pending) return;
    this.pending.delete(commandId);
    clearTimeout(pending.timer);
    if (event.type === "error") {
      pending.reject(new DaemonCommandError(
        typeof event.message === "string" ? event.message : "daemon command failed",
        typeof event.code === "string" ? event.code : undefined,
      ));
      return;
    }
    pending.resolve(pending.matched);
  }

  /**
   * The events that answer a stream's command: its parts go to its listener, and an `error` for its id ends it. A part for a
   * stream that is gone (closed after a time limit) is dropped, never forwarded. Returns whether the event was one of these.
   */
  private routeStreamMessage(event: DaemonEvent): boolean {
    const commandId = typeof event.commandId === "string" ? event.commandId : undefined;
    const listener = commandId ? this.streams.get(commandId) : undefined;
    if (event.type === "error") {
      if (!commandId || !listener) return false;
      this.streams.delete(commandId);
      listener.onFail(new DaemonCommandError(
        typeof event.message === "string" ? event.message : "daemon command failed",
        typeof event.code === "string" ? event.code : undefined,
      ));
      return true;
    }
    if (!STREAM_EVENT_TYPES.has(event.type)) return false;
    listener?.onEvent(event);
    return true;
  }

  private failPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    for (const [id, listener] of this.streams) {
      this.streams.delete(id);
      listener.onFail(error);
    }
  }
}
