/** The list and what a meeting says of itself (`PickyMeetingHubPresentationTests`). */
import { beforeAll, describe, expect, it } from "vitest";
import windowsStrings from "../../../i18n/windows/strings.json";
import { overrideStrings, setLocale, t } from "../../i18n";
import { transcriberName } from "../settings/model/meetings";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { attendeeNames, banner, canEditEvent, canSummarizeAgain, canTranscribeAgain, eventStartToOffer, hasAudio, headerMeta, isWorking, memoTime, recordControl, retranscriber, retryStep, showsSpeakerCount, speakerCountFollowUp, speakerCountQuestion } from "./model/detail";
import { errorMessage } from "./model/failure";
import { clock, clockSample, dayText, durationText, endText, lengthText, meetingLink, sizeText, timeOfDay, whenText } from "./model/format";
import { actionProgress, briefingLabel, briefingLine, briefingOf, canOpenBriefing, canPrepareBriefing, hitGroups, rowMeta, rowTime, sections, showsAutoRecordMark, statusLabel } from "./model/list";
import { AUDIO, at, detail, iso, meeting, NOW, planned, segment } from "./testing";
import type { MeetingStatus, MeetingSummary } from "./types";

beforeAll(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});

const SUNDAY = 0;
const listed = (meetings: MeetingSummary[]): [string, string[]][] => sections(meetings, NOW, SUNDAY).map(({ id, meetings: inside }) => [id, inside.map(({ id: one }) => one)]);
const started = (id: string, time: number, part: Partial<MeetingSummary> = {}): MeetingSummary => meeting(id, { startedAt: iso(time), ...part });

describe("sections", () => {
  // parity: P11-019, P11-020, P11-023
  it("are finer the closer they are, newest first, with a year only for another one", () => {
    const meetings = [
      started("september", at(-40, 10)), started("october-early", at(-20, 10)), started("saturday", at(-4, 10)), started("sunday", at(-3, 10)), started("monday", at(-2, 10)),
      started("last-sunday", at(-10, 10)), started("october-late", at(-11, 10)), started("last-year", at(-330, 10)), started("early", at(0, 9)), started("late", at(0, 11)), started("yesterday", at(-1, 14)),
    ];
    expect(listed(meetings)).toEqual([
      ["today", ["late", "early"]], ["yesterday", ["yesterday"]], ["thisWeek", ["monday", "sunday"]], ["lastWeek", ["saturday", "last-sunday"]],
      ["month-2026-10", ["october-late", "october-early"]], ["month-2026-9", ["september"]], ["month-2025-12", ["last-year"]],
    ]);
    expect(sections(meetings, NOW, SUNDAY).map(({ title }) => title)).toEqual(["Today", "Yesterday", "This week", "Last week", "October", "September", "December 2025"]);
    expect(sections([started("sunday", at(-3, 10))], NOW, 1)[0]!.kind).toBe("lastWeek");
    expect(sections([], NOW)).toEqual([]);
  });

  // parity: P11-019, P11-020, P11-021
  it("keep a planned meeting upcoming, soonest first, until it has ended", () => {
    expect(listed([planned("later", at(2, 15), at(2, 16)), planned("soon", at(0, 15, 30), at(0, 16)), planned("missed", at(0, 9), at(0, 10)), planned("no-end", at(0, 13, 30))]))
      .toEqual([["upcoming", ["no-end", "soon", "later"]], ["today", ["missed"]]]);
    expect(sections([started("today", at(0, 9)), planned("soon", at(0, 15, 30))], NOW, SUNDAY).map(({ title }) => title)).toEqual(["Upcoming", "Today"]);
    expect(listed([planned("over", at(0, 13))])).toEqual([["today", ["over"]]]);
  });

  // parity: P11-022
  it("place a meeting by its recording, else its event, else when it was made", () => {
    const event = planned("x", at(-1, 9)).event!;
    expect(listed([started("recorded", at(0, 9), { event }), meeting("event", { event }), meeting("imported", { source: "imported", createdAt: iso(at(-2, 9)) })]))
      .toEqual([["today", ["recorded"]], ["yesterday", ["event"]], ["thisWeek", ["imported"]]]);
  });
});

