import { activityOfCommand, activityOfEvent, type ActivityEntry } from "./activity-ledger-policy.js";
import { HUB_ACTIVITY_CAPABILITY, HUB_ACTIVITY_COMMAND_TYPES, HubActivityCommandSchema, type HubActivityCommand } from "./activity-ledger-protocol.js";
import type { ActivityLedgerService, HubActivityClient } from "./activity-ledger-service.js";
import type { HostProtocol } from "./session-relay.js";

type Frame = Record<string, unknown>;

export interface RelayActivityLedgerPort {
  send(body: Frame): void;
  sendError(commandId: string, code: string, message: string): void;
  /** Whether this client is a phone's or a messenger's connection. */
  isRemote(): boolean;
}

/** Messages waiting for their daemon's answer. One that never comes is forgotten once this many came after it. */
const MAX_PENDING = 256;

/**
 * One session connection's side of the activity ledger. The Host counts what passes through the relay: a message once its daemon took
 * it (one that failed was not sent), and the events a daemon sends. It does so for a client that registered `hubActivity`, and for a
 * phone's connection, which registers nothing and whose messages are the user's too. Any other client keeps its own counts.
 */
export class RelayActivityLedger {
  readonly hostProtocol: HostProtocol;
  private isRegistered = false;
  private readonly pending = new Map<string, ActivityEntry[]>();

  constructor(private readonly service: ActivityLedgerService | undefined, private readonly port: RelayActivityLedgerPort) {
    const client: HubActivityClient = {
      sendHubActivitySnapshot: ({ revision, seeded, value }, commandId) => port.send({
        type: "hubActivitySnapshot", ...(commandId ? { commandId } : {}), revision, seeded, activity: value.days, earned: value.medals,
      }),
      ackHubActivityCommand: (commandId) => port.send({ type: "ack", commandId }),
      failHubActivityCommand: (commandId, code, message) => port.sendError(commandId, code, message),
    };
    this.hostProtocol = {
      capability: HUB_ACTIVITY_CAPABILITY,
      types: HUB_ACTIVITY_COMMAND_TYPES,
      notRegisteredCode: "hubActivityNotRegistered",
      schema: HubActivityCommandSchema,
      served: service !== undefined,
      attach: () => { this.isRegistered = true; service?.attach(client); },
      detach: () => { this.isRegistered = false; service?.detach(client); },
      handle: (command) => void service?.handle(client, command as HubActivityCommand),
    };
  }

  /** A command on its way to a daemon. */
  noteCommand(frame: Frame): void {
    if (!this.service || typeof frame.id !== "string") return;
    const isRemote = this.port.isRemote();
    if (!this.isRegistered && !isRemote) return;
    const entries = activityOfCommand(frame, isRemote);
    if (entries.length === 0) return;
    this.pending.set(frame.id, entries);
    if (this.pending.size > MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);
  }

  /** A frame a daemon sent to this client. */
  noteFrame(frame: Frame): void {
    if (!this.service) return;
    if ((frame.type === "ack" || frame.type === "error") && typeof frame.commandId === "string") {
      const entries = this.pending.get(frame.commandId);
      if (!entries) return;
      this.pending.delete(frame.commandId);
      if (frame.type === "ack") this.service.record(entries);
    } else if (this.isRegistered) {
      if (frame.type === "hubStatisticsResult") this.service.noteStatistics(frame.snapshot);
      else this.service.record(activityOfEvent(frame));
    }
  }
}
