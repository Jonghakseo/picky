import { describe, expect, it } from "vitest";
import type { MeetingSummary } from "@src/domain/meeting";
import { LIVE, meeting, meetingDetail, MEETING_SETTINGS as settings, minute } from "../testing/panels";
import { MeetingDesk } from "../../../client-core/src/meetings/desk";
import { briefingState, callCard, callNotice, callToAsk, canRecordNow, dockChoice, dockMeeting, meetingCard, NO_DESK } from "./meeting-rules";

const now = Date.parse(minute(60));
const planned = (id: string, at: number, more: Partial<MeetingSummary> = {}) => meeting({ id, status: "planned", event: { ...meeting().event!, start: minute(at) }, ...more });
const pick = (meetings: MeetingSummary[], memory = NO_DESK) => dockChoice(meetings, memory, { settings, now });
/** What client-core remembers after these looks at the list. */
const after = (...lists: MeetingSummary[][]) => {
  const desk = new MeetingDesk({ changed: () => {}, notesReady: () => {} });
  for (const list of lists) desk.listed(list);
  return desk.state;
};
const input = { settings, isContinuing: false, pickleTitle: () => undefined, now };

describe("the meeting the dock shows", () => {
  // parity: P04-149, P17-113, P17-116, P17-118, P17-119
  it("is the one that records, then one about to start, then what earlier ones came to", () => {
    const [soon, late, busy] = [planned("soon", 65), planned("late", 75), meeting({ id: "busy", status: "summarizing" })];
    expect(pick([busy, late, soon])?.meeting.id).toBe("soon");
    expect(pick([busy, late])?.meeting.id).toBe("busy");
    expect(pick([busy, soon], { ...NO_DESK, dismissed: ["soon"] })?.meeting.id).toBe("busy");
    // The next one's time comes while this one records: the row asks, once, and never during a conversation.
    const recording = meeting();
    expect([pick([recording, soon])?.next, pick([recording, planned("due", 60)])?.next?.id]).toEqual([undefined, "due"]);
    expect(pick([recording, planned("due", 60)], { ...NO_DESK, declined: ["due"] })?.next).toBeUndefined();
    expect(pick([meeting({ virtual: { personaName: "P", mode: "pushToTalk" } }), planned("due", 60)])?.next).toBeUndefined();
  });

  // parity: P17-116, P17-119
  it("shows a planned one from the lead time until ten minutes after its start, and asks about the next one for fifteen", () => {
    const shown = (at: number, lead = 10) => dockChoice([planned("p", at)], NO_DESK, { settings: { ...settings, briefingLeadMinutes: lead }, now }) !== undefined;
    expect([71, 70, 50, 49].map((at) => shown(at))).toEqual([false, true, true, false]);
    expect([shown(90, 30), shown(91, 30)]).toEqual([true, false]);
    expect(dockChoice([planned("p", 70)], NO_DESK, { settings: null, now })).toBeDefined();
    const asks = (at: number) => pick([meeting(), planned("n", at)])?.next !== undefined;
    expect([62, 61, 45, 44].map(asks)).toEqual([false, true, true, false]);
  });

  // parity: P17-127, P17-128
  it("brings back notes and failures only of meetings seen at work, until they were read", () => {
    const [ready, failed] = [meeting({ status: "ready", notesUnread: true, hasNotes: true }), meeting({ status: "failed" })];
    expect([pick([ready]), pick([failed])]).toEqual([undefined, undefined]);
    const seen = after([meeting()]);
    expect([pick([ready], seen)?.meeting.id, pick([failed], seen)?.meeting.id, pick([failed], { ...seen, openedFailures: ["m"] })]).toEqual(["m", "m", undefined]);
    const read = { ...ready, notesUnread: false };
    expect([pick([read], seen), pick([read], { ...seen, card: { meetingId: "m", display: "d" } })?.meeting.id]).toEqual([undefined, "m"]);
    // Notes written again belong to a meeting the user looks at in the Hub. A continued conversation's do come back.
    expect(after([meeting()], [meeting({ status: "summarizing", hasNotes: true })]).observed).toEqual([]);
    const talk = meeting({ hasNotes: true, virtual: { personaName: "P", mode: "handsFree" } });
    const talked = after([talk]);
    expect(pick([{ ...talk, status: "ready", notesUnread: false }], talked)?.meeting.id).toBe("m");
  });
});

