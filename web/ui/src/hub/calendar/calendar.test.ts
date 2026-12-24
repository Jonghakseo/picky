/** Meetings and events on the calendar (`PickyCalendarItemsTests`, `PickyCalendarTimelineTests`, `MeetingRecordWindowTests`, and the period rules of `PickyHubCronCalendarView`). */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale } from "../../i18n";
import { clock, clockSpan, setHourCycle } from "./model/clock";
import { addDays, movedAnchor, shownDays, spanOf } from "./model/days";
import { answerOf, guestName, guestsText, headline, isUndecided, itemMark, itemsByDay, makeItems, mergeDay, offersConnect, secondLine, showsConnectSentence, videoLink, warrantsCaution, type CalendarItem } from "./model/items";
import { askListing, emptyListing, takeListing, type Listing } from "./model/listing";
import { distinguishedTitles, drawnEnd, linkCandidates, openingHour, overlapColumns, recordChoice, recordPhase, startsRecording } from "./model/timeline";
import type { CalendarEvent, CalendarMeeting } from "./model/types";

const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "UTC";
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});
afterEach(() => {
  setHourCycle(undefined);
  setLocale("en");
});
afterAll(() => { process.env.TZ = zone; });

const HOUR = 3_600_000;
/** 2026-11-02, a Monday. */
const monday = Date.UTC(2026, 10, 2);
const at = (day: number, hour: number): number => monday + day * 24 * HOUR + hour * HOUR;
const week = { start: monday, end: at(7, 0) };
const spaces = (text: string): string => text.replaceAll("\u202f", " ");

const event = (title: string, day: number, from: number, to: number, part: Partial<CalendarEvent> = {}): CalendarEvent => ({ ref: `google:${title}`, title, start: at(day, from), end: at(day, to), allDay: false, status: "confirmed", attendees: [], ...part });
const answered = (response: string): Partial<CalendarEvent> => ({ attendees: [{ name: "me", self: true, response }, { name: "Minji" }] });
const allDay = (title: string, day: number, until: number): CalendarEvent => event(title, day, 0, 0, { allDay: true, end: at(until, 0) });
const meeting = (id: string, part: Partial<CalendarMeeting> = {}): CalendarMeeting => ({ id, title: id, source: "recorded", status: "ready", people: [], actionCounts: { total: 0, open: 0, handing: 0, running: 0 }, ...part });
const planned = (id: string, start: number, ref?: string): CalendarMeeting => meeting(id, { source: "planned", status: "planned", event: { title: id, start, ...(ref ? { ref } : {}) } });
const items = (events: CalendarEvent[], meetings: CalendarMeeting[] = []): CalendarItem[] => makeItems(meetings, events, week);
const one = (source: CalendarEvent | CalendarMeeting): CalendarItem => ("ref" in source ? items([source]) : items([], [source]))[0]!;

