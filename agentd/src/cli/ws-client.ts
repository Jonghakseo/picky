import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import type { EventEnvelope } from "../protocol.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { commandTimeLimitMs } from "./command-time-limit.js";
import type { PickyCliConnection } from "./connection-loader.js";

export class PickyCliTimeoutError extends Error {
  constructor(public readonly commandType: string, public readonly timeoutMs: number) {
    super(`Timed out after ${timeoutMs}ms waiting for daemon response to ${commandType}`);
    this.name = "PickyCliTimeoutError";
  }
}

export class PickyCliServerError extends Error {
  constructor(public readonly code: string, message: string, public readonly commandId?: string) {
    super(message);
    this.name = "PickyCliServerError";
  }
}

export class PickyCliConnectionError extends Error {
  /**
   * `false` when the command never left this process (the connection failed first), so the daemon
   * cannot have acted on it. Defaults to `true`: when unsure, assume it may have.
   */
  constructor(message: string, cause?: unknown, readonly commandSent = true) {
    super(message);
    this.name = "PickyCliConnectionError";
    if (cause instanceof Error) (this as { cause?: unknown }).cause = cause;
  }
}

/** The caller's `signal` aborted before the daemon answered. */
export class PickyCliAbortedError extends Error {
  constructor(public readonly commandType: string) {
    super(`Stopped waiting for the daemon's response to ${commandType}`);
    this.name = "PickyCliAbortedError";
  }
}

/**
 * Send a single command to picky-agentd and wait for the matching response event.
 *
 * `matchEvent` returns the event when it is the response we want (and `null` to
 * keep waiting on later events). `errorMessage` lets the caller customise the
 * timeout/error message with command context (e.g. session id).
 */
export async function sendCommand<T>(
  connection: PickyCliConnection,
  command: { type: string; [key: string]: unknown },
  options: {
    matchEvent: (event: EventEnvelope, commandId: string) => T | null;
    /** Default: what the command may take (`commandTimeLimitMs`). `null`: no deadline, for a wait the caller chose to make as long as it takes (`picky pickle-wait`). */
    timeoutMs?: number | null;
    /** Gives up when it aborts: the connection is closed, which is how the daemon learns of it. Rejects with `PickyCliAbortedError`. */
    signal?: AbortSignal;
  },
): Promise<T> {
  const commandId = `cli-${randomUUID()}`;
  const timeoutMs = options.timeoutMs === null ? undefined : options.timeoutMs ?? commandTimeLimitMs(command);
  const url = `${connection.url}?token=${encodeURIComponent(connection.token)}`;
  const ws = new WebSocket(url);

  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    let sent = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      try { ws.close(); } catch { /* swallow — already closing */ }
      action();
    };
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      finish(() => reject(new PickyCliTimeoutError(command.type, timeoutMs)));
    }, timeoutMs);
    const onAbort = (): void => finish(() => reject(new PickyCliAbortedError(command.type)));
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener("abort", onAbort, { once: true });

    // The daemon (or the Host in front of it) went away before it answered: no answer will come on this connection.
    ws.on("close", () => {
      finish(() => reject(new PickyCliConnectionError(`The connection to picky-agentd at ${connection.url} closed before it answered ${command.type}`, undefined, sent)));
    });

    ws.on("error", (error) => {
      finish(() => reject(new PickyCliConnectionError(`Failed to talk to picky-agentd at ${connection.url}: ${(error as Error).message}`, error, sent)));
    });

    ws.on("open", () => {
      try {
        ws.send(JSON.stringify({ id: commandId, protocolVersion: PROTOCOL_VERSION, ...command }));
        sent = true;
      } catch (error) {
        finish(() => reject(new PickyCliConnectionError(`Failed to send command: ${(error as Error).message}`, error, false)));
      }
    });

    ws.on("message", (data) => {
      let event: EventEnvelope;
      try {
        event = JSON.parse(data.toString()) as EventEnvelope;
      } catch {
        return;
      }
      if (event.type === "error" && (event as { commandId?: string }).commandId === commandId) {
        finish(() => reject(new PickyCliServerError(
          (event as { code: string }).code,
          (event as { message: string }).message,
          commandId,
        )));
        return;
      }
      // A matcher may reject the event (an ack carrying an error); that must reach the caller.
      let matched: T | null;
      try {
        matched = options.matchEvent(event, commandId);
      } catch (error) {
        finish(() => reject(error));
        return;
      }
      if (matched) finish(() => resolve(matched));
    });
  });
}

