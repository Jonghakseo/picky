/**
 * What the Host does before and during meetings (docs/meeting-mode-plan.md 4.1, 4.2, 4.7), through the command surface on a real `picky.db`
 * and a real mailbox: the calendar sync, briefings, recording on its own, live candidates, and the settings that govern them.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  CalendarEvent,
  MeetingBriefer,
  MeetingBriefingRequest,
  MeetingCalendar,
  MeetingCandidateFinder,
  MeetingCandidateRequest,
  MeetingDetail,
  MeetingSummarizer,
  MeetingSummaryResult,
} from "../domain/meeting.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { InboxService } from "./inbox-service.js";
import { InboxStore } from "./inbox-store.js";
import { MeetingCommandSchema, type MeetingCommand } from "./meeting-protocol.js";
import type { MeetingMailbox } from "./meeting-planning.js";
import { MeetingError, MeetingService, type MeetingCommandContext, type MeetingCommandResult, type MeetingWorkerClient } from "./meeting-service.js";
import { MeetingStore } from "./meeting-store.js";
import { PickyDatabase } from "./picky-db.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

class FakeWorker implements MeetingWorkerClient {
  readonly events: Array<Record<string, unknown>> = [];
  sendWorkerEvent(event: Record<string, unknown>): void {
    this.events.push(event);
  }
  ofType(type: string): Array<Record<string, unknown>> {
    return this.events.filter((event) => event.type === type);
  }
}

class FakeCalendar implements MeetingCalendar {
  events: CalendarEvent[] = [];
  connected = true;
  failWith: string | undefined;
  readonly calls: Array<{ from: string; to: string }> = [];
  private gate: Promise<void> | undefined;
  private open: (() => void) | undefined;
  hold(): void {
    this.gate = new Promise((resolve) => { this.open = resolve; });
  }
  release(): void {
    this.open?.();
    this.gate = undefined;
  }
  async listEvents(input: { from: string; to: string }): Promise<{ connected: boolean; events: CalendarEvent[] }> {
    this.calls.push(input);
    // The events are read when the call is made, as the primary's answer is: a gate holds only the delivery.
    const snapshot = structuredClone(this.events);
    if (this.gate) await this.gate;
    if (this.failWith) throw new Error(this.failWith);
    return { connected: this.connected, events: snapshot };
  }
}

class FakeBriefer implements MeetingBriefer {
  readonly requests: MeetingBriefingRequest[] = [];
  failWith: string | undefined;
  /** While set, every briefing waits for it, as a Task that gathers for minutes does. */
  gate: Promise<void> | undefined;
  async brief(request: MeetingBriefingRequest): Promise<{ body: string }> {
    this.requests.push(request);
    if (this.gate) await this.gate;
    if (this.failWith) throw new Error(this.failWith);
    return { body: `## ${request.title}\n지난 회의 ${request.pastMeetings.length}건을 봤어요 (${this.requests.length}번째).` };
  }
}

class FakeFinder implements MeetingCandidateFinder {
  readonly requests: MeetingCandidateRequest[] = [];
  answers: Array<Array<{ atMs: number; title: string }>> = [];
  failWith: string | undefined;
  hold = false;
  private waiting: Array<() => void> = [];
  async find(request: MeetingCandidateRequest): Promise<{ candidates: Array<{ atMs: number; title: string }> }> {
    this.requests.push(request);
    if (this.hold) await new Promise<void>((resolve) => this.waiting.push(resolve));
    if (this.failWith) throw new Error(this.failWith);
    return { candidates: this.answers.shift() ?? [] };
  }
  releaseAll(): void {
    this.hold = false;
    for (const resolve of this.waiting.splice(0)) resolve();
  }
}

class FakeSummarizer implements MeetingSummarizer {
  private waiting: Array<(result: MeetingSummaryResult) => void> = [];
  summarize(): Promise<MeetingSummaryResult> {
    return new Promise((resolve) => this.waiting.push(resolve));
  }
  async answer(result: MeetingSummaryResult): Promise<void> {
    await expect.poll(() => this.waiting.length).toBeGreaterThan(0);
    this.waiting.shift()?.(result);
  }
}

const NO_PICKLES = {
  defaultCwd: () => "/Users/me/work",
  create: () => Promise.reject(new Error("no Pickles in these tests")),
};

let root: string;
let database: PickyDatabase;
let inbox: InboxService;
let calendar: FakeCalendar;
let briefer: FakeBriefer;
let finder: FakeFinder;
let summarizer: FakeSummarizer;
let worker: FakeWorker;
let service: MeetingService;
let nowMs: number;
const NOW = Date.parse("2026-11-05T10:00:00.000Z");
const at = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();
const logs: string[] = [];

function build(options: { withCalendar?: boolean; mailbox?: MeetingMailbox; calendar?: MeetingCalendar } = {}): MeetingService {
  return new MeetingService({
    store: new MeetingStore(database),
    rootDir: path.join(root, "Host", "meetings"),
    summarizer,
    mailbox: options.mailbox ?? inbox,
    pickles: NO_PICKLES,
    ...(options.withCalendar === false ? {} : { calendar: options.calendar ?? calendar }),
    briefer,
    candidateFinder: finder,
    now: () => nowMs,
    checkIntervalMs: 5,
    log: (event) => logs.push(event),
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-meeting-planning-"));
  nowMs = NOW;
  database = new PickyDatabase(path.join(root, "Host", "picky.db"));
  inbox = new InboxService({ store: new InboxStore(database), attachmentsDir: path.join(root, "Host", "inbox-attachments"), now: () => nowMs });
  calendar = new FakeCalendar();
  briefer = new FakeBriefer();
  finder = new FakeFinder();
  summarizer = new FakeSummarizer();
  worker = new FakeWorker();
  logs.length = 0;
  service = build();
});

afterEach(async () => {
  service.stop();
  inbox.stop();
  database.close();
  await rm(root, { recursive: true, force: true });
});

let commandCounter = 0;
function command(type: string, fields: object = {}): MeetingCommand {
  commandCounter += 1;
  return MeetingCommandSchema.parse({ id: `c${commandCounter}`, protocolVersion: PROTOCOL_VERSION, type, ...fields });
}
const call = (type: string, fields: object = {}, context: MeetingCommandContext = {}): Promise<MeetingCommandResult> => service.handle(command(type, fields), context);
const asWorker = (type: string, fields: object): Promise<MeetingCommandResult> => service.handle(command(type, fields), { worker });
async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MeetingError) return error.code;
    throw error;
  }
  return "no error";
}
const detail = async (meetingId: string): Promise<MeetingDetail> => (await call("getMeeting", { meetingId })).meeting!;
const upcoming = async () => (await call("listMeetings", { upcoming: true })).meetings!;
const mailbox = (state?: "scheduled" | "new") => inbox.list(state);

function event(ref: string, fields: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    ref: `google:${ref}`, title: `Event ${ref}`, start: at(2 * HOUR), end: at(3 * HOUR), allDay: false, status: "confirmed",
    attendees: [{ name: "나", self: true }, { name: "김지원", email: "jiwon@example.com" }],
    ...fields,
  };
}

async function sync(): Promise<NonNullable<MeetingCommandResult["calendar"]>> {
  return (await call("syncMeetingCalendar")).calendar!;
}

