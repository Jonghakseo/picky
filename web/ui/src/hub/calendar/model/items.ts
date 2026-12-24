/** Meetings and Google events on the calendar (`PickyCalendarItems`, `PickyCalendarToolbar`, `PickyCalendarDayItems`). */
import type { SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { clock, clockSpan } from "./clock";
import { addDays, allDayEnd, isSameDay, type Span } from "./days";
import type { CalendarEvent, CalendarMeeting, GoogleStatus, MeetingActionCounts } from "./types";

interface ItemBase {
  id: string;
  start: number;
  end?: number;
  isAllDay: boolean;
  title: string;
  /** The event the item shows, or the one its meeting was made from: it has the place and the video link. */
  googleEvent?: CalendarEvent;
}
/** `planned`: not recorded yet. `meeting`: recorded, imported, or being recorded. `event`: Picky keeps no meeting for it. */
export type CalendarItem = ItemBase & ({ kind: "planned" | "meeting"; meeting: CalendarMeeting } | { kind: "event"; googleEvent: CalendarEvent; meeting?: undefined });

/** The user's answer to an invitation. Undefined when the user is not on the list: the event is the user's own. */
export type Answer = "accepted" | "declined" | "tentative" | "needsAction";
export function answerOf({ googleEvent }: CalendarItem): Answer | undefined {
  const response = googleEvent?.attendees.find((guest) => guest.self)?.response;
  if (response === undefined) return undefined;
  return response === "declined" || response === "tentative" || response === "needsAction" ? response : "accepted";
}
export const isUndecided = (answer: Answer | undefined): boolean => answer === "tentative" || answer === "needsAction";
/** Only "maybe" is worth a second look; the dashed edge already says that an invitation is unanswered. */
export const warrantsCaution = (answer: Answer): boolean => answer === "tentative";

export const isRecording = ({ status }: Pick<CalendarMeeting, "status">): boolean => status === "recording" || status === "paused";
export const refOf = (item: CalendarItem): string | undefined => item.googleEvent?.ref ?? item.meeting?.event?.ref;

function meetingItem(meeting: CalendarMeeting, googleEvent: CalendarEvent | undefined): CalendarItem | undefined {
  const base = { id: `meeting:${meeting.id}`, isAllDay: false, title: meeting.title, meeting, ...(googleEvent ? { googleEvent } : {}) };
  const { event, startedAt, endedAt, durationMs } = meeting;
  if (meeting.status === "planned") return event && { ...base, kind: "planned", start: event.start, ...(event.end === undefined ? {} : { end: event.end }) };
  const start = startedAt ?? event?.start;
  if (start === undefined) return undefined;
  const end = endedAt ?? (durationMs === undefined ? (startedAt === undefined ? event?.end : undefined) : start + durationMs);
  return { ...base, kind: "meeting", start, ...(end === undefined ? {} : { end }) };
}

const isWithin = ({ start, end }: Span, item: CalendarItem): boolean =>
  item.isAllDay ? item.start < end && allDayEnd(item.start, item.end) > start : start <= item.start && item.start < end;

const titles = new Intl.Collator(undefined, { numeric: true });

/** The items that start in the period, earliest first. A meeting made from an event stands for it, so nothing is drawn twice. */
export function makeItems(meetings: readonly CalendarMeeting[], events: readonly CalendarEvent[], period: Span): CalendarItem[] {
  const byRef = new Map([...events].reverse().map((event) => [event.ref, event]));
  const claimed = new Set(meetings.map((meeting) => meeting.event?.ref));
  const items = meetings.map((meeting) => meetingItem(meeting, byRef.get(meeting.event?.ref ?? "")));
  for (const event of events) {
    if (claimed.has(event.ref) || event.status === "cancelled") continue;
    items.push({ kind: "event", id: `event:${event.ref}`, start: event.start, ...(event.end === undefined ? {} : { end: event.end }), isAllDay: event.allDay, title: event.title, googleEvent: event });
  }
  return items.filter((item) => item !== undefined).filter((item) => isWithin(period, item))
    .sort((one, other) => one.start - other.start || Number(other.isAllDay) - Number(one.isAllDay) || titles.compare(one.title, other.title));
}

export interface DayItems {
  allDay: CalendarItem[];
  timed: CalendarItem[];
}
export const itemsOf = (day: DayItems | undefined): CalendarItem[] => (day ? [...day.allDay, ...day.timed] : []);

/** The items of each day; an all-day event is on every day it covers. */
export function itemsByDay(items: readonly CalendarItem[], days: readonly number[]): Map<number, DayItems> {
  const byDay = new Map<number, DayItems>();
  for (const item of items) {
    for (const day of days) {
      const isOnDay = item.isAllDay ? item.start < addDays(day, 1) && allDayEnd(item.start, item.end) > day : isSameDay(day, item.start);
      if (!isOnDay) continue;
      const held = byDay.get(day) ?? { allDay: [], timed: [] };
      (item.isAllDay ? held.allDay : held.timed).push(item);
      byDay.set(day, held);
    }
  }
  return byDay;
}

export type DayEntry<Job> = { kind: "item"; item: CalendarItem } | { kind: "job"; job: Job };
/** One list in time order, all-day items first; at the same time the items lead. */
export function mergeDay<Job>(items: readonly CalendarItem[], jobs: readonly Job[], timeOf: (job: Job) => number): DayEntry<Job>[] {
  const dated = [
    ...items.map((item) => ({ at: item.start, isAllDay: item.isAllDay, entry: { kind: "item", item } as DayEntry<Job> })),
    ...jobs.map((job) => ({ at: timeOf(job), isAllDay: false, entry: { kind: "job", job } as DayEntry<Job> })),
  ];
  return dated.sort((one, other) => Number(other.isAllDay) - Number(one.isAllDay) || (one.isAllDay ? 0 : one.at - other.at)).map(({ entry }) => entry);
}

export const nextItem = (items: readonly CalendarItem[], now: number): CalendarItem | undefined => items.find((item) => !item.isAllDay && item.start > now);
export const titleOf = ({ title }: { title: string }): string => title || t("hub.calendar.event.untitled");

/** The to-dos in a few words, as the meetings list says them. */
export function actionsText({ total, open, handing, running }: MeetingActionCounts): string {
  if (total === 0) return t("hub.meetings.row.actions.none");
  if (open > 0) return t("hub.meetings.row.actions.open", open);
  return handing + running > 0 ? t("hub.meetings.row.actions.allHandled", total) : t("hub.meetings.row.actions.allDone", total);
}

export const answerText = (answer: Answer): string => {
  switch (answer) {
    case "accepted": return t("hub.calendar.response.accepted");
    case "declined": return t("hub.calendar.response.declined");
    case "tentative": return t("hub.calendar.response.tentative");
    case "needsAction": return t("hub.calendar.response.needsAction");
  }
};

/** What Picky knows about the meeting, if anything. */
export function meetingFact(item: CalendarItem): string | undefined {
  if (item.kind === "event") return undefined;
  if (item.kind === "planned") return item.meeting.briefingItemId === undefined ? undefined : t("hub.meetings.briefing.arrived");
  return isRecording(item.meeting) ? t("hub.meetings.status.recording") : actionsText(item.meeting.actionCounts);
}

/** The second line of a block: the meeting, then the place, then a "maybe" or a refusal. "Not answered" is never written. */
export function secondLine(item: CalendarItem): string | undefined {
  const answer = answerOf(item);
  return meetingFact(item) ?? (item.googleEvent?.location || undefined) ?? (answer === "tentative" || answer === "declined" ? answerText(answer) : undefined);
}

export type MarkTone = "danger" | "success" | "action" | "tertiary";
export function itemMark(item: CalendarItem): { icon: SymbolName; tone: MarkTone } {
  if (item.kind === "event") return { icon: isUndecided(answerOf(item)) ? "circle" : "circle.fill", tone: "tertiary" };
  if (item.kind === "planned") return { icon: item.meeting.autoRecord ? "record.circle" : "calendar", tone: "action" };
  if (isRecording(item.meeting)) return { icon: "mic.fill", tone: "danger" };
  return item.meeting.source === "imported" ? { icon: "square.and.arrow.down", tone: "success" } : { icon: "waveform", tone: "action" };
}

export function itemTime(item: CalendarItem, { isRange }: { isRange: boolean }, locale?: string): string {
  if (item.isAllDay) return t("hub.calendar.allDay");
  return isRange && item.end !== undefined && item.end > item.start ? clockSpan(item.start, item.end, locale) : clock(item.start, locale ? { locale } : {});
}

/** Google gives only the address of many guests: `maya.kim@company.com` reads as `maya.kim`. */
export function guestName(name: string): string {
  const at = name.indexOf("@");
  return at > 0 && !name.includes(" ") ? name.slice(0, at) : name;
}

const MOST_GUESTS = 4;
export function guestsText(item: CalendarItem): string {
  const people = item.meeting && item.meeting.people.length > 0 ? item.meeting.people : (item.googleEvent?.attendees ?? []).filter((guest) => !guest.self).map(({ name }) => name);
  const names = people.map(guestName);
  const shown = names.slice(0, MOST_GUESTS).join(", ");
  return names.length > MOST_GUESTS ? t("hub.calendar.item.guestsMore", shown, names.length - MOST_GUESTS) : shown;
}

/** Only an https address is offered as a link. */
export function videoLink(item: CalendarItem): { url: string; host: string } | undefined {
  const url = item.googleEvent?.conferenceUrl;
  if (url === undefined || !URL.canParse(url)) return undefined;
  const { protocol, hostname } = new URL(url);
  return protocol === "https:" ? { url, host: hostname } : undefined;
}

export type Headline = { kind: "next"; item: CalendarItem } | { kind: "failed" | "loading" | "none" };
/** The next item leads whenever there is one; not being connected to Google never takes its place. */
export function headline(google: GoogleStatus, items: readonly CalendarItem[], now: number): Headline {
  if (google === "failed") return { kind: "failed" };
  const item = nextItem(items, now);
  if (item) return { kind: "next", item };
  return { kind: google === "loading" ? "loading" : "none" };
}
export const offersConnect = (google: GoogleStatus): boolean => google === "notConnected";
export const showsConnectSentence = (google: GoogleStatus, hasItems: boolean, hasRuns: boolean): boolean => offersConnect(google) && !hasItems && !hasRuns;
