/** Commands the primary daemon answers with an event that says whether it worked. */
import { HostCommandError } from "../host/errors";
import type { HostCommand, HostFrame } from "../host/host-client";
import { requestReply } from "../host/request-reply";
import { unlessCancelled, type CommandContext } from "./context";

export interface AnswerOptions {
  /** The event that answers. */
  reply: string;
  timeoutMs?: number;
  /** For a question that changes nothing: it ends when the page stops waiting. */
  signal?: AbortSignal;
}

/** The Mac's limit for a command without one of its own. */
export const DAEMON_TIMEOUT_MS = 30_000;

/** The answer, whatever it says. */
export async function daemonAnswer(context: CommandContext, command: HostCommand, { reply, timeoutMs = DAEMON_TIMEOUT_MS, signal }: AnswerOptions): Promise<HostFrame> {
  const asked = requestReply(context.host, command, reply, timeoutMs);
  return await (signal ? unlessCancelled(asked, signal) : asked);
}

/** The answer of a command that worked. One that did not is refused with the daemon's code, or `failed`. */
export async function operate(context: CommandContext, command: HostCommand, options: AnswerOptions): Promise<HostFrame> {
  const frame = await daemonAnswer(context, command, options);
  if (frame.ok !== false && frame.failed !== true) return frame;
  throw new HostCommandError(typeof frame.errorMessage === "string" ? frame.errorMessage : `${command.type} failed.`, typeof frame.errorCode === "string" ? frame.errorCode : "failed");
}
