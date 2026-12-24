/** Streaks, the calendar of starts and the hours of the day (`PickyHubRhythmPolicy`). */
import { addDays, dayStart, monthName, type WeekRules } from "./calendar";
import { createdAt, type PickleRecord } from "./snapshot";

/** Pickles started on each local day. */
export function dailyCounts(records: readonly PickleRecord[], now: number): Map<number, number> {
  const counts = new Map<number, number>();
  for (const record of records) {
    const at = createdAt(record);
    if (at <= now) counts.set(dayStart(at), (counts.get(dayStart(at)) ?? 0) + 1);
  }
  return counts;
}

/** Days in a row, for each day of `days` in order: how long the run is that ends on it. */
export function* runs(days: Iterable<number>): Generator<{ day: number; length: number }> {
  let previous: number | undefined;
  let length = 0;
  for (const day of [...days].sort((one, other) => one - other)) {
    length = previous !== undefined && addDays(previous, 1) === day ? length + 1 : 1;
    previous = day;
    yield { day, length };
  }
}
/** Yesterday's run still counts while today has nothing yet. */
export function streaks(days: ReadonlySet<number>, today: number): { current: number; longest: number } {
  let longest = 0;
  for (const { length } of runs(days)) longest = Math.max(longest, length);
  let current = 0;
  for (let day = days.has(today) ? today : addDays(today, -1); days.has(day); day = addDays(day, -1)) current += 1;
  return { current, longest };
}

export interface CalendarDay {
  day: number;
  count: number;
  /** 0 for none, then 1 to 4 against the busiest day shown. */
  level: number;
}
/** Weeks of seven days, oldest first. Days that have not come are undefined. */
export function calendarWeeks(counts: ReadonlyMap<number, number>, weeks: number, now: number, { firstDay }: WeekRules): (CalendarDay | undefined)[][] {
  const today = dayStart(now);
  const first = addDays(today, -((new Date(today).getDay() - firstDay + 7) % 7) - 7 * (weeks - 1));
  const days = Array.from({ length: weeks * 7 }, (_, index) => addDays(first, index));
  const busiest = Math.max(0, ...days.map((day) => (day <= today ? (counts.get(day) ?? 0) : 0)));
  const shown = days.map((day) => {
    if (day > today) return undefined;
    const count = counts.get(day) ?? 0;
    return { day, count, level: count === 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((count / busiest) * 4))) };
  });
  return Array.from({ length: weeks }, (_, week) => shown.slice(week * 7, week * 7 + 7));
}

/** The calendar's sizes (`PickyHubActivityCalendarCard`). */
export const CALENDAR = { cell: 13, gap: 4, weekdays: 22, fewestWeeks: 4, mostWeeks: 26 } as const;
/** The weeks that fit into a grid this wide. */
export const weeksThatFit = (width: number): number => Math.min(CALENDAR.mostWeeks, Math.max(CALENDAR.fewestWeeks, Math.trunc((width - CALENDAR.weekdays + CALENDAR.gap) / (CALENDAR.cell + CALENDAR.gap))));

/** A month is named over the week that holds its first day. The first week is named too, unless its month ends within days. */
export function monthLabels(weeks: readonly (readonly (CalendarDay | undefined)[])[]): { week: number; text: string }[] {
  const labels: { week: number; text: string }[] = [];
  weeks.forEach((slots, week) => {
    const days = slots.flatMap((slot) => (slot ? [slot.day] : []));
    if (days.length === 0) return;
    const start = days.find((day) => new Date(day).getDate() === 1);
    if (week === 0 ? new Date(days[0]!).getDate() > 21 : start === undefined) return;
    // Two names closer than three columns run into each other; the newer one stays.
    if (labels.length > 0 && week - labels.at(-1)!.week < 3) labels.pop();
    labels.push({ week, text: monthName(start ?? days[0]!) });
  });
  return labels;
}

export interface HourPattern {
  hours: number[];
  total: number;
  /** First of the busiest three hours; undefined without records. */
  peakStart?: number;
  peakCount: number;
  lateNight: number;
  weekend: number;
}
export const PEAK_HOURS = 3;
/** Midnight to five. */
export const isLateNight = (hour: number): boolean => hour < 5;
export const isWeekend = (at: number, { weekend }: WeekRules): boolean => weekend.includes(new Date(at).getDay());

export function hourPattern(records: readonly PickleRecord[], week: WeekRules): HourPattern {
  const starts = records.map(createdAt);
  const hours = Array<number>(24).fill(0);
  for (const at of starts) hours[new Date(at).getHours()] += 1;
  let peak = { start: -1, count: 0 };
  for (let start = 0; start <= 24 - PEAK_HOURS; start += 1) {
    const count = hours.slice(start, start + PEAK_HOURS).reduce((sum, value) => sum + value, 0);
    if (count > peak.count) peak = { start, count };
  }
  return {
    hours, total: starts.length, peakCount: peak.count, ...(peak.start >= 0 ? { peakStart: peak.start } : {}),
    lateNight: starts.filter((at) => isLateNight(new Date(at).getHours())).length, weekend: starts.filter((at) => isWeekend(at, week)).length,
  };
}
export const sharePercent = (count: number, total: number): number => (total === 0 ? 0 : Math.round((count / total) * 100));
