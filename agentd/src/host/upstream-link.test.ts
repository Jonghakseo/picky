import { afterEach, describe, expect, it, vi } from "vitest";
import { UpstreamLink, type UpstreamSocketHandlers } from "./upstream-link.js";

interface FakeSocket {
  handlers: UpstreamSocketHandlers;
  sent: string[];
  closedByLink: boolean;
}

function setup(options: { port?: () => number | undefined } = {}) {
  const sockets: FakeSocket[] = [];
  const events: string[] = [];
  const link = new UpstreamLink({
    daemon: "primary",
    connector: (_target, handlers) => {
      const socket: FakeSocket = { handlers, sent: [], closedByLink: false };
      sockets.push(socket);
      return { send: (text) => socket.sent.push(text), close: () => { socket.closedByLink = true; } };
    },
    resolvePort: options.port ?? (() => 1000),
    onReady: () => events.push("ready"),
    onMessage: (text) => events.push(`message:${text}`),
    onDown: () => events.push("down"),
  });
  return { link, sockets, events };
}

const hello = JSON.stringify({ type: "hello" });

afterEach(() => {
  vi.useRealTimers();
});

describe("UpstreamLink", () => {
  it("holds a frame until the daemon's hello, then sends it first, and does not pass the hello on", () => {
    const { link, sockets, events } = setup();
    link.start();
    link.send("early");
    expect(sockets[0]?.sent).toEqual([]);
    sockets[0]?.handlers.onMessage(hello);
    expect(sockets[0]?.sent).toEqual(["early"]);
    expect(events).toEqual(["ready"]);
    link.send("late");
    sockets[0]?.handlers.onMessage("daemon frame");
    expect(sockets[0]?.sent).toEqual(["early", "late"]);
    expect(events).toEqual(["ready", "message:daemon frame"]);
  });

  it("drops frames queued for a socket that closed before hello", () => {
    vi.useFakeTimers();
    const { link, sockets } = setup();
    link.start();
    link.send("stale");
    sockets[0]?.handlers.onClose();
    vi.advanceTimersByTime(100);
    expect(sockets).toHaveLength(2);
    sockets[1]?.handlers.onMessage(hello);
    expect(sockets[1]?.sent).toEqual([]);
  });

  it("reconnects with 100 ms doubling to 2 s while the daemon lives, and starts over after a hello", () => {
    vi.useFakeTimers();
    const { link, sockets } = setup();
    link.start();
    const delays: number[] = [];
    for (let attempt = 0; attempt < 7; attempt += 1) {
      const count = sockets.length;
      sockets.at(-1)?.handlers.onClose();
      let waited = 0;
      while (sockets.length === count) {
        vi.advanceTimersByTime(1);
        waited += 1;
      }
      delays.push(waited);
    }
    expect(delays).toEqual([100, 200, 400, 800, 1600, 2000, 2000]);
    sockets.at(-1)?.handlers.onMessage(hello);
    const count = sockets.length;
    sockets.at(-1)?.handlers.onClose();
    vi.advanceTimersByTime(100);
    expect(sockets).toHaveLength(count + 1);
  });

  it("does not reconnect once its daemon is gone, and a stopped link stays stopped", () => {
    vi.useFakeTimers();
    let port: number | undefined = 1000;
    const { link, sockets, events } = setup({ port: () => port });
    link.start();
    port = undefined;
    sockets[0]?.handlers.onClose();
    vi.advanceTimersByTime(10_000);
    expect(sockets).toHaveLength(1);
    expect(events).toEqual(["down"]);

    port = 1000;
    const second = setup();
    second.link.start();
    second.link.stop();
    second.sockets[0]?.handlers.onClose();
    vi.advanceTimersByTime(10_000);
    expect(second.sockets).toHaveLength(1);
    expect(second.sockets[0]?.closedByLink).toBe(true);
  });
});
