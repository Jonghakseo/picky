/**
 * Reads the user's primary Google calendar for meeting mode (docs/meeting-mode-plan.md 4.1) and shapes events for the model tools.
 * The primary daemon runs it with the token the connector already holds; it is not a model tool.
 */
import { CalendarEventSchema, type CalendarEvent, type MeetingCalendar } from "../../domain/meeting.js";
import type { ConnectorsAccess } from "./access.js";
import { GoogleApi, GoogleApiError } from "./google-api.js";
import { GoogleAccessError } from "./google-account.js";

export const GOOGLE_CALENDAR_API = "https://www.googleapis.com/calendar/v3";

/** The part of a Google event the callers read. */
export interface GoogleCalendarEvent {
  id?: string; summary?: string; description?: string; location?: string; status?: string; htmlLink?: string;
  start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string };
  organizer?: { displayName?: string; email?: string; self?: boolean };
  attendees?: Array<{ displayName?: string; email?: string; self?: boolean; resource?: boolean; responseStatus?: string }>;
  hangoutLink?: string;
  /** On an occurrence of a recurring event: the id of that recurring event. */
  recurringEventId?: string;
  conferenceData?: { entryPoints?: Array<{ entryPointType?: string; uri?: string }> };
}

/** The video link of an event: Meet's own link, else the first video entry point. */
export function conferenceUrl(event: GoogleCalendarEvent): string | undefined {
  if (event.hangoutLink) return event.hangoutLink;
  return event.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === "video" && entry.uri)?.uri;
}

/** An event description as plain text: Google keeps simple HTML there. */
export function plainDescription(text: string): string {
  return text
    .replace(/<\s*br\s*\/?>|<\/\s*(?:p|div|li|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function cutText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A date-only value is the start of that day on this Mac, as an instant. */
function instant(value: { dateTime?: string; date?: string } | undefined): { iso: string; allDay: boolean } | undefined {
  if (value?.dateTime) {
    const ms = Date.parse(value.dateTime);
    return Number.isFinite(ms) ? { iso: value.dateTime, allDay: false } : undefined;
  }
  const match = value?.date ? DATE_ONLY.exec(value.date) : null;
  if (!match) return undefined;
  const local = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(local.getTime()) ? { iso: local.toISOString(), allDay: true } : undefined;
}

function eventStatus(status: string | undefined): CalendarEvent["status"] {
  return status === "cancelled" || status === "tentative" ? status : "confirmed";
}

/** People who are coming, without rooms and other resources. */
function meetingAttendees(event: GoogleCalendarEvent): CalendarEvent["attendees"] {
  return (event.attendees ?? []).flatMap((attendee) => {
    const name = (attendee.displayName || attendee.email || "").trim();
    if (attendee.resource || name === "") return [];
    return [{
      name: cutText(name, 200),
      ...(attendee.email ? { email: attendee.email.slice(0, 320) } : {}),
      ...(attendee.self ? { self: true } : {}),
      ...(attendee.responseStatus ? { response: attendee.responseStatus } : {}),
    }];
  }).slice(0, 200);
}

/** The meeting-mode event for one Google event, or nothing when it has no usable start. */
export function toMeetingCalendarEvent(event: GoogleCalendarEvent): CalendarEvent | undefined {
  const start = instant(event.start);
  if (!event.id || !start) return undefined;
  const end = instant(event.end);
  const attendees = meetingAttendees(event);
  const organizer = (event.organizer?.displayName || event.organizer?.email || "").trim();
  const description = event.description ? cutText(plainDescription(event.description), 4000) : "";
  const location = event.location?.trim() ?? "";
  const conference = conferenceUrl(event);
  const status = eventStatus(event.status);
  const parsed = CalendarEventSchema.safeParse({
    ref: `google:${event.id}`,
    ...(event.recurringEventId ? { seriesRef: `google:${event.recurringEventId}` } : {}),
    title: cutText((event.summary ?? "").trim(), 300),
    start: start.iso,
    ...(end ? { end: end.iso } : {}),
    allDay: start.allDay,
    status,
    attendees,
    ...(organizer ? { organizer: cutText(organizer, 320) } : {}),
    ...(description ? { description } : {}),
    ...(location ? { location: cutText(location, 500) } : {}),
    ...(conference ? { conferenceUrl: conference.slice(0, 1000) } : {}),
  });
  return parsed.success ? parsed.data : undefined;
}

const PAGE_SIZE = 250;
const MAX_PAGES = 4;

/** Events of the primary calendar in a range, recurring ones as instances, cancelled ones included (the Host withdraws their briefings). */
export async function listMeetingCalendarEvents(api: GoogleApi, input: { from: string; to: string }, signal?: AbortSignal): Promise<CalendarEvent[]> {
  const events: CalendarEvent[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    if (signal?.aborted) throw new Error("The calendar request was cancelled.");
    const result = await api.request<{ items?: GoogleCalendarEvent[]; nextPageToken?: string }>("GET", `${GOOGLE_CALENDAR_API}/calendars/primary/events`, {
      query: { timeMin: input.from, timeMax: input.to, singleEvents: true, showDeleted: true, orderBy: "startTime", maxResults: PAGE_SIZE, ...(pageToken ? { pageToken } : {}) },
    });
    for (const item of result.items ?? []) {
      const event = toMeetingCalendarEvent(item);
      if (event) events.push(event);
    }
    pageToken = result.nextPageToken;
    if (!pageToken) break;
  }
  return events;
}

/**
 * The primary's `MeetingCalendar`: `connected: false` while Google or its calendar permission is not connected (or has to be
 * redone), so the Host stops syncing quietly instead of failing. Other failures reject with their reason.
 */
export function createMeetingCalendarReader(access: ConnectorsAccess, fetchImpl?: typeof fetch): MeetingCalendar {
  const api = new GoogleApi((request) => access.googleAccessToken(request), fetchImpl);
  const notConnected = { connected: false, events: [] as CalendarEvent[] };
  return {
    async listEvents(input, signal) {
      try {
        if (!(await access.grantedGoogleServices()).includes("calendar")) return notConnected;
        return { connected: true, events: await listMeetingCalendarEvents(api, input, signal) };
      } catch (error) {
        if (error instanceof GoogleAccessError && error.code !== "refreshFailed") return notConnected;
        // A token without the calendar scope; a 403 for rate limits is a real failure.
        if (error instanceof GoogleApiError && error.status === 403 && /insufficient/i.test(error.message)) return notConnected;
        throw error;
      }
    },
  };
}