describe("a row", () => {
  // parity: P11-028, P11-029, P11-030
  it("says where the meeting stands", () => {
    const counts = { total: 2, open: 2, handing: 0, running: 0, done: 0 };
    expect(rowMeta(meeting("a", { source: "imported", durationMs: 2_640_000, actionCounts: counts }))).toBe("Imported recording \u00b7 44 min \u00b7 2 to do");
    expect(rowMeta(meeting("a", { status: "failed", durationMs: 60_000 }))).toBe("Failed \u00b7 1 min");
    expect(rowMeta(meeting("a", { status: "recording", durationMs: 60_000 }))).toBe("Recording");
    expect(rowMeta(planned("a", at(1, 11), at(1, 11, 42)))).toBe(`${timeOfDay(at(1, 11))}\u2013${timeOfDay(at(1, 11, 42))}`);
    const labels = (["recording", "paused", "transcribing", "waitingApp", "summarizing", "failed", "ready", "planned"] as MeetingStatus[]).map((status) => statusLabel(meeting("a", { status })));
    expect(labels).toEqual(["Recording", "Paused", "Transcribing", "Open Picky to transcribe", "Summarizing", "Failed", undefined, undefined]);
    expect(statusLabel(meeting("a", { status: "transcribing", wait: { reason: "groqBudget", resumeAt: iso(NOW) } }))).toBe("Waiting for Groq's limit");
  });

  // parity: P11-031
  it("rounds a length to minutes", () => {
    expect([29_999, 30_000, 89_000, 3_600_000, 3_900_000].map(durationText)).toEqual(["Under 1 min", "1 min", "1 min", "1 hr", "1 hr 5 min"]);
  });

  // parity: P11-032
  it("counts the action items", () => {
    const progress = (total: number, open: number, done: number): string => actionProgress({ total, open, done, handing: 0, running: total - open - done });
    expect([progress(0, 0, 0), progress(3, 3, 0), progress(3, 1, 1), progress(3, 0, 1), progress(3, 0, 3)]).toEqual(["No action items", "3 to do", "2 of 3 handled", "All 3 handed off", "All 3 done"]);
  });

  // parity: P11-033
  it("shows the day of what comes, the time of yesterday, the date of what is older", () => {
    expect([planned("a", at(0, 16)), planned("a", at(1, 9)), planned("a", at(2, 9))].map((one) => rowTime(one, NOW))).toEqual(["Today", "Tomorrow", "Nov 6"]);
    expect([started("a", at(-1, 9, 30)), started("a", at(-20, 9, 30))].map((one) => rowTime(one, NOW))).toEqual(["9:30 AM", "Oct 15"]);
    // This week's Monday and last week's Friday, in a week that starts on Sunday; a planned meeting of this morning is over.
    expect([started("a", at(0, 9)), planned("a", at(0, 8), at(0, 9)), started("a", at(-2, 9)), started("a", at(-5, 9))].map((one) => rowTime(one, NOW))).toEqual(["9:00 AM", "8:00 AM", "Nov 2", "Oct 30"]);
  });

  // parity: P11-035
  it("marks only a planned meeting that records by itself", () => {
    expect([planned("a", NOW, undefined, { autoRecord: true }), planned("a", NOW), started("a", NOW, { autoRecord: true })].map(showsAutoRecordMark)).toEqual([true, false, false]);
  });

  // parity: P11-034, P11-081
  it("tells a briefing that exists from one that is only due", () => {
    const settings = { transcriber: "apple", calendarSync: true, briefings: true, briefingAuto: true, briefingLeadMinutes: 10, briefingInstructions: "", detectCalls: true, liveCandidates: true };
    const guests = { attendees: [{ name: "Me", self: true }, { name: "Maya" }] };
    const of = (part: Partial<MeetingSummary>, post?: "scheduled" | "opened", given: typeof settings | undefined = settings) => briefingOf(planned("a", at(1, 9), undefined, part), post as never, given);
    const states = [
      of(guests), of({ attendees: [{ name: "Me", self: true }] }), of(guests, undefined, { ...settings, briefingAuto: false }), of(guests, undefined, { ...settings, briefings: false }), briefingOf(planned("a", NOW), undefined, undefined),
      of({ briefingItemId: "i", briefingWriting: { since: iso(NOW) } }, "opened"), of({ briefingWriting: { since: iso(NOW) } }), of({ briefingItemId: "i" }, "scheduled"), of({ briefingItemId: "i" }, "opened"), of({ briefingItemId: "gone", briefingFailure: { at: iso(NOW), reason: "x" } }),
    ];
    expect(states.map(({ kind }) => kind)).toEqual(["automatic", "offered", "offered", "none", "none", "writing", "writing", "scheduled", "arrived", "failed"]);
    const written = ["Preparing briefing", "Preparing briefing", "Briefing scheduled", "Briefing ready", "Couldn't prepare the briefing"];
    expect(states.map(briefingLabel)).toEqual([undefined, undefined, undefined, undefined, undefined, ...written]);
    expect(states.map(briefingLine)).toEqual(["Briefing \u00b7 Arrives 10 min before", "Briefing \u00b7 Offered 10 min before", "Briefing \u00b7 Offered 10 min before", undefined, undefined, ...written]);
    expect(states.map(canOpenBriefing)).toEqual([false, false, false, false, false, true, false, true, true, false]);
    expect(states.map(canPrepareBriefing)).toEqual([true, true, true, false, false, false, false, false, false, true]);
  });

  // parity: P11-040
  it("keeps search hits by meeting in the Host's order", () => {
    const hit = (id: string, start: number) => ({ meetingId: id, meetingTitle: `title ${id}`, runId: "r", segment: segment(start, start + 1, "x") });
    expect(hitGroups([hit("b", 1), hit("a", 2), hit("b", 3)]).map(({ title, hits }) => [title, hits.map(({ segment: { startMs } }) => startMs)])).toEqual([["title b", [1, 3]], ["title a", [2]]]);
  });
});

