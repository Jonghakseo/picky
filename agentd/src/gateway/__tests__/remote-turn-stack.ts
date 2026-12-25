/**
 * Main turns from a phone, a messenger and the desktop, over real sockets: a daemon server with a scripted main agent, the Host's session
 * endpoint in front of it, a gateway linked to that Host (no hub: the Mac app is not there), and a paired phone. Whoever tests it
 * connects a desktop client to `hostUrl`.
 */
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import { FakeTopology } from "../../host/__tests__/session-testkit.js";
import { SessionDirectory } from "../../host/session-directory.js";
import { SessionEndpoint, type SessionEndpointOptions } from "../../host/session-endpoint.js";
import { createWsUpstreamConnector } from "../../host/ws-upstream-connector.js";
import type { BuiltPrompt } from "../../prompt-builder.js";
import type { PickyContextPacket } from "../../protocol.js";
import { REMOTE_PROTOCOL_VERSION } from "../../remote/constants.js";
import type { AgentRuntime, RuntimeEvent, RuntimeSessionHandle } from "../../runtime/types.js";
import { AgentdServer } from "../../server.js";
import { SessionStore } from "../../session-store.js";
import { SessionSupervisor } from "../../session-supervisor.js";
import { parseGatewayConfig } from "../config.js";
import { hashDeviceToken } from "../device-store.js";
import { GatewayServer } from "../server.js";

export type Frame = Record<string, unknown> & { type: string };

export interface SocketClient { frames: Frame[]; send(frame: object): void; close(): void }

export async function connectSocket(url: string, headers: Record<string, string> = {}): Promise<SocketClient> {
  const socket = new WebSocket(url, { headers });
  const frames: Frame[] = [];
  socket.on("message", (data) => frames.push(JSON.parse(data.toString()) as Frame));
  await new Promise<void>((done, fail) => { socket.once("open", () => done()); socket.once("error", fail); });
  return { frames, send: (frame) => socket.send(JSON.stringify(frame)), close: () => socket.close() };
}

