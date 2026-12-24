/** Days, times, lengths and sizes as the page writes them (`PickyHubMeetingsPresentation`, its `TimeText`, `PickyMeetingTimeFormat`). */
import { currentLocale, t } from "../../../i18n";
import type { MeetingSummary } from "../types";

export type When = string | number | Date;
export const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

const formatters = new Map<string, Intl.DateTimeFormat>();
function format(at: When, options: Intl.DateTimeFormatOptions): string {
  const tag = currentLocale() === "ko" ? "ko-KR" : "en-US";
  const key = tag + JSON.stringify(options);
  const formatter = formatters.get(key) ?? new Intl.DateTimeFormat(tag, options);
  formatters.set(key, formatter);
  return formatter.format(new Date(at));
}

export const ms = (at: When): number => new Date(at).getTime();
export const startOfDay = (at: When): number => new Date(at).setHours(0, 0, 0, 0);
/** Calendar days, so a day of 23 or 25 hours counts as one. */
export function addDays(at: When, days: number): number {
  const date = new Date(at);
  return date.setDate(date.getDate() + days);
}
export const isSameDay = (one: When, other: When): boolean => startOfDay(one) === startOfDay(other);
export const isSameYear = (one: When, other: When): boolean => new Date(one).getFullYear() === new Date(other).getFullYear();

/** "4:00 PM" */
export const timeOfDay = (at: When): string => format(at, { hour: "numeric", minute: "2-digit" });
/** "Nov 4" */
export const monthDay = (at: When): string => format(at, { month: "short", day: "numeric" });
/** "October", with its year when that is not this year. */
export const monthTitle = (at: When, now: When): string => format(at, { month: "long", ...(isSameYear(at, now) ? {} : { year: "numeric" }) });
/** "October 2026", above a month's days. */
export const monthYear = (at: When): string => format(at, { month: "long", year: "numeric" });
export const weekdayInitial = (at: When): string => format(at, { weekday: "narrow" });
export const fullDay = (at: When): string => format(at, { dateStyle: "full" });
/** "Wed, Nov 4", with the year when it is not this year. */
export const dayText = (at: When, now: When): string => format(at, { month: "short", day: "numeric", weekday: "short", ...(isSameYear(at, now) ? {} : { year: "numeric" }) });

/** "Today", "Tomorrow", or the date. */
export function dayLabel(at: When, now: When): string {
  if (isSameDay(at, now)) return t("hub.meetings.day.today");
  return isSameDay(at, addDays(now, 1)) ? t("hub.meetings.day.tomorrow") : monthDay(at);
}

export function timeRange(start: When, end: When | undefined): string {
  return end !== undefined && ms(end) > ms(start) ? `${timeOfDay(start)}\u2013${timeOfDay(end)}` : timeOfDay(start);
}

/** The time a meeting is placed by: its capture's start, else its event's, else when the Host made it. */
export const referenceTime = (meeting: MeetingSummary): number => ms(meeting.startedAt ?? meeting.event?.start ?? meeting.createdAt);

/** "Nov 4 11:00 AM-11:42 AM" */
export const whenText = (meeting: MeetingSummary): string => spanText(referenceTime(meeting), meeting.endedAt ?? meeting.event?.end);
export const spanText = (start: When, end: When | undefined): string => `${monthDay(start)} ${timeRange(start, end)}`;

/** A meeting's length in rounded minutes. */
export function durationText(milliseconds: number): string {
  const minutes = Math.round(milliseconds / MINUTE_MS);
  if (milliseconds < 30_000 || minutes === 0) return t("hub.meetings.duration.underMinute");
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  if (hours === 0) return t("hub.meetings.duration.minutes", rest);
  return rest === 0 ? t("hub.meetings.duration.hours", hours) : t("hub.meetings.duration.hoursMinutes", hours, rest);
}

/** The length beside an end time. The Mac's comes from the system (`DateComponentsFormatter`, `.short`), not from the catalog. */
export function lengthText(milliseconds: number): string {
  const total = Math.floor(milliseconds / MINUTE_MS);
  const [days, hours, minutes] = total >= 1_440 ? [Math.floor(total / 1_440), Math.floor((total % 1_440) / 60), total % 60] : [0, Math.floor(total / 60), total % 60];
  const isKorean = currentLocale() === "ko";
  const parts: string[] = [];
  if (days > 0) parts.push(isKorean ? `${days}\uc77c` : `${days} day${days === 1 ? "" : "s"}`);
  if (hours > 0) parts.push(isKorean ? `${hours}\uc2dc\uac04` : `${hours} hr`);
  if (minutes > 0 || parts.length === 0) parts.push(isKorean ? `${minutes}\ubd84` : `${minutes} min`);
  return parts.slice(0, 2).join(isKorean ? " " : ", ");
}

/** The end of a meeting, with its day in front when it is not the start's. */
export const endText = (start: When, end: When, now: When): string => (isSameDay(start, end) ? timeOfDay(end) : `${dayText(end, now)} ${timeOfDay(end)}`);

const two = (value: number): string => String(value).padStart(2, "0");
/** "03:58", or "1:03:58" past an hour: a position in the recording. In a meeting of an hour or more every position has its hours. */
export function clock(milliseconds: number, longestMs = 0): string {
  const total = Math.floor(Math.max(0, milliseconds) / 1_000);
  const [hours, minutes, seconds] = [Math.floor(total / 3_600), Math.floor((total % 3_600) / 60), total % 60];
  return hours > 0 || longestMs >= HOUR_MS ? `${hours}:${two(minutes)}:${two(seconds)}` : `${two(minutes)}:${two(seconds)}`;
}
/** The widest position of a meeting that long, in zeros. In digits of one width it is as wide as any. */
export const clockSample = (longestMs: number): string => clock(longestMs, longestMs).replace(/\d/g, "0");

/** A file's size as the system writes it (`ByteCountFormatter`, `.file`): thousands, no decimals for KB, one for MB, two above. */
export function sizeText(bytes: number): string {
  const isKorean = currentLocale() === "ko";
  const gap = isKorean ? "" : " ";
  if (bytes === 0) return isKorean ? "0KB" : "Zero KB";
  if (bytes < 1_000) return isKorean ? `${bytes}\ubc14\uc774\ud2b8` : `${bytes} byte${bytes === 1 ? "" : "s"}`;
  const units = ["KB", "MB", "GB", "TB"];
  let [value, unit] = [bytes / 1_000, 0];
  while (value >= 999.5 && unit < units.length - 1) [value, unit] = [value / 1_000, unit + 1];
  return `${Number(value.toFixed(Math.min(unit, 2)))}${gap}${units[unit]}`;
}

/** `picky://meeting/<id>`, with `?t=mm:ss` for a moment of it. */
export const meetingLink = (id: string, atMs?: number): string => `picky://meeting/${encodeURIComponent(id)}${atMs === undefined ? "" : `?t=${clock(atMs)}`}`;