describe("calendar sync", () => {
  it("plans a meeting for each real meeting in the next day and a half, and only those", async () => {
    calendar.events = [
      event("with-guest"),
      event("call-link", { attendees: [{ name: "나", self: true }], conferenceUrl: "https://meet.example.com/abc" }),
      event("tentative", { status: "tentative" }),
      event("alone", { attendees: [{ name: "나", self: true }] }),
      event("all-day", { allDay: true }),
      event("cancelled", { status: "cancelled" }),
    ];

    expect(await sync()).toEqual({ state: "synced", created: 3, updated: 0, cancelled: 0 });

    const planned = await upcoming();
    expect(planned.map((meeting) => meeting.event?.ref).sort()).toEqual(["google:call-link", "google:tentative", "google:with-guest"]);
    expect(planned.find((meeting) => meeting.event?.ref === "google:with-guest")).toMatchObject({
      status: "planned", source: "planned", title: "Event with-guest", autoRecord: false,
      // The user stays on the list, marked, so the Hub can show them and the summary knows who the user is.
      event: { origin: "google", start: at(2 * HOUR), end: at(3 * HOUR), attendees: [{ name: "나", self: true }, { name: "김지원", email: "jiwon@example.com" }] },
    });
    // It reads from now to a day and a half ahead.
    expect(calendar.calls[0]).toEqual({ from: at(0), to: at(36 * HOUR) });
  });

  it("does not plan an event twice, and follows the calendar when its title, time, or guests change", async () => {
    calendar.events = [event("a")];
    await sync();
    expect(await sync()).toMatchObject({ created: 0, updated: 0 });

    calendar.events = [event("a", { title: "Renamed", start: at(4 * HOUR), end: at(5 * HOUR), attendees: [{ name: "나", self: true }, { name: "박민지" }] })];
    expect(await sync()).toMatchObject({ created: 0, updated: 1 });

    const planned = await upcoming();
    expect(planned).toHaveLength(1);
    expect(planned[0]).toMatchObject({ title: "Renamed", event: { start: at(4 * HOUR), end: at(5 * HOUR), attendees: [{ name: "나", self: true }, { name: "박민지" }] } });
  });

  it("leaves an event the user edited alone, and drops a write when the event changed while the calendar was being read", async () => {
    calendar.events = [event("edited"), event("raced")];
    await sync();
    const [edited, raced] = ["google:edited", "google:raced"].map((ref) => ref);
    const idOf = async (ref: string): Promise<string> => (await upcoming()).find((meeting) => meeting.event?.ref === ref)!.id;
    const editedId = await idOf(edited!);
    const racedId = await idOf(raced!);

    await call("editMeeting", { meetingId: editedId, title: "내가 붙인 제목" });
    calendar.hold();
    calendar.events = [event("edited", { title: "Calendar title" }), event("raced", { title: "Calendar title 2" })];
    const running = sync();
    await expect.poll(() => calendar.calls.length).toBe(2);
    // While the calendar answers, the user renames the other meeting by hand.
    await call("editMeeting", { meetingId: racedId, title: "손으로 고친 일정" });
    calendar.release();
    await running;

    expect(await detail(editedId)).toMatchObject({ title: "내가 붙인 제목" });
    expect(await detail(racedId)).toMatchObject({ title: "손으로 고친 일정" });
  });

  it("cancels the planned meeting of a cancelled or vanished event, and keeps one the user already recorded", async () => {
    calendar.events = [event("gone"), event("cancelled-later"), event("recorded")];
    await sync();
    const planned = await upcoming();
    const idOf = (ref: string): string => planned.find((meeting) => meeting.event?.ref === ref)!.id;
    service.attachWorker(worker);
    await call("startMeetingRecording", { meetingId: idOf("google:recorded") });

    calendar.events = [event("cancelled-later", { status: "cancelled" })];
    expect(await sync()).toMatchObject({ cancelled: 2 });

    expect((await upcoming()).map((meeting) => meeting.id)).toEqual([]);
    expect(await code(call("getMeeting", { meetingId: idOf("google:gone") }))).toBe("meetingNotFound");
    expect(await code(call("getMeeting", { meetingId: idOf("google:cancelled-later") }))).toBe("meetingNotFound");
    expect(await detail(idOf("google:recorded"))).toMatchObject({ status: "recording", event: { ref: "google:recorded" } });
  });

  it("does not plan again an event the user cancelled or took off a meeting", async () => {
    calendar.events = [event("declined"), event("unlinked")];
    await sync();
    const planned = await upcoming();
    await call("cancelPlannedMeeting", { meetingId: planned.find((meeting) => meeting.event?.ref === "google:declined")!.id });
    const recorded = planned.find((meeting) => meeting.event?.ref === "google:unlinked")!;
    service.attachWorker(worker);
    await call("startMeetingRecording", { meetingId: recorded.id });
    await call("unlinkMeetingEvent", { meetingId: recorded.id });

    expect(await sync()).toMatchObject({ created: 0 });
    expect(await upcoming()).toEqual([]);
  });

  it("does not plan an event the user declined, and cancels the planned meeting (and its briefing) of one they decline later", async () => {
    await call("setMeetingSettings", { briefingAuto: true });
    const declined = (response: string): CalendarEvent["attendees"] => [{ name: "나", self: true, response }, { name: "김지원", email: "jiwon@example.com" }];
    calendar.events = [event("said-no", { attendees: declined("declined") }), event("said-yes", { start: at(20 * MINUTE), end: at(50 * MINUTE), attendees: declined("accepted") })];
    expect(await sync()).toMatchObject({ created: 1 });
    expect((await upcoming()).map((meeting) => meeting.event?.ref)).toEqual(["google:said-yes"]);
    expect(await mailbox("scheduled")).toHaveLength(1);

    calendar.events = [event("said-yes", { start: at(20 * MINUTE), end: at(50 * MINUTE), attendees: declined("declined") })];
    expect(await sync()).toMatchObject({ cancelled: 1 });
    expect(await upcoming()).toEqual([]);
    expect(await mailbox("scheduled")).toEqual([]);

    // Accepting it again plans it again: a decline is not a dismissal.
    calendar.events = [event("said-yes", { start: at(20 * MINUTE), end: at(50 * MINUTE), attendees: declined("accepted") })];
    expect(await sync()).toMatchObject({ created: 1 });
  });

  it("does nothing without a connected calendar, with the setting off, or when the calendar cannot be read", async () => {
    calendar.events = [event("a")];
    calendar.connected = false;
    expect(await sync()).toEqual({ state: "notConnected", created: 0, updated: 0, cancelled: 0 });

    calendar.connected = true;
    await call("setMeetingSettings", { calendarSync: false });
    expect(await sync()).toMatchObject({ state: "off" });
    expect(await upcoming()).toEqual([]);

    await call("setMeetingSettings", { calendarSync: true });
    calendar.failWith = "The primary is not reachable.";
    expect(await code(call("syncMeetingCalendar"))).toBe("meetingWriteFailed");
    expect(await upcoming()).toEqual([]);

    // With no link to the primary at all (a Host without one) the command is a no-op.
    service.stop();
    service = build({ withCalendar: false });
    expect(await sync()).toMatchObject({ state: "notConnected" });
  });

  it("writes nothing when the Host stopped while the calendar was still answering", async () => {
    calendar.events = [event("late")];
    calendar.hold();
    const pending = call("syncMeetingCalendar").catch(() => undefined);
    await expect.poll(() => calendar.calls.length).toBe(1);

    service.stop();
    calendar.release();
    await pending;

    expect(new MeetingStore(database).meetingsWithStatus("planned")).toEqual([]);
    expect(briefer.requests).toEqual([]);
  });

  it("reads the calendar on its own when the Host starts, and again after the interval", async () => {
    service.stop();
    calendar.events = [event("a")];
    service = new MeetingService({
      store: new MeetingStore(database), rootDir: path.join(root, "Host", "meetings"), summarizer, mailbox: inbox, pickles: NO_PICKLES,
      calendar, briefer, candidateFinder: finder, now: () => nowMs, checkIntervalMs: 5, syncIntervalMs: 20,
    });
    service.start();
    await expect.poll(async () => (await upcoming()).length).toBe(1);

    calendar.events = [event("a"), event("b")];
    nowMs += 30;
    await expect.poll(async () => (await upcoming()).length).toBe(2);
  });
});