export async function until(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

/** The main agent's session, which says what the test makes it say. */
export class MainHandle implements RuntimeSessionHandle {
  readonly id = "picky";
  readonly steeringMode = "one-at-a-time" as const;
  readonly followUpMode = "one-at-a-time" as const;
  readonly isStreaming = false;
  private readonly listeners = new Set<(event: RuntimeEvent) => void>();
  constructor(private readonly delivered: () => void) {}
  async followUp(_prompt: BuiltPrompt) { this.delivered(); }
  async interrupt(_prompt: BuiltPrompt) { this.delivered(); }
  async steer() { return { handledSynchronously: false }; }
  async abort() {}
  clearQueue() { return { steering: [], followUp: [] }; }
  getSteeringMessages() { return []; }
  getFollowUpMessages() { return []; }
  subscribe(listener: (event: RuntimeEvent) => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit(event: RuntimeEvent) { for (const listener of this.listeners) listener(event); }
  say(text: string) {
    this.emit({ type: "assistant_delta", delta: text });
    this.endTurn();
  }
  endTurn() { this.emit({ type: "status", status: "completed", summary: "Completed" }); }
}

export const mainContext = (id: string, extra: Partial<PickyContextPacket> = {}): PickyContextPacket => ({
  id, source: "text", capturedAt: new Date().toISOString(), transcript: "정리해 줘", screenshots: [], inkMarks: [], warnings: [], ...extra,
});

export class RemoteTurnStack {
  private prompts = 0;
  private handle?: MainHandle;
  private readonly undo: Array<() => unknown> = [];
  private phone!: SocketClient;
  private gateway!: GatewayServer;
  supervisor!: SessionSupervisor;
  hostUrl!: string;

  private constructor(readonly root: string, readonly token: string) {}

  /** `served`: what else the session endpoint has, as the Host gives it. */
  static async start(served: Partial<SessionEndpointOptions> = {}): Promise<RemoteTurnStack> {
    const stack = new RemoteTurnStack(await mkdtemp(join(tmpdir(), "picky-remote-turns-")), randomBytes(24).toString("base64url"));
    try {
      await stack.startHost(served);
      await stack.startPhone();
      return stack;
    } catch (error) {
      await stack.stop();
      throw error;
    }
  }

  async stop(): Promise<void> {
    for (const undo of this.undo.splice(0).reverse()) await undo();
    await rm(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }

  readonly fromPhone = (): void => this.phone.send({ type: "command", commandId: `cmd-${randomBytes(6).toString("hex")}`, command: { type: "main.send", text: "폰에서 보내요" } });
  readonly fromTelegram = (): unknown => this.gateway.core.mainRequest(undefined, { type: "main.send", text: "텔레그램에서 보내요", channel: "telegram" });

  /** Starts a main turn and lets the agent answer it. */
  async turn(start: () => unknown, answer: (main: MainHandle) => unknown): Promise<void> {
    const before = this.prompts;
    await start();
    await until(() => this.prompts > before, "the main agent was asked");
    // The coordinator goes on once its prompt was taken.
    await new Promise((done) => setTimeout(done, 20));
    await answer(this.handle!);
  }

  private async startHost(served: Partial<SessionEndpointOptions>): Promise<void> {
    const open = async (): Promise<MainHandle> => {
      this.handle = new MainHandle(() => { this.prompts += 1; });
      return this.handle;
    };
    const mainRuntime: AgentRuntime = {
      // Made for a prompt, which it has at once.
      create: async () => {
        this.prompts += 1;
        return await open();
      },
      // A stop, which every spoken request starts with, makes one without a prompt when there is none.
      prewarm: open,
    };
    this.supervisor = new SessionSupervisor(mainRuntime, new SessionStore(join(this.root, "sessions")), { mainRuntime });
    await this.supervisor.load();
    const daemon = new AgentdServer({ port: 0, token: this.token, supervisor: this.supervisor });
    const topology = new FakeTopology();
    topology.setPrimary(await daemon.start());
    this.undo.push(() => daemon.stop());
    const endpoint = new SessionEndpoint({ topology, connector: createWsUpstreamConnector(this.token), directory: new SessionDirectory("remote-turns"), ...served });
    const host = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((done) => host.once("listening", done));
    this.undo.push(() => {
      for (const socket of host.clients) socket.terminate();
      host.close();
    });
    host.on("connection", (socket) => {
      const connection = endpoint.connect({ send: (text) => socket.send(text), close: (code, reason) => socket.close(code, reason), bufferedAmount: () => socket.bufferedAmount });
      socket.on("message", (data) => connection.receive(data.toString()));
      socket.on("close", () => connection.closed());
    });
    this.hostUrl = `ws://127.0.0.1:${(host.address() as { port: number }).port}`;
  }

  private async startPhone(): Promise<void> {
    const deviceToken = randomBytes(32).toString("base64url");
    const folder = join(this.root, "gateway");
    await mkdir(join(folder, "Remote"), { recursive: true, mode: 0o700 });
    await writeFile(join(folder, "Remote", "devices.json"), JSON.stringify({
      version: 1,
      devices: [{ id: "device-1", name: "iPhone", tokenHash: hashDeviceToken(deviceToken), createdAt: new Date().toISOString(), pushSubscriptions: [] }],
    }), { mode: 0o600 });
    this.gateway = new GatewayServer({
      config: parseGatewayConfig({
        env: { PICKY_GATEWAY_PORT: "0", PICKY_GATEWAY_HUB_TOKEN: randomBytes(24).toString("base64url"), PICKY_APP_SUPPORT_DIR: folder, PICKY_GATEWAY_HOST_URL: this.hostUrl, PICKY_GATEWAY_HOST_TOKEN: this.token },
        entryDir: join(process.cwd(), "dist", "gateway"),
      }),
    });
    this.undo.push(() => this.gateway.stop());
    const port = await this.gateway.start();
    await until(() => this.gateway.core.mainReachable(), "the gateway reached the Host");
    this.phone = await connectSocket(`ws://127.0.0.1:${port}/api/ws`, { Origin: `http://127.0.0.1:${port}`, Cookie: `picky_remote=${deviceToken}` });
    this.undo.push(() => this.phone.close());
    this.phone.send({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR" });
  }
}