describe("the selected meeting", () => {
  // parity: P11-060
  it("says when it was and who was there, the user first", () => {
    const one = started("a", at(0, 9), { endedAt: iso(at(0, 10)), attendees: [{ name: "Maya" }, { name: "x@y.z", self: true }], transcriber: "groq:whisper-large-v3", bytes: 9 });
    expect(headerMeta(one)).toBe(`${whenText(one)} \u00b7 Me, Maya`);
    expect(whenText(one)).toBe(`Nov 4 ${timeOfDay(at(0, 9))}\u2013${timeOfDay(at(0, 10))}`);
    expect(attendeeNames(meeting("a"))).toBeUndefined();
  });

  // parity: P11-067
  it("counts a recording by the capture's clock, or from its start", () => {
    const recording = started("a", NOW - 1_800_000, { status: "recording" });
    expect([banner(recording, NOW), banner(recording, NOW, 1_421_000), banner(recording, NOW + 1_961_000)]).toEqual(["Recording \u00b7 30:00", "Recording \u00b7 23:41", "Recording \u00b7 1:02:41"]);
    expect(banner({ ...recording, status: "paused" }, NOW, 60_000)).toBe("Recording is paused.");
  });

  // parity: P11-069
  it("does not call waiting for Groq work", () => {
    const waiting = meeting("a", { status: "transcribing", wait: { reason: "groqBudget", resumeAt: iso(at(0, 15, 30)) } });
    expect([isWorking(waiting), banner(waiting, NOW)]).toEqual([false, `Groq's limit is used up. Transcription continues at ${timeOfDay(at(0, 15, 30))}.`]);
    expect((["transcribing", "summarizing", "waitingApp", "recording"] as MeetingStatus[]).map((status) => isWorking(meeting("a", { status })))).toEqual([true, true, false, false]);
  });

  // parity: P11-070, P17-159, P17-160
  it("explains a failure in plain words and runs the step that stopped", () => {
    const failed = (failure?: string, visibleRunId?: string): MeetingSummary => meeting("a", { status: "failed", ...(failure ? { failure } : {}), ...(visibleRunId ? { visibleRunId } : {}) });
    expect([retryStep(failed()), retryStep(failed(undefined, "r")), retryStep(meeting("a"))]).toEqual(["retranscribe", "summarize", undefined]);
    expect(banner(failed("No audio was captured.", "r"), NOW)).toBe("No audio was recorded.");
    expect(banner(failed("The primary is not reachable"), NOW)).toBe("Couldn't finish transcribing.");
    expect(banner(failed("The primary is not reachable", "r"), NOW)).toBe("Couldn't finish the notes.");
    expect(banner(failed("No Groq API key is saved. Add one in Picky's settings, or transcribe with Apple instead."), NOW)).toBe(t("hub.meetings.failure.groqKey"));
  });

  // The user decided it (2026-12): each system has its own name for the recognizer of the computer, and the Host's id stays.
  it("calls the recognizer of the computer Apple on the Mac and by the PC on Windows, in both languages", () => {
    const names = () => (["en", "ko"] as const).map((locale) => { setLocale(locale); return [transcriberName("apple"), t("hub.meetings.import.sheet.transcriber.apple")]; });
    try {
      expect(names()).toEqual([["Apple", "On this Mac"], ["Apple", "\uc774 Mac \uc548\uc5d0\uc11c \ubc1b\uc544\uc368\uc694"]]);
      overrideStrings(windowsStrings);
      expect(names()).toEqual([["This PC", "On-device"], ["\uc774 PC", "\uae30\uae30 \uc548\uc5d0\uc11c \ubc1b\uc544\uc368\uc694"]]);
    } finally {
      (globalThis as any).__STRINGS__ = hubStrings();
      setLocale("en");
    }
  });

  // parity: P11-009
  it("has one sentence per refusal and none of the Host's words", () => {
    const sentences = {
      disconnected: "Not connected to Picky. Try again once it connects.", timedOut: "No response. Try again in a moment.", meetingNotFound: "Couldn't find the meeting. It may have been deleted.",
      meetingRecordingBusy: "Another meeting is recording.", meetingWrongState: "This isn't possible in the meeting's current state.", meetingNoWorker: "Recording and transcribing need the Picky app. Open it and try again.",
      meetingActionBusy: "That action item is already handed off or being handed off.", meetingMemoChanged: "The memo changed elsewhere, so it was not saved. Load the latest memo and try again.",
      meetingImportInvalid: "This file can't be imported. Check that it is audio, video, or a txt, md, srt, or vtt file.", meetingWriteFailed: "Couldn't save. Try again in a moment.",
      meetingsUnavailable: "Meetings aren't available right now.", meetingPersonaNotFound: "That persona is no longer in the list. Choose another one.",
    };
    expect(Object.fromEntries(Object.keys(sentences).map((code) => [code, errorMessage({ code })]))).toEqual(sentences);
    expect([errorMessage({ code: "meetingInvalid", message: "zod says no" }), errorMessage(new Error("x"))]).toEqual(Array(2).fill("That didn't work. Try again in a moment."));
  });

  // parity: P11-079, P11-083
  it("offers the switch, then the button from ten minutes before, then nothing", () => {
    const control = (start: number, end?: number) => recordControl(planned("a", start, end), NOW);
    expect([control(at(0, 14, 11)), control(at(0, 14, 10)), control(at(0, 13, 30), at(0, 14, 30)), control(at(0, 13)), control(at(0, 11), at(0, 14))]).toEqual(["switch", "start", "start", undefined, undefined]);
    const { event: _, ...withoutEvent } = planned("a", NOW);
    expect([recordControl(withoutEvent, NOW), recordControl(meeting("a"), NOW)]).toEqual(["switch", undefined]);
  });

  // parity: P11-063
  it("writes or transcribes again only what can be", () => {
    const ready = meeting("a", { visibleRunId: "r" });
    expect([canSummarizeAgain(ready), canTranscribeAgain(ready, detail(ready, { audio: AUDIO })), canTranscribeAgain(ready, detail(ready)), canTranscribeAgain(ready, undefined)]).toEqual([true, true, false, false]);
    const text = { ...ready, textOnly: true };
    expect([canSummarizeAgain(text), canTranscribeAgain(text, detail(text, { audio: AUDIO })), hasAudio(text, detail(text, { audio: AUDIO }))]).toEqual([true, false, false]);
    const busy = { ...ready, status: "summarizing" as const };
    expect([canSummarizeAgain(busy), canTranscribeAgain(busy, detail(busy, { audio: AUDIO }))]).toEqual([false, false]);
    expect([retranscriber({ ...ready, transcriber: "groq:whisper-large-v3" }, "apple"), retranscriber({ ...ready, transcriber: "groq:other" }, "groq:whisper-large-v3-turbo"), retranscriber(ready, undefined)]).toEqual(["groq:whisper-large-v3", "groq:whisper-large-v3-turbo", "apple"]);
  });

  // parity: P11-135, P11-136
  it("asks after a new speaker count only when a transcript is there or being made", () => {
    const of = (part: Partial<MeetingSummary>, audio = AUDIO) => { const one = meeting("a", part); return speakerCountFollowUp(one, detail(one, { audio })); };
    expect([of({ visibleRunId: "r" }), of({ status: "summarizing" }), of({ status: "transcribing" }), of({ status: "failed" }), of({ status: "recording" }), of({ visibleRunId: "r" }, [])]).toEqual([{}, { interrupts: "notes" }, { interrupts: "transcription" }, undefined, undefined, undefined]);
    expect([meeting("a", { textOnly: true }), meeting("a", { source: "virtual" }), meeting("a")].map((one) => showsSpeakerCount(one, undefined))).toEqual([false, false, true]);
    const questions = ([undefined, "transcription", "notes"] as const).map((interrupts) => speakerCountQuestion(4, interrupts));
    expect(questions).toEqual([
      "The speaker count is now set to 4. It applies only when the meeting is transcribed again, which also rewrites the notes and starts without speaker names.",
      "The speaker count is now set to 4. The transcription in progress still uses the earlier count. Transcribing again stops it and starts over with the new count.",
      "The speaker count is now set to 4. It applies only when the meeting is transcribed again. That drops the notes being written now, writes them from the new transcript, and starts without speaker names.",
    ]);
    expect(speakerCountQuestion(0, undefined)).toContain("set to Automatic.");
  });

  // parity: P11-137
  it("offers the linked event's time when the recording started at another", () => {
    const { event } = planned("e", at(0, 16));
    const offer = (time: number, part: Partial<MeetingSummary> = {}) => eventStartToOffer(started("a", time, { event, ...part }));
    expect([offer(at(0, 20, 30)), offer(at(0, 16) + 59_000), offer(at(0, 16, 1)), offer(at(0, 20), { status: "recording" })]).toEqual([at(0, 16), undefined, at(0, 16), undefined]);
    expect([canEditEvent(meeting("a")), canEditEvent(planned("a", NOW)), canEditEvent(meeting("a", { source: "virtual" }))]).toEqual([true, false, false]);
  });

  // parity: P11-092
  it("gives the memo a time only while it records", () => {
    expect([memoTime(started("a", NOW - 252_000, { status: "recording" }), NOW), memoTime(started("a", NOW), NOW)]).toEqual(["04:12", undefined]);
  });
});

