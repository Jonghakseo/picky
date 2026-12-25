/**
 * A scripted Host for the faults the mock Host cannot be told to make: a missed frame, a refusal, silence, another version.
 * It writes the connection file of a temporary support folder and answers like the session endpoint: `hello`, snapshots, the
 * completion, the ack. Tests that need real Pickles use the mock Host (`mock-host-e2e.test.ts`).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { removeConnectionInfo, writeConnectionInfo } from "@src/connection-info-store";
import type { PickyAgentSession, PickySessionProjectionMutation } from "@src/protocol";
import { PROTOCOL_VERSION } from "@src/protocol-base";

export const FAKE_TOKEN = "fake-host-token";

export interface FakeSession {
  projection: PickyAgentSession;
  omittedFields?: string[];
}

export interface SentCommand {
  id: string;
  type: string;
  [key: string]: unknown;
}

type Answer = (command: SentCommand, reply: (frame: Record<string, unknown>) => void) => "handled" | void;

export class FakeHost {
  readonly sessions = new Map<string, FakeSession>();
  readonly commands: SentCommand[] = [];
  readonly connections: Array<{ authorization?: string }> = [];
  epoch = "host-epoch-1";
  revision = 1;
  /** Refuses upgrades with this HTTP status. */
  refuseWith?: number;
  supportedVersions: string[] = [PROTOCOL_VERSION];
  partial = false;
  /** Lets a client connect and says nothing until `greet`. */
  holdsHello = false;
  /** Runs before the default answer; `"handled"` replaces it (also with silence). */
  answer?: Answer;

  private constructor(readonly supportDir: string, private readonly server: Server, private readonly sockets: WebSocketServer, readonly port: number) {}

  static async start(): Promise<FakeHost> {
    const supportDir = await mkdtemp(join(tmpdir(), "picky-fake-host-"));
    const server = createServer();
    const sockets = new WebSocketServer({ noServer: true });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const host = new FakeHost(supportDir, server, sockets, typeof address === "object" && address ? address.port : 0);
    server.on("upgrade", (request, socket, head) => {
      host.connections.push({ ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}) });
      // Node hands an upgraded socket over without a listener, and a client that gives up resets it.
      socket.on("error", () => socket.destroy());
      if (host.refuseWith) {
        socket.end(`HTTP/1.1 ${host.refuseWith} Refused\r\n\r\n`);
        return;
      }
      sockets.handleUpgrade(request, socket, head, (ws) => host.accept(ws));
    });
    await host.publish();
    return host;
  }

  async publish(change: { hostBuildId?: string; hostRunId?: string } = {}): Promise<void> {
    await writeConnectionInfo(this.supportDir, {
      protocolVersion: PROTOCOL_VERSION,
      url: `ws://127.0.0.1:${this.port}`,
      token: FAKE_TOKEN,
      port: this.port,
      pid: process.pid,
      appSupportDir: this.supportDir,
      defaultCwd: this.supportDir,
      startedAt: new Date().toISOString(),
      hostBuildId: "build-1",
      hostRunId: "run-1",
      ...change,
    });
  }

  unpublish(): Promise<void> {
    return removeConnectionInfo(this.supportDir);
  }

  add(session: Partial<PickyAgentSession> & { id: string }, omittedFields?: string[]): void {
    this.sessions.set(session.id, { projection: fakeSession(session), ...(omittedFields ? { omittedFields } : {}) });
  }

  commandsOf(type: string): SentCommand[] {
    return this.commands.filter((command) => command.type === type);
  }

  broadcast(frame: Record<string, unknown>): void {
    for (const socket of this.sockets.clients) send(socket, frame);
  }

  /** Whatever a broken Host might write. */
  broadcastText(text: string): void {
    for (const socket of this.sockets.clients) socket.send(text);
  }

  /** One transaction at the Host's next revision. `lost`: the Host moves on and the client never hears of it. */
  commit(sessionId: string, mutations: PickySessionProjectionMutation[], options: { lost?: boolean } = {}): void {
    const baseRevision = this.revision;
    this.revision += 1;
    if (!options.lost) this.broadcast({ type: "sessionProjectionTransaction", sessionId, epoch: this.epoch, baseRevision, revision: this.revision, mutations });
  }

  dropClients(code = 1012): void {
    for (const socket of this.sockets.clients) socket.close(code);
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets.clients) socket.terminate();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await rm(this.supportDir, { recursive: true, force: true });
  }

  snapshot(sessionId: string, requestId?: string): Record<string, unknown> {
    const session = this.sessions.get(sessionId)!;
    const omittedFields = session.omittedFields ?? [];
    return {
      type: "sessionProjectionSnapshot",
      ...(requestId ? { requestId } : {}),
      sessionId,
      epoch: this.epoch,
      revision: this.revision,
      complete: omittedFields.length === 0,
      omittedFields,
      projection: session.projection,
    };
  }

  greet(): void {
    this.holdsHello = false;
    for (const socket of this.sockets.clients) this.sayHello(socket);
  }

  private sayHello(socket: WebSocket): void {
    send(socket, { type: "hello", serverName: "picky-agentd", supportedProtocolVersions: this.supportedVersions });
  }

  private accept(socket: WebSocket): void {
    if (!this.holdsHello) this.sayHello(socket);
    socket.on("message", (data) => {
      const command = JSON.parse(data.toString()) as SentCommand;
      this.commands.push(command);
      const reply = (frame: Record<string, unknown>): void => send(socket, frame);
      if (this.answer?.(command, reply) === "handled") return;
      if (command.type === "registerAppCapabilities") {
        for (const sessionId of this.sessions.keys()) reply(this.snapshot(sessionId));
        reply({ type: "sessionProjectionBootstrapComplete", epoch: this.epoch, bootstrapId: command.id, sessionIds: [...this.sessions.keys()], ...(this.partial ? { partial: true } : {}) });
      } else if (command.type === "getSessionProjectionSnapshot") {
        reply(this.snapshot(command.sessionId as string, command.requestId as string));
      } else if (command.type === "listMainMessages") {
        reply({ type: "mainMessagesSnapshot", messages: [] });
      } else if (command.type === "listMainAgentModels") {
        // Somebody who has set Picky up.
        reply({ type: "mainAgentModelsSnapshot", models: [{ provider: "anthropic", modelId: "claude" }] });
      }
      reply({ type: "ack", commandId: command.id });
    });
  }
}

function send(socket: WebSocket, frame: Record<string, unknown>): void {
  socket.send(JSON.stringify({ id: "event", protocolVersion: PROTOCOL_VERSION, timestamp: new Date().toISOString(), ...frame }));
}

export function fakeSession(session: Partial<PickyAgentSession> & { id: string }): PickyAgentSession {
  return {
    title: session.id,
    status: "completed",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    ...session,
  };
}

/** Waits for something another process or socket has to do; fails with `what` instead of a bare timeout. */
export async function until(what: string, condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
