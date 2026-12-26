/**
 * Date and time wording for the transcript. The HUD uses the system locale and
 * calendar; on the phone that is the browser locale the shell passes down.
 */
import { t } from "./i18n";

export function parseTimestamp(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

export function startOfDay(at: number): number {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * One formatter per locale and options. `toLocaleTimeString` with options builds a new
 * `Intl.DateTimeFormat` on every call, about ten times the cost of reusing one, and the
 * transcript formats a time for every row it draws.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let held = formatters.get(key);
  if (!held) {
    held = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, held);
  }
  return held;
}

const TIME_OF_DAY: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };

/** Send time beside a bubble, for example "오전 9:41". */
export function timeOfDay(at: number, locale: string): string {
  return formatter(locale, TIME_OF_DAY).format(at);
}

/** Divider title: 오늘, 어제, else the date with its weekday. */
export function dateDividerTitle(at: number, now: number, locale: string): string {
  const day = startOfDay(at);
  const today = startOfDay(now);
  if (day === today) return t("hud.conversation.dateDivider.today");
  // By the calendar: the day the clocks change has 23 or 25 hours.
  if (day === new Date(today).setDate(new Date(today).getDate() - 1)) return t("hud.conversation.dateDivider.yesterday");
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return formatter(locale, {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(at);
}

/** True when two timestamps fall on different calendar days. */
export function crossesDay(previous: number | null, current: number): boolean {
  if (previous === null) return true;
  return startOfDay(previous) !== startOfDay(current);
}

/**
 * Whether the divider above the first visible message shows
 * (`PickyConversationDateDividerPolicy.showsLeadingDivider`). A conversation that stays
 * within one day does not need it, unless the top marker row is shown. The rule never
 * depends on today's date, so passing midnight with the room open does not insert a
 * divider above rows on screen.
 */
export function showsLeadingDivider(firstAt: number, lastAt: number, topMarkerShown: boolean): boolean {
  return topMarkerShown || startOfDay(firstAt) !== startOfDay(lastAt);
}

export function fileName(path: string): string {
  const parts = path.split("/").filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? path;
}