describe("numbers and dates", () => {
  // parity: P11-112
  it("writes every position of a long meeting with hours", () => {
    expect([clock(238_000), clock(3_723_000), clock(-5), clock(238_000, 3_725_000), clock(238_000, 3_599_000)]).toEqual(["03:58", "1:02:03", "00:00", "0:03:58", "03:58"]);
    expect([3_540_000, 3_725_000, 36_000_000].map(clockSample)).toEqual(["00:00", "0:00:00", "00:00:00"]);
  });

  // parity: P11-146
  it("names the end's day only when it is another", () => {
    expect([endText(at(0, 16), at(0, 17, 17), NOW), endText(at(0, 23), at(1, 0, 5), NOW)]).toEqual([timeOfDay(at(0, 17, 17)), `Thu, Nov 5 ${timeOfDay(at(1, 0, 5))}`]);
    expect([lengthText(4_620_000), lengthText(3_600_000), lengthText(90_000_000), lengthText(20_000)]).toEqual(["1 hr, 17 min", "1 hr", "1 day, 1 hr", "0 min"]);
    expect(dayText(at(-330, 9), NOW)).toContain("2025");
  });

  // parity: P11-062, P11-121
  it("makes a link the Hub opens again", async () => {
    const { parseHubLink } = await import("../model/deep-link");
    expect([meetingLink("m 1"), meetingLink("a", 252_000)]).toEqual(["picky://meeting/m%201", "picky://meeting/a?t=04:12"]);
    expect(parseHubLink(meetingLink("m 1", 3_723_000))).toEqual({ kind: "meeting", target: { meetingId: "m 1", atMs: 3_723_000 } });
  });

  it("writes a size as the system does", () => {
    expect([0, 512, 12_400, 34_603_008, 9_856_000, 42_000_000, 1_234_000_000].map(sizeText)).toEqual(["Zero KB", "512 bytes", "12 KB", "34.6 MB", "9.9 MB", "42 MB", "1.23 GB"]);
  });
});
