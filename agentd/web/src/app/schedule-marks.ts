/**
 * Scheduled marks for a Pickle: session Cron runs and timed messages. Port of
 * `PickySessionNextSchedule` (Picky/Sessions/PickyCronSessionScheduleStore.swift)
 * and `PickyCronCalendarPresentation.schedule` (Picky/Hub/). The room list and
 * the conversation both read it, so it lives beside the app shell rather than
 * behind the room seam. The date helpers are shared with the send-timing menu.
 */
import { t } from "./i18n";

export function isSameDay(a: number, b: number): boolean {
  const left = new Date(a);
  const right = new Date(b);
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

export function timeText(at: number, locale: string): string {
  return new Date(at).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

/** Time only on the same day, month/day/weekday plus time otherwise. */
export function absoluteDetail(dueAt: number, now: number, locale: string): string {
  const time = timeText(dueAt, locale);
  if (isSameDay(dueAt, now)) return time;
  const day = new Date(dueAt).toLocaleDateString(locale, { month: "short", day: "numeric", weekday: "short" });
  return `${day} ${time}`;
}

export interface CronRunInput {
  id: string;
  name: string;
  nextRunAt: string;
  schedule?: string;
  once?: boolean;
}

export interface NextSchedule {
  kind: "cronRun" | "message";
  at: number;
}

/** Upcoming runs against this device's clock, earliest first. */
export function upcomingCronRuns<T extends CronRunInput>(runs: readonly T[] | undefined, now: number): Array<T & { at: number }> {
  return (runs ?? [])
    .map((run) => ({ ...run, at: Date.parse(run.nextRunAt) }))
    .filter((run) => Number.isFinite(run.at) && run.at >= now)
    .sort((left, right) => left.at - right.at || left.id.localeCompare(right.id));
}

/** Earliest of the next timed message and the Cron runs; a message wins a tie. */
export function nextSchedule(
  input: { nextScheduledMessageAt?: string; cronRuns?: readonly CronRunInput[] },
  now: number,
): NextSchedule | null {
  const candidates: NextSchedule[] = [];
  const message = input.nextScheduledMessageAt ? Date.parse(input.nextScheduledMessageAt) : NaN;
  if (Number.isFinite(message) && message >= now) candidates.push({ kind: "message", at: message });
  const run = upcomingCronRuns(input.cronRuns, now)[0];
  if (run) candidates.push({ kind: "cronRun", at: run.at });
  candidates.sort((left, right) => left.at - right.at || (left.kind === "message" ? -1 : 1));
  return candidates[0] ?? null;
}

function isTomorrow(at: number, now: number): boolean {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return isSameDay(at, tomorrow.getTime());
}

/** "30분 후 전송", "오후 6:00 실행", "내일 오후 2:40 실행", like the Mac dock's detail line. */
export function nextScheduleText(next: NextSchedule, now: number, locale: string): string {
  const seconds = (next.at - now) / 1000;
  let when: string;
  if (seconds < 60) when = t("dock.schedule.soon");
  else if (seconds < 3600) when = t("dock.schedule.minutes", Math.floor(seconds / 60));
  else if (isSameDay(next.at, now)) when = timeText(next.at, locale);
  else if (isTomorrow(next.at, now)) when = t("dock.schedule.tomorrow", timeText(next.at, locale));
  else when = absoluteDetail(next.at, now, locale);
  return next.kind === "cronRun" ? t("dock.schedule.run", when) : t("dock.schedule.send", when);
}

/** The repeat rule the Hub calendar shows: "매일 09:00", "한 번만 실행", or "사용자 지정 반복". */
export function cronRuleText(run: Pick<CronRunInput, "schedule" | "once">): string {
  const expression = run.schedule;
  if (!expression || run.once === true) return t("hub.calendar.once");
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return t("hub.calendar.customSchedule");
  const [minuteField, hourField, dayField, monthField, weekdayField] = fields as [string, string, string, string, string];
  if (fields.every((field) => field === "*")) return t("hub.calendar.everyMinute");
  const step = /^\*\/(\d+)$/.exec(minuteField);
  if (step && fields.slice(1).every((field) => field === "*")) {
    const minutes = Number(step[1]);
    if (minutes >= 1 && minutes <= 59) return t("hub.calendar.everyMinutes", minutes);
  }
  if (!/^\d+$/.test(minuteField) || dayField !== "*" || monthField !== "*") return t("hub.calendar.customSchedule");
  const minute = Number(minuteField);
  if (minute > 59) return t("hub.calendar.customSchedule");
  if (hourField === "*" && weekdayField === "*") return t("hub.calendar.hourlyAt", minute);
  const hourParts = hourField.split(",");
  const hours = hourParts.map((part) => (/^\d+$/.test(part) ? Number(part) : NaN));
  if (hours.some((hour) => !Number.isInteger(hour) || hour > 23)) return t("hub.calendar.customSchedule");
  const pad = (value: number) => String(value).padStart(2, "0");
  const times = hours.map((hour) => `${pad(hour)}:${pad(minute)}`).join(", ");
  switch (weekdayField) {
    case "*":
      return t("hub.calendar.dailyAt", times);
    case "1-5":
      return t("hub.calendar.weekdaysAt", times);
    case "0,6":
    case "6,0":
      return t("hub.calendar.weekendsAt", times);
    default:
      return t("hub.calendar.customSchedule");
  }
}