// parity: P17-113
it("asks about a call unless a meeting records or is about to, and until the user said no", () => {
  const call = { id: "z1", appName: "Zoom" };
  const [soon, busy] = [planned("soon", 65), meeting({ id: "busy", status: "summarizing" })];
  const asked = (meetings: MeetingSummary[], memory = NO_DESK) => callToAsk(call, pick(meetings, memory), memory)?.id;
  expect([asked([]), asked([busy]), asked([meeting()]), asked([meeting({ status: "paused" })]), asked([busy, soon])]).toEqual(["z1", "z1", undefined, undefined, undefined]);
  expect([asked([], { ...NO_DESK, dismissed: ["call:z1"] }), callToAsk(null, undefined, NO_DESK)]).toEqual([undefined, undefined]);
  expect(callNotice(call)).toMatchObject({ tone: "accent", needsDetailLine: true, buttons: [{ role: "decline" }, { role: "start", isProminent: true }] });
  expect(callCard(call)).toMatchObject({ id: "call:z1", phase: { kind: "detectedCall" } });
});

describe("the dock's row", () => {
  const row = (more: Partial<MeetingSummary>, live = false, next?: MeetingSummary) => dockMeeting({ meeting: meeting(more), ...(next ? { next } : {}) }, { settings, now, ...(live ? { live: LIVE } : {}) });
  const roles = (more: Partial<MeetingSummary>) => row(more).buttons?.map(({ role, isProminent }) => (isProminent ? `${role}*` : role)) ?? [];

  // parity: P04-144, P04-145, P04-147, P04-148, P04-153, P17-115, P17-125
  it("says where the meeting is", () => {
    expect(row({}, true)).toMatchObject({ tone: "recording", timer: "23:41", keepsEnd: true, detail: "오늘 안에 보내 드릴게요" });
    expect(row({ startedAt: minute(-3) }).compactTimer).toBe("1:03:00");
    expect([row({ status: "paused" }), row({ status: "waitingApp" }), row({ status: "ready" }), row({ status: "failed" })].map(({ tone, needsDetailLine }) => [tone, needsDetailLine === true])).toEqual([["neutral", false], ["caution", false], ["success", false], ["warning", true]]);
    const waiting = { status: "waitingApp" as const, wait: { reason: "groqBudget" as const, resumeAt: minute(100) } };
    expect([row({ status: "transcribing" }), row({ status: "summarizing" }), row({ status: "waitingApp" }), row(waiting)].map(({ detail }) => detail)).toEqual(["meeting.dock.summarizing", "meeting.dock.summarizing", "meeting.dock.waitingApp", "meeting.dock.groqWait"]);
    for (const [health, tone] of [["stalled", "caution"], ["silent", "warning"]] as const) expect(dockMeeting({ meeting: meeting() }, { settings, now, live: { ...LIVE, health } }).tone).toBe(tone);
    expect(row({}, false, planned("n", 60))).toMatchObject({ titleTimer: "30:00", needsDetailLine: true, buttons: [{ role: "keepRecording" }, { role: "switchRecording", isProminent: true }] });
  });

  // parity: P17-120, P17-121, P17-122
  it("offers to record inside the window only, and to prepare the briefing before it", () => {
    const at = (minutes: number, more: Partial<MeetingSummary> = {}) => ({ status: "planned" as const, event: { ...meeting().event!, start: minute(minutes) }, ...more });
    expect(roles(at(65))).toEqual(["prepareBriefing", "decline", "start*"]);
    expect(roles(at(75))).toEqual(["decline", "prepareBriefing*"]);
    expect(roles(at(65, { briefingItemId: "b" }))).toEqual(["briefing", "decline", "start*"]);
    expect(roles(at(75, { briefingFailure: { at: minute(1), reason: "x" } }))).toEqual(["decline", "prepareBriefing*"]);
    expect([canRecordNow(planned("a", 71), now), canRecordNow(planned("a", 70), now), canRecordNow(planned("a", 0), now)]).toEqual([false, true, false]);
    // Until its end, or an hour long where the calendar gives none.
    const ending = (end?: string) => planned("a", 0, { event: { ...meeting().event!, start: minute(0), ...(end === undefined ? { end: undefined } : { end }) } });
    expect([ending(minute(61)), ending(minute(60)), ending()].map((one) => canRecordNow(one, now))).toEqual([true, false, false]);
    expect(canRecordNow(ending(), now - 1)).toBe(true);
    expect([row(at(65)), row(at(60)), row(at(59)), row(at(75, { briefingItemId: "b" }))].map(({ detail }) => detail)).toEqual(["meeting.dock.upcoming.offer", "meeting.dock.upcoming.now.offer", "meeting.dock.upcoming.now.offer", "meeting.dock.upcoming.briefing"]);
    expect([briefingState(planned("a", 65), { ...settings, briefingAuto: true }), briefingState(planned("a", 65), null), briefingState(planned("a", 65, { briefingWriting: { since: minute(1) } }), null)]).toEqual(["off", "off", "preparing"]);
  });

  // parity: P04-154, P04-155, P04-156, P17-130, P17-131
  it("follows a conversation's microphone and turn", () => {
    const talk = (mode: "pushToTalk" | "handsFree", more: Partial<MeetingSummary> = {}) => ({ meeting: meeting({ virtual: { personaName: "P", mode }, ...more }) });
    expect([dockMeeting(talk("pushToTalk"), { settings, now }), dockMeeting(talk("handsFree"), { settings, now })].map(({ tone, symbol }) => [tone, symbol])).toEqual([["neutral", "mic"], ["recording", "mic.fill"]]);
    const speaking = dockMeeting(talk("pushToTalk"), { settings, now, live: { ...LIVE, floor: "speaking" } });
    expect(speaking).toMatchObject({ tone: "neutral", symbol: "waveform", isSaid: true, keepsEnd: true, detail: "가격표는 언제 받을 수 있을까요?" });
    const says = (floor: NonNullable<typeof LIVE.floor>) => dockMeeting(talk("handsFree"), { settings, now, live: { ...LIVE, lines: [], floor } }).detail;
    expect((["preparing", "listening", "speaking", "thinking", "waitingForKey"] as const).map(says)).toEqual(["meeting.virtual.dock.preparing", "meeting.dock.listening", "meeting.virtual.dock.speaking", "meeting.virtual.dock.thinking", "meeting.virtual.dock.waitingForKey"]);
    expect((["transcribing", "waitingApp", "summarizing", "failed"] as const).map((status) => dockMeeting(talk("handsFree", { status }), { settings, now }).detail)).toEqual([...Array.from({ length: 3 }, () => "meeting.dock.summarizing"), "meeting.virtual.dock.failed"]);
    expect(dockMeeting(talk("handsFree", { status: "paused", virtual: { personaName: "P", mode: "handsFree", pausedBySilence: true } }), { settings, now })).toMatchObject({ tone: "caution", needsDetailLine: true, buttons: [{ role: "stop" }, { role: "resume", isProminent: true }] });
  });
});

