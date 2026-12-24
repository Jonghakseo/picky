/**
 * Local days, UTC hours and the words for a moment (`PickyHubStatisticsPresentation`, the date half of
 * `PickyHubStatisticsAggregator`). A day is the epoch time of its local midnight: a day with a clock change is not 24 hours, so
 * days are counted on the calendar and never by adding milliseconds.
 */
import { currentLocale, t } from "../../i18n";

const HOUR = 3_600_000;

export const dayStart = (at: number): number => new Date(at).setHours(0, 0, 0, 0);
export function addDays(day: number, count: number): number {
  const date = new Date(day);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count).getTime();
}
export const monthStart = (at: number): number => new Date(new Date(at).getFullYear(), new Date(at).getMonth(), 1).getTime();
/** The same date `count` months on, or the month's last day when it is shorter. */
export function addMonths(day: number, count: number): number {
  const date = new Date(day);
  const last = new Date(date.getFullYear(), date.getMonth() + count + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() + count, Math.min(date.getDate(), last)).getTime();
}

/** `yyyy-MM-dd`, as the daemon stamps usage. */
export function dayKey(at: number): string {
  const date = new Date(at);
  return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
/** Undefined for a key that is no date, such as February 30. */
export function dayOfKey(key: string): number | undefined {
  const match = /^(\d+)-(\d+)-(\d+)$/.exec(key);
  if (!match) return undefined;
  const day = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
  return dayKey(day) === key ? day : undefined;
}

/** The 24 UTC hours that end with the one `now` falls in, oldest first: the buckets the daemon cuts. */
export function hourStarts(now: number): number[] {
  const current = hourStart(now);
  return Array.from({ length: 24 }, (_, index) => current - (23 - index) * HOUR);
}
export const hourStart = (at: number): number => Math.floor(at / HOUR) * HOUR;

/** What a week looks like where the user lives. 0 is Sunday. */
export interface WeekRules {
  firstDay: number;
  weekend: readonly number[];
}
/** From the language alone; a shell that knows the system's region passes its own. */
export function weekRules(language: string = globalThis.navigator?.language ?? "en-US"): WeekRules {
  const locale = new Intl.Locale(language).maximize() as Intl.Locale & { getWeekInfo?: () => { firstDay: number; weekend: number[] }; weekInfo?: { firstDay: number; weekend: number[] } };
  const info = locale.getWeekInfo?.() ?? locale.weekInfo;
  return info ? { firstDay: info.firstDay % 7, weekend: info.weekend.map((day) => day % 7) } : { firstDay: 0, weekend: [6, 0] };
}

// MARK: Words

const format = (at: number, options: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat(currentLocale(), options).format(at);
/** "Nov 3" */
export const shortDate = (at: number): string => format(at, { month: "short", day: "numeric" });
export const monthName = (at: number): string => format(at, { month: "short" });
/** "M" for Monday. `weekday` counts from Sunday. */
export const weekdayInitial = (weekday: number): string => format(new Date(2023, 0, 1 + weekday).getTime(), { weekday: "narrow" });
/** "3 PM" */
export const hourName = (at: number): string => format(at, { hour: "numeric" });

/** "today" or "yesterday", or undefined. */
export function nearDay(at: number, now: number): "today" | "yesterday" | undefined {
  const [day, today] = [dayStart(at), dayStart(now)];
  return day === today ? "today" : day === addDays(today, -1) ? "yesterday" : undefined;
}

/** "Today 14:05", "Yesterday 14:05", "Nov 3". 24 hours in Korean and 12 in English, whatever the system's clock shows. */
export function activityText(at: number, now: number): string {
  const near = nearDay(at, now);
  if (!near) return t("hub.stats.activity.date", shortDate(at));
  const time = currentLocale() === "ko" ? format(at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : format(at, { hour: "numeric", minute: "2-digit", hour12: true });
  return near === "today" ? t("hub.stats.activity.today", time) : t("hub.stats.activity.yesterday", time);
}

const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [["year", 31_536_000], ["month", 2_592_000], ["week", 604_800], ["day", 86_400], ["hour", 3_600], ["minute", 60], ["second", 1]];
/** "2 minutes ago". `named` says "yesterday" for one day. */
export function relativeText(at: number, now: number, named = false): string {
  const elapsed = (at - now) / 1_000;
  const [unit, length] = UNITS.find(([, seconds]) => Math.abs(elapsed) >= seconds) ?? UNITS.at(-1)!;
  return new Intl.RelativeTimeFormat(currentLocale(), { numeric: named ? "auto" : "always" }).format(Math.trunc(elapsed / length) || -0, unit);
}
