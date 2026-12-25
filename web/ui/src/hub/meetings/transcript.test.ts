/** Transcript lines, the Info tab's dialogs and importing (`PickyMeetingHubPresentationTests`). */
import { beforeAll, describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { attendeeLabel, importTranscriber } from "./model/detail";
import { eventChoices, importArguments, importMeta, initialEvent, isImportable, isTextTranscript, meetingEvent, movedToDay, overlappingPlanned, parseAttendees, recordingLength, startChoices, withTyped } from "./model/editing";
import { isSameDay, timeOfDay } from "./model/format";
import { actionTags, finishedRuns, hasUnnamedVoice, hitMarks, isVoiceNamed, lineAt, listedSegments, longestPosition, matchCount, matchRanges, openRun, playerLabel, shownRun, speakerLabel, unclearCount, voiceNameChoices } from "./model/transcript";
import { action, at, event, iso, meeting, NOW, planned, run, segment } from "./testing";

beforeAll(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});

const LINES = [segment(1_000, 5_000, "When do I get the price list?"), segment(5_000, 9_000, "This afternoon."), segment(20_000, 24_000, "Next item.")];

describe("find", () => {
  // parity: P11-043, P11-114
  it("ignores case and accents and marks every occurrence", () => {
    const text = "Price list, pri\u0301ce tier, PR\u00cdCE";
    expect(matchRanges(text, " price ").map(([start, end]) => text.slice(start, end))).toEqual(["Price", "pri\u0301ce", "PR\u00cdCE"]);
    expect(matchRanges("\uac01", "\uac00")).toEqual([]);
    expect([matchRanges(text, "  "), matchCount(LINES, "NEXT"), matchCount([segment(0, 1, "a a a")], "a")]).toEqual([[], 1, 1]);
  });

  // parity: P11-114
  it("marks the scrubber once per place", () => {
    const lines = [segment(0, 1, "hello"), segment(100_000, 1, "price"), segment(100_000, 1, "price again"), segment(500_000, 1, "price")];
    expect([hitMarks(lines, "price", 1_000_000), hitMarks(lines, " ", 1_000_000), hitMarks(lines, "price", 0)]).toEqual([[0.1, 0.5], [], []]);
  });
});

