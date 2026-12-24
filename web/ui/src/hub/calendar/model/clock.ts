/**
 * Times as the calendar and the inbox write them (`PickyCalendarItems.clock`): in the app's language, and on the system's 12 or
 * 24 hours. `Intl` knows only the language's habit, so the hosting page hands the system's choice over with `setHourCycle`.
 */
import { currentLocale } from "../../../i18n";

export type HourCycle = "h12" | "h23";

let systemCycle: HourCycle | undefined;
/** Without a choice each language keeps its own. */
export function setHourCycle(cycle: HourCycle | undefined): void {
  systemCycle = cycle;
}

const formats = new Map<string, Intl.DateTimeFormat>();
/** A format keeps the time zone it was made in; a laptop that travels changes its own. */
const zone = (): string => `${new Date().getTimezoneOffset()},${new Date(0).getTimezoneOffset()}`;
/** Formats are slow to make, and a month asks for hundreds of times. */
export function dateFormat(options: Intl.DateTimeFormatOptions, locale: string = currentLocale()): Intl.DateTimeFormat {
  const cycle = options.hour ? systemCycle : undefined;
  const key = `${locale}|${cycle}|${zone()}|${JSON.stringify(options)}`;
  let format = formats.get(key);
  if (!format) formats.set(key, (format = new Intl.DateTimeFormat(locale, { ...options, ...(cycle ? { hourCycle: cycle } : {}) })));
  return format;
}

export const uses24Hours = (locale: string = currentLocale()): boolean => dateFormat({ hour: "numeric" }, locale).resolvedOptions().hour12 === false;

/** Whether AM or PM stands before the digits, as in Korean. */
function meridiemLeads(locale: string): boolean {
  const parts = dateFormat({ hour: "numeric", minute: "2-digit" }, locale).formatToParts(0).map(({ type }) => type);
  return parts.indexOf("dayPeriod") < parts.indexOf("hour");
}

export interface ClockOptions {
  /** Without the minutes on the hour, for a month cell. */
  isShort?: boolean;
  /** False leaves AM or PM out, for one half of a span. */
  hasMeridiem?: boolean;
  locale?: string;
}

export function clock(at: number, { isShort = false, hasMeridiem = true, locale = currentLocale() }: ClockOptions = {}): string {
  const date = new Date(at);
  if (uses24Hours(locale)) return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const format = dateFormat(isShort && date.getMinutes() === 0 ? { hour: "numeric" } : { hour: "numeric", minute: "2-digit" }, locale);
  if (hasMeridiem) return format.format(at);
  return format.formatToParts(at).filter(({ type }) => type !== "dayPeriod").map(({ value }) => value).join("").trim();
}

/** `10:30-11:30 AM`: AM or PM is said once when both ends share it, where the language puts it. */
export function clockSpan(start: number, end: number, locale: string = currentLocale()): string {
  const joined = (first: boolean, second: boolean): string => `${clock(start, { hasMeridiem: first, locale })}\u2013${clock(end, { hasMeridiem: second, locale })}`;
  const sharesHalf = !uses24Hours(locale) && (new Date(start).getHours() < 12) === (new Date(end).getHours() < 12);
  if (!sharesHalf) return joined(true, true);
  return meridiemLeads(locale) ? joined(true, false) : joined(false, true);
}

export const monthDay = (at: number): string => dateFormat({ month: "short", day: "numeric" }).format(at);
export const monthDayWeekday = (at: number): string => dateFormat({ month: "short", day: "numeric", weekday: "short" }).format(at);
export const weekday = (at: number): string => dateFormat({ weekday: "short" }).format(at);
/** The day in full, for a screen reader. */
export const fullDate = (at: number): string => dateFormat({ dateStyle: "full" }).format(at);
export const fullDateTime = (at: number): string => `${fullDate(at)} ${clock(at)}`;