describe("what is on the calendar", () => {
  // parity: P10-230, P10-231
  it("shows every event, and a meeting in the place of its own event", () => {
    const events = [event("pricing", 3, 11, 12), event("dentist", 5, 13, 14), event("design", 2, 13, 14), event("off", 4, 9, 10, { status: "cancelled" })];
    const recorded = meeting("recorded-design", { startedAt: at(2, 13.1), durationMs: 55 * 60_000, event: { title: "design", start: at(2, 13), ref: "google:design" } });
    const shown = items(events, [planned("planned-pricing", at(3, 11), "google:pricing"), recorded, planned("manual-plan", at(4, 9))]);
    expect(shown.map(({ id }) => id)).toEqual(["meeting:recorded-design", "meeting:planned-pricing", "meeting:manual-plan", "event:google:dentist"]);
    expect(shown[1]!.googleEvent?.ref).toBe("google:pricing");
    expect([shown[0]!.start, shown[0]!.end]).toEqual([at(2, 13.1), at(2, 13.1) + 55 * 60_000]);
  });

  // parity: P10-231
  it("leaves out other periods and meetings without a time", () => {
    const events = [event("last-week", -2, 9, 10), allDay("holiday", -1, 0), event("next-week", 7, 9, 10)];
    expect(items(events, [meeting("no-time", { status: "planned" }), meeting("imported-last-week", { startedAt: at(-3, 10) })])).toEqual([]);
  });

  // parity: P10-231
  it("puts an all-day event on every day it covers", () => {
    const days = shownDays("week", monday);
    const byDay = itemsByDay(items([allDay("trip", 1, 4)]), days);
    expect(days.filter((day) => byDay.get(day)?.allDay.length)).toEqual([at(1, 0), at(2, 0), at(3, 0)]);
    expect([...byDay.values()].every(({ timed }) => timed.length === 0)).toBe(true);
  });

  // parity: P10-246
  it("lists a day in time order with its all-day items first", () => {
    const jobs = [{ id: "backup", at: at(1, 10) }, { id: "digest", at: at(1, 12) }];
    const merged = mergeDay(items([event("standup", 1, 11, 12), allDay("holiday", 1, 2)]), jobs, (job) => job.at);
    expect(merged.map((entry) => (entry.kind === "item" ? entry.item.title : entry.job.id))).toEqual(["holiday", "backup", "standup", "digest"]);
  });

  // parity: P10-224, P10-225, P10-226
  it("leads the toolbar with the next item, whatever Google says, except when reading failed", () => {
    const standup = items([event("standup", 4, 10, 11)]);
    const now = at(4, 9);
    for (const google of ["notConnected", "listed", "loading"] as const) expect(headline(google, standup, now)).toEqual({ kind: "next", item: standup[0] });
    expect(headline("failed", standup, now).kind).toBe("failed");
    expect(headline("notConnected", [], now).kind).toBe("none");
    expect(headline("loading", [], now).kind).toBe("loading");
    expect(headline("notConnected", standup, at(4, 12)).kind).toBe("none");
    expect((["notConnected", "listed", "loading", "failed"] as const).map(offersConnect)).toEqual([true, false, false, false]);
    expect([showsConnectSentence("notConnected", false, false), showsConnectSentence("notConnected", true, false), showsConnectSentence("notConnected", false, true), showsConnectSentence("listed", false, false)]).toEqual([true, false, false, false]);
  });
});

describe("the period", () => {
  // parity: P10-222
  it("starts weeks on Monday and shows a month in whole weeks", () => {
    expect(shownDays("week", at(6, 23))).toEqual([0, 1, 2, 3, 4, 5, 6].map((day) => at(day, 0)));
    const month = shownDays("month", at(3, 12));
    expect([month.length, month[0], month.at(-1)]).toEqual([42, Date.UTC(2026, 9, 26), Date.UTC(2026, 11, 6)]);
    expect(shownDays("day", at(3, 12))).toEqual([at(3, 0)]);
  });

  // parity: P10-223
  it("moves by its own length, and to the end of a shorter month", () => {
    expect(movedAnchor("week", monday, -1)).toBe(at(-7, 0));
    expect(movedAnchor("day", monday, 1)).toBe(at(1, 0));
    expect(movedAnchor("month", Date.UTC(2026, 0, 31), 1)).toBe(Date.UTC(2026, 1, 28));
  });

  it("keeps whole days when the clocks change", () => {
    process.env.TZ = "America/New_York";
    try {
      const days = shownDays("week", new Date(2026, 2, 8, 12).getTime());
      expect(days.map((day) => new Date(day).getHours())).toEqual([0, 0, 0, 0, 0, 0, 0]);
      expect((spanOf(days).end - days.at(-1)!) / HOUR).toBe(23);
      expect(addDays(days.at(-1)!, 1)).toBe(new Date(2026, 2, 9).getTime());
    } finally {
      process.env.TZ = "UTC";
    }
  });
});