describe("lines", () => {
  // parity: P11-122
  it("carry the action promised in them, or just before", () => {
    const tags = actionTags(LINES, [action(1, { evidenceMs: 6_000 }), action(2, { evidenceMs: 12_000 }), action(3, { evidenceMs: 500 }), action(4), action(5, { evidenceMs: 90_000 })]);
    expect([...tags].map(([line, actions]) => [line, actions.map(({ number }) => number)])).toEqual([[1, [1, 2]], [2, [5]]]);
  });

  // parity: P11-115
  it("that are unclear stay out until asked for", () => {
    const lines = [LINES[0]!, segment(6_000, 7_000, "third", { suspect: true }), LINES[2]!];
    expect([unclearCount(lines), listedSegments(lines, false).length, listedSegments(lines, true)]).toEqual([1, 2, lines]);
  });

  // parity: P11-123
  it("are found by the time a link names", () => {
    expect([lineAt(LINES, 5_000), lineAt(LINES, 12_000), lineAt(LINES, 0)]).toEqual([1, 1, undefined]);
    expect([longestPosition(3_000, LINES), longestPosition(50_000, LINES), longestPosition(undefined, [])]).toEqual([24_000, 50_000, 0]);
    expect([playerLabel(252_000, 2_528_000), playerLabel(252_000, 4_000_000)]).toEqual(["04:12 / 42:08", "0:04:12 / 1:06:40"]);
  });

  // parity: P11-124, P11-125, P23-264
  it("name who speaks", () => {
    const labels = [speakerLabel(segment(0, 1, "", { speaker: "me" }), undefined), speakerLabel(segment(0, 1, "", { speaker: "them" }), undefined), speakerLabel(segment(0, 1, "", { voice: 3 }), undefined), speakerLabel(segment(0, 1, "", { speaker: "me", voice: 2 }), { voice: 2, name: "Dana" }), speakerLabel(segment(0, 1, "", { voice: 1 }), { voice: 1, me: true }), speakerLabel(segment(0, 1, ""), undefined)];
    expect(labels).toEqual(["Me", "Them", "Speaker 3", "Dana", "Me", undefined]);
    const voices = [segment(0, 1, "a", { speaker: "me" }), segment(1, 2, "b", { voice: 1 }), segment(2, 3, "c", { voice: 2 })];
    expect([hasUnnamedVoice(voices, run("r", "done", 0, { voiceNames: [{ voice: 1, me: true }] })), hasUnnamedVoice(voices, run("r", "done", 0, { voiceNames: [{ voice: 1, me: true }, { voice: 2, name: "Maya" }] })), isVoiceNamed({ voice: 1, name: " " })]).toEqual([true, false, false]);
  });

  // parity: P11-126, P11-150
  it("offer the other attendees by name or address", () => {
    const people = [{ name: "sam@x.y", email: "sam@x.y" }, { name: "me@x.y", email: "me@x.y", self: true }, { name: "Lee" }, { name: "", email: "ghost@x.y" }, { name: "Lee" }];
    expect(voiceNameChoices(people)).toEqual(["sam@x.y", "Lee", "ghost@x.y"]);
    expect(attendeeLabel({ name: "Kim", email: "kim@x.y" })).toBe("Kim");
  });

  // parity: P11-110, P11-129, P11-130
  it("come from the picked run, the meeting's own, or the newest finished one", () => {
    const runs = [run("old", "done", 10), run("new", "done", 20), run("running", "running", 30)];
    expect([shownRun(runs, "old", "new")?.id, shownRun(runs, undefined, "old")?.id, shownRun(runs, "gone", undefined)?.id, shownRun([], undefined, undefined)]).toEqual(["old", "old", "new", undefined]);
    expect([finishedRuns(runs).map(({ id }) => id), openRun(runs)?.id, openRun(runs.slice(0, 2)), openRun([])]).toEqual([["new", "old"], "running", undefined, undefined]);
  });
});

describe("the dialogs of the Info tab", () => {
  // parity: P11-144, P11-145
  it("move only the start of a meeting", () => {
    const start = at(0, 20, 32);
    const choices = startChoices(start);
    expect([choices.length, choices.includes(start), choices.includes(at(0, 20, 35)), choices.every((time) => isSameDay(time, start))]).toEqual([289, true, true, true]);
    expect(startChoices(at(0, 20, 30))).toHaveLength(288);
    expect(movedToDay(start, at(-1, 3))).toBe(at(-1, 20, 32));
    expect([recordingLength(meeting("a", { durationMs: 5 })), recordingLength(meeting("a", { startedAt: iso(NOW), endedAt: iso(NOW + 9) })), recordingLength(meeting("a"))]).toEqual([5, 9, undefined]);
  });

  // parity: P11-149, P11-150
  it("understand names and addresses, each person once", () => {
    expect(parseAttendees("Maya <maya@x.y>,  Harsha ,\n bob@x.y, <ghost@x.y>, ,")).toEqual([{ name: "Maya", email: "maya@x.y" }, { name: "Harsha" }, { name: "bob@x.y", email: "bob@x.y" }, { name: "ghost@x.y", email: "ghost@x.y" }]);
    expect(withTyped([{ name: "maya@x.y", email: "maya@x.y" }, { name: "Lee" }], "MAYA@x.y, Lee, Bobby").map(({ name }) => name)).toEqual(["maya@x.y", "Lee", "Bobby"]);
  });

  // parity: P11-154, P11-155
  it("list the day's events and choose the one the recording overlaps most", () => {
    const recording = meeting("m", { startedAt: iso(at(0, 16, 2)), endedAt: iso(at(0, 17, 19)) });
    const other = meeting("o", { event: meetingEvent(event("sync", at(0, 10, 30))) });
    const events = [event("review", at(0, 16), at(0, 17)), event("sync", at(0, 10, 30), at(0, 11, 30)), event("late", at(0, 17), at(0, 18)), event("holiday", at(0, 0), undefined, { allDay: true }), event("gone", at(0, 16), undefined, { status: "cancelled" })];
    const choices = eventChoices(events, recording, [recording, other, planned("review", at(0, 16))]);
    expect(choices.map(({ event: { title }, overlaps, isTaken }) => [title, overlaps, isTaken])).toEqual([["sync", false, true], ["review", true, false], ["late", true, false]]);
    expect(initialEvent(choices, recording)).toBe("google:review");
    expect(initialEvent(choices, { ...recording, event: meetingEvent(event("late", at(0, 17))) })).toBe("google:late");
    const misdated = meeting("m", { startedAt: iso(at(0, 21)), endedAt: iso(at(0, 22)) });
    expect(initialEvent(eventChoices(events, misdated, []), misdated)).toBeUndefined();
    expect(meetingEvent(event("x", NOW, undefined, { title: "", attendees: [{ name: "Maya", response: "accepted" }] }))).toEqual({ title: "Untitled", start: iso(NOW), origin: "google", ref: "google:x", attendees: [{ name: "Maya" }] });
  });
});

