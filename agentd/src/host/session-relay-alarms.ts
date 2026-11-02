import { z } from "zod";
import { alarmsCommandSchemas, type Alarm } from "../features/alarms/schema.js";
import type { AlarmService } from "../features/alarms/alarm-service.js";

type Frame = Record<string, unknown>;

const AlarmCommandSchema = z.discriminatedUnion("type", [...alarmsCommandSchemas]);
export const ALARM_COMMAND_TYPES: ReadonlySet<string> = new Set(alarmsCommandSchemas.map((schema) => schema.shape.type.value));

export interface RelayAlarmsPort {
  send(body: Frame): void;
  sendError(commandId: string | undefined, code: string, message: string): void;
  stopped(): boolean;
}

/**
 * One session connection's side of the alarms, which the Host keeps (docs/inbox-plan.md step 0; the primary kept them before).
 * The wire is what the primary spoke: every command is answered with `alarmCommandResult` and then the ack, to the client that
 * asked, and a client that registered is sent `alarmsUpdated` at once and after every change, ringing included.
 */
export class RelayAlarms {
  private unsubscribe?: () => void;

  constructor(private readonly service: AlarmService, private readonly port: RelayAlarmsPort) {}

  /** The client registered: it is sent the list now, and every change after. */
  registered(): void {
    this.port.send({ type: "alarmsUpdated", alarms: this.service.snapshot() });
    this.unsubscribe ??= this.service.onChange((alarms) => {
      if (!this.port.stopped()) this.port.send({ type: "alarmsUpdated", alarms });
    });
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  /** Takes an alarm command and answers it; returns false for any other frame. */
  handles(frame: Frame): boolean {
    if (!ALARM_COMMAND_TYPES.has(frame.type as string)) return false;
    void this.answer(frame);
    return true;
  }

  private async answer(frame: Frame): Promise<void> {
    const parsed = AlarmCommandSchema.safeParse(frame);
    if (!parsed.success) {
      this.port.sendError(typeof frame.id === "string" ? frame.id : undefined, "bad_message", `${String(frame.type)} is not a valid command: ${parsed.error.issues[0]?.message ?? "invalid"}.`);
      return;
    }
    const command = parsed.data;
    try {
      await this.service.ready;
      let alarm: Alarm | undefined;
      switch (command.type) {
        case "addAlarm": alarm = await this.service.add({ fireAt: command.fireAt, message: command.message, ...(command.label ? { label: command.label } : {}) }); break;
        case "listAlarms": break;
        case "removeAlarm": alarm = await this.service.remove(command.alarmId); break;
        case "snoozeAlarm": alarm = await this.service.snooze(command.alarmId, command.minutes); break;
      }
      if (this.port.stopped()) return;
      this.port.send({ type: "alarmCommandResult", commandId: command.id, ...(alarm ? { alarm } : {}), alarms: this.service.snapshot() });
      this.port.send({ type: "ack", commandId: command.id });
    } catch (error) {
      if (!this.port.stopped()) this.port.sendError(command.id, "bad_message", error instanceof Error ? error.message : String(error));
    }
  }
}
