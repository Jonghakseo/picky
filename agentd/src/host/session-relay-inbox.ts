import { INBOX_CAPABILITY, INBOX_COMMAND_TYPES, InboxCommandSchema, type InboxCommand, type InboxSource } from "./inbox-protocol.js";
import { InboxError, type InboxClient, type InboxService } from "./inbox-service.js";
import type { HostProtocol } from "./session-relay.js";

type Frame = Record<string, unknown>;

/** How long a `picky reminder-add` from inside a session waits for that session's daemon to vouch for the caller. */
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
 * One session connection's side of the Host's reminders (docs/inbox-plan.md). Any client may send the reminder commands (the CLI
 * connects once without registering) and is answered with `reminderCommandResult` and then the ack, alone. Registering `reminders` only
 * subscribes the client to the snapshot and arrivals, so the Host protocol entry lists no command types.
 */
export class RelayInbox {
  readonly hostProtocol: HostProtocol;
  private readonly client: InboxClient;

  constructor(private readonly inbox: InboxService, private readonly port: RelayInboxPort) {
    this.client = {
      sendInboxSnapshot: (snapshot) => port.send({ type: "remindersSnapshot", ...snapshot }),
      sendInboxArrival: (item) => port.send({ type: "reminderDelivered", item }),
    };
    this.hostProtocol = {
      capability: INBOX_CAPABILITY,
      types: new Set<string>(),
      notRegisteredCode: "remindersNotRegistered",
      schema: InboxCommandSchema,
      served: true,
      attach: () => inbox.attach(this.client),
      detach: () => inbox.detach(this.client),
      handle: () => undefined,
    };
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
      this.port.sendError(typeof frame.id === "string" ? frame.id : undefined, "reminderInvalid", `${String(frame.type)} is not a valid command: ${parsed.error.issues[0]?.message ?? "invalid"}.`);
      return;
    }
    const command = parsed.data;
    try {
      const result = await this.run(command);
      if (this.port.stopped()) return;
      this.port.send({ type: "reminderCommandResult", commandId: command.id, ...result });
      this.port.send({ type: "ack", commandId: command.id });
    } catch (error) {
      if (this.port.stopped()) return;
      if (error instanceof InboxError) this.port.sendError(command.id, error.code, error.message);
      else this.port.sendError(command.id, "reminderWriteFailed", error instanceof Error ? error.message : String(error));
    }
  }

  private async run(command: InboxCommand): Promise<Frame> {
    const { inbox } = this;
    switch (command.type) {
      case "addReminder": {
        const source = await this.callerSource(command);
        const { item, replaced } = await inbox.post({
          title: command.title,
          ...(command.body !== undefined ? { body: command.body } : {}),
          ...(command.deliverAt !== undefined ? { deliverAt: Date.parse(command.deliverAt) } : {}),
          ...(command.attachments ? { attachments: command.attachments } : {}),
          ...(command.key !== undefined ? { key: command.key } : {}),
          source,
        });
        return { item, replaced };
      }
      case "listReminders": return { items: await inbox.list(command.state) };
      case "getReminder": return { item: await inbox.get(command.itemId) };
      case "markReminderOpened": return { item: await inbox.markOpened(command.itemId) };
      case "setReminderDone": return { item: await inbox.setDone(command.itemId, command.done) };
      case "rescheduleReminder": {
        const target = command.now ? { now: true } : command.deliverAt !== undefined ? { deliverAt: Date.parse(command.deliverAt) } : undefined;
        if (!target) throw new InboxError("reminderInvalid", "Give a new delivery time or now.");
        return { item: await inbox.reschedule(command.itemId, target) };
      }
      case "removeReminder": {
        await inbox.remove(command.itemId);
        return {};
      }
    }
  }

  /**
   * Who posted through the CLI. With a caller context the daemon that owns that session vouches for it (`whoami`): the main agent
   * or that Pickle. Without one the caller is external, and its label is only a name it chose.
   */
  private async callerSource(command: Extract<InboxCommand, { type: "addReminder" }>): Promise<InboxSource> {
    const caller = command.callerContext;
    if (!caller) return { kind: "cli", ...(command.sourceLabel ? { label: command.sourceLabel } : {}) };
    let reply: Frame;
    try {
      reply = await this.port.requestOwner(caller.sessionId, { type: "whoami", callerContext: caller }, INBOX_CALLER_CHECK_MS);
    } catch (error) {
      throw new InboxError("reminderCallerRejected", `The caller could not be verified: ${error instanceof Error ? error.message : String(error)}`);
    }
    const identity = reply.identity !== null && typeof reply.identity === "object" ? (reply.identity as Frame) : undefined;
    if (reply.type !== "cliIdentity" || !identity || identity.id !== caller.sessionId) {
      throw new InboxError("reminderCallerRejected", "The caller could not be verified.");
    }
    const name = typeof identity.name === "string" && identity.name ? identity.name : undefined;
    return identity.kind === "picky"
      ? { kind: "main", sessionId: caller.sessionId, ...(name ? { label: name } : {}) }
      : { kind: "pickle", sessionId: caller.sessionId, ...(name ? { label: name } : {}) };
  }
}
