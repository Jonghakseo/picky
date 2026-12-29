import { z } from "zod";
import { isoTimestamp } from "../protocol-base.js";

/**
 * Events the user keeps in Picky itself, on this Mac. They need no connected calendar and never leave the Mac: nothing copies them to
 * Google or any other service, and meeting mode does not know them (a meeting links only to an event of the connected Google calendar).
 */
export const LOCAL_CALENDAR_ID_PREFIX = "picky:";
export const LocalCalendarEventIdSchema = z.string().regex(/^picky:\S+$/).max(100);

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether `value` is `YYYY-MM-DD` and names a day that exists. */
export function isCalendarDay(value: string): boolean {
  const match = DAY_PATTERN.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export const CalendarDaySchema = z.string().refine(isCalendarDay, "Use a day that exists, as YYYY-MM-DD");

/**
 * When an event is. A timed event is two instants. An all-day event is its first and last day, both included, as dates and not instants:
 * it stays on the same days when the Mac moves to another time zone.
 */
export const LocalCalendarTimeSchema = z.discriminatedUnion("allDay", [
  z.object({ allDay: z.literal(false), start: isoTimestamp, end: isoTimestamp })
    .strict(),
  z.object({ allDay: z.literal(true), firstDay: CalendarDaySchema, lastDay: CalendarDaySchema })
    .strict(),
]);
export type LocalCalendarTime = z.infer<typeof LocalCalendarTimeSchema>;

export const LOCAL_CALENDAR_LIMITS = { title: 300, location: 500, notes: 8_000 } as const;

const TitleSchema = z.string().trim().min(1).max(LOCAL_CALENDAR_LIMITS.title);
const LocationSchema = z.string().max(LOCAL_CALENDAR_LIMITS.location);
const NotesSchema = z.string().max(LOCAL_CALENDAR_LIMITS.notes);

/** A new event. An empty place or note is the same as none. */
export const LocalCalendarDraftSchema = z.object({
  title: TitleSchema,
  time: LocalCalendarTimeSchema,
  location: LocationSchema.optional(),
  notes: NotesSchema.optional(),
});
export type LocalCalendarDraft = z.infer<typeof LocalCalendarDraftSchema>;

/** Only the given fields change; an empty place or note takes it away. */
export const LocalCalendarChangesSchema = LocalCalendarDraftSchema.partial();
export type LocalCalendarChanges = z.infer<typeof LocalCalendarChangesSchema>;

export const LocalCalendarEventSchema = z.object({
  id: LocalCalendarEventIdSchema,
  title: z.string(),
  time: LocalCalendarTimeSchema,
  location: z.string().optional(),
  notes: z.string().optional(),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
});
export type LocalCalendarEvent = z.infer<typeof LocalCalendarEventSchema>;
