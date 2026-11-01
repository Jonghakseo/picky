import WebSocket from "ws";
import type { UpstreamConnector } from "./upstream-link.js";

/** Opens a socket to a daemon on loopback with the shared bearer token, as the gateway and the app do. */
export function createWsUpstreamConnector(token: string): UpstreamConnector {
  return ({ port }, handlers) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Authorization: `Bearer ${token}` } });
    let closed = false;
    const finish = (): void => {
      if (closed) return;
      closed = true;
      handlers.onClose();
    };
    socket.on("message", (data) => handlers.onMessage(data.toString()));
    // A failed connect or a protocol error ends in `close`; nothing else to do with the error itself.
    socket.on("error", () => {});
    socket.on("close", finish);
    // `ws` ignores pause/resume before the socket opens, so the wanted state is applied again on `open`.
    let paused = false;
    socket.on("open", () => {
      if (paused) socket.pause();
    });
    return {
      send: (text) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(text);
      },
      close: () => socket.terminate(),
      pause: () => {
        paused = true;
        socket.pause();
      },
      resume: () => {
        paused = false;
        socket.resume();
      },
    };
  };
}
