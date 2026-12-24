/**
 * Days and weeks of the computer's own time zone, as Swift's `Calendar` counts them. A day is the moment it starts, in
 * milliseconds; days of 23 and 25 hours come out right because every step goes through the local date.
 */
export const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface Span {
  start: number;
  /** Not part of the span. */
  end: number;
}

export function startOfDay(at: number): number {
  return new Date(at).setHours(0, 0, 0, 0);
}

export function addDays(day: number, count: number): number {
  const date = new Date(day);
  date.setDate(date.getDate() + count);
  return date.getTime();
}

export const isSameDay = (one: number, other: number): boolean => startOfDay(one) === startOfDay(other);
export const hourOf = (at: number): number => new Date(at).getHours();
export const isSameMonth = (one: number, other: number): boolean => new Date(one).getMonth() === new Date(other).getMonth() && new Date(one).getFullYear() === new Date(other).getFullYear();

/** The whole days from `from` up to `to`, both starts of days. */
export function daysBetween(from: number, to: number): number[] {
  const days: number[] = [];
  for (let day = from; day < to; day = addDays(day, 1)) days.push(day);
  return days;
}

/** Weeks start on Monday, whatever the system says. */
export function startOfWeek(at: number): number {
  const day = startOfDay(at);
  return addDays(day, -((new Date(day).getDay() + 6) % 7));
}

export type CalendarMode = "day" | "week" | "month";

/** The days a view shows around `anchor`: the day, its week, or the whole weeks that hold its month (`PickyHubCronCalendarView.days`). */
export function shownDays(mode: CalendarMode, anchor: number): number[] {
  if (mode === "day") return [startOfDay(anchor)];
  if (mode === "week") return daysBetween(startOfWeek(anchor), addDays(startOfWeek(anchor), 7));
  const date = new Date(anchor);
  const first = startOfWeek(new Date(date.getFullYear(), date.getMonth(), 1).getTime());
  const last = startOfWeek(new Date(date.getFullYear(), date.getMonth() + 1, 0).getTime());
  return daysBetween(first, addDays(last, 7));
}

export const spanOf = (days: readonly number[]): Span => ({ start: days[0]!, end: addDays(days.at(-1)!, 1) });

/** The same place in the period before or after. A month keeps the day, or its last day when it is shorter. */
export function movedAnchor(mode: CalendarMode, anchor: number, by: number): number {
  if (mode !== "month") return addDays(anchor, mode === "day" ? by : by * 7);
  const date = new Date(anchor);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + by + 1, 0).getDate();
  date.setMonth(date.getMonth() + by, Math.min(date.getDate(), lastDay));
  return date.getTime();
}

/** An all-day event without an end takes a day. */
export const allDayEnd = (start: number, end: number | undefined): number => end ?? start + DAY_MS;
