import { randomUUID } from "node:crypto";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { PRIMARY_DAEMON } from "./session-directory.js";
import type { UpstreamConnector, UpstreamSocket } from "./upstream-link.js";

/** The lease commands the Host sends the primary (docs/multi-platform-plan.md 6.5, step 2c-2b-2). */
export interface LeaseClient {
  /** The primary finished its writes for the session and refuses further ones; it still remembers and reports the session. */
  lend(sessionId: string): Promise<void>;
  /** The session's child is gone: the primary reloads the session from its file and takes the write lease back. Idempotent. */
  giveBack(sessionId: string): Promise<void>;
  /** The sessions the primary has lent and not got back. A restarted Host gives back the ones whose child is not alive. */
  lentSessions(): Promise<string[]>;
}

export interface PrimaryLeaseClientOptions {
  connector: UpstreamConnector;
  /** The primary's port while it is ready. */
  primaryPort: () => number | undefined;
  /** Bound of a lend. See `DEFAULT_LEND_TIMEOUT_MS`. */
  lendTimeoutMs?: number;
  /** Bound of a return or a list. See `DEFAULT_LEASE_TIMEOUT_MS`. */
  timeoutMs?: number;
}

/**
 * A lend only waits for the writes already queued for one session, a few small files, so it answers in milliseconds. It is
 * bounded short because a command is held for the whole lend plus the child's start (`DEFAULT_RELAY_TIMING.childStartingHoldMs`)
 * and the app gives up on a follow-up after 45 s (`PickyComposerSender`): 5 s here keeps lend plus the 30 s spawn deadline plus
 * a margin inside it. A lend that times out is followed by a return, which the primary runs after it in the session's chain.
 */
export const DEFAULT_LEND_TIMEOUT_MS = 5_000;
/** A return reloads a session from its file and a list reads a set: generous, since nothing is held for them. */
export const DEFAULT_LEASE_TIMEOUT_MS = 30_000;

/**
 * The Host's own connection to the primary for lease commands, one short socket per command: it is not a client, never
 * registers capabilities, and sees no projection. Only the Host sends these commands; the Host's session endpoint rejects
 * a client's copy, so a client cannot move a lease through it.
 */
export class PrimaryLeaseClient implements LeaseClient {
  private readonly timeoutMs: number;
  private readonly lendTimeoutMs: number;

  constructor(private readonly options: PrimaryLeaseClientOptions) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LEASE_TIMEOUT_MS;
    this.lendTimeoutMs = options.lendTimeoutMs ?? DEFAULT_LEND_TIMEOUT_MS;
  }

  async lend(sessionId: string): Promise<void> {
    await this.send("lendSessionLease", { sessionId }, this.lendTimeoutMs);
  }

  async giveBack(sessionId: string): Promise<void> {
    await this.send("returnSessionLease", { sessionId }, this.timeoutMs);
  }

  async lentSessions(): Promise<string[]> {
    const reply = await this.send("listLentSessionLeases", {}, this.timeoutMs);
    return Array.isArray(reply?.sessionIds) ? reply.sessionIds.filter((id): id is string => typeof id === "string") : [];
  }

  /** Resolves with the reply event when the command has one (the lent list), otherwise at the ack. */
  private send(type: "lendSessionLease" | "returnSessionLease" | "listLentSessionLeases", fields: { sessionId?: string }, timeoutMs: number): Promise<Record<string, unknown> | undefined> {
    const port = this.options.primaryPort();
    if (port === undefined) return Promise.reject(new Error("The primary daemon is not reachable."));
    const id = `host-lease-${randomUUID()}`;
    return new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
      let settled = false;
      let socket: UpstreamSocket | undefined;
      let reply: Record<string, unknown> | undefined;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket?.close();
        if (error) reject(error);
        else resolve(reply);
      };
      const timer = setTimeout(() => finish(new Error(`${type}${fields.sessionId ? ` for ${fields.sessionId}` : ""} was not answered in time.`)), timeoutMs);
      timer.unref?.();
      socket = this.options.connector({ daemon: PRIMARY_DAEMON, port }, {
        onMessage: (text) => {
          let frame: Record<string, unknown>;
          try {
            frame = JSON.parse(text) as Record<string, unknown>;
          } catch {
            return;
          }
          if (frame.type === "hello") {
            socket?.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, type, ...fields }));
          } else if (frame.type === "lentSessionLeases" && frame.requestId === id) {
            reply = frame;
          } else if (frame.commandId === id && frame.type === "ack") {
            finish();
          } else if (frame.commandId === id && frame.type === "error") {
            finish(new Error(typeof frame.message === "string" ? frame.message : `${type} was refused.`));
          }
        },
        onClose: () => finish(new Error(`The primary daemon closed the connection before it answered ${type}.`)),
      });
    });
  }
}
