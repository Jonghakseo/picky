/**
 * A main turn that a phone or a messenger started says so on the events a desktop client shows and speaks (`remoteChannel`), and a turn
 * of the desktop does not. Over real sockets: a daemon server with a scripted main agent, the Host's session endpoint in front of it, a
 * gateway linked to that Host (no hub: the Mac app is not there), a paired phone, and a client that registered as a desktop.
 */
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import { afterAll, beforeAll, expect, it } from "vitest";
import { FakeTopology } from "../host/__tests__/session-testkit.js";
import { SessionDirectory } from "../host/session-directory.js";
import { SessionEndpoint } from "../host/session-endpoint.js";
import { createWsUpstreamConnector } from "../host/ws-upstream-connector.js";
import type { BuiltPrompt } from "../prompt-builder.js";
import { PROTOCOL_VERSION, type PickyContextPacket } from "../protocol.js";
import { REMOTE_PROTOCOL_VERSION } from "../remote/constants.js";
import type { AgentRuntime, RuntimeEvent, RuntimeSessionHandle } from "../runtime/types.js";
import { AgentdServer } from "../server.js";
import { SessionStore } from "../session-store.js";
import { SessionSupervisor } from "../session-supervisor.js";
import { parseGatewayConfig } from "./config.js";
import { hashDeviceToken } from "./device-store.js";
import { GatewayServer } from "./server.js";

type Frame = Record<string, unknown> & { type: string };

const TOKEN = "remote-channel-e2e";
const deviceToken = randomBytes(32).toString("base64url");
/** The events a desktop client shows or speaks a main turn with. */
const TURN_EVENTS = new Set([
  "quickReply", "mainTurnSettled", "mainNarrationChunk", "mainVisualNarrationSegmentPrepared", "mainVisualNarrationSegmentSentence",
  "mainVisualNarrationSegmentCommitted", "pointerOverlayRequested", "annotationOverlayRequested",
]);

class MainHandle implements RuntimeSessionHandle {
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
}

let prompts = 0;
let handle: MainHandle | undefined;
const mainRuntime: AgentRuntime = {
  async create() { handle = new MainHandle(() => { prompts += 1; }); prompts += 1; return handle; },
};

let root: string;
let supervisor: SessionSupervisor;
let daemon: AgentdServer;
let host: WebSocketServer;
let gateway: GatewayServer;
let desktop: Client;
let phone: Client;

interface Client { frames: Frame[]; send(frame: object): void; close(): void }

async function connect(url: string, headers: Record<string, string> = {}): Promise<Client> {
  const socket = new WebSocket(url, { headers });
  const frames: Frame[] = [];
  socket.on("message", (data) => frames.push(JSON.parse(data.toString()) as Frame));
  await new Promise<void>((done, fail) => { socket.once("open", () => done()); socket.once("error", fail); });
  return { frames, send: (frame) => socket.send(JSON.stringify(frame)), close: () => socket.close() };
}

/** The Host's session endpoint on a socket, with the daemon as its primary. */
async function startHost(primaryPort: number): Promise<string> {
  const topology = new FakeTopology();
  topology.setPrimary(primaryPort);
  const endpoint = new SessionEndpoint({ topology, connector: createWsUpstreamConnector(TOKEN), directory: new SessionDirectory("remote-channel") });
  host = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((done) => host.once("listening", done));
  host.on("connection", (socket) => {
    const connection = endpoint.connect({ send: (text) => socket.send(text), close: (code, reason) => socket.close(code, reason), bufferedAmount: () => socket.bufferedAmount });
    socket.on("message", (data) => connection.receive(data.toString()));
    socket.on("close", () => connection.closed());
  });
  return `ws://127.0.0.1:${(host.address() as { port: number }).port}`;
}

async function until(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "picky-remote-channel-"));
  const gatewayFolder = join(root, "gateway");
  await mkdir(join(gatewayFolder, "Remote"), { recursive: true, mode: 0o700 });
  await writeFile(join(gatewayFolder, "Remote", "devices.json"), JSON.stringify({
    version: 1,
    devices: [{ id: "device-1", name: "iPhone", tokenHash: hashDeviceToken(deviceToken), createdAt: new Date().toISOString(), pushSubscriptions: [] }],
  }), { mode: 0o600 });
  supervisor = new SessionSupervisor(mainRuntime, new SessionStore(join(root, "sessions")), { mainRuntime });
  await supervisor.load();
  daemon = new AgentdServer({ port: 0, token: TOKEN, supervisor });
  const hostUrl = await startHost(await daemon.start());
  desktop = await connect(hostUrl);
  desktop.send({ id: "register", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "desktop" });
  await until(() => desktop.frames.some((frame) => frame.type === "ack" && frame.commandId === "register"), "the desktop client registered");

  gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: { PICKY_GATEWAY_PORT: "0", PICKY_GATEWAY_HUB_TOKEN: randomBytes(24).toString("base64url"), PICKY_APP_SUPPORT_DIR: gatewayFolder, PICKY_GATEWAY_HOST_URL: hostUrl, PICKY_GATEWAY_HOST_TOKEN: TOKEN },
      entryDir: join(process.cwd(), "dist", "gateway"),
    }),
  });
  const port = await gateway.start();
  await until(() => gateway.core.mainReachable(), "the gateway reached the Host");
  phone = await connect(`ws://127.0.0.1:${port}/api/ws`, { Origin: `http://127.0.0.1:${port}`, Cookie: `picky_remote=${deviceToken}` });
  phone.send({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR" });
}, 60_000);

