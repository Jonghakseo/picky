import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { isAuthorized } from "../auth.js";
import { logHost } from "./log.js";
import { HOST_CONTROL_PATH, SESSION_ENDPOINT_PATH, type SessionEndpoint } from "./session-endpoint.js";
import {
  HostCommandEnvelopeSchema,
  HostEventEnvelopeSchema,
  PROTOCOL_VERSION,
  type HostCommandEnvelope,
  type HostEventBody,
} from "./protocol.js";
import { HostError, type ChildExitEvent, type HostSupervisor } from "./supervisor.js";
import { HOST_RETIRING_MESSAGE } from "./host-retirement.js";
import { HostLifecycleCommandSchema, HostLifecycleEventSchema, type HostLifecycleCommand, type HostLifecycleEventBody, type HostStatus } from "./lifecycle-protocol.js";

/** What the lifecycle commands (`lifecycle-protocol.ts`) act on. */
export interface HostLifecycleHandler {
  status(): Promise<HostStatus>;
  /** This Host process's run id, which a `stopHost` or `retireHost` naming another run is refused against. */
  runId: string;
  /** Stops every daemon and exits the Host with this code. Called once the reply has been written. */
  stop(exitCode: number): void;
  /** `retireHost`: `now` stops with 75 at once, `idle` first finishes the running work (`host-retirement.ts`). Called once the reply has been written. */
  retire(when: "idle" | "now"): void;
  /** New work is refused: `retireHost` arrived. */
  retiring(): boolean;
}

export interface HostServerOptions {
  /** 0 picks a free port. */
  port: number;
  token: string;
  supervisor: Pick<HostSupervisor, "spawnPickleDaemon" | "releasePickleDaemon" | "releaseAllPickleDaemons" | "list">;
  /**
   * Settles once the Host knows which daemons are still running. Every command waits for it: a
   * spawn that ran while recorded children were still being probed could start a second daemon for
   * a session whose child is about to be adopted.
   */
  ready?: Promise<void>;
  /** Serves the session connections on the root path; without it that path is refused. */
  sessions?: Pick<SessionEndpoint, "connect" | "stop" | "accepting">;
  /** Answers `hostStatus`, `stopHost`, and `retireHost`; without it they are invalid commands. */
  lifecycle?: HostLifecycleHandler;
}

/**
 * The Host's control socket: 127.0.0.1 only, authorized with the same token as the daemons. It
 * answers the four Host commands and the three lifecycle commands on `/host` and broadcasts `pickleDaemonExited` to every client
 * there. WebSocket upgrades on the root path are session connections and speak the agentd protocol
 * (see `SessionEndpoint`) and are refused with 503 until the primary is ready; any other path is refused.
 */
export class HostServer {
  private httpServer?: Server;
  private wsServer?: WebSocketServer;
  private readonly clients = new Set<WebSocket>();
  /** Session connections speak the agentd protocol: they never get Host broadcasts. */
  private readonly sessionSockets = new Set<WebSocket>();

  constructor(private readonly options: HostServerOptions) {}

  async start(): Promise<number> {
    const httpServer = createServer((_request, response) => {
      response.writeHead(426, { "content-type": "text/plain" });
      response.end("Upgrade Required\n");
    });
    const wsServer = new WebSocketServer({ noServer: true });
    httpServer.on("upgrade", (request, socket, head) => {
      if (!isAuthorized(request, this.options.token)) {
        logHost("ws unauthorized", { remoteAddress: request.socket.remoteAddress });
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      const isSessionConnection = pathname === SESSION_ENDPOINT_PATH;
      if ((!isSessionConnection && pathname !== HOST_CONTROL_PATH) || (isSessionConnection && !this.options.sessions)) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }
      // A daemon does not listen until it is ready. The Host says the same with 503 until its primary is ready
      // (and once it is shutting down), and a client retries a refused connection as it would a daemon's.
      if (isSessionConnection && !this.options.sessions?.accepting()) {
        logHost("session connection refused", { reason: "primary not ready or host stopping" });
        socket.write("HTTP/1.1 503 Service Unavailable\r\nRetry-After: 1\r\n\r\n");
        socket.destroy();
        return;
      }
      wsServer.handleUpgrade(request, socket, head, (ws) => (isSessionConnection ? this.acceptSession(ws) : this.accept(ws)));
    });
    this.httpServer = httpServer;
    this.wsServer = wsServer;
    await new Promise<void>((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(this.options.port, "127.0.0.1", () => {
        httpServer.off("error", reject);
        resolve();
      });
    });
    const address = httpServer.address();
    return typeof address === "object" && address ? address.port : this.options.port;
  }

  async stop(): Promise<void> {
    this.options.sessions?.stop();
    for (const client of [...this.clients, ...this.sessionSockets]) client.terminate();
    this.clients.clear();
    this.sessionSockets.clear();
    this.wsServer?.close();
    const httpServer = this.httpServer;
    if (!httpServer) return;
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }

  /** Sent to every connected client when a child exits. */
  broadcastChildExit(event: ChildExitEvent): void {
    this.broadcast({ type: "pickleDaemonExited", ...event });
  }

  private acceptSession(ws: WebSocket): void {
    const sessions = this.options.sessions;
    if (!sessions) {
      ws.close();
      return;
    }
    this.sessionSockets.add(ws);
    const connection = sessions.connect({
      send: (text) => {
        if (ws.readyState === ws.OPEN) ws.send(text);
      },
      close: (code, reason) => ws.close(code, reason),
      bufferedAmount: () => ws.bufferedAmount,
    });
    const finish = (): void => {
      this.sessionSockets.delete(ws);
      connection.closed();
    };
    ws.on("close", finish);
    ws.on("error", finish);
    ws.on("message", (data) => connection.receive(data.toString()));
  }

