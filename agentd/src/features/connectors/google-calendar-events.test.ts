import { describe, expect, it } from "vitest";
import type { ConnectorsAccess } from "./access.js";
import { createMeetingCalendarReader } from "./google-calendar-events.js";
import { GoogleAccessError } from "./google-account.js";
import type { GoogleService } from "./schema.js";

function setup(options: { granted?: GoogleService[]; pages?: unknown[]; status?: number; tokenError?: Error } = {}) {
  const calls: string[] = [];
  const pages = [...(options.pages ?? [{ items: [] }])];
  const access: ConnectorsAccess = {
    grantedGoogleServices: async () => options.granted ?? ["calendar"],
    googleAccess: async () => ({ grantedServices: options.granted ?? ["calendar"], confirmGmail: false }),
    googleAccessToken: async () => { if (options.tokenError) throw options.tokenError; return "token"; },
  };
  const fetchImpl = (async (input: URL | string) => {
    calls.push(String(input));
    const body = options.status && options.status >= 400 ? { error: { message: "Request had insufficient authentication scopes." } } : pages.shift() ?? { items: [] };
    return new Response(JSON.stringify(body), { status: options.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, reader: createMeetingCalendarReader(access, fetchImpl) };
}

const RANGE = { from: "2026-11-05T00:00:00.000Z", to: "2026-11-12T00:00:00.000Z" };

describe("the primary calendar read for meeting mode", () => {
  it("maps a timed event: attendees with response, organizer, description as text, place, and video link", async () => {
    const { reader, calls } = setup({ pages: [{ items: [{
      id: "abc_20261106T010000Z", recurringEventId: "abc", summary: "Pricing review", status: "confirmed",
      start: { dateTime: "2026-11-06T10:00:00+09:00" }, end: { dateTime: "2026-11-06T11:00:00+09:00" },
      description: "Walk through <b>the sheet</b>.<br>Bring numbers &amp; notes.", location: "Room 4",
      organizer: { displayName: "Minji Kim", email: "minji@example.com" },
      attendees: [
        { displayName: "Minji Kim", email: "minji@example.com", responseStatus: "accepted" },
        { email: "me@example.com", self: true, responseStatus: "needsAction" },
        { displayName: "Room 4", email: "room4@resource.calendar.google.com", resource: true },
      ],
      conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:123" }, { entryPointType: "video", uri: "https://meet.google.com/abc-defg-hij" }] },
    }] }] });
    const result = await reader.listEvents(RANGE);
    expect(result).toEqual({ connected: true, events: [{
      ref: "google:abc_20261106T010000Z", seriesRef: "google:abc", title: "Pricing review", start: "2026-11-06T10:00:00+09:00", end: "2026-11-06T11:00:00+09:00", allDay: false, status: "confirmed",
      attendees: [{ name: "Minji Kim", email: "minji@example.com", response: "accepted" }, { name: "me@example.com", email: "me@example.com", self: true, response: "needsAction" }],
      organizer: "Minji Kim", description: "Walk through the sheet.\nBring numbers & notes.", location: "Room 4", conferenceUrl: "https://meet.google.com/abc-defg-hij",
    }] });
    const url = new URL(calls[0] as string);
    expect(url.pathname).toBe("/calendar/v3/calendars/primary/events");
    expect(url.searchParams.get("singleEvents")).toBe("true");
    expect(url.searchParams.get("timeMin")).toBe(RANGE.from);
  });

  it("marks all-day events, keeps cancelled and tentative status, and skips an event with no start", async () => {
    const { reader } = setup({ pages: [{ items: [
      { id: "a", summary: "Holiday", start: { date: "2026-11-06" }, end: { date: "2026-11-07" } },
      { id: "b", summary: "Dropped", status: "cancelled", start: { dateTime: "2026-11-06T10:00:00Z" } },
      { id: "c", summary: "Maybe", status: "tentative", start: { dateTime: "2026-11-06T12:00:00Z" } },
      { id: "d", status: "cancelled" },
    ] }] });
    const { events } = await reader.listEvents(RANGE);
    expect(events.map((event) => [event.ref, event.allDay, event.status])).toEqual([["google:a", true, "confirmed"], ["google:b", false, "cancelled"], ["google:c", false, "tentative"]]);
    expect(new Date(events[0]!.start).getTime()).toBe(new Date(2026, 10, 6).getTime());
  });

  it("follows the next page", async () => {
    const { reader, calls } = setup({ pages: [
      { items: [{ id: "a", summary: "One", start: { dateTime: "2026-11-06T10:00:00Z" } }], nextPageToken: "p2" },
      { items: [{ id: "b", summary: "Two", start: { dateTime: "2026-11-06T11:00:00Z" } }] },
    ] });
    expect((await reader.listEvents(RANGE)).events.map((event) => event.title)).toEqual(["One", "Two"]);
    expect(new URL(calls[1] as string).searchParams.get("pageToken")).toBe("p2");
  });

  it("reports not connected, without a request, when the calendar is not allowed or the sign-in is gone", async () => {
    const noCalendar = setup({ granted: ["docs"] });
    expect(await noCalendar.reader.listEvents(RANGE)).toEqual({ connected: false, events: [] });
    expect(noCalendar.calls).toEqual([]);
    expect(await setup({ tokenError: new GoogleAccessError("needsReauth", "x") }).reader.listEvents(RANGE)).toEqual({ connected: false, events: [] });
    expect(await setup({ tokenError: new GoogleAccessError("notConnected", "x") }).reader.listEvents(RANGE)).toEqual({ connected: false, events: [] });
    expect(await setup({ status: 403 }).reader.listEvents(RANGE)).toEqual({ connected: false, events: [] });
  });

  it("rejects with the reason for other failures, so the Host can retry", async () => {
    await expect(setup({ tokenError: new GoogleAccessError("refreshFailed", "Google is unreachable") }).reader.listEvents(RANGE)).rejects.toThrow("Google is unreachable");
    await expect(setup({ status: 500 }).reader.listEvents(RANGE)).rejects.toThrow(/Google API error 500/);
  });
});