describe("a recurring event excluded from meetings", () => {
  const weekly = (ref: string, fields: Partial<CalendarEvent> = {}): CalendarEvent => event(ref, { title: "정기배포", seriesRef: "google:weekly", ...fields });
  const excluded = async () => (await call("listExcludedMeetingSeries")).excludedSeries!;

  it("loses its planned meetings and their briefings, and no later occurrence is planned, while other events are", async () => {
    await call("setMeetingSettings", { briefingAuto: true });
    calendar.events = [weekly("weekly_1", { start: at(20 * MINUTE), end: at(50 * MINUTE) }), event("other")];
    await sync();
    const planned = (await upcoming()).find((meeting) => meeting.event?.ref === "google:weekly_1")!;
    expect(planned.event?.seriesRef).toBe("google:weekly");
    expect(await mailbox("scheduled")).toHaveLength(1);

    const result = await call("setMeetingSeriesExcluded", { meetingId: planned.id, excluded: true });

    expect(result.excludedSeries).toEqual([{ ref: "google:weekly", title: "정기배포", excludedAt: at(0) }]);
    expect((await upcoming()).map((meeting) => meeting.event?.ref)).toEqual(["google:other"]);
    expect(await mailbox("scheduled")).toEqual([]);

    // Next week's occurrence has another event id and the same series.
    calendar.events = [weekly("weekly_1", { start: at(20 * MINUTE), end: at(50 * MINUTE) }), weekly("weekly_2", { start: at(30 * HOUR), end: at(31 * HOUR) }), event("other")];
    expect(await sync()).toMatchObject({ created: 0 });
    expect((await upcoming()).map((meeting) => meeting.event?.ref)).toEqual(["google:other"]);
    expect(briefer.requests).toHaveLength(1);
  });

  // parity: P17-175
  it("is marked in the calendar listing at once, can still be planned one occurrence at a time, and is planned again once taken back", async () => {
    calendar.events = [weekly("weekly_1"), event("other")];
    const range = { from: at(-HOUR), to: at(24 * HOUR) };
    expect((await call("listCalendarEvents", range)).calendarEvents!.events.map((item) => item.seriesExcluded)).toEqual([undefined, undefined]);

    await call("setMeetingSeriesExcluded", { seriesRef: "google:weekly", title: "정기배포", excluded: true });

    // The same range is still answered from memory; the mark is not.
    expect((await call("listCalendarEvents", range)).calendarEvents!.events.map((item) => [item.ref, item.seriesExcluded])).toEqual([["google:weekly_1", true], ["google:other", undefined]]);
    await sync();
    expect((await upcoming()).map((meeting) => meeting.event?.ref)).toEqual(["google:other"]);

    // The user wants this one occurrence after all: the next sync keeps it.
    await call("planMeeting", { event: { title: "정기배포", start: at(2 * HOUR), end: at(3 * HOUR), attendees: [], origin: "google", ref: "google:weekly_1", seriesRef: "google:weekly" } });
    await sync();
    expect((await upcoming()).map((meeting) => meeting.event?.ref).sort()).toEqual(["google:other", "google:weekly_1"]);
    expect(await excluded()).toHaveLength(1);

    calendar.events = [weekly("weekly_1"), weekly("weekly_2", { start: at(30 * HOUR), end: at(31 * HOUR) }), event("other")];
    expect((await call("setMeetingSeriesExcluded", { seriesRef: "google:weekly", excluded: false })).excludedSeries).toEqual([]);
    expect(await sync()).toMatchObject({ created: 1 });
    expect((await upcoming()).map((meeting) => meeting.event?.ref).sort()).toEqual(["google:other", "google:weekly_1", "google:weekly_2"]);
  });

  it("is refused for a meeting whose event happens once", async () => {
    calendar.events = [event("once")];
    await sync();
    expect(await code(call("setMeetingSeriesExcluded", { meetingId: (await upcoming())[0]!.id, excluded: true }))).toBe("meetingInvalid");
    expect(await excluded()).toEqual([]);
  });
});

describe("calendar listing", () => {
  const list = async (from: string, to: string) => (await call("listCalendarEvents", { from, to })).calendarEvents!;
  const rangeCalls = (from: string) => calendar.calls.filter((input) => input.from === from).length;

  it("lists every event in the range, meeting or not, without cancelled or declined ones, and plans nothing", async () => {
    calendar.events = [
      event("with-guest"),
      event("alone", { attendees: [{ name: "나", self: true }] }),
      event("all-day", { allDay: true, attendees: [] }),
      event("cancelled", { status: "cancelled" }),
      event("declined", { attendees: [{ name: "나", self: true, response: "declined" }, { name: "김지원" }] }),
    ];

    const listing = await list(at(-24 * HOUR), at(6 * 24 * HOUR));

    expect(listing.state).toBe("listed");
    expect(listing.events.map((item) => item.ref)).toEqual(["google:with-guest", "google:alone", "google:all-day"]);
    expect(calendar.calls).toContainEqual({ from: at(-24 * HOUR), to: at(6 * 24 * HOUR) });
    // Listing is for showing: only the sync makes planned meetings.
    expect((await call("listMeetings", { upcoming: true })).meetings!.filter((meeting) => meeting.event?.ref === "google:alone")).toEqual([]);
  });

  it("answers the same range from memory for a minute, then reads it again", async () => {
    calendar.events = [event("a")];
    const from = at(-48 * HOUR);
    await list(from, at(24 * HOUR));
    calendar.events = [event("a"), event("b")];
    expect((await list(from, at(24 * HOUR))).events).toHaveLength(1);
    expect(rangeCalls(from)).toBe(1);

    nowMs += 61_000;
    expect((await list(from, at(24 * HOUR))).events).toHaveLength(2);
    expect(rangeCalls(from)).toBe(2);
  });

  it("keeps a newer read of a range when an older read of it fails afterwards", async () => {
    const from = at(-24 * HOUR);
    const to = at(6 * 24 * HOUR);
    // Reads of this range wait until the test answers them, in any order; the Host's own sync is answered at once.
    const answers: Array<{ ok: () => void; fail: () => void }> = [];
    const manual: MeetingCalendar = {
      listEvents: (input) => input.from !== from
        ? Promise.resolve({ connected: true, events: [] })
        : new Promise((resolve, reject) => answers.push({
          ok: () => resolve({ connected: true, events: [event("a")] }), fail: () => reject(new Error("timed out")),
        })),
    };
    service.stop();
    service = build({ calendar: manual });
    const older = list(from, to);
    await expect.poll(() => answers.length).toBe(1);
    nowMs += 61_000;
    const newer = list(from, to);
    await expect.poll(() => answers.length).toBe(2);
    answers[1]!.ok();
    expect((await newer).events).toHaveLength(1);
    answers[0]!.fail();
    expect(await code(older)).toBe("meetingWriteFailed");

    // The newer read is still remembered: the next ask within a minute does not go to Google.
    await list(from, to);
    expect(answers).toHaveLength(2);
  });

  it("says when no calendar is connected, fails when it cannot be read, and refuses a bad range", async () => {
    calendar.connected = false;
    expect(await list(at(-72 * HOUR), at(0))).toEqual({ state: "notConnected", events: [] });

    calendar.connected = true;
    calendar.failWith = "The primary is not reachable.";
    expect(await code(call("listCalendarEvents", { from: at(-96 * HOUR), to: at(0) }))).toBe("meetingWriteFailed");
    // A failure is not remembered.
    calendar.failWith = undefined;
    expect((await list(at(-96 * HOUR), at(0))).state).toBe("listed");

    expect(await code(call("listCalendarEvents", { from: at(0), to: at(0) }))).toBe("meetingInvalid");
    expect(await code(call("listCalendarEvents", { from: at(0), to: at(63 * 24 * HOUR) }))).toBe("meetingInvalid");

    service.stop();
    service = build({ withCalendar: false });
    expect(await list(at(0), at(HOUR))).toEqual({ state: "notConnected", events: [] });
  });
});