describe("the grid", () => {
  // parity: P10-236
  it("puts the part that differs first in back-to-back titles", () => {
    const names = ["Seo", "Lee", "Kang", "Jeong", "Kim"];
    const series = names.map((name, index) => event(`MyRealTrip CTO 1:1 - ${name}`, 1, 9.5 + index / 2, 10 + index / 2));
    const titles = distinguishedTitles(items([...series, event("Lunch", 1, 12, 13)]), monday);
    expect(series.map(({ ref }) => titles.get(`event:${ref}`))).toEqual(names.map((name) => `${name} \u00b7 MyRealTrip CTO 1:1`));
    expect(titles.has("event:google:Lunch")).toBe(false);
    const parens = distinguishedTitles(items([event("Engineer 1:1 (Sam)", 1, 15, 16), event("Engineer 1:1 (Ana)", 1, 16, 17)]), monday);
    expect([...parens.values()]).toEqual(["Sam \u00b7 Engineer 1:1", "Ana \u00b7 Engineer 1:1"]);
  });

  // parity: P10-236
  it("leaves titles alone across a gap and without a shared part", () => {
    expect(distinguishedTitles(items([event("Review: API", 1, 10, 11), event("Review: Web", 1, 14, 15)]), monday).size).toBe(0);
    expect(distinguishedTitles(items([event("Design sync", 1, 10, 11), event("Design review", 1, 11, 12)]), monday).size).toBe(0);
  });

  // parity: P10-239
  it("shares the width among items that overlap in a chain", () => {
    const columns = overlapColumns(items([event("Planning", 1, 10, 12), event("Call", 1, 10.5, 11), event("Review", 1, 11, 11.5), event("Retro", 1, 14, 15)]), monday);
    expect(["Planning", "Call", "Review", "Retro"].map((title) => columns.get(`event:google:${title}`))).toEqual([{ column: 0, count: 2 }, { column: 1, count: 2 }, { column: 1, count: 2 }, { column: 0, count: 1 }]);
  });

  // parity: P10-240
  it("opens an hour before what matters", () => {
    const shown = items([event("early", 0, 7, 8), event("morning", 2, 9, 10), event("late", 2, 16, 17)]);
    expect(openingHour(shown, at(2, 12))).toBe(15);
    expect(openingHour(shown, at(2, 20))).toBe(15);
    expect(openingHour(shown, at(4, 12))).toBe(6);
    expect(openingHour([], at(4, 12))).toBe(8);
    expect(openingHour(items([event("night", 0, 0.5, 1)]), at(4, 12))).toBe(0);
  });
});

describe("how long an item is", () => {
  // parity: P10-238
  it("is half an hour without an end, and grows with a recording", () => {
    const { end: _, ...open } = event("open", 1, 9, 10);
    expect(drawnEnd(one(open), monday)).toBe(at(1, 9.5));
    expect(drawnEnd(one(event("closed", 1, 9, 10)), monday)).toBe(at(1, 10));
    const live = one(meeting("live", { startedAt: at(1, 9), status: "recording" }));
    expect([drawnEnd(live, at(1, 11)), drawnEnd(live, at(1, 8))]).toEqual([at(1, 11), at(1, 9.5)]);
  });
});