afterAll(async () => {
  phone?.close();
  desktop?.close();
  await gateway?.stop();
  for (const socket of host?.clients ?? []) socket.terminate();
  host?.close();
  await daemon?.stop();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** Starts a main turn, lets the agent answer, and gives the turn's events as the desktop client got them. */
async function turnEvents(start: () => unknown, answer: (main: MainHandle) => unknown, last: string): Promise<Frame[]> {
  const from = desktop.frames.length;
  const before = prompts;
  await start();
  await until(() => prompts > before, "the main agent was asked");
  await answer(handle!);
  const events = () => desktop.frames.slice(from).filter((frame) => TURN_EVENTS.has(frame.type));
  await until(() => events().some((frame) => frame.type === last && frame.isFinal !== false), `${last} arrived`);
  return events();
}

const context = (id: string, extra: Partial<PickyContextPacket> = {}): PickyContextPacket => ({
  id, source: "text", capturedAt: new Date().toISOString(), transcript: "정리해 줘", screenshots: [], inkMarks: [], warnings: [], ...extra,
});
const typed = (packet: PickyContextPacket) => () => desktop.send({ id: `route-${packet.id}`, protocolVersion: PROTOCOL_VERSION, type: "routeTask", context: packet });
const say = (text: string) => (main: MainHandle) => {
  main.emit({ type: "assistant_delta", delta: text });
  main.emit({ type: "status", status: "completed", summary: "Completed" });
};
const channels = (events: Frame[]) => Object.fromEntries(events.map((event) => [event.type, "remoteChannel" in event ? event.remoteChannel : null]));

const fromPhone = () => phone.send({ type: "command", commandId: `cmd-${randomBytes(6).toString("hex")}`, command: { type: "main.send", text: "폰에서 보내요" } });
const fromTelegram = () => gateway.core.mainRequest(undefined, { type: "main.send", text: "텔레그램에서 보내요", channel: "telegram" });

it.each([
  ["the phone", fromPhone, "phone"],
  ["Telegram", fromTelegram, "telegram"],
  ["the desktop", typed(context("typed-1")), null],
])("marks what %s started, and only that, on the spoken reply, the overlay and the end of a silent turn", async (_name, start, channel) => {
  const spoken = await turnEvents(start, async (main) => {
    await supervisor.requestAnnotationOverlay({ mode: "clear", annotations: [] });
    say("첫 문장이에요. 둘째 문장이에요.")(main);
  }, "quickReply");
  expect(channels(spoken)).toEqual({ annotationOverlayRequested: channel, mainNarrationChunk: channel, quickReply: channel });
  const silent = await turnEvents(start, (main) => main.emit({ type: "status", status: "completed", summary: "Completed" }), "mainTurnSettled");
  expect(channels(silent)).toEqual({ mainTurnSettled: channel });
});

// The gateway never attaches a screen, so its turns prepare no visual. A remote context that has one all the same must not reach the desktop unmarked.
it.each([
  ["a remote context", ["remote=true"], "phone"],
  ["a desktop context", [], null],
])("marks every drawing and its narration for %s with a screenshot", async (_name, warnings, channel) => {
  const screenshot = { id: "shot", label: "cursor screen", path: join(root, "shot.jpg"), screenId: "screen-1", bounds: { x: 0, y: 0, width: 800, height: 600 }, screenshotWidthInPixels: 800, screenshotHeightInPixels: 600, isCursorScreen: true };
  const events = await turnEvents(typed(context(`screen-${warnings.length}`, { warnings, screenshots: [screenshot] })), async (main) => {
    await supervisor.requestPointerOverlay({ x: 50, y: 50 });
    await supervisor.requestAnnotationOverlay({ mode: "append", annotations: [{ id: "a", shape: "rect", x: 1, y: 2, w: 30, h: 40 }] });
    say("먼저 볼게요. [RECT: x=10 y=20 w=100 h=40] 여기예요. 눌러 보세요.")(main);
  }, "quickReply");
  expect(channels(events)).toEqual(Object.fromEntries([...TURN_EVENTS].filter((type) => type !== "mainTurnSettled").map((type) => [type, channel])));
});
