/**
 * A page's first messages on a new socket, end to end over real sockets: the page's own store and gateway transport, and
 * the gateway's client connection reading the socket's address as `server.ts` hands it over, on a real `GatewayCore` and
 * daemon pool against a socket that answers as the Host does. The room comes with the socket, so a phone back from the
 * background sends nothing before it is up to date; a gateway that does not read the address gets it all on the socket.
 */
import { createServer } from "node:http";
import { WebSocket as NodeSocket, WebSocketServer } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickyAgentSession, PickySessionMessage } from "../../../src/protocol";
import { ClientConnection, openingCarried } from "../../../src/gateway/client-connection";
import type { GatewayCore } from "../../../src/gateway/core";
import { connectedGateway, waitUntil } from "../../../src/gateway/__tests__/fake-session-host";
import { GatewayTransport } from "./gateway-transport";
import { AppStore } from "./store";

function message(id: string, text: string): PickySessionMessage {
  return { id, kind: "agent_text", text, createdAt: "2026-12-18T10:05:00Z" } as PickySessionMessage;
}

function room(id: string, count: number): PickyAgentSession {
  return {
    id,
    title: `Pickle ${id}`,
    status: "running",
    cwd: "/tmp/work",
    createdAt: "2026-12-18T09:00:00.000Z",
    updatedAt: "2026-12-18T09:00:00.000Z",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    subagentRuns: [],
    messages: Array.from({ length: count }, (_, index) => message(`${id}-m${index}`, `reply ${index} `.repeat(20))),
  } as unknown as PickyAgentSession;
}

/** `/api/ws` as `server.ts` serves it to a paired phone; `readsAddress: false` is a gateway from before the opening. */
async function gatewaySockets(core: GatewayCore, readsAddress: boolean) {
  const http = createServer();
  const sockets = new WebSocketServer({ noServer: true });
  /** What the page sent on the socket, and what the gateway sent it, by type. */
  const fromPage: string[] = [];
  const toPage: string[] = [];
  http.on("upgrade", (request, socket, head) => {
    sockets.handleUpgrade(request, socket, head, (ws) => {
      ws.on("message", (data) => fromPage.push((JSON.parse(data.toString()) as { type: string }).type));
      const send = ws.send.bind(ws);
      ws.send = ((data: string, ...rest: never[]) => {
        toPage.push((JSON.parse(data) as { type: string }).type);
        return send(data, ...rest);
      }) as typeof ws.send;
      const address = new URL(request.url ?? "/", "http://gateway");
      new ClientConnection(ws, "dev_1", "iPhone", core, undefined, readsAddress ? openingCarried(address) : undefined);
    });
  });
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  const address = http.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    origin: `http://127.0.0.1:${port}`,
    fromPage,
    toPage,
    close: () => new Promise<void>((done) => {
      for (const client of sockets.clients) client.terminate();
      http.close(() => done());
    }),
  };
}

const cleanups: Array<() => Promise<void>> = [];

beforeEach(() => {
  vi.stubGlobal("WebSocket", NodeSocket);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
});

async function setUp(readsAddress: boolean) {
  const gateway = await connectedGateway([{ projection: room("p1", 70) }]);
  cleanups.push(gateway.stop);
  const sockets = await gatewaySockets(gateway.core, readsAddress);
  cleanups.push(sockets.close);
  vi.stubGlobal("location", new URL(`${sockets.origin}/`));
  const store = new AppStore(new GatewayTransport({ locale: "ko", isVisible: () => true, onRevoked: () => {}, connectivity: new EventTarget() }));
  cleanups.push(async () => store.stop());
  return { ...gateway, sockets, store };
}

const holds = (store: AppStore, messageId: string) => {
  const held = store.runtime("p1").value;
  return held.awaitingLive === undefined && held.session?.messages.some((entry) => entry.id === messageId) === true;
};

describe("a page's first messages, carried in its socket's address", () => {
  it("bring the room with the socket, and back from the background only what it missed, with nothing sent on the socket", async () => {
    const { core, host, sockets, store } = await setUp(true);
    store.openRoom("p1");
    store.start();
    await waitUntil(() => holds(store, "p1-m69"), "the room never arrived");
    expect(sockets.fromPage).toEqual([]);
    expect(sockets.toPage).toContain("session.snapshot");

    // Away: the socket goes, and the Pickle answers meanwhile.
    store.stop();
    host.commit("p1", [{ type: "messageAppend", message: message("p1-away", "while the phone was away") }]);
    await waitUntil(() => core.daemons.projection("p1")?.messages.some((entry) => entry.id === "p1-away") === true, "the gateway never saw the reply");
    const sentBefore = sockets.toPage.length;
    store.start();
    await waitUntil(() => holds(store, "p1-away"), "the phone never caught up");
    expect(sockets.fromPage).toEqual([]);
    expect(sockets.toPage.slice(sentBefore)).toContain("session.resumed");
    expect(sockets.toPage.slice(sentBefore)).not.toContain("session.snapshot");
    expect(store.runtime("p1").value.session?.messages.map((entry) => entry.id)).toEqual(core.daemons.projection("p1")?.messages.map((entry) => entry.id));
  });

  it("go on the socket to a gateway that does not read the address", async () => {
    const { sockets, store } = await setUp(false);
    store.openRoom("p1");
    store.start();
    await waitUntil(() => holds(store, "p1-m69"), "the room never arrived");
    expect(sockets.fromPage.slice(0, 2)).toEqual(["hello", "room.open"]);
  });
});
