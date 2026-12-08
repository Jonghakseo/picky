/**
 * The gateway's link treats a refusal from the Host the way it treats any failed connection: the Host
 * answers a session upgrade with 503 until its primary is ready, and the link must keep retrying with
 * its backoff, then register once the Host accepts.
 */
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { DaemonLink } from "./daemon-link.js";

interface FakeHost {
  port: number;
  /** Upgrade attempts seen, refused or not. */
  attempts: () => number;
  close: () => Promise<void>;
}

async function startHost(refuseFirst: number): Promise<FakeHost> {
  let attempts = 0;
  const wsServer = new WebSocketServer({ noServer: true });
  wsServer.on("connection", (socket) => {
    socket.send(JSON.stringify({ type: "hello" }));
    socket.on("message", (data) => {
      const command = JSON.parse(data.toString()) as { id: string; type: string };
      if (command.type === "registerAppCapabilities") {
        socket.send(JSON.stringify({ type: "sessionProjectionBootstrapComplete", epoch: "host-1", bootstrapId: command.id, sessionIds: [] }));
        socket.send(JSON.stringify({ type: "ack", commandId: command.id }));
      }
    });
  });
  const server: Server = createServer();
  server.on("upgrade", (request, socket, head) => {
    attempts += 1;
    if (attempts <= refuseFirst) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nRetry-After: 1\r\n\r\n");
      socket.destroy();
      return;
    }
    wsServer.handleUpgrade(request, socket, head, (ws) => wsServer.emit("connection", ws, request));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  return {
    port: typeof address === "object" && address ? address.port : 0,
    attempts: () => attempts,
    close: () => new Promise<void>((done) => {
      for (const socket of wsServer.clients) socket.terminate();
      wsServer.close();
      server.close(() => done());
    }),
  };
}

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("DaemonLink against a Host that refuses with 503 until its primary is ready", () => {
  it("retries with backoff after refusals and registers once the Host accepts", async () => {
    const host = await startHost(2);
    cleanups.push(() => host.close());
    const changes: boolean[] = [];
    const link = new DaemonLink(`ws://127.0.0.1:${host.port}`, "token", {
      onSnapshot: () => {},
      onTransaction: () => {},
      onEvent: () => {},
      onConnectionChange: (connected) => changes.push(connected),
    }, "test-host");
    cleanups.push(() => link.stop());
    link.start();

    const deadline = Date.now() + 10_000;
    while (!link.connected && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(link.connected).toBe(true);
    // Two refusals, then the accepted upgrade: nothing was reported as connected before the Host accepted.
    expect(host.attempts()).toBe(3);
    expect(changes).toEqual([true]);
  });

  it("does not report a connection while the Host keeps refusing, and stops retrying when stopped", async () => {
    const host = await startHost(Number.MAX_SAFE_INTEGER);
    cleanups.push(() => host.close());
    const changes: boolean[] = [];
    const link = new DaemonLink(`ws://127.0.0.1:${host.port}`, "token", {
      onSnapshot: () => {},
      onTransaction: () => {},
      onEvent: () => {},
      onConnectionChange: (connected) => changes.push(connected),
    }, "test-host");
    link.start();
    const deadline = Date.now() + 10_000;
    while (host.attempts() < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(host.attempts()).toBeGreaterThanOrEqual(2);
    expect(link.connected).toBe(false);
    // One more loop turn lets the link handle the refusal and arm its reconnect timer, so stop() has a timer to clear.
    await new Promise((resolve) => setImmediate(resolve));
    link.stop();
    const attemptsAtStop = host.attempts();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(host.attempts()).toBe(attemptsAtStop);
    expect(changes).toEqual([]);
  });
});
