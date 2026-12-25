/** "Custom time": a day, and a time that is typed or picked (`PickyCustomSendTimePolicy`). */
import { hubTokens } from "../../desktop/tokens/hub";
import { t } from "../../i18n";
import { clock, dateFormat, monthDayWeekday } from "../calendar/model/clock";
import { addDays, isSameDay, startOfDay } from "../calendar/model/days";

/** The Host takes an arrival up to 90 days ahead. */
const { maxReminderDays } = hubTokens.inboxPresentation;
/** Days in the list, today included; farther ones are picked in the month. */
const LISTED_DAYS = 14;
const SLOT_MINUTES = 15;

export interface TimeDraft {
  day: number;
  /** Exactly what the field shows. */
  text: string;
  /** The first day of the month in view. */
  month: number;
  showsMonth: boolean;
  /** The user has finished a time that cannot be read. */
  showsError: boolean;
}
export type TimeAnswer = { kind: "valid"; at: number } | { kind: "invalid" | "past" };

const monthOf = (day: number): number => startOfDay(new Date(day).setDate(1));

function draftAt(at: number): TimeDraft {
  const day = startOfDay(at);
  return { day, text: clock(at), month: monthOf(day), showsMonth: false, showsError: false };
}
/** Opens on the item's own arrival while that is ahead, otherwise on the next full hour. */
export const openDraft = (arrival: number | undefined, now: number): TimeDraft => draftAt(arrival !== undefined && arrival > now ? arrival : new Date(now).setMinutes(60, 0, 0));

const MERIDIEMS = [["\uc624\uc804", 0], ["\uc624\ud6c4", 12], ["a.m.", 0], ["p.m.", 12], ["am", 0], ["pm", 12]] as const;
/** "15:30", "3:07", "1530", "3pm" and the Korean ways to say them. Several hours when AM or PM is left open. */
function parseTime(raw: string): { hours: number[]; minute: number } | undefined {
  let text = raw.toLowerCase().replace(/[\s\u202f]/g, "");
  const said = MERIDIEMS.filter(([word]) => text.includes(word));
  if (said.length > 1) return undefined;
  for (const [word] of said) text = text.replaceAll(word, "");
  text = text.replaceAll("\uc2dc\ubc18", "\uc2dc30\ubd84");
  const match = /^(\d{1,2})(?::(\d{2}))?$/.exec(text) ?? /^(\d{1,2})\uc2dc(?:(\d{1,2})\ubd84?)?$/.exec(text) ?? /^(\d{1,2})(\d{2})$/.exec(text);
  if (!match) return undefined;
  const [hour, minute] = [Number(match[1]), Number(match[2] ?? 0)];
  if (minute > 59) return undefined;
  if (said[0]) return hour >= 1 && hour <= 12 ? { hours: [(hour % 12) + said[0][1]], minute } : undefined;
  if (hour > 23) return undefined;
  return { hours: hour >= 1 && hour <= 11 ? [hour, hour + 12] : [hour], minute };
}

/** An hour from 1 to 11 without AM or PM means the first of the two that is still ahead. */
export function answerOf({ text, day }: TimeDraft, now: number): TimeAnswer {
  const parsed = parseTime(text);
  if (!parsed) return { kind: "invalid" };
  const times = parsed.hours.map((hour) => new Date(day).setHours(hour, parsed.minute, 0, 0));
  const at = times.find((time) => time > now);
  return at === undefined ? { kind: "past" } : { kind: "valid", at };
}

export type DraftEvent = { type: "typed"; text: string } | { type: "committed"; now: number } | { type: "day"; day: number } | { type: "slot"; at: number } | { type: "month"; by: number } | { type: "openMonth" };
export function reduceDraft(draft: TimeDraft, event: DraftEvent): TimeDraft {
  switch (event.type) {
    case "typed": return { ...draft, text: event.text, showsError: false };
    // What can be read is written the usual way: "1507" becomes "3:07 PM".
    case "committed": {
      const parsed = parseTime(draft.text);
      if (!parsed) return { ...draft, showsError: true };
      const answer = answerOf(draft, event.now);
      return { ...draft, showsError: false, text: clock(answer.kind === "valid" ? answer.at : new Date(draft.day).setHours(parsed.hours[0]!, parsed.minute, 0, 0)) };
    }
    case "day": return { ...draft, day: startOfDay(event.day), month: monthOf(event.day), showsMonth: false };
    case "slot": return { ...draft, day: startOfDay(event.at), text: clock(event.at), showsError: false };
    case "month": return { ...draft, month: new Date(new Date(draft.month).getFullYear(), new Date(draft.month).getMonth() + event.by, 1).getTime() };
    case "openMonth": return { ...draft, showsMonth: true };
  }
}

/** `days`: how far ahead. The composer's timed messages go farther than a reminder. */
const lastDay = (now: number, days: number): number => addDays(startOfDay(now), days);
export const isSelectableDay = (day: number, now: number, days: number = maxReminderDays): boolean => day >= startOfDay(now) && day <= lastDay(now, days);
export const listedDays = (now: number): number[] => Array.from({ length: LISTED_DAYS }, (_, index) => addDays(startOfDay(now), index));
/** Every quarter of an hour of the day that is still ahead. */
export const timeSlots = (day: number, now: number): number[] => Array.from({ length: (24 * 60) / SLOT_MINUTES }, (_, index) => new Date(day).setHours(0, index * SLOT_MINUTES, 0, 0)).filter((at) => isSameDay(at, day) && at > now);
export function canShowMonth({ month }: TimeDraft, by: number, now: number, days: number = maxReminderDays): boolean {
  const target = reduceDraft({ month } as TimeDraft, { type: "month", by }).month;
  return target >= monthOf(now) && target <= monthOf(lastDay(now, days));
}

export interface MonthDay {
  day: number;
  isInMonth: boolean;
  isSelectable: boolean;
}
/** Six whole weeks, so the grid keeps its height. */
export function monthDays({ month }: TimeDraft, now: number, days: number = maxReminderDays): MonthDay[] {
  const first = addDays(month, -new Date(month).getDay());
  return Array.from({ length: 42 }, (_, index) => {
    const day = addDays(first, index);
    const isInMonth = monthOf(day) === month;
    return { day, isInMonth, isSelectable: isInMonth && isSelectableDay(day, now, days) };
  });
}

/** "Today \u00b7 Oct 3", "Tomorrow \u00b7 Oct 4", then "Mon, Oct 5". */
export function dayTitle(day: number, now: number): string {
  const name = isSameDay(day, now) ? t("hud.composer.sendTiming.custom.today") : isSameDay(day, addDays(startOfDay(now), 1)) ? t("hud.composer.sendTiming.custom.tomorrow") : undefined;
  return name === undefined ? monthDayWeekday(day) : t("hud.composer.sendTiming.custom.dayTitle", name, dateFormat({ month: "short", day: "numeric" }).format(day));
}
export const monthTitle = ({ month }: TimeDraft): string => dateFormat({ year: "numeric", month: "long" }).format(month);
export const weekdayInitials = (): string[] => Array.from({ length: 7 }, (_, index) => dateFormat({ weekday: "narrow" }).format(new Date(2026, 10, 1 + index)));