describe("the words", () => {
  // parity: P10-232
  it("write times in the app's language and on the system's clock", () => {
    const read = (hour: number, locale: string, isShort = false): string => spaces(clock(at(0, hour), { locale, isShort }));
    expect([read(10.5, "ko"), read(13, "ko"), read(0, "ko"), read(10.5, "en"), read(12.5, "en"), read(13, "en-GB")]).toEqual(["\uc624\uc804 10:30", "\uc624\ud6c4 1:00", "\uc624\uc804 12:00", "10:30 AM", "12:30 PM", "13:00"]);
    expect([read(11, "ko", true), read(11, "en", true), read(11.75, "ko", true), read(11.75, "en", true)]).toEqual(["\uc624\uc804 11\uc2dc", "11 AM", "\uc624\uc804 11:45", "11:45 AM"]);
    setHourCycle("h23");
    expect([read(9, "ko"), read(13, "en"), clockSpan(at(0, 9), at(0, 10), "ko")]).toEqual(["09:00", "13:00", "09:00\u201310:00"]);
  });

  // parity: P10-232
  it("say AM or PM once when both ends share it", () => {
    const span = (from: number, to: number, locale: string): string => spaces(clockSpan(at(0, from), at(0, to), locale));
    expect([span(10.5, 11.5, "ko"), span(10.5, 11.5, "en"), span(11, 13, "ko"), span(11, 13, "en")]).toEqual(["\uc624\uc804 10:30\u201311:30", "10:30\u201311:30 AM", "\uc624\uc804 11:00\u2013\uc624\ud6c4 1:00", "11:00 AM\u20131:00 PM"]);
  });

  // parity: P10-233
  it("read the user's own answer, and only a maybe asks for caution", () => {
    const answer = (response: string) => answerOf(one(event("a", 1, 9, 10, answered(response))));
    expect(["declined", "needsAction", "tentative", "accepted"].map(answer)).toEqual(["declined", "needsAction", "tentative", "accepted"]);
    expect(["declined", "needsAction", "tentative", "accepted"].map((response) => isUndecided(answer(response)))).toEqual([false, true, true, false]);
    expect(answerOf(one(event("mine", 1, 9, 10)))).toBeUndefined();
    expect((["tentative", "needsAction", "accepted", "declined"] as const).map(warrantsCaution)).toEqual([true, false, false, false]);
  });

  // parity: P10-234
  it("put the meeting first on a second line, then the place, and never \"not answered\"", () => {
    const line = (part: Partial<CalendarEvent>) => secondLine(one(event("a", 1, 10, 11, part)));
    expect([line(answered("needsAction")), line({ ...answered("needsAction"), location: "Seongsu" }), line({}), line(answered("tentative")), line(answered("declined")), line({ ...answered("tentative"), location: "Seongsu" })])
      .toEqual([undefined, "Seongsu", undefined, "Maybe", "Declined", "Seongsu"]);
    const briefed = { ...planned("review", at(1, 13), "google:room"), briefingItemId: "b1" };
    expect(secondLine(items([event("room", 1, 13, 14, { location: "Room 4" })], [briefed])[0]!)).toBe("Briefing ready");
    expect(secondLine(one(meeting("m", { startedAt: at(1, 9), actionCounts: { total: 3, open: 2, handing: 0, running: 0 } })))).toBe("2 to do");
    expect(secondLine(one(meeting("m", { startedAt: at(1, 9), status: "recording" })))).toBe("Recording");
  });

  // parity: P10-235, P10-233
  it("mark each kind", () => {
    const mark = (source: CalendarEvent | CalendarMeeting) => itemMark(one(source));
    expect(mark(planned("a", at(1, 9)))).toEqual({ icon: "calendar", tone: "action" });
    expect(mark({ ...planned("a", at(1, 9)), autoRecord: true }).icon).toBe("record.circle");
    expect(mark(meeting("a", { startedAt: at(1, 9), status: "paused" }))).toEqual({ icon: "mic.fill", tone: "danger" });
    expect(mark(meeting("a", { startedAt: at(1, 9) })).icon).toBe("waveform");
    expect(mark(meeting("a", { startedAt: at(1, 9), source: "imported" }))).toEqual({ icon: "square.and.arrow.down", tone: "success" });
    expect([mark(event("a", 1, 9, 10, answered("needsAction"))).icon, mark(event("a", 1, 9, 10, answered("accepted"))).icon]).toEqual(["circle", "circle.fill"]);
  });

  // parity: P10-249
  it("name guests by their address, count the rest, and link only to https", () => {
    expect(["maya.kim@example.com", "Maya", "Maya Kim <maya@example.com>"].map(guestName)).toEqual(["maya.kim", "Maya", "Maya Kim <maya@example.com>"]);
    const guests = ["a@x.com", "b", "c", "d", "e", "f"].map((name) => ({ name }));
    expect(guestsText(one(event("a", 1, 9, 10, { attendees: [{ name: "me", self: true }, ...guests] })))).toBe("a, b, c, d and 2 more");
    const link = (conferenceUrl: string) => videoLink(one(event("a", 1, 9, 10, { conferenceUrl })))?.host;
    expect([link("https://meet.google.com/abc"), link("http://meet.google.com/abc"), link("javascript:alert(1)"), link("nonsense")]).toEqual(["meet.google.com", undefined, undefined, undefined]);
  });
});

