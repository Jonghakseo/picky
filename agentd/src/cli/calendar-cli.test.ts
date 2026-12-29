import { describe, expect, it } from "vitest";
import type { LocalCalendarEvent } from "../domain/local-calendar.js";
import { runFakeCli, type FakeHandler } from "./__tests__/fake-cli-deps.js";
import { registerCalendarCommands } from "./calendar-cli.js";

// Local wall-clock times, so the tests hold in any time zone.
const NOW = new Date(2027, 0, 5, 10, 20);
const local = (day: number, hours: number, minutes = 0): string => new Date(2027, 0, day, hours, minutes).toISOString();
const stamps = { createdAt: local(4, 9), updatedAt: local(4, 9) };
const dentist: LocalCalendarEvent = { id: "picky:dentist", title: "치과", time: { allDay: false, start: local(5, 14), end: local(5, 15, 30) }, location: "3층", ...stamps };
const vacation: LocalCalendarEvent = { id: "picky:off", title: "연차", time: { allDay: true, firstDay: "2027-01-07", lastDay: "2027-01-08" }, ...stamps };

/** A Host that keeps `event` and answers a change with what it would store. */
function host(event: LocalCalendarEvent = dentist): Record<string, FakeHandler> {
  const answer = (value: object) => ({ type: "localCalendarCommandResult", ...value });
  return {
    listLocalCalendarEvents: () => answer({ events: [vacation, dentist] }),
    getLocalCalendarEvent: () => answer({ event }),
    addLocalCalendarEvent: (frame) => answer({ event: { id: "picky:new", ...stamps, ...(frame.draft as object) } }),
    updateLocalCalendarEvent: (frame) => answer({ event: { ...event, ...(frame.changes as object) } }),
    removeLocalCalendarEvent: () => answer({}),
  };
}
const run = (argv: string[], event?: LocalCalendarEvent) => runFakeCli(registerCalendarCommands, argv, host(event), { now: NOW });

describe("picky calendar-add", () => {
  it.each([
    [["--at", "14:00"], { allDay: false, start: local(5, 14), end: local(5, 15) }],
    [["--at", "2027-01-06 14:00", "--end", "15:30"], { allDay: false, start: local(6, 14), end: local(6, 15, 30) }],
    [["--at", "2027-01-07 22:30", "--end", "2027-01-08 03:00"], { allDay: false, start: local(7, 22, 30), end: local(8, 3) }],
    [["--at", "14:00", "--for", "30m"], { allDay: false, start: local(5, 14), end: local(5, 14, 30) }],
    [["--day", "2027-01-07"], { allDay: true, firstDay: "2027-01-07", lastDay: "2027-01-07" }],
    [["--day", "2027-01-07", "--last-day", "2027-01-08"], { allDay: true, firstDay: "2027-01-07", lastDay: "2027-01-08" }],
  ])("%j", async (options, time) => {
    const result = await run(["calendar-add", " 치과 ", ...options, "--location", "3층"]);
    expect(result.frames).toEqual([{ type: "addLocalCalendarEvent", draft: { title: "치과", time, location: "3층" } }]);
  });

  it.each([
    [["--at", "14:00", "--end", "13:00"], /must end after it starts/],
    [["--at", "14:00", "--day", "2027-01-07"], /not both/],
    [["--at", "14:00", "--end", "15:00", "--for", "1h"], /not both/],
    [["--day", "2027-02-30"], /day that exists/],
    [["--day", "2027-01-08", "--last-day", "2027-01-07"], /must not be before/],
    [["--end", "15:00"], /need --at/],
    [[], /Pass --at/],
  ])("sends nothing for %j", async (options, message) => {
    const result = await run(["calendar-add", "치과", ...options]);
    expect(result.failure).toMatchObject({ code: 64, message: expect.stringMatching(message) as string });
    expect(result.frames).toEqual([]);
  });
});

describe("picky calendar-list", () => {
  it("asks for whole days in both forms and prints one line per event", async () => {
    const result = await run(["calendar-list", "--from", "2027-01-04", "--to", "2027-01-10"]);
    expect(result.frames).toEqual([{ type: "listLocalCalendarEvents", from: local(4, 0), to: local(11, 0), firstDay: "2027-01-04", lastDay: "2027-01-10" }]);
    expect(result.out).toBe("picky:off  2027-01-07 to 2027-01-08 (all day)  연차\npicky:dentist  2027-01-05 14:00 - 15:30  치과  at 3층\n");
    expect((await run(["calendar-list"])).frames).toMatchObject([{ firstDay: "2027-01-05", lastDay: "2027-01-11" }]);
  });
});

describe("picky calendar-edit", () => {
  const changes = async (argv: string[], event?: LocalCalendarEvent) => (await run(["calendar-edit", "dentist", ...argv], event)).frames.at(-1);

  it("changes only what was passed: a new start keeps the length, a new end the start, new days their number", async () => {
    expect(await changes(["--at", "2027-01-06 09:00"])).toEqual({ type: "updateLocalCalendarEvent", eventId: "picky:dentist", changes: { time: { allDay: false, start: local(6, 9), end: local(6, 10, 30) } } });
    expect(await changes(["--end", "16:00"])).toMatchObject({ changes: { time: { allDay: false, start: local(5, 14), end: local(5, 16) } } });
    expect(await changes(["--title", "검진", "--location", ""])).toMatchObject({ changes: { title: "검진", location: "" } });
    expect(await changes(["--day", "2027-01-30"], vacation)).toMatchObject({ changes: { time: { allDay: true, firstDay: "2027-01-30", lastDay: "2027-01-31" } } });
  });

  it("refuses an id of a Google event and an edit with nothing in it", async () => {
    expect((await run(["calendar-edit", "google:abc", "--title", "x"])).failure).toMatchObject({ code: 64, message: expect.stringContaining("Google Calendar event") as string });
    expect((await run(["calendar-edit", "picky:dentist"])).failure).toMatchObject({ code: 64, message: expect.stringContaining("Nothing to change") as string });
  });
});

describe("picky calendar-delete", () => {
  it("only names the event without --yes, and deletes it with", async () => {
    const asked = await run(["calendar-delete", "picky:dentist"]);
    expect(asked.failure?.message).toContain("Would delete: picky:dentist  2027-01-05 14:00 - 15:30  치과");
    expect(asked.frames.map((frame) => frame.type)).toEqual(["getLocalCalendarEvent"]);
    expect((await run(["calendar-delete", "picky:dentist", "--yes"])).frames.at(-1)).toEqual({ type: "removeLocalCalendarEvent", eventId: "picky:dentist" });
  });
});
