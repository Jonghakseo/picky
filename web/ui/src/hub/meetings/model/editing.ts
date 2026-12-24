/** What the dialogs of the Info tab and the import sheet decide (`TimeDraft`, `AttendeeDraft`, `EventChoice`, importing). */
import { hubTokens } from "../../../desktop/tokens/hub";
import { t } from "../../../i18n";
import type { CalendarEvent, ImportArguments, ImportFile, MeetingAttendee, MeetingEvent, MeetingSummary } from "../types";
import { durationText, HOUR_MS, monthDay, ms, referenceTime, sizeText, startOfDay, timeOfDay } from "./format";

/* Time. Only the start moves; the length stays the recording's. */

export function recordingLength({ durationMs, startedAt, endedAt }: MeetingSummary): number | undefined {
  if (durationMs) return durationMs;
  const length = startedAt && endedAt ? ms(endedAt) - ms(startedAt) : 0;
  return length > 0 ? length : undefined;
}
/** The same time of day on another day. */
export function movedToDay(start: number, day: number): number {
  const [time, date] = [new Date(start), new Date(day)];
  return date.setHours(time.getHours(), time.getMinutes(), time.getSeconds(), 0);
}
/** Every five minutes of the day, and the time it is now where that falls. */
export function startChoices(start: number): number[] {
  const step = hubTokens.meetingsPresentation.timeDraft.startStep;
  const day = startOfDay(start);
  const slots = Array.from({ length: (24 * HOUR_MS) / step }, (_, index) => day + index * step);
  return [...new Set([...slots, start])].sort((one, other) => one - other);
}

/* Attendees */

/** Names between commas or line breaks. `Name <address>` and a bare address are understood. */
export function parseAttendees(text: string): MeetingAttendee[] {
  return text.split(/[,\n]/).map((part) => part.trim()).filter((part) => part !== "").map((part) => {
    const open = part.endsWith(">") ? part.lastIndexOf("<") : -1;
    if (open >= 0) {
      const [name, email] = [part.slice(0, open).trim(), part.slice(open + 1, -1).trim()];
      return { name: name || email, ...(email === "" ? {} : { email }) };
    }
    return part.includes("@") && !part.includes(" ") ? { name: part, email: part } : { name: part };
  });
}
function isSamePerson(one: MeetingAttendee, other: MeetingAttendee): boolean {
  if (one.email && other.email) return one.email.toLowerCase() === other.email.toLowerCase();
  return one.email === undefined && other.email === undefined && one.name === other.name;
}
/** The list with what is typed; someone on it is not added twice. */
export function withTyped(attendees: readonly MeetingAttendee[], typed: string): MeetingAttendee[] {
  const result = [...attendees];
  for (const attendee of parseAttendees(typed)) if (!result.some((known) => isSamePerson(known, attendee))) result.push(attendee);
  return result;
}

/* Calendar events */

export interface EventChoice {
  event: CalendarEvent;
  overlaps: boolean;
  /** Another recorded meeting has it, and the Host links an event once. */
  isTaken: boolean;
}
const endOf = ({ start, end }: { start: string; end?: string | undefined }): number => (end ? ms(end) : ms(start) + HOUR_MS);
const overlapOf = (event: { start: string; end?: string | undefined }, start: number, end: number): number => Math.min(endOf(event), end) - Math.max(ms(event.start), start);

/** The day's events in time order, without cancelled and all-day ones. */
export function eventChoices(events: readonly CalendarEvent[], meeting: MeetingSummary, meetings: readonly MeetingSummary[]): EventChoice[] {
  const taken = new Set(meetings.filter(({ id, status }) => id !== meeting.id && status !== "planned").map(({ event }) => event?.ref));
  const start = referenceTime(meeting);
  const end = meeting.endedAt ? ms(meeting.endedAt) : start + (meeting.durationMs ?? 60_000);
  return events.filter(({ allDay, status }) => !allDay && status !== "cancelled").sort((one, other) => ms(one.start) - ms(other.start))
    .map((event) => ({ event, overlaps: overlapOf(event, start, end) > 0, isTaken: taken.has(event.ref) }));
}
/** The meeting's own event, else the free one that overlaps the recording most. */
export function initialEvent(choices: readonly EventChoice[], meeting: MeetingSummary): string | undefined {
  const own = meeting.event?.ref;
  if (own !== undefined && choices.some(({ event }) => event.ref === own)) return own;
  const start = referenceTime(meeting);
  const end = meeting.endedAt ? ms(meeting.endedAt) : start + 60_000;
  return choices.filter(({ overlaps, isTaken }) => overlaps && !isTaken).sort((one, other) => overlapOf(other.event, start, end) - overlapOf(one.event, start, end))[0]?.event.ref;
}
/** The event as a meeting keeps it. */
export function meetingEvent({ ref, seriesRef, title, start, end, attendees, location }: CalendarEvent): MeetingEvent {
  return {
    title: title || t("hub.calendar.event.untitled"), start, origin: "google", ref, ...(end ? { end } : {}), ...(location ? { location } : {}), ...(seriesRef ? { seriesRef } : {}),
    attendees: attendees.slice(0, 100).map(({ response: _, ...attendee }) => attendee),
  };
}

/* Importing */

const TEXT = new Set(["txt", "md", "srt", "vtt"]);
/** What the system calls audio or video (`UTType.audio`, `.movie`). The Host has the last word. */
const MEDIA = new Set(["m4a", "mp3", "wav", "wave", "aac", "caf", "flac", "aif", "aiff", "ogg", "oga", "opus", "wma", "amr", "m4b", "mp4", "m4v", "mov", "webm", "mkv", "avi", "wmv", "mpg", "mpeg", "3gp", "3g2", "ts"]);
const extension = (path: string): string => /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
export const isTextTranscript = (path: string): boolean => TEXT.has(extension(path));
export const isImportable = (path: string): boolean => isTextTranscript(path) || MEDIA.has(extension(path));

/** "44 min, 42 MB, Recorded Nov 3 5:02 PM" between dots; a text file has only its size. */
export function importMeta({ durationMs, bytes, recordedAt }: ImportFile): string {
  const recorded = durationMs !== undefined && recordedAt ? t("hub.meetings.import.sheet.recordedAt", `${monthDay(recordedAt)} ${timeOfDay(recordedAt)}`) : undefined;
  return [durationMs !== undefined && durationText(durationMs), sizeText(bytes), recorded].filter(Boolean).join(" \u00b7 ");
}
/** Up to three planned meetings the recording overlaps, best first. A clip counts as a minute. */
export function overlappingPlanned(meetings: readonly MeetingSummary[], { recordedAt, durationMs = 0 }: ImportFile): MeetingSummary[] {
  if (!recordedAt) return [];
  const [start, end] = [ms(recordedAt), ms(recordedAt) + Math.max(60_000, durationMs)];
  return meetings.flatMap((meeting) => {
    const overlap = meeting.status === "planned" && meeting.event ? overlapOf(meeting.event, start, end) : 0;
    return overlap > 0 ? [{ meeting, overlap }] : [];
  }).sort((one, other) => other.overlap - one.overlap).slice(0, 3).map(({ meeting }) => meeting);
}
/** Text is never transcribed. The time of a recording goes along, or the Host would take the download's. */
export function importArguments({ path, recordedAt }: ImportFile, event: MeetingEvent | undefined, transcriber: string): ImportArguments {
  return { ...(event ? { event } : {}), ...(isTextTranscript(path) ? {} : { transcriber, ...(recordedAt ? { at: recordedAt } : {}) }) };
}
