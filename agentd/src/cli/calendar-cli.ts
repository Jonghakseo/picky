import type { Command } from "commander";
import type { z } from "zod";
import { isCalendarDay, LOCAL_CALENDAR_ID_PREFIX, type LocalCalendarChanges, type LocalCalendarDraft, type LocalCalendarEvent, type LocalCalendarTime } from "../domain/local-calendar.js";
import { LocalCalendarCommandResultEventSchema } from "../host/local-calendar-protocol.js";
import { AlarmTimeError, formatAlarmTime, parseAlarmAt, parseAlarmDuration } from "./alarm-time.js";
import { printResult, type CliCommandFrame, type CliDeps } from "./cli-deps.js";

/** `picky calendar-*`: the events kept in Picky itself, on this Mac. `picky meeting-calendar` reads the connected Google calendar. */

export class CalendarCliInputError extends Error {}

const HOUR_MS = 60 * 60_000;
const CLOCK_ONLY = /^\d{1,2}:\d{2}$/;
const pad = (value: number): string => String(value).padStart(2, "0");

/** The day `date` falls on here, as `YYYY-MM-DD`. */
function localDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The start of `day` here, moved by `offset` days. */
function dayStart(day: string, offset = 0): Date {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return new Date(year, month - 1, date + offset);
}

function parseDay(value: string, flag: string): string {
  const day = value.trim();
  if (!isCalendarDay(day)) throw new CalendarCliInputError(`${flag}: use a day that exists, as YYYY-MM-DD, not "${value}"`);
  return day;
}

function parseTime(value: string, now: Date, flag: string): Date {
  try {
    return parseAlarmAt(value, now, { allowPast: true });
  } catch (error) {
    if (error instanceof AlarmTimeError) throw new CalendarCliInputError(`${flag}: ${error.message}`);
    throw error;
  }
}

export interface CalendarTimeOptions {
  at?: string;
  end?: string;
  for?: string;
  day?: string;
  lastDay?: string;
}

/**
 * When the event is, from the options and, for an edit, from when it is now: a new start alone keeps the event's length, a new end alone
 * its start. Undefined: no option about the time was given. `--end HH:MM` is on the day the event starts.
 */
export function calendarTime(options: CalendarTimeOptions, now: Date, current?: LocalCalendarTime): LocalCalendarTime | undefined {
  const timed = [options.at, options.end, options.for].some((value) => value !== undefined);
  const allDay = [options.day, options.lastDay].some((value) => value !== undefined);
  if (timed && allDay) throw new CalendarCliInputError("Pass --at (with --end or --for) for a time, or --day (with --last-day) for whole days, not both");
  if (allDay) return wholeDays(options, current?.allDay ? current : undefined);
  return timed ? hours(options, now, current?.allDay === false ? current : undefined) : undefined;
}

function wholeDays(options: CalendarTimeOptions, was: { firstDay: string; lastDay: string } | undefined): LocalCalendarTime {
  const firstDay = options.day !== undefined ? parseDay(options.day, "--day") : was?.firstDay;
  if (firstDay === undefined) throw new CalendarCliInputError("--last-day needs --day");
  const keptLastDay = was ? movedLastDay(was, firstDay) : firstDay;
  const lastDay = options.lastDay !== undefined ? parseDay(options.lastDay, "--last-day") : keptLastDay;
  if (lastDay < firstDay) throw new CalendarCliInputError("--last-day must not be before the first day");
  return { allDay: true, firstDay, lastDay };
}

function hours(options: CalendarTimeOptions, now: Date, was: { start: string; end: string } | undefined): LocalCalendarTime {
  if (options.end !== undefined && options.for !== undefined) throw new CalendarCliInputError("Pass --end or --for, not both");
  const start = options.at !== undefined ? parseTime(options.at, now, "--at") : was && new Date(was.start);
  if (!start) throw new CalendarCliInputError("--end and --for need --at");
  const end = endTime(options, now, start, was ? Date.parse(was.end) - Date.parse(was.start) : HOUR_MS);
  if (end <= start) throw new CalendarCliInputError('The event must end after it starts. For an end on another day pass --end "YYYY-MM-DD HH:MM"');
  return { allDay: false, start: start.toISOString(), end: end.toISOString() };
}

