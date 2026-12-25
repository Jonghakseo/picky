import { describe, expect, it } from "vitest";
import type { MeetingSummary } from "@src/domain/meeting";
import { LIVE, meeting, meetingDetail, MEETING_SETTINGS as settings, minute } from "../testing/panels";
import { briefingState, canRecordNow, dockChoice, dockMeeting, meetingCard, NO_MEMORY, remember, withId } from "./meeting-rules";

const now = Date.parse(minute(60));
const planned = (id: string, at: number, more: Partial<MeetingSummary> = {}) => meeting({ id, status: "planned", event: { ...meeting().event!, start: minute(at) }, ...more });
const pick = (meetings: MeetingSummary[], memory = NO_MEMORY, openId?: string) => dockChoice(meetings, memory, { settings, openId, now });
const input = { settings, isContinuing: false, pickleTitle: () => undefined, now };

describe("the meeting the dock shows", () => {
  // parity: P04-149
  it("is the one that records, then one about to start, then what earlier ones came to", () => {
    const [soon, late, busy] = [planned("soon", 65), planned("late", 75), meeting({ id: "busy", status: "summarizing" })];
    expect(pick([busy, late, soon])?.meeting.id).toBe("soon");
    expect(pick([busy, late])?.meeting.id).toBe("busy");
    expect(pick([busy, soon], withId(NO_MEMORY, "dismissed", "soon"))?.meeting.id).toBe("busy");
    // The next one's time comes while this one records: the row asks, once, and never during a conversation.
    const recording = meeting();
    expect([pick([recording, soon])?.next, pick([recording, planned("due", 60)])?.next?.id]).toEqual([undefined, "due"]);
    expect(pick([recording, planned("due", 60)], withId(NO_MEMORY, "declined", "due"))?.next).toBeUndefined();
    expect(pick([meeting({ virtual: { personaName: "P", mode: "pushToTalk" } }), planned("due", 60)])?.next).toBeUndefined();
  });

  it("brings back notes and failures only of meetings seen at work, until they were read", () => {
    const [ready, failed] = [meeting({ status: "ready", notesUnread: true, hasNotes: true }), meeting({ status: "failed" })];
    expect([pick([ready]), pick([failed])]).toEqual([undefined, undefined]);
    const seen = remember(NO_MEMORY, [meeting()]);
    expect([pick([ready], seen)?.meeting.id, pick([failed], seen)?.meeting.id, pick([failed], withId(seen, "openedFailures", "m"))]).toEqual(["m", "m", undefined]);
    const read = { ...ready, notesUnread: false };
    expect([pick([read], seen), pick([read], seen, "m")?.meeting.id]).toEqual([undefined, "m"]);
    // Notes written again belong to a meeting the user looks at in the Hub. A continued conversation's do come back.
    expect(remember(seen, [meeting({ status: "summarizing", hasNotes: true })]).observed.size).toBe(0);
    const talk = meeting({ hasNotes: true, virtual: { personaName: "P", mode: "handsFree" } });
    const talked = remember(NO_MEMORY, [talk]);
    expect(pick([{ ...talk, status: "ready", notesUnread: false }], talked)?.meeting.id).toBe("m");
  });
});

