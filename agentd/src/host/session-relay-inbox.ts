import { INBOX_ARRIVALS_CAPABILITY, INBOX_CAPABILITY, INBOX_COMMAND_TYPES, InboxCommandSchema, type InboxCommand, type InboxSource } from "./inbox-protocol.js";
import { InboxError, type InboxArrivalObserver, type InboxClient, type InboxService } from "./inbox-service.js";
import type { HostProtocol } from "./session-relay.js";

type Frame = Record<string, unknown>;

/** Without a mailbox (a `picky.db` that would not open) the capabilities are still the Host's own: a client that lists them is not turned away by a daemon. */
export function unservedInboxProtocols(): readonly HostProtocol[] {
  return [INBOX_CAPABILITY, INBOX_ARRIVALS_CAPABILITY].map((capability) => ({ capability, types: new Set<string>(), notRegisteredCode: "inboxNotRegistered", schema: InboxCommandSchema, served: false, handle: () => undefined }));
}

/** How long a `picky inbox-add` from inside a session waits for that session's daemon to vouch for the caller. */
const INBOX_CALLER_CHECK_MS = 10_000;

export interface RelayInboxPort {
  /** Sends a Host event to this relay's client. */
  send(body: Frame): void;
  sendError(commandId: string | undefined, code: string, message: string): void;
  /** Asks the daemon that holds `sessionId` and resolves with its answer (`SessionRelay.requestOwner`). */
  requestOwner(sessionId: string, body: Frame, timeoutMs: number): Promise<Frame>;
  /** The relay closed: nothing more goes to its client. */
  stopped(): boolean;
}

/**
 * One session connection's side of the Host's mailbox (docs/inbox-plan.md). Any client may send the inbox commands (the CLI
 * connects once without registering) and is answered with `inboxCommandResult` and then the ack, alone. Registering `inbox` only
 * subscribes the client to the snapshot and arrivals, so the Host protocol entry lists no command types. Registering
 * `inboxArrivals` subscribes it to live arrivals only (the gateway's messenger notifications).
 */
export class RelayInbox {
  /** `inbox`, then `inboxArrivals`. */
  readonly hostProtocols: readonly HostProtocol[];
  private readonly client: InboxClient;
  private readonly observer: InboxArrivalObserver;

  constructor(private readonly inbox: InboxService, private readonly port: RelayInboxPort) {
    this.client = {
      sendInboxSnapshot: (snapshot) => port.send({ type: "inboxSnapshot", ...snapshot }),
      sendInboxArrival: (item) => port.send({ type: "inboxItemArrived", item }),
    };
    this.observer = { sendInboxArrival: (item) => port.send({ type: "inboxItemArrived", item }) };
    this.hostProtocols = [
      {
        capability: INBOX_CAPABILITY,
        types: new Set<string>(),
        notRegisteredCode: "inboxNotRegistered",
        schema: InboxCommandSchema,
        served: true,
        attach: () => inbox.attach(this.client),
        detach: () => inbox.detach(this.client),
        handle: () => undefined,
      },
      {
        capability: INBOX_ARRIVALS_CAPABILITY,
        types: new Set<string>(),
        notRegisteredCode: "inboxNotRegistered",
        schema: InboxCommandSchema,
        served: true,
        attach: () => inbox.observe(this.observer),
        detach: () => inbox.unobserve(this.observer),
        handle: () => undefined,
      },
    ];
  }

  /** Takes an inbox command and answers it; returns false for any other frame. */
  handles(frame: Frame): boolean {
    if (!INBOX_COMMAND_TYPES.has(frame.type as string)) return false;
    void this.answer(frame);
    return true;
  }

  private async answer(frame: Frame): Promise<void> {
    const parsed = InboxCommandSchema.safeParse(frame);
    if (!parsed.success) {
      this.port.sendError(typeof frame.id === "string" ? frame.id : undefined, "inboxInvalid", `${String(frame.type)} is not a valid command: ${parsed.error.issues[0]?.message ?? "invalid"}.`);
      return;
    }
    const command = parsed.data;
    try {
      const result = await this.run(command);
      if (this.port.stopped()) return;
      this.port.send({ type: "inboxCommandResult", commandId: command.id, ...result });
      this.port.send({ type: "ack", commandId: command.id });
    } catch (error) {
      if (this.port.stopped()) return;
      if (error instanceof InboxError) this.port.sendError(command.id, error.code, error.message);
      else this.port.sendError(command.id, "inboxWriteFailed", error instanceof Error ? error.message : String(error));
    }
  }

  private async run(command: InboxCommand): Promise<Frame> {
    const { inbox } = this;
    switch (command.type) {
      case "addInboxItem": {
        const source = await this.callerSource(command);
        const result = await inbox.post({
          title: command.title,
          ...(command.body !== undefined ? { body: command.body } : {}),
          ...(command.deliverAt !== undefined ? { deliverAt: Date.parse(command.deliverAt) } : {}),
          ...(command.attachments ? { attachments: command.attachments } : {}),
          ...(command.key !== undefined ? { key: command.key } : {}),
          ...(command.requestKey !== undefined ? { requestKey: command.requestKey } : {}),
          source,
        });
        return { ...result };
      }
      case "listInboxItems": return { items: await inbox.list(command.state) };
      case "getInboxItem": return { item: await inbox.get(command.itemId) };
      case "markInboxItemOpened": return { item: await inbox.markOpened(command.itemId) };
      case "setInboxItemDone": return { item: await inbox.setDone(command.itemId, command.done) };
      case "rescheduleInboxItem": {
        const target = command.now ? { now: true } : command.deliverAt !== undefined ? { deliverAt: Date.parse(command.deliverAt) } : undefined;
        if (!target) throw new InboxError("inboxInvalid", "Give a new delivery time or now.");
        return { item: await inbox.reschedule(command.itemId, target) };
      }
      case "removeInboxItem": {
        await inbox.remove(command.itemId);
        return {};
      }
    }
  }

  /**
   * Who posted through the CLI. With a caller context the daemon that owns that session vouches for it (`whoami`): the main agent
   * or that Pickle. Without one the caller is external, and its label (and `remote`, the gateway's kind for a phone) is only a name
   * it chose.
   */
  private async callerSource(command: Extract<InboxCommand, { type: "addInboxItem" }>): Promise<InboxSource> {
    const caller = command.callerContext;
    if (!caller) return { kind: command.sourceKind ?? "cli", ...(command.sourceLabel ? { label: command.sourceLabel } : {}) };
    let reply: Frame;
    try {
      reply = await this.port.requestOwner(caller.sessionId, { type: "whoami", callerContext: caller }, INBOX_CALLER_CHECK_MS);
    } catch (error) {
      throw new InboxError("inboxCallerRejected", `The caller could not be verified: ${error instanceof Error ? error.message : String(error)}`);
    }
    const identity = reply.identity !== null && typeof reply.identity === "object" ? (reply.identity as Frame) : undefined;
    if (reply.type !== "cliIdentity" || !identity || identity.id !== caller.sessionId) {
      throw new InboxError("inboxCallerRejected", "The caller could not be verified.");
    }
    const name = typeof identity.name === "string" && identity.name ? identity.name : undefined;
    return identity.kind === "picky"
      ? { kind: "main", sessionId: caller.sessionId, ...(name ? { label: name } : {}) }
      : { kind: "pickle", sessionId: caller.sessionId, ...(name ? { label: name } : {}) };
  }
}