function endTime(options: CalendarTimeOptions, now: Date, start: Date, keptLength: number): Date {
  if (options.end === undefined) return new Date(start.getTime() + (options.for !== undefined ? duration(options.for) : keptLength));
  const text = options.end.trim();
  return parseTime(CLOCK_ONLY.test(text) ? `${localDay(start)} ${text}` : text, now, "--end");
}

function movedLastDay(was: { firstDay: string; lastDay: string }, firstDay: string): string {
  const days = Math.round((dayStart(was.lastDay).getTime() - dayStart(was.firstDay).getTime()) / (24 * HOUR_MS));
  return localDay(dayStart(firstDay, days));
}

function duration(value: string): number {
  try {
    return parseAlarmDuration(value);
  } catch (error) {
    if (error instanceof AlarmTimeError) throw new CalendarCliInputError(`--for: ${error.message}`);
    throw error;
  }
}

/** `calendar-list`: a week from the start of today, unless `--from`/`--to` (both days included) say otherwise. */
export function buildCalendarListCommand(options: { from?: string; to?: string }, now: Date): CliCommandFrame {
  const firstDay = options.from !== undefined ? parseDay(options.from, "--from") : localDay(now);
  const lastDay = options.to !== undefined ? parseDay(options.to, "--to") : localDay(dayStart(firstDay, 6));
  if (lastDay < firstDay) throw new CalendarCliInputError("--to must not be before the first day");
  return { type: "listLocalCalendarEvents", from: dayStart(firstDay).toISOString(), to: dayStart(lastDay, 1).toISOString(), firstDay, lastDay };
}

function eventIdArgument(value: string): string {
  const id = value.trim();
  if (id.startsWith("google:")) throw new CalendarCliInputError("That is a Google Calendar event. picky calendar-* changes only the events kept in Picky");
  return id.startsWith(LOCAL_CALENDAR_ID_PREFIX) ? id : `${LOCAL_CALENDAR_ID_PREFIX}${id}`;
}

export function describeLocalCalendarEvent(event: LocalCalendarEvent): string {
  const { time } = event;
  let when: string;
  if (time.allDay) {
    when = `${time.firstDay}${time.lastDay !== time.firstDay ? ` to ${time.lastDay}` : ""} (all day)`;
  } else {
    const sameDay = localDay(new Date(time.start)) === localDay(new Date(time.end));
    when = `${formatAlarmTime(time.start, new Date(0))} - ${formatAlarmTime(time.end, sameDay ? new Date(time.start) : new Date(0))}`;
  }
  return [event.id, when, event.title, ...(event.location ? [`at ${event.location}`] : [])].join("  ");
}

type CommandResult = z.infer<typeof LocalCalendarCommandResultEventSchema>;

/** The Host answers these commands itself, so the answer is a Host event, read through the Host's schema. */
function matchResult(event: unknown, commandId: string): CommandResult | null {
  const parsed = LocalCalendarCommandResultEventSchema.safeParse(event);
  return parsed.success && parsed.data.commandId === commandId ? parsed.data : null;
}

const TIME_HELP = 'HH:MM today, "YYYY-MM-DD HH:MM" (local time), or an ISO timestamp with an offset';

type DetailOptions = CalendarTimeOptions & { location?: string; notes?: string; json?: boolean };

