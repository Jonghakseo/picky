import WebSocket from "ws";
import { z } from "zod";
import { DaemonInstanceSchema } from "../protocol-base.js";
import type { ObservedInstance } from "./adoption.js";

const DaemonHelloSchema = z.object({
  type: z.literal("hello"),
  serverName: z.literal("picky-agentd"),
  instance: DaemonInstanceSchema.optional(),
});

/**
 * Connects to a daemon with the shared token and reads the `instance` of its `hello`. Resolves
 * undefined on any failure (refused, 401, timeout, no `instance`, not a daemon): the caller treats
 * all of them as "could not verify".
 */
export function probeDaemonInstance(options: { port: number; token: string; timeoutMs?: number }): Promise<ObservedInstance | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = new WebSocket(`ws://127.0.0.1:${options.port}`, {
      headers: { Authorization: `Bearer ${options.token}` },
      handshakeTimeout: options.timeoutMs ?? 3_000,
    });
    const finish = (value: ObservedInstance | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.on("error", () => {});
      socket.terminate();
      resolve(value);
    };
    const timer = setTimeout(() => finish(undefined), options.timeoutMs ?? 3_000);
    socket.on("message", (data) => {
      try {
        const hello = DaemonHelloSchema.safeParse(JSON.parse(data.toString()));
        if (hello.success) finish(hello.data.instance);
      } catch {
        // Keep waiting for a well-formed hello until the timeout.
      }
    });
    socket.on("error", () => finish(undefined));
    socket.on("close", () => finish(undefined));
  });
}
