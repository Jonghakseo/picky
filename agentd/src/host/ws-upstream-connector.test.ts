import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { createWsUpstreamConnector } from "./ws-upstream-connector.js";

describe("ws upstream connector", () => {
  let server: WebSocketServer | undefined;
  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  it("holds a daemon's frames while paused, even when paused before the socket opened, and delivers them in order on resume", async () => {
    server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => server?.once("listening", () => resolve()));
    const port = (server.address() as { port: number }).port;
    const payload = "x".repeat(256 * 1024);
    server.on("connection", (socket) => {
      for (let index = 0; index < 40; index += 1) socket.send(JSON.stringify({ index, payload }));
      socket.send(JSON.stringify({ index: 40 }));
    });

    const received: number[] = [];
    const upstream = createWsUpstreamConnector("token")({ daemon: "primary", port }, {
      onMessage: (text) => received.push((JSON.parse(text) as { index: number }).index),
      onClose: () => {},
    });
    upstream.pause?.();
    // The daemon cannot finish writing 10 MB to a reader that stopped, so this waits on the clock.
    await new Promise((resolve) => setTimeout(resolve, 300));
    // A frame or two may already sit in the receiver's last chunk; the 10 MB burst does not.
    expect(received.length).toBeLessThan(41);

    upstream.resume?.();
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 5_000;
      const check = (): void => {
        if (received.length === 41) resolve();
        else if (Date.now() > deadline) reject(new Error(`received ${received.length} of 41`));
        else setTimeout(check, 10);
      };
      check();
    });
    expect(received).toEqual(Array.from({ length: 41 }, (_, index) => index));
    upstream.close();
  });
});
