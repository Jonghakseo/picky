import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp } from "../../protocol-base.js";

/**
 * Wire shape of alarms: a message Picky shows at a set time.
 *
 * The primary daemon keeps the list and fires each alarm on its own clock, so
 * an alarm needs no model turn when it rings. `ringing` stays until the user
 * dismisses or snoozes it; `missed` marks one whose time passed while the Mac
 * was asleep or Picky was not running.
 */
export const AlarmStateSchema = z.enum(["scheduled", "ringing", "missed"]);

export const ALARM_MESSAGE_MAX_CHARS = 200;
export const ALARM_LABEL_MAX_CHARS = 40;
export const ALARM_SNOOZE_MAX_MINUTES = 24 * 60;

export const AlarmSchema = z.object({
  id: z.string().min(1),
  /** What Picky shows and says when the alarm rings. */
  message: z.string().min(1).max(ALARM_MESSAGE_MAX_CHARS),
  /** Short name to find the alarm again, such as "leave". */
  label: z.string().min(1).max(ALARM_LABEL_MAX_CHARS).optional(),
  fireAt: isoTimestamp,
  state: AlarmStateSchema,
  createdAt: isoTimestamp,
  /** When the alarm turned `ringing` or `missed`. */
  firedAt: isoTimestamp.optional(),
}).strict();

export type AlarmState = z.infer<typeof AlarmStateSchema>;
export type Alarm = z.infer<typeof AlarmSchema>;

export const alarmsCommandSchemas = [
  CommandBaseSchema.extend({
    type: z.literal("addAlarm"),
    fireAt: isoTimestamp,
    message: z.string().min(1).max(ALARM_MESSAGE_MAX_CHARS),
    label: z.string().min(1).max(ALARM_LABEL_MAX_CHARS).optional(),
  }),
  CommandBaseSchema.extend({ type: z.literal("listAlarms") }),
  /** Cancels a scheduled alarm or dismisses a ringing or missed one. */
  CommandBaseSchema.extend({ type: z.literal("removeAlarm"), alarmId: z.string().min(1) }),
  /** Rings the alarm again `minutes` from now, whatever its state. */
  CommandBaseSchema.extend({
    type: z.literal("snoozeAlarm"),
    alarmId: z.string().min(1),
    minutes: z.number().int().min(1).max(ALARM_SNOOZE_MAX_MINUTES),
  }),
] as const;

export const alarmsEventSchemas = [
  /** The whole list, soonest first. Broadcast on every change and sent once after a client connects. */
  EventBaseSchema.extend({ type: z.literal("alarmsUpdated"), alarms: z.array(AlarmSchema) }),
  /** Answer to one alarm command: the alarm it acted on (absent for `listAlarms`) and the list after it. */
  EventBaseSchema.extend({
    type: z.literal("alarmCommandResult"),
    commandId: z.string(),
    alarm: AlarmSchema.optional(),
    alarms: z.array(AlarmSchema),
  }),
] as const;
