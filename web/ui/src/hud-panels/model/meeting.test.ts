/** PickyTests/PickyMeetingHUDCardTests.swift. */
import { beforeAll, describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import {
  actionLeading, actionReason, actionTime, actionTrailing, briefingPreview, canHandOff, canRemoveAction, checkedAtFirst, clockText, composerText, conversationBanners, conversationControls, conversationStatus, elapsedText,
  groqShortcut, handoffFrame, healthText, isMicOpen, meetingCardFrame, meetingGlyph, meetingMeta, meetingSteps, newestLines, ownerText, rangeText,
  type ActionOwner, type ActionState, type Floor, type MeetingAction, type MeetingPhase,
} from "./meeting";

const action = (number: number, state: ActionState = { kind: "open" }, owner: ActionOwner = { kind: "me" }): MeetingAction => ({ number, title: `a${number}`, owner, state });
const place = { home: "/Users/kim" };
const at = (hour: number, minute = 0) => new Date(2026, 11, 6, hour, minute).toISOString();
beforeAll(() => setLocale("en"));

describe("an action", () => {
  // parity: P08-163, P08-168
  it("leads with a circle, a ring while a Pickle works, or a caution mark", () => {
    const states: ActionState[] = [{ kind: "open" }, { kind: "pickleDeleted" }, { kind: "doneWithoutPickle" }, { kind: "handing" }, { kind: "running" }, { kind: "failed", reason: "x" }];
    expect(states.map((state) => actionLeading(action(1, state)))).toEqual(["open", "open", "done", "creating", "working", "attention"]);
    expect(states.map((state) => canRemoveAction(action(1, state)))).toEqual([true, true, true, false, false, true]);
  });

  // parity: P08-166, P08-167
  it("says who does it or where it stands", () => {
    const trailing = (state: ActionState, owner?: ActionOwner) => actionTrailing(action(1, state, owner));
    expect(trailing({ kind: "open" }, { kind: "unknown" })).toEqual({ kind: "none" });
    expect(trailing({ kind: "open" })).toMatchObject({ kind: "tag", isPerson: true });
    expect(trailing({ kind: "running", pickleTitle: "환불" })).toMatchObject({ kind: "pickle", pickleTitle: "환불", isFinished: false, canOpen: true });
    expect([trailing({ kind: "done", pickleTitle: "환불" }), trailing({ kind: "done" })]).toMatchObject([{ canOpen: true }, { canOpen: false }]);
    expect(trailing({ kind: "failed", reason: "x" }).kind).toBe("retry");
    // Without a catalog a text is its key; the argument shows through the name's own limit.
    expect(ownerText({ kind: "other", name: "  " })).toBe("meeting.action.owner.someone");
  });

  // parity: P08-165, P17-147
  it("says why it came back, the Host's own words only as a tooltip", () => {
    const reason = (text: string) => actionReason(action(1, { kind: "failed", reason: text }), place);
    expect(reason("Working folder does not exist: /Users/kim/x")).toEqual({ text: "meeting.action.reason.folderMissing", isWarning: true });
    expect(reason("Working folder does not exist: ")?.text).toBe("meeting.action.reason.failed");
    expect(reason("Picky restarted before the Pickle could be created.")?.text).toBe("meeting.action.reason.restarted");
    expect(reason("The daemon did not start.")).toEqual({ text: "meeting.action.reason.failed", isWarning: true, detail: "The daemon did not start." });
    expect(actionReason(action(1, { kind: "pickleDeleted" }), place)).toMatchObject({ isWarning: false });
    expect(actionReason(action(1), place)).toBeUndefined();
  });

  // parity: P08-164
  it("has the time in the recording as a meeting clock", () => {
    expect([actionTime({ ...action(1), evidenceMs: 252_000 }), actionTime(action(1))]).toEqual(["04:12", undefined]);
  });
});

describe("handing off", () => {
  // parity: P08-173, P08-170, P17-148
  it("starts with everything that can go except someone else's", () => {
    const rows = [action(1), action(2, { kind: "failed", reason: "x" }), action(3, { kind: "open" }, { kind: "other", name: "민지" }), action(4, { kind: "running" }), action(5, { kind: "pickleDeleted" }), action(6, { kind: "done" })];
    expect([...checkedAtFirst(rows)]).toEqual([1, 2, 5]);
    expect([[...checkedAtFirst(rows, 3)], [...checkedAtFirst(rows, 4)], [...checkedAtFirst(rows, 9)]]).toEqual([[3], [], []]);
    expect(rows.filter(canHandOff).map((row) => row.number)).toEqual([1, 2, 3, 5]);
  });

  // parity: P08-171
  it("opens beside the card toward the middle, tops aligned, inside the screen", () => {
    const area = { x: 0, y: 0, width: 1440, height: 900 };
    const card = { x: 900, y: 100, width: 446, height: 400 };
    expect(handoffFrame({ width: 360, height: 300 }, card, area)).toMatchObject({ x: 528, y: 100 });
    expect(handoffFrame({ width: 360, height: 300 }, { ...card, x: 60 }, area)).toMatchObject({ x: 518 });
    expect(handoffFrame({ width: 360, height: 300 }, { ...card, x: 200, y: 700 }, { ...area, width: 700 })).toMatchObject({ x: 12, y: 588 });
  });
});

// parity: P08-123, P08-127
it("the card sits 10 points from the dock on its screen side", () => {
  const area = { x: 0, y: 0, width: 1440, height: 900 };
  const chrome = { x: 1260, y: 200, width: 176, height: 300 };
  expect(meetingCardFrame(chrome, area, "right", 320)).toEqual({ x: 804, y: 200, width: 446, height: 320 });
  expect(meetingCardFrame({ ...chrome, x: 4 }, area, "left", 320)).toMatchObject({ x: 190 });
  expect(meetingCardFrame({ x: 400, y: 850, width: 400, height: 46 }, area, "bottom", 320)).toMatchObject({ x: 377, y: 520 });
  expect(meetingCardFrame({ ...chrome, y: 700 }, area, "right", 320)).toMatchObject({ y: 568 });
});

describe("the card", () => {
  const live = (more: object = {}): MeetingPhase => ({ kind: "live", lines: [], isPaused: false, health: "listening", ...more });
  const talk = (floor: Floor, more: object = {}) => ({ kind: "conversation" as const, personaName: "악마의 대변인", mode: "handsFree" as const, floor, lines: [], materialsReading: 0, ...more });

  // parity: P08-134, P08-135
  it("keeps time in the app's language", () => {
    expect([elapsedText(1421.9), elapsedText(3761), elapsedText(-3)]).toEqual(["23:41", "1:02:41", "00:00"]);
    expect([clockText(at(13, 5)).replace(/\s/g, " "), rangeText(at(11), undefined).replace(/\s/g, " ")]).toEqual(["1:05 PM", "11:00 AM"]);
    setLocale("ko");
    expect(clockText(at(13, 5))).toBe("오후 1:05");
    setLocale("en");
  });

  // parity: P08-133, P08-136, P08-153
  it("has a glyph and a line for each phase, red only for an open microphone", () => {
    expect([meetingGlyph(live()), meetingGlyph(live({ isPaused: true }))]).toEqual([{ symbol: "mic.fill", tone: "recording" }, { symbol: "pause.fill", tone: "quiet" }]);
    const meta = (phase: MeetingPhase, more = {}) => meetingMeta({ id: "m", title: "", attendees: ["마야", "하르샤"], elapsed: 0, phase, ...more });
    expect(meta(live(), { startedAt: at(11) })).toBe("meeting.card.meta.started \u00b7 마야, 하르샤");
    const planned = { kind: "upcoming" as const, startsAt: at(13), briefing: "off" as const, canRecordNow: true, autoRecord: false };
    expect([meta({ ...planned, minutes: 8 }), meta({ ...planned, minutes: 0 })]).toEqual(["meeting.card.upcoming.meta \u00b7 마야, 하르샤", "meeting.card.meta.started \u00b7 마야, 하르샤"]);
    expect(meta(talk("listening"))).toBe("악마의 대변인 \u00b7 meeting.virtual.mode.handsFree");
    const floors: Floor[] = ["preparing", "listening", "speaking", "thinking", "waitingForKey", "paused"];
    expect(floors.filter((floor) => isMicOpen(floor, "handsFree"))).toEqual(["listening", "speaking", "thinking"]);
    expect(floors.filter((floor) => isMicOpen(floor, "pushToTalk"))).toEqual(["listening"]);
  });

  // parity: P08-142
  it("warns only when something is wrong", () => {
    expect([healthText("listening"), healthText("stalled"), healthText("silent")]).toEqual([undefined, "meeting.card.health.stalled", "meeting.card.health.silent"]);
    expect(newestLines([1, 2, 3, 4, 5, 6].map((id) => ({ id: String(id), text: "", isFinal: true }))).map((line) => line.id)).toEqual(["2", "3", "4", "5", "6"]);
  });

  // parity: P08-137, P17-138
  it("previews four lines of a briefing", () => {
    expect([briefingPreview("a\n\n b\n \nc\nd\ne"), briefingPreview(" \n"), briefingPreview(undefined)]).toEqual(["a\n b\nc\nd", undefined, undefined]);
  });

  // parity: P08-146, P17-142
  it("shows where the notes stand", () => {
    const states = (phase: Parameters<typeof meetingSteps>[0]) => meetingSteps(phase).map((step) => step.state);
    const summarizing = { kind: "summarizing" as const, savedMinutes: 42, transcriber: "groq" as const };
    expect(states({ ...summarizing, stage: "transcribing" })).toEqual(["done", "running", "waiting"]);
    expect(states({ ...summarizing, stage: "summarizing" })).toEqual(["done", "done", "running"]);
    expect(states({ ...summarizing, stage: "summarizing", hasTranscriptAlready: true })).toEqual(["done", "running"]);
    expect(states({ kind: "groqWait", savedMinutes: 88, doneMinutes: 80, remainingMinutes: 8, resumeAt: at(14) })).toEqual(["done", "done", "paused", "waiting"]);
  });

  it("offers a way around Groq after 30 seconds, and at once when its share is out", () => {
    const phase = { kind: "summarizing" as const, savedMinutes: 1, transcriber: "groq" as const, stage: "transcribing" as const, groqStartedAt: at(10) };
    expect(groqShortcut(phase)?.from).toBe(Date.parse(at(10)) + 30_000);
    expect([groqShortcut({ ...phase, transcriber: "local" }), groqShortcut({ ...phase, stage: "summarizing" }), groqShortcut({ ...phase, groqStartedAt: undefined })]).toEqual([undefined, undefined, undefined]);
    expect(groqShortcut({ kind: "groqWait", savedMinutes: 88, doneMinutes: 80, remainingMinutes: 8, resumeAt: at(14) })?.from).toBe(0);
  });

  // parity: P08-151, P08-159
  it("takes a memo while recording and a question afterwards", () => {
    expect([composerText(live()), composerText({ kind: "done", summary: "", actions: [] }), composerText({ kind: "detectedCall" })]).toEqual([
      { placeholder: "meeting.card.composer.memo", sent: "meeting.card.composer.memo.done" }, { placeholder: "meeting.card.composer.ask", sent: "meeting.card.composer.ask.done" }, undefined]);
    expect([composerText(talk("listening")), composerText(talk("preparing")), composerText(talk("pausedBySilence"))]).toEqual([{ placeholder: "meeting.virtual.composer" }, undefined, undefined]);
  });

  // parity: P08-154
  it("of a conversation says whose turn it is and how to cut in", () => {
    const says = (floor: Parameters<typeof conversationStatus>[0]["floor"], mode: "pushToTalk" | "handsFree" = "pushToTalk") => conversationStatus({ kind: "conversation", personaName: "P", mode, floor, lines: [], materialsReading: 0 }).text;
    expect((["preparing", "listening", "thinking", "waitingForKey", "paused", "pausedBySilence"] as const).map((floor) => says(floor)))
      .toEqual(["preparing", "listening", "thinking", "waitingForKey", "paused", "paused"].map((name) => `meeting.virtual.status.${name}`));
    expect([says("speaking"), says("speaking", "handsFree")]).toEqual(["meeting.virtual.status.speaking.pushToTalk", "meeting.virtual.status.speaking.handsFree"]);
  });

  // parity: P08-155, P08-156
  it("of a conversation says that an answer was not heard, and why it paused", () => {
    expect(conversationStatus(talk("listening", { failure: "voice" }))).toEqual({ symbol: "exclamationmark.triangle.fill", text: "meeting.virtual.failure.voice", isWarning: true });
    expect(conversationStatus(talk("paused", { failure: "reply" }))).toMatchObject({ text: "meeting.virtual.status.paused", isWarning: false });
    expect(conversationStatus(talk("speaking", { mode: "pushToTalk" })).text).toBe("meeting.virtual.status.speaking.pushToTalk");
    expect(conversationBanners(talk("pausedBySilence", { materialsReading: 2 })).map((banner) => banner.tone)).toEqual(["accent", "caution"]);
    expect(conversationBanners(talk("paused"))).toEqual([]);
    expect([conversationControls("listening"), conversationControls("paused")].map((buttons) => buttons.map(({ action: name, role }) => [name, role]))).toEqual([[["togglePause", "secondary"], ["stop", "destructive"]], [["stop", "secondary"], ["togglePause", "primary"]]]);
  });
});