describe("importing", () => {
  const file = (part = {}) => ({ path: "/tmp/a.m4a", name: "a.m4a", bytes: 42_000_000, durationMs: 2_640_000, recordedAt: iso(at(-1, 17, 2)), ...part });

  // parity: P11-044, P11-046
  it("takes audio, video and text transcripts", () => {
    expect(["a.m4a", "a.mp3", "a.wav", "a.flac", "a.mp4", "a.MOV", "a.txt", "a.md", "a.SRT", "a.vtt", "C:\\x\\a.webm"].every(isImportable)).toBe(true);
    expect(["a.pdf", "a", "a.png", "a.docx", "/a.mp3/x"].some(isImportable)).toBe(false);
    expect([isTextTranscript("x.VTT"), isTextTranscript("x.m4a")]).toEqual([true, false]);
  });

  // parity: P11-048, P11-052
  it("describes the file and sends no transcriber for text", () => {
    expect(importMeta(file())).toBe(`44 min \u00b7 42 MB \u00b7 Recorded Nov 3 ${timeOfDay(at(-1, 17, 2))}`);
    expect(importMeta({ path: "a.txt", name: "a.txt", bytes: 12_000 })).toBe("12 KB");
    expect([importArguments(file({ path: "a.txt" }), undefined, "apple"), importArguments(file(), undefined, "apple")]).toEqual([{}, { transcriber: "apple", at: iso(at(-1, 17, 2)) }]);
    expect([importTranscriber("groq:whisper-large-v3"), importTranscriber("groq:other"), importTranscriber(undefined)]).toEqual(["groq:whisper-large-v3", "apple", "apple"]);
  });

  // parity: P11-050
  it("offers at most three planned meetings, the best overlap first", () => {
    const meetings = [planned("before", at(-1, 15), at(-1, 16)), planned("barely", at(-1, 17, 40), at(-1, 18)), planned("main", at(-1, 17), at(-1, 18)), planned("no-end", at(-1, 17, 30)), planned("least", at(-1, 17, 45)), meeting("recorded", { event: planned("x", at(-1, 17)).event! })];
    expect(overlappingPlanned(meetings, file()).map(({ id }) => id)).toEqual(["main", "no-end", "barely"]);
    expect(overlappingPlanned(meetings, file({ recordedAt: iso(at(-1, 17, 10)), durationMs: 5_000 })).map(({ id }) => id)).toEqual(["main"]);
    expect(overlappingPlanned(meetings, file({ recordedAt: undefined }))).toEqual([]);
  });
});