describe("briefings", () => {
  // Most of these are about the briefing Picky writes by itself, which the user turns on; the test after them covers it off.
  beforeEach(async () => {
    await call("setMeetingSettings", { briefingAuto: true });
  });

  /** A meeting that started and ended earlier, with notes and one action left open. */
  function pastMeeting(id: string, title: string, attendees: Array<{ name: string; email?: string }>, options: { virtual?: boolean } = {}): void {
    const store = new MeetingStore(database);
    store.insertMeeting({
      id, title, titleSet: true, source: options.virtual ? "virtual" : "recorded", status: "ready", generation: 1, startedAt: NOW - 24 * HOUR, bytes: 0, interrupted: false, awaitingCapture: false,
      nextActionNumber: 3, autoRecord: false, notesUnread: false, createdAt: NOW - 24 * HOUR, updatedAt: NOW - 23 * HOUR,
      ...(options.virtual ? { virtual: { mode: "pushToTalk" as const, personaName: "파트너", description: "까다로운 파트너", opens: "me" as const, feedback: "", pausedBySilence: false, lastTurn: 3 } } : {}),
    });
    if (!options.virtual) store.setEvent(id, { title, start: at(-24 * HOUR), attendees, origin: "manual" });
    store.saveNotes({ meetingId: id, summary: `${title}에서 가격을 정했어요.`, decisions: [], runId: "run-x", createdAt: NOW - 23 * HOUR });
    store.saveAction({ meetingId: id, number: 1, title: "가격표 보내기", owner: "me", status: "open", updatedAt: NOW });
    store.saveAction({ meetingId: id, number: 2, title: "끝난 일", owner: "me", status: "done", updatedAt: NOW });
  }

  it("does not count a virtual meeting's practice talk among the earlier meetings", async () => {
    pastMeeting("m_real", "Partner sync", [{ name: "누군가" }]);
    pastMeeting("m_practice", "Partner sync", [], { virtual: true });
    calendar.events = [event("soon", { title: "Partner sync: Q4", start: at(20 * MINUTE), end: at(50 * MINUTE) })];

    await sync();

    expect(briefer.requests).toHaveLength(1);
    expect(briefer.requests[0]!.pastMeetings).toHaveLength(1);
  });

  it("is written for a planned meeting with guests that starts soon, from earlier meetings with the same people or title, and arrives at the lead time", async () => {
    pastMeeting("m_same_person", "다른 제목의 지난 회의", [{ name: "김지원", email: "jiwon@example.com" }]);
    pastMeeting("m_same_title", "Partner sync", [{ name: "누군가" }]);
    pastMeeting("m_unrelated", "점심 약속", [{ name: "누군가" }]);
    calendar.events = [event("soon", { title: "Partner sync: Q4", start: at(20 * MINUTE), end: at(50 * MINUTE), description: "가격 협의", location: "3층 회의실", conferenceUrl: "https://meet.example.com/abc" })];

    await sync();

    expect(briefer.requests).toHaveLength(1);
    expect(briefer.requests[0]).toMatchObject({
      title: "Partner sync: Q4", start: at(20 * MINUTE), attendees: ["김지원"], description: "가격 협의", location: "3층 회의실", conferenceUrl: "https://meet.example.com/abc",
    });
    expect(briefer.requests[0]!.pastMeetings.map((past) => past.title).sort()).toEqual(["Partner sync", "다른 제목의 지난 회의"]);
    expect(briefer.requests[0]!.pastMeetings[0]).toMatchObject({ summary: expect.stringContaining("가격을 정했어요"), openActions: ["가격표 보내기 (the user)"] });

    const [item] = await mailbox("scheduled");
    expect(item).toMatchObject({ title: "Partner sync: Q4 브리핑", state: "scheduled", deliverAt: at(10 * MINUTE) });
    const planned = (await upcoming())[0]!;
    expect(planned.briefingItemId).toBe(item!.id);
    // It names its meeting, so the app can open the meeting from the item.
    expect(await inbox.get(item!.id)).toMatchObject({ source: { kind: "meeting", label: "Partner sync: Q4", meetingId: planned.id }, body: expect.stringContaining("Partner sync: Q4") });

    // Syncing again does not write it a second time.
    await sync();
    expect(briefer.requests).toHaveLength(1);
  });

  it("waits until 15 minutes before the arrival time, and is not written for a meeting without guests or one more than a day away", async () => {
    calendar.events = [
      event("later", { start: at(2 * HOUR), end: at(3 * HOUR) }),
      event("alone", { start: at(20 * MINUTE), end: at(40 * MINUTE), attendees: [{ name: "나", self: true }], conferenceUrl: "https://meet.example.com/x" }),
      event("far", { start: at(30 * HOUR), end: at(31 * HOUR) }),
    ];
    await sync();
    expect(briefer.requests).toEqual([]);

    // Two hours later the first one is 20 minutes away: 10 minutes lead plus the 15 minutes head start have begun.
    nowMs = NOW + 2 * HOUR - 24 * MINUTE;
    await sync();
    expect(briefer.requests.map((request) => request.title)).toEqual(["Event later"]);
  });

  it("moves with the event when its time changes, and is taken back when the event is cancelled, if it has not arrived", async () => {
    calendar.events = [event("moving", { start: at(20 * MINUTE), end: at(50 * MINUTE) }), event("cancelled", { start: at(25 * MINUTE), end: at(55 * MINUTE) })];
    await sync();
    expect((await mailbox("scheduled")).map((item) => item.deliverAt).sort()).toEqual([at(10 * MINUTE), at(15 * MINUTE)]);

    calendar.events = [event("moving", { start: at(40 * MINUTE), end: at(70 * MINUTE) }), event("cancelled", { status: "cancelled" })];
    await sync();

    const scheduled = await mailbox("scheduled");
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({ title: "Event moving 브리핑", deliverAt: at(30 * MINUTE) });
    expect(briefer.requests).toHaveLength(2);
  });

  it("is left in the mailbox when it already arrived before the event is cancelled", async () => {
    calendar.events = [event("soon", { start: at(20 * MINUTE), end: at(40 * MINUTE) })];
    await sync();
    nowMs = NOW + 11 * MINUTE;
    inbox.stop();
    inbox.start();
    await expect.poll(async () => (await mailbox("new")).length).toBe(1);

    calendar.events = [event("soon", { status: "cancelled" })];
    await sync();

    expect(await upcoming()).toEqual([]);
    expect((await mailbox("new")).map((item) => item.title)).toEqual(["Event soon 브리핑"]);
  });

  it("is written now on request, and writing again replaces the one that has not arrived", async () => {
    const planned = (await call("planMeeting", { event: { title: "Kickoff", start: at(3 * HOUR), attendees: [{ name: "김지원" }], origin: "google", ref: "google:t1" } })).meeting!;

    const first = (await call("writeMeetingBriefing", { meetingId: planned.id, wait: true })).meeting!;
    // The default arrival is the briefing lead before the start, whenever it was written.
    expect(await mailbox("scheduled")).toMatchObject([{ id: first.briefingItemId, title: "Kickoff 브리핑", deliverAt: at(3 * HOUR - 10 * MINUTE) }]);

    const second = (await call("writeMeetingBriefing", { meetingId: planned.id, deliverAt: at(HOUR), wait: true })).meeting!;
    const scheduled = await mailbox("scheduled");
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({ id: second.briefingItemId, deliverAt: at(HOUR), updates: 1 });
    expect(await inbox.get(scheduled[0]!.id)).toMatchObject({ body: expect.stringContaining("2번째") });

    const later = (await call("planMeeting", { event: { title: "Done", start: at(4 * HOUR), origin: "google", ref: "google:t2" } })).meeting!;
    await call("cancelPlannedMeeting", { meetingId: planned.id });
    expect(await mailbox("scheduled")).toEqual([]);
    expect(await code(call("writeMeetingBriefing", { meetingId: planned.id }))).toBe("meetingNotFound");
    expect(later.status).toBe("planned");
  });

  // parity: P17-123
  it("answers once it starts, shows it being written until it posts, and keeps a failure nobody waited for on the meeting", async () => {
    const planned = (await call("planMeeting", { event: { title: "Kickoff", start: at(3 * HOUR), attendees: [{ name: "김지원" }], origin: "google", ref: "google:t1" } })).meeting!;
    let release!: () => void;
    briefer.gate = new Promise<void>((resolve) => { release = resolve; });

    // The answer does not wait for the briefing (a Task gathers for minutes, longer than a caller's command timeout).
    const started = (await call("writeMeetingBriefing", { meetingId: planned.id })).meeting!;
    expect(started.briefingWriting).toEqual({ since: at(0) });
    expect(started.briefingItemId).toBeUndefined();
    expect((await upcoming())[0]!.briefingWriting).toEqual({ since: at(0) });
    expect(await code(call("writeMeetingBriefing", { meetingId: planned.id }))).toBe("meetingWrongState");

    release();
    await expect.poll(async () => (await detail(planned.id)).briefingItemId).toBeDefined();
    const written = await detail(planned.id);
    expect(written.briefingWriting).toBeUndefined();
    expect(await mailbox("scheduled")).toMatchObject([{ id: written.briefingItemId, title: "Kickoff 브리핑" }]);

    // A run that fails with nobody waiting leaves why on the meeting; the next run clears it.
    briefer.gate = undefined;
    briefer.failWith = "The primary is busy.";
    await call("writeMeetingBriefing", { meetingId: planned.id });
    await expect.poll(async () => (await detail(planned.id)).briefingFailure?.reason).toContain("The primary is busy.");
    expect((await detail(planned.id)).briefingWriting).toBeUndefined();
    expect((await detail(planned.id)).briefingItemId).toBe(written.briefingItemId);

    briefer.failWith = undefined;
    const again = (await call("writeMeetingBriefing", { meetingId: planned.id, wait: true })).meeting!;
    expect(again.briefingFailure).toBeUndefined();
    expect(again.briefingWriting).toBeUndefined();

    // With `wait`, the run's error is the answer, as before.
    briefer.failWith = "The primary is busy.";
    expect(await code(call("writeMeetingBriefing", { meetingId: planned.id, wait: true }))).toBe("meetingWriteFailed");
  });

  it("is refused for a meeting that is not planned, and a failure is logged and tried again at the next sync", async () => {
    service.attachWorker(worker);
    const recording = (await call("startMeetingRecording", { title: "Now" })).meeting!;
    expect(await code(call("writeMeetingBriefing", { meetingId: recording.id }))).toBe("meetingWrongState");

    briefer.failWith = "The primary is busy.";
    calendar.events = [event("soon", { start: at(20 * MINUTE), end: at(40 * MINUTE) })];
    await sync();
    expect(await mailbox()).toEqual([]);
    expect(logs).toContain("meeting briefing failed");

    briefer.failWith = undefined;
    // Right after a failure the meeting is left alone; the next sync (15 minutes later) asks again.
    await sync();
    expect(briefer.requests).toHaveLength(1);
    nowMs += 16 * MINUTE;
    await sync();
    expect(briefer.requests).toHaveLength(2);
    // The arrival time (10 minutes after the start of this test's clock) has passed by then, so it arrived at once.
    expect((await mailbox("new")).map((item) => item.title)).toEqual(["Event soon 브리핑"]);
  });

  it("gives the briefing what the user wrote on the meeting and asked of briefings, and starts it 30 minutes before the arrival time instead of 15", async () => {
    calendar.events = [
      event("prepared", { start: at(HOUR), end: at(2 * HOUR) }),
      event("plain", { start: at(HOUR), end: at(2 * HOUR), attendees: [{ name: "나", self: true }, { name: "박서준" }] }),
    ];
    await sync();
    const prepared = (await upcoming()).find((meeting) => meeting.title === "Event prepared")!;
    await call("setMeetingMemo", { meetingId: prepared.id, text: "- 가격 인상안 https://www.notion.so/price-plan" });
    await call("setMeetingContext", { meetingId: prepared.id, text: "김지원은 파트너사 구매 담당" });

    // 20 minutes in, the arrival time is 30 minutes away: the prepared meeting's gathering starts, the plain one waits for its 15.
    nowMs = NOW + 20 * MINUTE;
    await sync();
    expect(briefer.requests.map((request) => request.title)).toEqual(["Event prepared"]);
    expect(briefer.requests[0]).toMatchObject({ memo: "- 가격 인상안 https://www.notion.so/price-plan", context: "김지원은 파트너사 구매 담당" });
    expect(briefer.requests[0]).not.toHaveProperty("instructions");
    expect(await mailbox("scheduled")).toMatchObject([{ title: "Event prepared 브리핑", deliverAt: at(50 * MINUTE) }]);

    // Standing instructions are material for every briefing, so the plain meeting's time has come as well.
    await call("setMeetingSettings", { briefingInstructions: "주간 회의는 #growth 채널을 훑어 줘" });
    await sync();
    expect(briefer.requests.map((request) => request.title)).toEqual(["Event prepared", "Event plain"]);
    expect(briefer.requests[1]).toMatchObject({ instructions: "주간 회의는 #growth 채널을 훑어 줘" });
    expect(briefer.requests[1]).not.toHaveProperty("memo");

    // What the user asks of one briefing travels with that request only.
    await call("writeMeetingBriefing", { meetingId: prepared.id, note: "더 짧게" });
    expect(briefer.requests[2]).toMatchObject({ title: "Event prepared", note: "더 짧게", memo: expect.stringContaining("notion.so") });
  });

  it("is written again about a minute after the memo or context of a meeting changes, once it has been written, and replaces the one that has not arrived", async () => {
    calendar.events = [event("soon", { start: at(40 * MINUTE), end: at(70 * MINUTE) })];
    nowMs = NOW + 16 * MINUTE;
    await sync();
    expect(briefer.requests).toHaveLength(1);
    const planned = (await upcoming())[0]!;

    await call("setMeetingMemo", { meetingId: planned.id, text: "- 지난주 스레드 https://example.slack.com/archives/C1/p1" });
    // The user may still be writing: nothing is written again right away.
    await sync();
    expect(briefer.requests).toHaveLength(1);

    nowMs += 61_000;
    await sync();
    expect(briefer.requests).toHaveLength(2);
    expect(briefer.requests[1]).toMatchObject({ memo: "- 지난주 스레드 https://example.slack.com/archives/C1/p1" });
    const scheduled = await mailbox("scheduled");
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({ id: (await detail(planned.id)).briefingItemId, deliverAt: at(30 * MINUTE), updates: 1 });

    // One change is answered once, and saving the same text again is no change.
    await call("setMeetingMemo", { meetingId: planned.id, text: "- 지난주 스레드 https://example.slack.com/archives/C1/p1" });
    nowMs += 61_000;
    await sync();
    expect(briefer.requests).toHaveLength(2);

    await call("setMeetingContext", { meetingId: planned.id, text: "가격 협의 후속" });
    nowMs += 61_000;
    await sync();
    expect(briefer.requests).toHaveLength(3);
    expect(briefer.requests[2]).toMatchObject({ context: "가격 협의 후속" });
  });

  it("writes the briefings that are due side by side, so one that takes minutes does not hold another", async () => {
    calendar.events = [event("slow", { start: at(20 * MINUTE), end: at(50 * MINUTE) }), event("quick", { start: at(21 * MINUTE), end: at(50 * MINUTE) })];
    let releaseSlow!: () => void;
    const held = new Promise<void>((resolve) => { releaseSlow = resolve; });
    const brief = briefer.brief.bind(briefer);
    briefer.brief = async (request) => {
      if (request.title === "Event slow") await held;
      return brief(request);
    };

    const syncing = sync();
    await expect.poll(async () => (await mailbox("scheduled")).map((item) => item.title)).toEqual(["Event quick 브리핑"]);
    releaseSlow();
    await syncing;
    expect((await mailbox("scheduled")).map((item) => item.title).sort()).toEqual(["Event quick 브리핑", "Event slow 브리핑"]);
  });

  describe("when the mailbox misbehaves", () => {
    /** The real mailbox, with reads and removals that can be made to fail. */
    function unreliableMailbox() {
      const state = { getFailure: undefined as Error | undefined, removeFailures: 0, removeCalls: 0 };
      const mailboxPort: MeetingMailbox = {
        post: (request) => inbox.post(request),
        get: async (id) => {
          if (state.getFailure) throw state.getFailure;
          return inbox.get(id);
        },
        reschedule: (id, target) => inbox.reschedule(id, target),
        remove: async (id) => {
          state.removeCalls += 1;
          if (state.removeFailures > 0) {
            state.removeFailures -= 1;
            throw new Error("The mailbox is busy.");
          }
          return inbox.remove(id);
        },
      };
      service.stop();
      service = build({ mailbox: mailboxPort });
      return state;
    }
    const briefingItemOf = async (meetingId: string) => (await detail(meetingId)).briefingItemId;

    it("forgets a briefing the mailbox no longer has, but keeps looking for one it merely could not read", async () => {
      const state = unreliableMailbox();
      calendar.events = [event("moving", { start: at(20 * MINUTE), end: at(50 * MINUTE) })];
      await sync();
      const planned = (await upcoming())[0]!;
      const itemId = planned.briefingItemId!;
      expect(itemId).toBeTruthy();

      state.getFailure = new Error("The mailbox is busy.");
      calendar.events = [event("moving", { start: at(40 * MINUTE), end: at(70 * MINUTE) })];
      await sync();
      expect(await briefingItemOf(planned.id)).toBe(itemId);
      expect(logs).toContain("meeting briefing could not be moved");

      state.getFailure = undefined;
      calendar.events = [event("moving", { start: at(45 * MINUTE), end: at(75 * MINUTE) })];
      await sync();
      expect((await mailbox("scheduled"))[0]).toMatchObject({ id: itemId, deliverAt: at(35 * MINUTE) });

      await inbox.remove(itemId);
      calendar.events = [event("moving", { start: at(50 * MINUTE), end: at(80 * MINUTE) })];
      await sync();
      expect(await briefingItemOf(planned.id)).not.toBe(itemId);
    });

    it("tries once more to take a briefing back when its meeting is deleted, and says so when it cannot", async () => {
      const state = unreliableMailbox();
      calendar.events = [event("one", { start: at(20 * MINUTE), end: at(50 * MINUTE) }), event("two", { start: at(25 * MINUTE), end: at(55 * MINUTE) })];
      await sync();
      const [one, two] = (await upcoming()).sort((a, b) => a.title.localeCompare(b.title));

      state.removeFailures = 1;
      await call("cancelPlannedMeeting", { meetingId: one!.id });
      expect(state.removeCalls).toBe(2);
      expect((await mailbox("scheduled")).map((item) => item.title)).toEqual(["Event two 브리핑"]);

      state.removeFailures = 2;
      await call("cancelPlannedMeeting", { meetingId: two!.id });
      expect(logs).toContain("meeting briefing could not be withdrawn");
    });
  });

  it("follows a changed briefing lead, and is not written at all with briefings off", async () => {
    calendar.events = [event("soon", { start: at(25 * MINUTE), end: at(60 * MINUTE) })];
    await sync();
    expect((await mailbox("scheduled"))[0]).toMatchObject({ deliverAt: at(15 * MINUTE) });

    await call("setMeetingSettings", { briefingLeadMinutes: 20 });
    expect((await mailbox("scheduled"))[0]).toMatchObject({ deliverAt: at(5 * MINUTE) });

    await call("setMeetingSettings", { briefings: false });
    calendar.events = [...calendar.events, event("another", { start: at(40 * MINUTE), end: at(60 * MINUTE) })];
    await sync();
    expect(briefer.requests).toHaveLength(1);
  });

  it("is written only when asked while automatic briefings are off, and one asked for is still written again when its memo changes", async () => {
    await call("setMeetingSettings", { briefingAuto: false });
    calendar.events = [event("soon", { start: at(20 * MINUTE), end: at(50 * MINUTE) })];
    nowMs = NOW + 11 * MINUTE;
    await sync();
    const planned = (await upcoming())[0]!;
    expect(briefer.requests).toEqual([]);
    expect(await mailbox("scheduled")).toEqual([]);
    expect(planned.briefingItemId).toBeUndefined();

    // The dock's "브리핑 준비" asks for it to arrive now.
    const asked = (await call("writeMeetingBriefing", { meetingId: planned.id, deliverAt: at(11 * MINUTE), wait: true })).meeting!;
    expect(briefer.requests).toHaveLength(1);
    expect((await mailbox("new")).map((item) => item.id)).toEqual([asked.briefingItemId]);

    await call("setMeetingMemo", { meetingId: planned.id, text: "가격표 초안 확인" });
    nowMs += 61_000;
    await sync();
    expect(briefer.requests).toHaveLength(2);
    expect(briefer.requests[1]).toMatchObject({ memo: "가격표 초안 확인" });
  });
});

