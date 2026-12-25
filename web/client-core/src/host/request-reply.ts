/** A command answered by one kind of event. Events of other kinds may name the command before it, such as its progress. */
import { randomUUID } from "node:crypto";
import type { HostClient, HostCommand, HostFrame } from "./host-client";

export function requestReply(host: Pick<HostClient, "request">, command: HostCommand, reply: string, timeoutMs: number, options: { endsWithReply?: boolean } = {}): Promise<HostFrame> {
  const id = randomUUID();
  return host.request(command, { ...options, id, timeoutMs, matches: (frame) => frame.type === reply && (frame.commandId === id || frame.requestId === id) });
}
