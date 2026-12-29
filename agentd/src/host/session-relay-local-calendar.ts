import { LOCAL_CALENDAR_CAPABILITY, LOCAL_CALENDAR_COMMAND_TYPES, LocalCalendarCommandSchema, type LocalCalendarCommand } from "./local-calendar-protocol.js";
import { LocalCalendarError, type LocalCalendarClient, type LocalCalendarService } from "./local-calendar-service.js";
import type { HostProtocol } from "./session-relay.js";

export type { LocalCalendarService };

type Frame = Record<string, unknown>;

export interface RelayLocalCalendarPort {
  /** Sends a Host event to this relay's client. */
  send(body: Frame): void;
  sendError(commandId: string | undefined, code: string, message: string): void;
}

/**
 * One session connection's side of the calendar events kept in Picky. Any client may send the commands and is answered with
 * `localCalendarCommandResult` and then the ack, alone. Registering `localCalendar` only subscribes the client to `localCalendarChanged`.
 */
export class RelayLocalCalendar {
  readonly hostProtocol: HostProtocol;

  constructor(private readonly calendar: LocalCalendarService, private readonly port: RelayLocalCalendarPort) {
    const client: LocalCalendarClient = { sendLocalCalendarChanged: () => port.send({ type: "localCalendarChanged" }) };
    this.hostProtocol = { ...unservedLocalCalendarProtocol(), served: true, attach: () => calendar.attach(client), detach: () => calendar.detach(client) };
  }

  /** Takes a command of these events and answers it; returns false for any other frame. */
  handles(frame: Frame): boolean {
    if (!LOCAL_CALENDAR_COMMAND_TYPES.has(frame.type as string)) return false;
    const parsed = LocalCalendarCommandSchema.safeParse(frame);
    if (!parsed.success) {
      this.port.sendError(typeof frame.id === "string" ? frame.id : undefined, "localCalendarInvalid", `${String(frame.type)} is not a valid command: ${parsed.error.issues[0]?.message ?? "invalid"}.`);
      return true;
    }
    const command = parsed.data;
    try {
      const result = this.run(command);
      this.port.send({ type: "localCalendarCommandResult", commandId: command.id, ...result });
      this.port.send({ type: "ack", commandId: command.id });
    } catch (error) {
      if (error instanceof LocalCalendarError) this.port.sendError(command.id, error.code, error.message);
      else this.port.sendError(command.id, "localCalendarWriteFailed", error instanceof Error ? error.message : String(error));
    }
    return true;
  }

  private run(command: LocalCalendarCommand): Frame {
    const { calendar } = this;
    switch (command.type) {
      case "listLocalCalendarEvents":
        return { events: calendar.list({ from: Date.parse(command.from), to: Date.parse(command.to), firstDay: command.firstDay, lastDay: command.lastDay }) };
      case "getLocalCalendarEvent": return { event: calendar.get(command.eventId) };
      case "addLocalCalendarEvent": return { event: calendar.add(command.draft, command.eventId) };
      case "updateLocalCalendarEvent": return { event: calendar.update(command.eventId, command.changes) };
      case "removeLocalCalendarEvent":
        calendar.remove(command.eventId);
        return {};
    }
  }
}

/** Nothing to serve without the service (no `picky.db`): the commands are then answered with `localCalendarUnavailable`. */
export function relayLocalCalendar(calendar: LocalCalendarService | undefined, port: RelayLocalCalendarPort): RelayLocalCalendar | undefined {
  return calendar && new RelayLocalCalendar(calendar, port);
}

/** Without a `picky.db` the capability is still the Host's own, so a client that lists it is not turned away by a daemon. */
export function unservedLocalCalendarProtocol(): HostProtocol {
  return { capability: LOCAL_CALENDAR_CAPABILITY, types: new Set<string>(), notRegisteredCode: "localCalendarNotRegistered", schema: LocalCalendarCommandSchema, served: false, handle: () => undefined };
}