describe("recording on its own", () => {
  async function plan(title: string, startOffset: number, autoRecord = true): Promise<MeetingDetail> {
    // The calendar lists it too, so the sync the clock runs keeps it.
    calendar.events.push(event(title, { title, start: at(startOffset), end: at(startOffset + 30 * MINUTE), attendees: [] }));
    const planned = (await call("planMeeting", { event: { title, start: at(startOffset), end: at(startOffset + 30 * MINUTE), origin: "google", ref: `google:${title}` } })).meeting!;
    if (autoRecord) await call("setMeetingAutoRecord", { meetingId: planned.id, on: true });
    return detail(planned.id);
  }
  const captureStarts = (meetingId: string) => worker.ofType("meetingCaptureRequested").filter((request) => request.meetingId === meetingId && request.action === "start");

  /** The Host's clock runs; the calendar has nothing to say. */
  function startClock(): void {
    service.start();
  }

  // parity: P23-279
  it("starts the meeting when its time comes, on the Host's clock, with the app connected", async () => {
    const planned = await plan("Standup", 5 * MINUTE);
    expect(planned.autoRecord).toBe(true);
    service.attachWorker(worker);
    startClock();

    // Not yet.
    await expect.poll(() => calendar.calls.length).toBeGreaterThan(0);
    expect(captureStarts(planned.id)).toEqual([]);

    nowMs = NOW + 5 * MINUTE + 1_000;
    await expect.poll(() => captureStarts(planned.id).length).toBe(1);
    expect(await detail(planned.id)).toMatchObject({ status: "recording", source: "recorded" });
  });

  it("starts only the latest one when several are due in the same tick, and never switches back to an earlier one", async () => {
    const earlier = await plan("Earlier", -10 * MINUTE);
    const later = await plan("Later", -2 * MINUTE);
    service.attachWorker(worker);
    startClock();
    await expect.poll(() => captureStarts(later.id).length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(captureStarts(earlier.id)).toEqual([]);
    expect(worker.ofType("meetingCaptureRequested").map((request) => request.action)).toEqual(["start"]);
    expect(await detail(later.id)).toMatchObject({ status: "recording" });
    expect((await detail(earlier.id)).status).toBe("planned");
  });

  it("waits for the app when it is not connected at the start, and records once it is", async () => {
    const planned = await plan("Standup", 0);
    startClock();
    await expect.poll(() => calendar.calls.length).toBeGreaterThan(0);
    expect((await detail(planned.id)).status).toBe("planned");

    service.attachWorker(worker);
    await expect.poll(() => captureStarts(planned.id).length).toBe(1);
  });

  it("does not record a meeting that is not set to, or one whose time is over", async () => {
    const plain = await plan("Plain", 0, false);
    const over = await plan("Over", -2 * HOUR);
    service.attachWorker(worker);
    startClock();
    await expect.poll(() => calendar.calls.length).toBeGreaterThan(0);
    expect(captureStarts(plain.id)).toEqual([]);
    expect(captureStarts(over.id)).toEqual([]);
  });

  it("hands over from an earlier meeting that also records on its own, and leaves one the user started", async () => {
    service.attachWorker(worker);
    const first = await plan("First", 0);
    startClock();
    await expect.poll(() => captureStarts(first.id).length).toBe(1);

    const second = await plan("Second", 0);
    await expect.poll(() => captureStarts(second.id).length).toBe(1);
    expect(worker.ofType("meetingCaptureRequested").filter((request) => request.meetingId === first.id).map((request) => request.action)).toEqual(["start", "stop"]);
    expect((await detail(first.id)).status).toBe("transcribing");
    expect((await detail(second.id)).status).toBe("recording");

    // A recording the user started is theirs: the next meeting does not take it over.
    await call("stopMeetingRecording", { meetingId: second.id });
    const manual = (await call("startMeetingRecording", { title: "By hand" })).meeting!;
    const third = await plan("Third", 0);
    await expect.poll(() => logs).toContain("meeting auto-record left to the user");
    expect(captureStarts(third.id)).toEqual([]);
    expect((await detail(third.id)).status).toBe("planned");
    expect((await detail(manual.id)).status).toBe("recording");
  });

  // parity: P17-124
  it("can be turned off, and turning it on is refused for the phone", async () => {
    const planned = await plan("Standup", HOUR, false);
    expect(await code(call("setMeetingAutoRecord", { meetingId: planned.id, on: true }, { remote: true }))).toBe("meetingRemoteRefused");
    expect((await detail(planned.id)).autoRecord).toBe(false);

    await call("setMeetingAutoRecord", { meetingId: planned.id, on: true });
    const off = (await call("setMeetingAutoRecord", { meetingId: planned.id, on: false }, { remote: true })).meeting!;
    expect(off.autoRecord).toBe(false);

    service.attachWorker(worker);
    const recording = (await call("startMeetingRecording", { title: "Now" })).meeting!;
    expect(await code(call("setMeetingAutoRecord", { meetingId: recording.id, on: true }))).toBe("meetingWrongState");
  });
});

describe("live candidates", () => {
  async function recording(): Promise<{ id: string; generation: number }> {
    service.attachWorker(worker);
    const meeting = (await call("startMeetingRecording", { title: "Partner call" })).meeting!;
    const generation = worker.ofType("meetingCaptureRequested").at(-1)!.generation as number;
    return { id: meeting.id, generation };
  }
  const lines = (...texts: string[]) => texts.map((text, index) => ({ atMs: 60_000 * (index + 1), speaker: index % 2 === 0 ? ("them" as const) : ("me" as const), text }));
  const candidatesOf = async (meetingId: string) => (await detail(meetingId)).liveCandidates;

  it("keeps the promises the finder hears, newest last, without repeating a title", async () => {
    const { id, generation } = await recording();
    finder.answers = [[{ atMs: 60_000, title: "가격표 보내기" }], [{ atMs: 120_000, title: " 가격표 보내기 " }, { atMs: 130_000, title: "계약서 정리" }]];

    await asWorker("reportMeetingLiveText", { meetingId: id, generation, lines: lines("다음 주까지 가격표를 보낼게요") });
    await expect.poll(async () => (await candidatesOf(id)).length).toBe(1);
    await asWorker("reportMeetingLiveText", { meetingId: id, generation, lines: lines("계약서는 제가 정리할게요") });
    await expect.poll(async () => (await candidatesOf(id)).length).toBe(2);

    expect(await candidatesOf(id)).toEqual([{ atMs: 60_000, title: "가격표 보내기" }, { atMs: 130_000, title: "계약서 정리" }]);
    expect(finder.requests[0]).toMatchObject({ meetingId: id, title: "Partner call", known: [], recent: "[01:00] them: 다음 주까지 가격표를 보낼게요" });
    expect(finder.requests[1]!.known).toEqual(["가격표 보내기"]);
  });

  it("does not show the finder a line that says the meeting's title back", async () => {
    const { id, generation } = await recording();
    finder.answers = [[]];

    await asWorker("reportMeetingLiveText", { meetingId: id, generation, lines: lines("가격표를 보낼게요", "Partner call", "계약서는 제가 정리할게요") });
    await expect.poll(() => finder.requests.length).toBe(1);

    expect(finder.requests[0]!.recent).toBe("[01:00] them: 가격표를 보낼게요\n[03:00] them: 계약서는 제가 정리할게요");
  });

  it("never holds the capture: the report is answered while the finder is still thinking, and a failure is dropped", async () => {
    const { id, generation } = await recording();
    finder.hold = true;
    await asWorker("reportMeetingLiveText", { meetingId: id, generation, lines: lines("하나") });
    await expect.poll(() => finder.requests.length).toBe(1);
    // A second report while the first is out is not lost: it goes to the finder next.
    await asWorker("reportMeetingLiveText", { meetingId: id, generation, lines: lines("둘") });
    finder.failWith = "The primary is busy.";
    finder.releaseAll();
    await expect.poll(() => finder.requests.length).toBe(2);
    expect(await candidatesOf(id)).toEqual([]);

    finder.failWith = undefined;
    finder.answers = [[{ atMs: 1_000, title: "다시 찾은 일" }]];
    await asWorker("reportMeetingLiveText", { meetingId: id, generation, lines: lines("셋") });
    await expect.poll(async () => (await candidatesOf(id)).length).toBe(1);
  });

  it("drops a report for an older generation, for a deleted meeting, and while the setting is off, and keeps at most twenty", async () => {
    const { id, generation } = await recording();
    finder.answers = [[{ atMs: 1, title: "낡은 보고" }]];
    await asWorker("reportMeetingLiveText", { meetingId: id, generation: generation - 1, lines: lines("옛날") });
    await asWorker("reportMeetingLiveText", { meetingId: "m_gone", generation, lines: lines("없는 회의") });
    await call("setMeetingSettings", { liveCandidates: false });
    await asWorker("reportMeetingLiveText", { meetingId: id, generation, lines: lines("꺼짐") });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(finder.requests).toEqual([]);

    await call("setMeetingSettings", { liveCandidates: true });
    finder.answers = [Array.from({ length: 10 }, (_, index) => ({ atMs: index, title: `일 ${index}` })), Array.from({ length: 10 }, (_, index) => ({ atMs: 100 + index, title: `일 ${10 + index}` })), [{ atMs: 500, title: "마지막 일" }]];
    for (const text of ["가", "나", "다"]) {
      await asWorker("reportMeetingLiveText", { meetingId: id, generation, lines: lines(text) });
      await expect.poll(() => finder.requests.length).toBe(["가", "나", "다"].indexOf(text) + 1);
    }
    await expect.poll(async () => (await candidatesOf(id)).at(-1)?.title).toBe("마지막 일");
    const candidates = await candidatesOf(id);
    expect(candidates).toHaveLength(20);
    expect(candidates[0]!.title).toBe("일 1");
  });

  it("only the worker may report, and the notes replace the candidates", async () => {
    const { id, generation } = await recording();
    expect(await code(call("reportMeetingLiveText", { meetingId: id, generation, lines: [] }))).toBe("meetingCallerRejected");

    finder.answers = [[{ atMs: 60_000, title: "가격표 보내기" }]];
    await asWorker("reportMeetingLiveText", { meetingId: id, generation, lines: lines("가격표 보낼게요") });
    await expect.poll(async () => (await candidatesOf(id)).length).toBe(1);

    await call("stopMeetingRecording", { meetingId: id });
    const folder = (await detail(id)).folder;
    const track = path.join(folder, "audio", "system.m4a");
    await writeFile(track, "system track");
    await asWorker("reportMeetingCapture", {
      meetingId: id, generation: worker.ofType("meetingCaptureRequested").at(-1)!.generation, state: "finished",
      files: [{ role: "system", path: track, bytes: 12, durationMs: 60_000 }], startedAt: at(-60_000), endedAt: at(0),
    });
    // Still a candidate until the notes exist.
    expect(await candidatesOf(id)).toHaveLength(1);
    const request = worker.ofType("meetingTranscriptionRequested").at(-1)!;
    await asWorker("submitMeetingTranscript", {
      meetingId: id, generation: request.generation, runId: request.runId, durationMs: 60_000,
      segments: [{ startMs: 1_000, endMs: 5_000, speaker: "me", text: "가격표 보낼게요" }],
    });
    await summarizer.answer({ summary: "정리", decisions: [], actions: [{ title: "가격표 보내기", owner: "me" }] });

    await expect.poll(async () => (await detail(id)).status).toBe("ready");
    expect(await candidatesOf(id)).toEqual([]);
  });
});

describe("meeting settings", () => {
  it("defaults to everything on with a ten minute lead, keeps each change, and sends it in the snapshot", async () => {
    const snapshots: Array<{ settings: unknown }> = [];
    service.attach({ sendMeetingsSnapshot: (snapshot) => snapshots.push(snapshot) });
    expect((await call("getMeetingSettings")).settings).toEqual({
      transcriber: "apple", calendarSync: true, briefings: true, briefingAuto: false, briefingLeadMinutes: 10, briefingInstructions: "", detectCalls: true, liveCandidates: true,
    });

    const changed = (await call("setMeetingSettings", {
      calendarSync: false, briefings: false, briefingAuto: true, briefingLeadMinutes: 30, briefingInstructions: "  주간 회의는 #growth 채널을 훑어 줘  ", detectCalls: false, liveCandidates: false,
    })).settings;
    expect(changed).toEqual({
      transcriber: "apple", calendarSync: false, briefings: false, briefingAuto: true, briefingLeadMinutes: 30, briefingInstructions: "주간 회의는 #growth 채널을 훑어 줘", detectCalls: false, liveCandidates: false,
    });
    expect(snapshots.at(-1)?.settings).toEqual(changed);

    service.stop();
    service = build();
    expect((await call("getMeetingSettings")).settings).toEqual(changed);
  });

  it("keeps only the settings from a command, and an unchanged setting is neither saved nor sent", async () => {
    const snapshots: unknown[] = [];
    service.attach({ sendMeetingsSnapshot: (snapshot) => snapshots.push(snapshot) });
    const withExtras = (fields: object): MeetingCommand => ({ ...command("setMeetingSettings", fields), callerContext: { kind: "pickle", sessionId: "s1" }, note: "x" }) as unknown as MeetingCommand;

    const changed = (await service.handle(withExtras({ briefings: false }), {})).settings;
    expect(changed).toEqual({ transcriber: "apple", calendarSync: true, briefings: false, briefingAuto: false, briefingLeadMinutes: 10, briefingInstructions: "", detectCalls: true, liveCandidates: true });
    expect(new MeetingStore(database).settings()).toEqual(changed);

    const sent = snapshots.length;
    const revision = new MeetingStore(database).revision();
    await service.handle(withExtras({ briefings: false }), {});
    await call("setMeetingSettings", {});
    expect(snapshots).toHaveLength(sent);
    expect(new MeetingStore(database).revision()).toBe(revision);
  });

  it("is added to a file from before step 2 with the defaults, and keeps what the file had", async () => {
    const file = path.join(root, "older", "picky.db");
    const before = new PickyDatabase(file);
    const store = new MeetingStore(before);
    store.saveSettings({ ...store.settings(), transcriber: "groq:whisper-large-v3-turbo" });
    store.insertMeeting({
      id: "m_old", title: "Old", titleSet: true, source: "planned", status: "planned", generation: 0, bytes: 0, interrupted: false, awaitingCapture: false,
      nextActionNumber: 1, autoRecord: false, notesUnread: false, createdAt: NOW, updatedAt: NOW,
    });
    store.setEvent("m_old", { title: "Old", start: at(HOUR), attendees: [{ name: "김지원" }], origin: "google", ref: "google:old" });
    // The file as step 1 left it: none of the step 2 columns or tables.
    before.db.exec(`
      ALTER TABLE meeting_settings DROP COLUMN calendar_sync; ALTER TABLE meeting_settings DROP COLUMN briefings; ALTER TABLE meeting_settings DROP COLUMN briefing_lead_minutes;
      ALTER TABLE meeting_settings DROP COLUMN detect_calls; ALTER TABLE meeting_settings DROP COLUMN live_candidates; ALTER TABLE meeting_events DROP COLUMN user_edited;
      ALTER TABLE meeting_events DROP COLUMN description; ALTER TABLE meetings DROP COLUMN live_candidates; ALTER TABLE meetings DROP COLUMN context; ALTER TABLE meetings DROP COLUMN notes_unread; ALTER TABLE meetings DROP COLUMN memo; DROP TABLE meeting_dismissed_events;
      CREATE TABLE meeting_memos (id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, text TEXT NOT NULL, at_ms INTEGER, created_at INTEGER NOT NULL) STRICT;
      ALTER TABLE inbox_items DROP COLUMN source_meeting_id; ALTER TABLE meeting_events DROP COLUMN location; ALTER TABLE meeting_events DROP COLUMN conference_url; ALTER TABLE transcript_segments DROP COLUMN voice; ALTER TABLE transcript_runs DROP COLUMN voice_names; ALTER TABLE meetings DROP COLUMN attendees; ALTER TABLE github_followed_pr DROP COLUMN passed_ci_head; ALTER TABLE meetings DROP COLUMN speaker_count; ALTER TABLE github_followed_pr DROP COLUMN conflicted_head; ALTER TABLE meeting_settings DROP COLUMN briefing_instructions; ALTER TABLE meetings DROP COLUMN location; ALTER TABLE meeting_settings DROP COLUMN briefing_auto; DELETE FROM schema_migrations WHERE version >= 11;
    `);
    expect(before.version()).toBe(10);
    before.close();

    const after = new PickyDatabase(file);
    const migrated = new MeetingStore(after);
    expect(migrated.settings()).toEqual({
      transcriber: "groq:whisper-large-v3-turbo", calendarSync: true, briefings: true, briefingAuto: false, briefingLeadMinutes: 10, briefingInstructions: "", detectCalls: true, liveCandidates: true,
    });
    expect(migrated.getMeeting("m_old")).toMatchObject({ title: "Old", autoRecord: false, notesUnread: false });
    expect(migrated.getEvent("m_old")).toMatchObject({ ref: "google:old", userEdited: false });
    expect(migrated.isEventDismissed("google:old")).toBe(false);
    after.close();
  });
});

describe("the mailbox source of a meeting", () => {
  it("counts a meeting's posts together, apart from other meetings, and keeps the meeting id with the item", async () => {
    const one = (await call("planMeeting", { event: { title: "One", start: at(5 * HOUR), attendees: [{ name: "김지원" }], origin: "google", ref: "google:t4" } })).meeting!;
    const two = (await call("planMeeting", { event: { title: "Two", start: at(6 * HOUR), attendees: [{ name: "박민지" }], origin: "google", ref: "google:t5" } })).meeting!;
    await call("writeMeetingBriefing", { meetingId: one.id, wait: true });
    await call("writeMeetingBriefing", { meetingId: two.id, wait: true });

    // Another store on the same file reads the meeting ids back from the rows: they are saved, not just held in memory.
    const reopened = new InboxService({ store: new InboxStore(database), attachmentsDir: path.join(root, "Host", "inbox-attachments"), now: () => nowMs });
    const items = await reopened.list("scheduled");
    reopened.stop();
    expect(items.map((item) => item.source).sort((a, b) => a.label!.localeCompare(b.label!))).toEqual([
      { kind: "meeting", label: "One", meetingId: one.id },
      { kind: "meeting", label: "Two", meetingId: two.id },
    ]);
    expect(new Set(items.map((item) => item.topic)).size).toBe(2);
  });
});