describe("the card", () => {
  // parity: P17-144, P17-153
  it("has the Host's notes, decisions and actions, with a deleted Pickle told apart from a failure", () => {
    const detail = meetingDetail();
    const act = (more: object) => ({ ...detail.actions[0]!, ...more });
    const card = meetingCard(detail, { ...input, pickleTitle: (id) => (id === "known" ? "Prices" : undefined), detail: { ...detail, actions: [act({ reason: "The Pickle was deleted." }), act({ reason: "disk full" }), act({ status: "done" }), act({ status: "done", pickleSessionId: "gone" }), act({ status: "running", pickleSessionId: "known" })] } });
    const phase = card!.phase as Extract<NonNullable<typeof card>["phase"], { kind: "done" }>;
    expect(phase.summary).toContain("- 가격표를 먼저 보내요");
    expect(phase.actions.map(({ state }) => state)).toEqual([{ kind: "pickleDeleted" }, { kind: "failed", reason: "disk full" }, { kind: "doneWithoutPickle" }, { kind: "done" }, { kind: "running", pickleTitle: "Prices" }]);
    expect(card!.attendees).toEqual(["마야"]);
    expect([meetingCard(detail, input), meetingCard(meeting({ status: "failed" }), input)]).toEqual([undefined, undefined]);
  });

  // parity: P17-153
  it("of a finished conversation says with whom, how long, and what they thought of it", () => {
    const conversation = (durationMs: number, notes?: object) => {
      const detail = meetingDetail({ durationMs, virtual: { personaName: "P", mode: "handsFree" } });
      return (meetingCard(detail, { ...input, detail: { ...detail, notes: notes && { ...detail.notes!, ...notes } } as typeof detail })!.phase as { conversation?: object }).conversation;
    };
    expect(conversation(90_000, { feedback: "Ask sooner." })).toEqual({ personaName: "P", minutes: 2, feedback: "Ask sooner.", hasNotes: true, isContinuing: false });
    expect([conversation(5_000, { feedback: " " }), conversation(0)]).toEqual([{ personaName: "P", minutes: 1, hasNotes: true, isContinuing: false }, { personaName: "P", minutes: 0, hasNotes: false, isContinuing: false }]);
  });

  // parity: P17-138, P17-140
  it("before a recording says when and with whom; during one it asks about the next meeting", () => {
    const soon = planned("p", 60, { event: { ...meeting().event!, start: new Date(now + 5.2 * 60_000).toISOString(), attendees: [{ name: "Maya" }, { name: "", email: "h@x.io" }, { name: "" }] } });
    expect(meetingCard(soon, { ...input, briefingBody: "One" })).toMatchObject({ attendees: ["Maya", "h@x.io"], phase: { kind: "upcoming", minutes: 6, canRecordNow: true, briefingBody: "One", autoRecord: false } });
    expect(meetingCard(meeting(), { ...input, next: soon })!.next).toEqual({ id: "p", title: soon.title });
  });

  // parity: P17-043
  it("puts each promise under the line closest to it, and those whose line scrolled away apart", () => {
    const lines = Array.from({ length: 10 }, (_, index) => ({ id: `${index}`, text: `line ${index}`, isFinal: true, atMs: index * 10_000 }));
    const phase = (promises: [number, string][], shown = lines) => meetingCard(meeting({ liveCandidates: promises.map(([atMs, title]) => ({ atMs, title })) }), { ...input, live: { ...LIVE, lines: shown } })!.phase as Extract<NonNullable<ReturnType<typeof meetingCard>>["phase"], { kind: "live" }>;
    const { lines: shown, strayCandidates } = phase([[10_000, "old"], [95_000, "new"], [75_000, "tie"]]);
    expect(shown.filter(({ candidates }) => candidates).map(({ id, candidates }) => [id, candidates])).toEqual([["7", ["tie"]], ["9", ["new"]]]);
    expect(strayCandidates).toEqual(["old"]);
    expect(phase([[1, "a"], [2, "b"]], []).strayCandidates).toEqual(["a", "b"]);
  });

  // parity: P17-143
  it("says how far Groq came only when it is known and something is left", () => {
    const waiting = meeting({ status: "waitingApp", transcriber: "groq:whisper", durationMs: 30 * 60_000, wait: { reason: "groqBudget", resumeAt: minute(100) } });
    const kind = (groqFinishedMs?: number) => meetingCard(waiting, { ...input, groqFinishedMs })!.phase;
    expect(kind(20 * 60_000)).toEqual({ kind: "groqWait", savedMinutes: 30, doneMinutes: 20, remainingMinutes: 10, resumeAt: minute(100) });
    expect([kind(), kind(30 * 60_000), kind(59_000)].map((phase) => phase.kind)).toEqual(["summarizing", "summarizing", "summarizing"]);
  });

  it("shows live words only of a recorder on this computer, and when Groq took the recording", () => {
    expect([undefined, LIVE, { ...LIVE, health: "unavailable" as const }].map((live) => meetingCard(meeting(), { ...input, live })!.phase.kind)).toEqual(["liveUnavailable", "live", "liveUnavailable"]);
    const run = { id: "r", meetingId: "m", transcriber: "groq:whisper", state: "running" as const, createdAt: minute(58) };
    expect(meetingCard(meeting({ status: "transcribing", transcriber: "groq:whisper", durationMs: 25 * 60_000 }), { ...input, detail: meetingDetail({ runs: [run] }) })!.phase).toEqual({ kind: "summarizing", savedMinutes: 25, transcriber: "groq", stage: "transcribing", groqStartedAt: minute(58) });
  });
});