  private accept(ws: WebSocket): void {
    this.clients.add(ws);
    ws.on("close", () => this.clients.delete(ws));
    ws.on("error", () => this.clients.delete(ws));
    ws.on("message", (data) => void this.handleMessage(ws, data.toString()));
    this.send(ws, { type: "hello", serverName: "picky-host", supportedProtocolVersions: [PROTOCOL_VERSION] });
  }

  private async handleMessage(ws: WebSocket, raw: string): Promise<void> {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      this.send(ws, { type: "error", code: "invalidCommand", message: "Message is not valid JSON." });
      return;
    }
    // First, and without waiting for adoption: a lifecycle command may come from an app of another build (any protocol version).
    const lifecycle = this.options.lifecycle ? HostLifecycleCommandSchema.safeParse(json) : undefined;
    if (lifecycle?.success) {
      await this.executeLifecycle(ws, lifecycle.data);
      return;
    }
    const parsed = HostCommandEnvelopeSchema.safeParse(json);
    if (!parsed.success) {
      const id = typeof (json as { id?: unknown } | null)?.id === "string" ? (json as { id: string }).id : undefined;
      this.send(ws, { type: "error", code: "invalidCommand", message: "Unrecognised or malformed Host command.", ...(id ? { commandId: id } : {}) });
      return;
    }
    const command = parsed.data;
    try {
      await this.options.ready;
      await this.execute(ws, command);
    } catch (error) {
      if (error instanceof HostError) {
        this.send(ws, { type: "error", code: error.code, message: error.message, commandId: command.id, ...error.details });
        return;
      }
      logHost("command failed", { type: command.type, error: error instanceof Error ? error.message : String(error) });
      this.send(ws, { type: "error", code: "pickleDaemonSpawnFailed", message: error instanceof Error ? error.message : "Command failed.", commandId: command.id });
    }
  }

  private async execute(ws: WebSocket, command: HostCommandEnvelope): Promise<void> {
    const { supervisor } = this.options;
    switch (command.type) {
      case "spawnPickleDaemon": {
        // A child started now would only be stopped with the retiring Host.
        if (this.options.lifecycle?.retiring()) throw new HostError("hostRetiring", HOST_RETIRING_MESSAGE);
        const { generation, port } = await supervisor.spawnPickleDaemon({ sessionId: command.sessionId, cwd: command.cwd });
        this.send(ws, { type: "pickleDaemonSpawned", commandId: command.id, sessionId: command.sessionId, generation, port });
        return;
      }
      case "releasePickleDaemon": {
        // No await between parsing and this call: the supervisor checks the generation and signals
        // in the same synchronous turn.
        await supervisor.releasePickleDaemon(command.sessionId, command.generation);
        this.send(ws, { type: "pickleDaemonReleased", commandId: command.id, sessionId: command.sessionId, generation: command.generation });
        return;
      }
      case "releaseAllPickleDaemons": {
        const released = await supervisor.releaseAllPickleDaemons();
        this.send(ws, { type: "allPickleDaemonsReleased", commandId: command.id, released });
        return;
      }
      case "listPickleDaemons": {
        const { primary, children } = supervisor.list();
        this.send(ws, { type: "pickleDaemonList", commandId: command.id, ...(primary ? { primary } : {}), children });
        return;
      }
    }
  }

  private async executeLifecycle(ws: WebSocket, command: HostLifecycleCommand): Promise<void> {
    const lifecycle = this.options.lifecycle;
    if (!lifecycle) return;
    switch (command.type) {
      case "hostStatus": {
        this.sendLifecycle(ws, { type: "hostStatusReport", commandId: command.id, ...(await lifecycle.status()) });
        return;
      }
      case "stopHost": {
        if (this.refuseOtherRun(ws, command.id, command.runId, lifecycle.runId)) return;
        logHost("stop requested");
        this.sendLifecycle(ws, { type: "hostStopping", commandId: command.id }, () => lifecycle.stop(0));
        return;
      }
      case "retireHost": {
        if (this.refuseOtherRun(ws, command.id, command.runId, lifecycle.runId)) return;
        logHost("retire requested", { when: command.when });
        this.sendLifecycle(ws, { type: "hostRetiring", commandId: command.id, when: command.when }, () => lifecycle.retire(command.when));
        return;
      }
    }
  }

  private refuseOtherRun(ws: WebSocket, commandId: string, wanted: string | undefined, current: string): boolean {
    if (wanted === undefined || wanted === current) return false;
    this.sendLifecycle(ws, { type: "error", code: "hostRunMismatch", message: "This command was meant for another run of the Host, which is no longer running.", commandId });
    return true;
  }

  /** `then` runs once the frame is written, or at once when the client is gone. */
  private sendLifecycle(ws: WebSocket, body: HostLifecycleEventBody, then?: () => void): void {
    if (ws.readyState !== ws.OPEN) {
      then?.();
      return;
    }
    const envelope = HostLifecycleEventSchema.parse({ id: `host-event-${randomUUID()}`, protocolVersion: PROTOCOL_VERSION, timestamp: new Date().toISOString(), ...body });
    ws.send(JSON.stringify(envelope), () => then?.());
  }

  private broadcast(body: HostEventBody): void {
    for (const client of this.clients) this.send(client, body);
  }

  private send(ws: WebSocket, body: HostEventBody): void {
    if (ws.readyState !== ws.OPEN) return;
    const envelope = HostEventEnvelopeSchema.parse({ id: `host-event-${randomUUID()}`, protocolVersion: PROTOCOL_VERSION, timestamp: new Date().toISOString(), ...body });
    ws.send(JSON.stringify(envelope));
  }
}