describe("the dock's row", () => {
  const row = (more: Partial<MeetingSummary>, live = false, next?: MeetingSummary) => dockMeeting({ meeting: meeting(more), ...(next ? { next } : {}) }, { settings, now, ...(live ? { live: LIVE } : {}) });
  const roles = (more: Partial<MeetingSummary>) => row(more).buttons?.map(({ role, isProminent }) => (isProminent ? `${role}*` : role)) ?? [];

  // parity: P04-144, P04-145, P04-147, P04-148, P04-153
  it("says where the meeting is", () => {
    expect(row({}, true)).toMatchObject({ tone: "recording", timer: "23:41", keepsEnd: true, detail: "오늘 안에 보내 드릴게요" });
    expect(row({ startedAt: minute(-3) }).compactTimer).toBe("1:03:00");
    expect([row({ status: "paused" }), row({ status: "waitingApp" }), row({ status: "ready" }), row({ status: "failed" })].map(({ tone, needsDetailLine }) => [tone, needsDetailLine === true])).toEqual([["neutral", false], ["caution", false], ["success", false], ["warning", true]]);
    for (const [health, tone] of [["stalled", "caution"], ["silent", "warning"]] as const) expect(dockMeeting({ meeting: meeting() }, { settings, now, live: { ...LIVE, health } }).tone).toBe(tone);
    expect(row({}, false, planned("n", 60))).toMatchObject({ titleTimer: "30:00", needsDetailLine: true, buttons: [{ role: "keepRecording" }, { role: "switchRecording", isProminent: true }] });
  });

  it("offers to record inside the window only, and to prepare the briefing before it", () => {
    const at = (minutes: number, more: Partial<MeetingSummary> = {}) => ({ status: "planned" as const, event: { ...meeting().event!, start: minute(minutes) }, ...more });
    expect(roles(at(65))).toEqual(["prepareBriefing", "decline", "start*"]);
    expect(roles(at(75))).toEqual(["decline", "prepareBriefing*"]);
    expect(roles(at(65, { briefingItemId: "b" }))).toEqual(["briefing", "decline", "start*"]);
    expect(roles(at(75, { briefingFailure: { at: minute(1), reason: "x" } }))).toEqual(["decline", "prepareBriefing*"]);
    expect([canRecordNow(planned("a", 71), now), canRecordNow(planned("a", 70), now), canRecordNow(planned("a", 0), now)]).toEqual([false, true, false]);
    expect([briefingState(planned("a", 65), { ...settings, briefingAuto: true }), briefingState(planned("a", 65), null), briefingState(planned("a", 65, { briefingWriting: { since: minute(1) } }), null)]).toEqual(["off", "off", "preparing"]);
  });

  // parity: P04-154, P04-155, P04-156
  it("follows a conversation's microphone and turn", () => {
    const talk = (mode: "pushToTalk" | "handsFree", more: Partial<MeetingSummary> = {}) => ({ meeting: meeting({ virtual: { personaName: "P", mode }, ...more }) });
    expect([dockMeeting(talk("pushToTalk"), { settings, now }), dockMeeting(talk("handsFree"), { settings, now })].map(({ tone, symbol }) => [tone, symbol])).toEqual([["neutral", "mic"], ["recording", "mic.fill"]]);
    const speaking = dockMeeting(talk("pushToTalk"), { settings, now, live: { ...LIVE, floor: "speaking" } });
    expect(speaking).toMatchObject({ tone: "neutral", symbol: "waveform", isSaid: true, keepsEnd: true, detail: "가격표는 언제 받을 수 있을까요?" });
    expect(dockMeeting(talk("handsFree", { status: "paused", virtual: { personaName: "P", mode: "handsFree", pausedBySilence: true } }), { settings, now })).toMatchObject({ tone: "caution", needsDetailLine: true, buttons: [{ role: "stop" }, { role: "resume", isProminent: true }] });
  });
});

describe("the card", () => {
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

  it("shows live words only of a recorder on this computer, and when Groq took the recording", () => {
    expect([meetingCard(meeting(), input)!.phase.kind, meetingCard(meeting(), { ...input, live: LIVE })!.phase.kind]).toEqual(["liveUnavailable", "live"]);
    const run = { id: "r", meetingId: "m", transcriber: "groq:whisper", state: "running" as const, createdAt: minute(58) };
    expect(meetingCard(meeting({ status: "transcribing", transcriber: "groq:whisper", durationMs: 25 * 60_000 }), { ...input, detail: meetingDetail({ runs: [run] }) })!.phase).toEqual({ kind: "summarizing", savedMinutes: 25, transcriber: "groq", stage: "transcribing", groqStartedAt: minute(58) });
  });
});
