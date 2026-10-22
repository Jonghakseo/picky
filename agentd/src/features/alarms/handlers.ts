import type { WebSocket } from "ws";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import type { Alarm } from "./schema.js";

export type AlarmsCommandType = "addAlarm" | "listAlarms" | "removeAlarm" | "snoozeAlarm";

/** The alarm surface the wire needs. Implemented by `alarm-service.ts`. */
export interface AlarmsPort {
  snapshot(): Alarm[];
  add(request: { fireAt: string; message: string; label?: string }): Promise<Alarm>;
  remove(alarmId: string): Promise<Alarm>;
  snooze(alarmId: string, minutes: number): Promise<Alarm>;
}

export interface AlarmsFeatureContext {
  socket: WebSocket;
  alarms?: AlarmsPort;
  send: (socket: WebSocket, event: EventPayload) => void;
}

const UNAVAILABLE = "Alarms are not available in this daemon";

/**
 * Every command answers the requesting socket with `alarmCommandResult`; the list change itself
 * reaches every client as `alarmsUpdated`. Only the primary daemon keeps alarms, and commands
 * without a session id reach it through the Host.
 */
export function alarmsCommandHandlers(ctx: AlarmsFeatureContext): CommandHandlersFor<AlarmsCommandType> {
  const require = (): AlarmsPort => {
    if (!ctx.alarms) throw new Error(UNAVAILABLE);
    return ctx.alarms;
  };
  const reply = (commandId: string, port: AlarmsPort, alarm?: Alarm) => {
    ctx.send(ctx.socket, { type: "alarmCommandResult", commandId, ...(alarm ? { alarm } : {}), alarms: port.snapshot() });
  };
  return {
    addAlarm: async (command) => {
      const port = require();
      const alarm = await port.add({ fireAt: command.fireAt, message: command.message, ...(command.label ? { label: command.label } : {}) });
      reply(command.id, port, alarm);
    },
    listAlarms: (command) => {
      reply(command.id, require());
    },
    removeAlarm: async (command) => {
      const port = require();
      reply(command.id, port, await port.remove(command.alarmId));
    },
    snoozeAlarm: async (command) => {
      const port = require();
      reply(command.id, port, await port.snooze(command.alarmId, command.minutes));
    },
  };
}
