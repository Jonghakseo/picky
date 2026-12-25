/**
 * The mouse hook of the native helper, over the shell's own pipe. client-core starts the helper and hands it the pipe's name, which the
 * shell made up; the shell connects when the pipe is there, and again after a break, and then tells every shape anew. Without the
 * helper every window lets all clicks through.
 */
import { connect as connectPipe, type Socket } from "node:net";
import type { Log } from "../log";
import type { PointerEvents, PointerHook, PointerWindow } from "../pointer";
import { encodeFrame, FrameReader, HELPER_PROTOCOL, type HelperToShell, type ShellToHelper } from "./helper-wire";

const RETRY_MS = 250;

export function helperPointerHook(pipe: string, events: PointerEvents, log: Log, retryMs = RETRY_MS): PointerHook {
  let windows: readonly PointerWindow[] = [];
  let socket: Socket | undefined;
  let isReady = false;
  let isStopped = false;
  /** What the helper has, by window, as it was sent. */
  const sent = new Map<number, string>();
  let revision = 0;
  let over: number | undefined;

  const send = (message: ShellToHelper): void => { if (socket?.writable) socket.write(encodeFrame(message)); };
  const tellShapes = (): void => {
    if (!isReady) return;
    for (const handle of sent.keys()) {
      if (windows.some((window) => window.handle === handle)) continue;
      sent.delete(handle);
      send({ type: "shapes.clear", window: String(handle) });
    }
    for (const { handle, scale, shapes } of windows) {
      const key = JSON.stringify([scale, shapes]);
      if (sent.get(handle) === key) continue;
      sent.set(handle, key);
      send({ type: "shapes.set", window: String(handle), revision: (revision += 1), scale, shapes });
    }
  };
  const left = (): void => {
    if (over === undefined) return;
    over = undefined;
    // The page only needs the pointer while it is over a shape.
    send({ type: "pointer.feed", isOn: false });
    events.onPointer(undefined);
  };
  const receive = (message: HelperToShell): void => {
    switch (message.type) {
      case "ready":
        if (message.protocol !== HELPER_PROTOCOL) return log("the native helper speaks another protocol", { protocol: message.protocol });
        log("the native helper is there", { version: message.version });
        isReady = true;
        return tellShapes();
      case "over":
        if (message.isOver) {
          over = Number(message.window);
          return send({ type: "pointer.feed", isOn: true });
        }
        if (over === Number(message.window)) left();
        return;
      case "pointer":
        if (over !== undefined) events.onPointer({ ...message.point, handle: over });
        return;
      // There are no windows with drawings yet: nothing to exclude from the shot, and no pixel of ours to look for.
      case "drawings.hide": return send({ type: "drawings.hidden", id: message.id, pixels: [] });
      case "drawings.show":
      case "displays":
      default: return;
    }
  };
  const connect = (): void => {
    if (isStopped) return;
    const next = connectPipe(pipe);
    const reader = new FrameReader();
    socket = next;
    next.on("connect", () => send({ type: "hello", protocol: HELPER_PROTOCOL }));
    next.on("data", (piece) => {
      try {
        for (const message of reader.push(piece)) receive(message as HelperToShell);
      } catch (error) {
        next.destroy(error as Error);
      }
    });
    // Not there yet, or gone; `close` follows.
    next.on("error", () => {});
    next.on("close", () => {
      if (isReady) log("the native helper is gone");
      isReady = false;
      sent.clear();
      left();
      if (!isStopped) setTimeout(connect, retryMs);
    });
  };
  connect();
  return {
    setWindows: (next) => {
      windows = next;
      tellShapes();
    },
    stop: () => {
      isStopped = true;
      socket?.destroy();
    },
  };
}
