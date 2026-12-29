import { z } from "zod";
import { CalendarDaySchema, LocalCalendarChangesSchema, LocalCalendarDraftSchema, LocalCalendarEventIdSchema, LocalCalendarEventSchema } from "../domain/local-calendar.js";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp } from "../protocol-base.js";

/**
 * The messages of the calendar events kept in Picky. The Host answers them itself, from `picky.db`, and never forwards them. They are
 * apart from the meeting commands on purpose: `listCalendarEvents` reads the connected Google calendar and may fail or have none
 * connected, and this list answers all the same.
 *
 * Any client may send the commands (`picky calendar-*` connects once without registering). A client that names `localCalendar` in
 * `registerAppCapabilities` is also sent `localCalendarChanged` when it registers and after every change, and reads the days it shows again.
 */
export const LOCAL_CALENDAR_CAPABILITY = "localCalendar";

export const LocalCalendarCommandSchema = z.discriminatedUnion("type", [
  /**
   * The events that fall in a range. The client says it both ways, because only the client knows its time zone: `from` and `to` (excluded) are
   * for timed events, `firstDay` and `lastDay` (included) for all-day ones.
   */
  CommandBaseSchema.extend({ type: z.literal("listLocalCalendarEvents"), from: isoTimestamp, to: isoTimestamp, firstDay: CalendarDaySchema, lastDay: CalendarDaySchema }),
  CommandBaseSchema.extend({ type: z.literal("getLocalCalendarEvent"), eventId: LocalCalendarEventIdSchema }),
  /**
   * `eventId` names the event before it is stored, for a client that may send the add again because it did not see the answer: an event that is
   * there already becomes what the draft says instead of a second one. Without it the Host names the event.
   */
  CommandBaseSchema.extend({ type: z.literal("addLocalCalendarEvent"), draft: LocalCalendarDraftSchema, eventId: LocalCalendarEventIdSchema.optional() }),
  CommandBaseSchema.extend({ type: z.literal("updateLocalCalendarEvent"), eventId: LocalCalendarEventIdSchema, changes: LocalCalendarChangesSchema }),
  CommandBaseSchema.extend({ type: z.literal("removeLocalCalendarEvent"), eventId: LocalCalendarEventIdSchema }),
]);
export type LocalCalendarCommand = z.infer<typeof LocalCalendarCommandSchema>;

export const LOCAL_CALENDAR_COMMAND_TYPES: ReadonlySet<string> = new Set(
  LocalCalendarCommandSchema.options.map((option) => option.shape.type.value as string),
);

/** The answer to one command, sent to the client that asked and followed by its `ack`. A removal answers with neither field. */
export const LocalCalendarCommandResultEventSchema = EventBaseSchema.extend({
  type: z.literal("localCalendarCommandResult"),
  commandId: z.string(),
  event: LocalCalendarEventSchema.optional(),
  /** `listLocalCalendarEvents`: all-day events by first day, then timed ones by start. */
  events: z.array(LocalCalendarEventSchema).optional(),
});

export const LocalCalendarChangedEventSchema = EventBaseSchema.extend({ type: z.literal("localCalendarChanged") });

export type LocalCalendarErrorCode = "localCalendarNotFound" | "localCalendarInvalid" | "localCalendarWriteFailed";