describe("recording from the calendar", () => {
  // parity: P10-250
  it("opens ten minutes before the start and closes at the end, or after an hour", () => {
    const start = at(1, 10);
    const phase = (now: number, end?: number) => recordPhase({ start, ...(end === undefined ? {} : { end }) }, now);
    expect([phase(start - 601_000), phase(start - 600_000), phase(start + HOUR - 1), phase(start + HOUR), phase(start + HOUR, start + 2 * HOUR), phase(start + 2 * HOUR, start + 2 * HOUR)]).toEqual(["notYet", "open", "open", "over", "open", "over"]);
    expect(recordPhase({ start, isAllDay: true }, start)).toBe("over");
  });

  // parity: P10-253
  it("offers a recording the events it ran through, and the other way round", () => {
    const shown = items([event("Engineer sync", 1, 10.5, 11.5), event("Lunch", 1, 12, 13), event("Other day", 2, 10.5, 11.5)], [meeting("Onboarding sync", { startedAt: at(1, 10.48), durationMs: 59 * 60_000 })]);
    const [recorded, sync, lunch] = shown as [CalendarItem, CalendarItem, CalendarItem];
    expect(linkCandidates(recorded, shown, monday).map(({ id }) => id)).toEqual([sync.id]);
    expect(linkCandidates(sync, shown, monday).map(({ id }) => id)).toEqual([recorded.id]);
    expect(linkCandidates(lunch, shown, monday)).toEqual([]);
  });

  // parity: P10-251, P10-252
  it("offers only what can succeed while another meeting records", () => {
    const now = at(1, 10.75);
    const live = meeting("Price review", { status: "recording", startedAt: at(1, 10.45) });
    const shown = items([event("Engineer sync", 1, 10.5, 11.5), event("Lunch", 1, 11.5, 12.5)], [live]);
    const [, sync, lunch] = shown as [CalendarItem, CalendarItem, CalendarItem];
    const choose = (item: CalendarItem, canRecord: boolean, recording: CalendarMeeting | undefined = live) => recordChoice(item, recording, recording ? linkCandidates(item, shown, now) : [], canRecord);
    expect([choose(sync, true), choose(sync, false)]).toEqual([{ kind: "link", recording: live }, { kind: "link", recording: live }]);
    expect([choose(lunch, true), choose(lunch, false)]).toEqual([{ kind: "switch", recording: live }, { kind: "unavailable" }]);
    expect([recordChoice(sync, undefined, [], true), recordChoice(sync, undefined, [], false)]).toEqual([{ kind: "record" }, { kind: "unavailable" }]);
    expect([choose(sync, true), choose(lunch, true), { kind: "record" } as const].map(startsRecording)).toEqual([false, true, true]);
  });
});

describe("answers about Google events", () => {
  const next = { start: at(7, 0), end: at(14, 0) };
  const events = [event("a", 1, 9, 10)];
  const ask = (listing: Listing, period = week): [Listing, { number: number; period: typeof week }] => {
    const asked = askListing(listing, period);
    return [asked, { number: asked.asked, period }];
  };

  // parity: P11-182
  it("take the newest one only, whichever arrives first", () => {
    const [first, slow] = ask(emptyListing(week));
    const [second, quick] = ask(first);
    const listed = takeListing(second, quick, { isConnected: true, events });
    expect([listed.google, listed.events]).toEqual(["listed", events]);
    expect(takeListing(listed, slow, "failed")).toBe(listed);
    const [moved] = ask(listed, next);
    expect(takeListing(moved, quick, { isConnected: true, events: [] })).toBe(moved);
  });

  // parity: P11-182
  it("keep what a period shows when reading it again fails", () => {
    const [first, request] = ask(emptyListing(week));
    const [again, retry] = ask(takeListing(first, request, { isConnected: true, events }));
    expect(takeListing(again, retry, "failed")).toMatchObject({ google: "failed", events });
    const [moved, other] = ask(again, next);
    expect(takeListing(moved, other, "failed")).toMatchObject({ google: "failed", events: [] });
    expect(takeListing(moved, other, { isConnected: false })).toMatchObject({ google: "notConnected", events: [] });
  });
});