/**
 * Send a command and stay connected until the daemon's downstream reply lands.
 *
 * Used by `picky submit --wait` and `picky pickle-create --wait` to keep the
 * websocket open past the initial ack so we can capture the assistant turn that
 * arrives as `quickReply` (main agent path) or as a terminal `pickleSessionUpdated`
 * (Pickle path). The ack matcher returns the parsed ack payload; `afterAck` may
 * return a follow-up command (such as `awaitPickleSessionTerminal`) that is sent
 * on the same socket; the reply matcher inspects every later event and returns
 * the assistant text once it recognises the matching context/session id.
 *
 * The reply has no deadline unless `replyTimeoutMs` sets one: a Pickle can work for
 * hours, and `--wait` promises to stay until it finishes. The wait ends early only
 * when the daemon reports an error or the connection closes (Picky quit).
 */
export async function sendCommandAndWaitForReply<Ack>(
  connection: PickyCliConnection,
  command: { type: string; [key: string]: unknown },
  options: {
    matchAck: (event: EventEnvelope, commandId: string) => Ack | null;
    afterAck?: (ack: Ack) => { type: string; [key: string]: unknown } | undefined;
    /** The reply already, read from the ack itself: nothing more is sent or waited for (a follow-up that started no turn). */
    replyFromAck?: (ack: Ack) => string | null;
    matchReply: (event: EventEnvelope, ack: Ack) => string | null;
    ackTimeoutMs?: number;
    replyTimeoutMs?: number;
  },
): Promise<{ ack: Ack; replyText: string }> {
  const commandId = `cli-${randomUUID()}`;
  const ackTimeoutMs = options.ackTimeoutMs ?? commandTimeLimitMs(command);
  const replyTimeoutMs = options.replyTimeoutMs;
  const url = `${connection.url}?token=${encodeURIComponent(connection.token)}`;
  const ws = new WebSocket(url);

  return await new Promise<{ ack: Ack; replyText: string }>((resolve, reject) => {
    let settled = false;
    let sent = false;
    let ackPayload: Ack | undefined;
    let followUpCommandId: string | undefined;
    let activeTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
      finish(() => reject(new PickyCliTimeoutError(`${command.type} ack`, ackTimeoutMs)));
    }, ackTimeoutMs);

    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(activeTimer);
      try { ws.close(); } catch { /* swallow */ }
      action();
    };

    // Picky quit (or the Host in front of the daemon went away): no reply will come on this connection.
    ws.on("close", () => {
      const waitingFor = ackPayload === undefined ? "it answered" : "the reply to";
      finish(() => reject(new PickyCliConnectionError(`The connection to picky-agentd at ${connection.url} closed before ${waitingFor} ${command.type}`, undefined, sent)));
    });

    ws.on("error", (error) => {
      finish(() => reject(new PickyCliConnectionError(`Failed to talk to picky-agentd at ${connection.url}: ${(error as Error).message}`, error, sent)));
    });

    ws.on("open", () => {
      try {
        ws.send(JSON.stringify({ id: commandId, protocolVersion: PROTOCOL_VERSION, ...command }));
        sent = true;
      } catch (error) {
        finish(() => reject(new PickyCliConnectionError(`Failed to send command: ${(error as Error).message}`, error, false)));
      }
    });

    ws.on("message", (data) => {
      let event: EventEnvelope;
      try { event = JSON.parse(data.toString()) as EventEnvelope; } catch { return; }
      const errorCommandId = event.type === "error" ? (event as { commandId?: string }).commandId : undefined;
      if (errorCommandId !== undefined && (errorCommandId === commandId || errorCommandId === followUpCommandId)) {
        finish(() => reject(new PickyCliServerError(
          (event as { code: string }).code,
          (event as { message: string }).message,
          errorCommandId,
        )));
        return;
      }
      if (ackPayload === undefined) {
        let matched: Ack | null;
        try {
          matched = options.matchAck(event, commandId);
        } catch (error) {
          finish(() => reject(error));
          return;
        }
        if (matched !== null) {
          ackPayload = matched;
          clearTimeout(activeTimer);
          const immediate = options.replyFromAck?.(matched) ?? null;
          if (immediate !== null) {
            finish(() => resolve({ ack: matched, replyText: immediate }));
            return;
          }
          activeTimer = replyTimeoutMs === undefined ? undefined : setTimeout(() => {
            finish(() => reject(new PickyCliTimeoutError(`${command.type} reply`, replyTimeoutMs)));
          }, replyTimeoutMs);
          const followUp = options.afterAck?.(matched);
          if (followUp) {
            followUpCommandId = `cli-${randomUUID()}`;
            try {
              ws.send(JSON.stringify({ id: followUpCommandId, protocolVersion: PROTOCOL_VERSION, ...followUp }));
            } catch (error) {
              finish(() => reject(new PickyCliConnectionError(`Failed to send ${followUp.type}: ${(error as Error).message}`, error)));
            }
          }
        }
        return;
      }
      const replyText = options.matchReply(event, ackPayload);
      if (replyText !== null) {
        const ack = ackPayload;
        finish(() => resolve({ ack, replyText }));
      }
    });
  });
}
