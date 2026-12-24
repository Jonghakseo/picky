/** The Host's hub socket against a real WebSocket server. Ported from `PickyRemoteHubClientTests` in `PickyTests/PickyRemoteHubTests.swift`. */
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { HubClient } from "./hub-client.js";

let server: WebSocketServer;
let sockets: WebSocket[];
let authorizations: (string | undefined)[];
let received: string[];
let client: HubClient;
let changes: boolean[];
let url: string;

beforeEach(async () => {
  [sockets, authorizations, received, changes] = [[], [], [], []];
  server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  server.on("connection", (socket, request) => {
    sockets.push(socket);
    authorizations.push(request.headers.authorization);
    socket.on("message", (data) => received.push((JSON.parse(data.toString()) as { type: string }).type));
  });
  await once(server, "listening");
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/hub`;
  client = new HubClient();
  client.onConnectedChange = (connected) => changes.push(connected);
});
afterEach(() => {
  client.disconnect();
  for (const socket of server.clients) socket.terminate();
  server.close();
});
const speak = (socket: WebSocket | undefined): void => socket?.send('{"type":"gateway.hello","protocolVersion":3,"version":"1","port":1}');
const socketCount = (count: number) => expect.poll(() => sockets.length, { timeout: 5_000 }).toBe(count);

// parity: P24-022, P24-023
it("counts as connected only once the gateway spoke, drops what was sent before, and keeps the order after", async () => {
  client.connect(url, "secret");
  await socketCount(1);
  expect(authorizations).toEqual(["Bearer secret"]);
  client.send({ type: "hub.pairing.start" });
  expect(changes).toEqual([]);
  speak(sockets[0]);
  await expect.poll(() => changes).toEqual([true]);
  for (const type of ["hub.pairing.cancel", "hub.localOpen.start", "hub.remoteLock.release"] as const) client.send({ type });
  await expect.poll(() => received).toEqual(["hub.pairing.cancel", "hub.localOpen.start", "hub.remoteLock.release"]);
});

it("comes back after a drop, and a fresh connection leaves no second one behind it", async () => {
  client.connect(url, "t");
  await socketCount(1);
  speak(sockets[0]);
  await expect.poll(() => changes).toEqual([true]);
  sockets[0]?.terminate();
  await expect.poll(() => changes).toEqual([true, false]);
  // The new gateway is there before the wait is over.
  client.connect(url, "t");
  await socketCount(2);
  speak(sockets[1]);
  await expect.poll(() => changes).toEqual([true, false, true]);
  await new Promise((resolve) => setTimeout(resolve, 800));
  expect(sockets).toHaveLength(2);

  sockets[1]?.terminate();
  await socketCount(3);
});

it("gives way to another hub instead of taking turns with it", async () => {
  client.connect(url, "t");
  await socketCount(1);
  speak(sockets[0]);
  await expect.poll(() => changes).toEqual([true]);
  sockets[0]?.close(4409, "replaced by a newer hub connection");
  await expect.poll(() => changes).toEqual([true, false]);
  await new Promise((resolve) => setTimeout(resolve, 800));
  expect(sockets).toHaveLength(1);
});