export function registerCalendarCommands(program: Command, deps: CliDeps): void {
  const send = (frame: CliCommandFrame): Promise<CommandResult> => deps.send(frame, matchResult);
  const run = (action: () => Promise<void>): Promise<void> => deps.run(async () => {
    try {
      await action();
    } catch (error) {
      if (error instanceof CalendarCliInputError) deps.fail(error.message, 64);
      throw error;
    }
  });
  const withDetails = (command: Command): Command => command
    .option("--at <time>", `Start: ${TIME_HELP}`)
    .option("--end <time>", "End, in the same formats; HH:MM is on the day the event starts")
    .option("--for <duration>", "Length instead of --end, such as 30m or 1h30m")
    .option("--day <day>", "All day: the day, or the first day, as YYYY-MM-DD")
    .option("--last-day <day>", "All day: the last day, included")
    .option("--location <text>", "Where it is")
    .option("--notes <text>", "Anything to keep with it")
    .option("--json", "Emit { schemaVersion: 1, event } to stdout");

  program
    .command("calendar-list")
    .description("List the calendar events kept in Picky itself, on this Mac. Events of the connected Google Calendar are not in it: use picky meeting-calendar for those.")
    .option("--from <day>", "First day, as YYYY-MM-DD (default: today)")
    .option("--to <day>", "Last day, included (default: six days after the first)")
    .option("--json", "Emit { schemaVersion: 1, events } to stdout")
    .action(async (options: { from?: string; to?: string; json?: boolean }) => {
      await run(async () => {
        const events = (await send(buildCalendarListCommand(options, deps.now()))).events ?? [];
        printResult(deps, options.json, { events }, events.length === 0 ? "No events kept in Picky on these days" : events.map(describeLocalCalendarEvent));
      });
    });

  withDetails(program.command("calendar-add <title>"))
    .description("Add a calendar event kept in Picky, on this Mac only. It needs no Google connection and is not copied to Google Calendar.")
    .addHelpText("after", `
Without --end or --for a timed event lasts an hour. Picky shows the event in
Hub > Calendar and does not notify you when it starts; use picky alarm-add for
that.

Examples:
  $ picky calendar-add "Dentist" --at "2026-12-30 14:00" --location "3F, Smile Dental"
  $ picky calendar-add "Night bus" --at "2026-12-31 22:30" --end "2027-01-01 03:00"
  $ picky calendar-add "Vacation" --day 2027-01-07 --last-day 2027-01-08
`)
    .action(async (title: string, options: DetailOptions) => {
      await run(async () => {
        const time = calendarTime(options, deps.now());
        if (!title.trim()) throw new CalendarCliInputError("The title must not be empty");
        if (!time) throw new CalendarCliInputError("Pass --at for a time or --day for a whole day");
        const draft: LocalCalendarDraft = { title: title.trim(), time, ...details(options) };
        const event = (await send({ type: "addLocalCalendarEvent", draft })).event!;
        printResult(deps, options.json, { event }, `Event added: ${describeLocalCalendarEvent(event)}`);
      });
    });

  withDetails(program.command("calendar-edit <event>").option("--title <text>", "New title"))
    .description("Change an event kept in Picky, by the id picky calendar-list prints. Only what you pass changes: a new --at keeps the length, and an empty --location or --notes removes it.")
    .action(async (id: string, options: DetailOptions & { title?: string }) => {
      await run(async () => {
        const eventId = eventIdArgument(id);
        if (options.title !== undefined && !options.title.trim()) throw new CalendarCliInputError("The title must not be empty");
        const current = (await send({ type: "getLocalCalendarEvent", eventId })).event!;
        const time = calendarTime(options, deps.now(), current.time);
        const changes: LocalCalendarChanges = { ...(options.title !== undefined ? { title: options.title.trim() } : {}), ...(time ? { time } : {}), ...details(options) };
        if (Object.keys(changes).length === 0) throw new CalendarCliInputError("Nothing to change: pass at least one option");
        const event = (await send({ type: "updateLocalCalendarEvent", eventId, changes })).event!;
        printResult(deps, options.json, { event }, `Event changed: ${describeLocalCalendarEvent(event)}`);
      });
    });

  program
    .command("calendar-delete <event>")
    .description("Delete an event kept in Picky. Cannot be undone. Without --yes it only prints the event it would delete.")
    .option("--yes", "Confirm. Use only when the user asked to delete it")
    .action(async (id: string, options: { yes?: boolean }) => {
      await run(async () => {
        const eventId = eventIdArgument(id);
        const event = (await send({ type: "getLocalCalendarEvent", eventId })).event!;
        if (options.yes !== true) return deps.fail(`Would delete: ${describeLocalCalendarEvent(event)}\nPass --yes to delete it`, 64);
        await send({ type: "removeLocalCalendarEvent", eventId });
        printResult(deps, false, {}, `Event deleted: ${describeLocalCalendarEvent(event)}`);
      });
    });
}

function details(options: { location?: string; notes?: string }): { location?: string; notes?: string } {
  return { ...(options.location !== undefined ? { location: options.location } : {}), ...(options.notes !== undefined ? { notes: options.notes } : {}) };
}
