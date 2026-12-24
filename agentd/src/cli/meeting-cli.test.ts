import { resolve } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildMeetingActionAddCommand,
  buildMeetingActionEditCommand,
  buildMeetingAutoRecordCommand,
  buildMeetingSeriesCommand,
  buildMeetingBriefCommand,
  buildMeetingCalendarCommand,
  buildMeetingContextCommand,
  buildMeetingSpeakerCommand,
  buildMeetingDeleteCommand,
  buildMeetingEditCommand,
  buildMeetingHandoffCommand,
  buildMeetingImportCommand,
  buildMeetingLinkCommand,
  buildMeetingListCommand,
  buildMeetingPlanCommand,
  buildMeetingRecordStartCommand,
  buildMeetingSettingsCommand,
  buildMeetingTranscriptCommand,
  describeCalendarEvents,
  describeMeeting,
  MeetingCliInputError,
  parseBriefLead,
  parseMeetingAttendee,
  parseMeetingTranscriber,
  registerMeetingCommands,
  buildMeetingMaterialAddCommand,
  buildMeetingMaterialTextCommand,
  describeMeetingMaterial,
} from "./meeting-cli.js";
import { MeetingCommandSchema } from "../host/meeting-protocol.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { MeetingSummary } from "../domain/meeting.js";

// Local wall-clock time, so the tests hold in any time zone. The partner call below already ended: meetings are linked afterwards.
const NOW = new Date(2026, 10, 4, 15, 40, 0, 0);
const local = (hours: number, minutes: number) => new Date(2026, 10, 4, hours, minutes).toISOString();
const CALLER = { bindingId: "b", sessionId: "picky", piSessionId: "p", generation: 0 };
const context = { cwd: "/work", now: NOW };

describe("picky meeting-link", () => {
  it("links the meeting that just ended to a Google calendar event with the calendar's values", () => {
    const frame = buildMeetingLinkCommand(
      "latest",
      { event: "google:abc123", title: "Partner call", at: "15:00", end: "15:30", attendee: ["Jiwon Kim <jiwon@example.com>", "Min"] },
      NOW,
    );
    expect(frame).toEqual({
      type: "linkMeetingEvent",
      meetingId: "latest",
      event: {
        title: "Partner call",
        start: local(15, 0),
        end: local(15, 30),
        attendees: [{ name: "Jiwon Kim", email: "jiwon@example.com" }, { name: "Min" }],
        origin: "google",
        ref: "google:abc123",
      },
    });
    expect(MeetingCommandSchema.safeParse({ id: "c1", protocolVersion: PROTOCOL_VERSION, ...frame }).success).toBe(true);
  });

  it("links only a Google calendar event: values read from elsewhere are refused", () => {
    expect(() => buildMeetingLinkCommand("m_1", { title: "Partner call", at: "15:00" }, NOW)).toThrow(/Google calendar/);
    expect(MeetingCommandSchema.safeParse({
      id: "c1", protocolVersion: PROTOCOL_VERSION, type: "linkMeetingEvent", meetingId: "m_1",
      event: { title: "Partner call", start: local(15, 0), attendees: [], origin: "screen" },
    }).success).toBe(false);
  });

  it("explains that the title and start are needed, and rejects an end before the start", () => {
    expect(() => buildMeetingLinkCommand("m_1", { event: "google:abc" }, NOW)).toThrow(/title/);
    expect(() => buildMeetingLinkCommand("m_1", { event: "google:abc", title: "x" }, NOW)).toThrow(/start time/);
    expect(() => buildMeetingLinkCommand("m_1", { event: "google:abc", title: "x", at: "15:00", end: "14:00" }, NOW)).toThrow(MeetingCliInputError);
    expect(() => buildMeetingLinkCommand("m_1", { title: "x", at: "15:00", event: "calendar-7" }, NOW)).toThrow(/google:<eventId>/);
  });
});

describe("picky meeting-plan", () => {
  it("plans an upcoming meeting and refuses a start that already passed", () => {
    expect(buildMeetingPlanCommand("Design review", { event: "google:dr1", at: "16:00", attendee: ["Sol"] }, NOW)).toEqual({
      type: "planMeeting",
      event: { title: "Design review", start: local(16, 0), attendees: [{ name: "Sol" }], origin: "google", ref: "google:dr1" },
    });
    expect(() => buildMeetingPlanCommand("Design review", { event: "google:dr1", at: "15:00" }, NOW)).toThrow(MeetingCliInputError);
    expect(() => buildMeetingPlanCommand("Design review", { at: "16:00" }, NOW)).toThrow(/Google calendar/);
  });
});

describe("picky meeting-list", () => {
  it("turns --since into the time that long ago", () => {
    expect(buildMeetingListCommand({ since: "3h" }, NOW)).toEqual({ type: "listMeetings", since: local(12, 40) });
    expect(buildMeetingListCommand({ since: "90m", imported: true, limit: "5" }, NOW)).toEqual({ type: "listMeetings", since: local(14, 10), imported: true, limit: 5 });
    expect(buildMeetingListCommand({ since: "2d" }, NOW)).toEqual({ type: "listMeetings", since: new Date(2026, 10, 2, 15, 40).toISOString() });
  });

  it("rejects a malformed or empty --since and conflicting filters", () => {
    for (const since of ["", "soon", "3", "0m", "-1h"]) expect(() => buildMeetingListCommand({ since }, NOW), since).toThrow(MeetingCliInputError);
    expect(() => buildMeetingListCommand({ upcoming: true, imported: true }, NOW)).toThrow(MeetingCliInputError);
  });
});

describe("picky meeting-record-start", () => {
  it("sends --switch and the caller context, so the Host can refuse a recording asked for from the phone", () => {
    expect(buildMeetingRecordStartCommand({ title: "Sync", switch: true }, { ...context, callerContext: CALLER })).toEqual({
      type: "startMeetingRecording",
      title: "Sync",
      switchRecording: true,
      callerContext: CALLER,
    });
  });

  it("records a planned meeting by id", () => {
    expect(buildMeetingRecordStartCommand({ meeting: "m_9" }, context)).toEqual({ type: "startMeetingRecording", meetingId: "m_9" });
  });

  it("does not guess an event from --end or --attendee alone", () => {
    expect(() => buildMeetingRecordStartCommand({ attendee: ["Sol"] }, context)).toThrow(MeetingCliInputError);
  });
});

describe("picky meeting-import", () => {
  it("resolves the file against the working folder and normalizes the transcriber", () => {
    expect(buildMeetingImportCommand("rec/call.m4a", { title: "Call", at: "14:00", transcriber: "groq" }, context)).toEqual({
      type: "importMeeting",
      path: resolve("/work/rec/call.m4a"),
      title: "Call",
      at: local(14, 0),
      transcriber: "groq:whisper-large-v3-turbo",
    });
  });
});

describe("picky meeting-edit and actions", () => {
  it("needs something to change, and sends the attendees as the new full list", () => {
    expect(() => buildMeetingEditCommand("m_1", {}, NOW)).toThrow(MeetingCliInputError);
    expect(buildMeetingEditCommand("m_1", { title: "New", attendee: ["A <a@x.io>"] }, NOW)).toEqual({
      type: "editMeeting", meetingId: "m_1", title: "New", attendees: [{ name: "A", email: "a@x.io" }],
    });
    expect(buildMeetingEditCommand("m_1", { clearAttendees: true }, NOW)).toEqual({ type: "editMeeting", meetingId: "m_1", attendees: [] });
  });

  it("sends --speakers as the number of voices, and auto as 0", () => {
    expect(buildMeetingEditCommand("m_1", { speakers: "4" }, NOW)).toEqual({ type: "editMeeting", meetingId: "m_1", speakerCount: 4 });
    expect(buildMeetingEditCommand("m_1", { speakers: "auto" }, NOW)).toEqual({ type: "editMeeting", meetingId: "m_1", speakerCount: 0 });
    for (const bad of ["0", "21", "2.5", "many"]) expect(() => buildMeetingEditCommand("m_1", { speakers: bad }, NOW)).toThrow(MeetingCliInputError);
  });

  it("sends --location as the meeting's place, and an empty one to clear it", () => {
    expect(buildMeetingEditCommand("m_1", { location: " 3층 회의실 " }, NOW)).toEqual({ type: "editMeeting", meetingId: "m_1", location: "3층 회의실" });
    expect(buildMeetingEditCommand("m_1", { location: "" }, NOW)).toEqual({ type: "editMeeting", meetingId: "m_1", location: "" });
  });

  it("moves a meeting's start with --at, for an import whose file dates were wrong", () => {
    expect(buildMeetingEditCommand("m_1", { at: "14:00" }, NOW)).toEqual({ type: "editMeeting", meetingId: "m_1", startedAt: local(14, 0) });
  });

  it("reads --at as a position in the recording", () => {
    expect(buildMeetingActionAddCommand("m_1", "Send the quote", { at: "04:12" })).toEqual({
      type: "addMeetingAction", meetingId: "m_1", title: "Send the quote", evidenceMs: 252_000,
    });
    expect(() => buildMeetingActionAddCommand("m_1", "x", { at: "4m" })).toThrow(MeetingCliInputError);
  });

  it("reads --owner as me, unknown, other, or a person's name, and the old --kind as the user's own", () => {
    expect(buildMeetingActionAddCommand("m_1", "x", { owner: "ME" })).toMatchObject({ owner: "me" });
    expect(buildMeetingActionAddCommand("m_1", "x", { owner: "unknown" })).toMatchObject({ owner: "unknown" });
    expect(buildMeetingActionAddCommand("m_1", "x", { owner: " kuanyu.chen " })).toMatchObject({ owner: "other", ownerName: "kuanyu.chen" });
    expect(buildMeetingActionEditCommand("m_1", "2", { kind: "draft" })).toEqual({ type: "editMeetingAction", meetingId: "m_1", number: 2, owner: "me" });
    expect(() => buildMeetingActionAddCommand("m_1", "x", { owner: " " })).toThrow(MeetingCliInputError);
    expect(() => buildMeetingActionAddCommand("m_1", "x", { kind: "later" })).toThrow(MeetingCliInputError);
  });

  it("limits a transcript to the asked span", () => {
    expect(buildMeetingTranscriptCommand("latest", { from: "04:00", to: "1:06:00", run: "run-2" })).toEqual({
      type: "getMeetingTranscript", meetingId: "latest", runId: "run-2", fromMs: 240_000, toMs: 3_960_000,
    });
    expect(() => buildMeetingTranscriptCommand("latest", { from: "06:00", to: "04:00" })).toThrow(MeetingCliInputError);
  });

  it("starts a pasted picky://meeting link with a position there, unless --from says otherwise", () => {
    expect(buildMeetingTranscriptCommand("picky://meeting/m_1?t=12:30", {})).toMatchObject({ meetingId: "picky://meeting/m_1?t=12:30", fromMs: 750_000 });
    expect(buildMeetingTranscriptCommand("picky://meeting/m_1?t=12:30", { from: "01:00" })).toMatchObject({ fromMs: 60_000 });
    expect(buildMeetingTranscriptCommand("picky://meeting/m_1", {})).not.toHaveProperty("fromMs");
  });
});

describe("picky meeting-handoff", () => {
  it("makes one Pickle per action unless --group, drops repeated numbers, and resolves --cwd", () => {
    expect(buildMeetingHandoffCommand("latest", ["1", "3", "1"], { cwd: "partner" }, { ...context, callerContext: CALLER })).toEqual({
      type: "handOffMeetingActions", meetingId: "latest", numbers: [1, 3], mode: "each", cwd: resolve("/work/partner"), callerContext: CALLER,
    });
    expect(buildMeetingHandoffCommand("latest", ["2"], { group: true }, context)).toMatchObject({ mode: "group" });
  });

  it("rejects both modes at once and a bad action number", () => {
    expect(() => buildMeetingHandoffCommand("latest", ["1"], { each: true, group: true }, context)).toThrow(MeetingCliInputError);
    expect(() => buildMeetingHandoffCommand("latest", ["first"], {}, context)).toThrow(MeetingCliInputError);
    expect(() => buildMeetingHandoffCommand("latest", ["0"], {}, context)).toThrow(MeetingCliInputError);
  });
});

describe("destructive meeting commands", () => {
  it("send nothing without --yes", () => {
    expect(() => buildMeetingDeleteCommand("deleteMeeting", "m_1", {})).toThrow(/--yes/);
    expect(() => buildMeetingDeleteCommand("deleteMeetingAudio", "m_1", {})).toThrow(/--yes/);
    expect(buildMeetingDeleteCommand("deleteMeeting", "m_1", { yes: true })).toEqual({ type: "deleteMeeting", meetingId: "m_1" });
  });
});

describe("meeting arguments", () => {
  it("accepts apple, groq with its default model, and groq:<model> only", () => {
    expect(parseMeetingTranscriber("Apple")).toBe("apple");
    expect(parseMeetingTranscriber("groq:whisper-large-v3")).toBe("groq:whisper-large-v3");
    expect(() => parseMeetingTranscriber("whisper")).toThrow(MeetingCliInputError);
  });

  it("reads an attendee with or without an email", () => {
    expect(parseMeetingAttendee("김지원 <jiwon@example.com>")).toEqual({ name: "김지원", email: "jiwon@example.com" });
    expect(parseMeetingAttendee("김지원")).toEqual({ name: "김지원" });
    expect(() => parseMeetingAttendee("<a@b.c>")).toThrow(MeetingCliInputError);
  });
});

describe("meeting commands end to end (argv to Host frame and output)", () => {
  const summary: MeetingSummary = {
    id: "m_7f2", title: "Partner call", source: "recorded", status: "ready", startedAt: local(14, 58), durationMs: 33 * 60_000, interrupted: false,
    attendees: [], actionCounts: { total: 3, open: 2, handing: 0, running: 0, done: 1 }, bytes: 1, autoRecord: false, notesUnread: false, hasNotes: true, liveCandidates: [], createdAt: local(14, 58), updatedAt: local(15, 31),
  };

  afterEach(() => vi.restoreAllMocks());

  async function runCli(argv: string[], answer: Record<string, unknown> = {}) {
    const frames: Array<{ type: string; [key: string]: unknown }> = [];
    const failures: Array<{ message: string; code: number }> = [];
    const out: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => (out.push(String(chunk)), true));
    const program = new Command().exitOverride();
    registerMeetingCommands(program, {
      send: async (frame, match) => {
        // Whatever the CLI sends must be a command the Host's schema accepts.
        expect(MeetingCommandSchema.safeParse({ id: "c1", protocolVersion: PROTOCOL_VERSION, ...frame }).success, JSON.stringify(frame)).toBe(true);
        frames.push(frame);
        const result = match({ id: "e1", protocolVersion: PROTOCOL_VERSION, timestamp: NOW.toISOString(), type: "meetingCommandResult", commandId: "c1", ...answer }, "c1");
        if (!result) throw new Error("the answer was not a meetingCommandResult");
        return result;
      },
      run: async (action) => action(),
      fail: (message, code) => {
        failures.push({ message, code });
        throw new Error(`exit ${code}`);
      },
    });
    const error = await program.parseAsync(["node", "picky", ...argv]).then(() => undefined, (caught: Error) => caught);
    return { frames, failures, out: out.join(""), error };
  }

  it("lists meetings as one compact line each, and as JSON on request", async () => {
    const text = await runCli(["meeting-list", "--since", "6h"], { meetings: [summary] });
    expect(text.frames).toHaveLength(1);
    expect(text.frames[0]).toMatchObject({ type: "listMeetings" });
    expect(text.out.trim()).toBe(describeMeeting(summary));
    expect(text.out).toContain("m_7f2  ready");
    expect(text.out).toContain("33m  Partner call  [actions 2/3 open]");

    const json = await runCli(["meeting-list", "--json"], { meetings: [summary] });
    expect(JSON.parse(json.out)).toEqual({ schemaVersion: 1, meetings: [summary] });
  });

  it("sends the plan example and prints what was linked", async () => {
    const event = { title: "Partner call", start: local(15, 0), end: local(15, 30), attendees: [{ name: "김지원" }], origin: "google", ref: "google:pc1" };
    const run = await runCli(
      ["meeting-link", "latest", "--event", "google:pc1", "--title", "Partner call", "--at", "15:00", "--end", "15:30", "--attendee", "김지원"],
      { meeting: { ...summary, event, audio: [], folder: "/f", actions: [], runs: [] } },
    );
    expect(run.frames[0]).toMatchObject({ type: "linkMeetingEvent", meetingId: "latest", event: { title: "Partner call", attendees: [{ name: "김지원" }] } });
    expect(run.out).toContain("Meeting linked to Partner call");
    expect(run.out).toContain("(m_7f2)");
  });

  it("exits 64 and sends nothing for an input mistake", async () => {
    const run = await runCli(["meeting-delete", "m_7f2"]);
    expect(run.frames).toEqual([]);
    expect(run.failures[0]?.code).toBe(64);

    const bad = await runCli(["meeting-list", "--since", "yesterday"]);
    expect(bad.frames).toEqual([]);
    expect(bad.failures[0]?.code).toBe(64);
  });

  it("prints a transcript as [mm:ss] speaker lines", async () => {
    const run = await runCli(["meeting-transcript", "latest", "--from", "04:00"], {
      segments: [{ startMs: 252_000, endMs: 255_000, speaker: "them", text: "Can you send the quote?" }, { startMs: 260_000, endMs: 262_000, speaker: "me", text: "Yes." }],
    });
    expect(run.frames[0]).toEqual({ type: "getMeetingTranscript", meetingId: "latest", fromMs: 240_000 });
    expect(run.out).toBe("[04:12] them: Can you send the quote?\n[04:20] me: Yes.\n");
  });

  it("names a diarized voice by its number", async () => {
    const run = await runCli(["meeting-transcript", "latest"], {
      segments: [{ startMs: 252_000, endMs: 255_000, speaker: "them", voice: 2, text: "Can you send the quote?" }],
    });
    expect(run.out).toBe("[04:12] speaker-2: Can you send the quote?\n");
  });

  it("says when the same recording was imported before", async () => {
    const run = await runCli(["meeting-import", "/tmp/a.m4a"], { meeting: { ...summary, audio: [], folder: "/f", actions: [], runs: [] }, duplicate: true });
    expect(run.frames[0]).toEqual({ type: "importMeeting", path: resolve("/tmp/a.m4a") });
    expect(run.out).toBe("Already imported (m_7f2)\n");
  });

  it("adds one memo line with its position in the recording, and none when --at is not given", async () => {
    const detail = { ...summary, audio: [], folder: "/f", actions: [], runs: [] };
    const placed = await runCli(["meeting-memo", "latest", "Minji owns the budget", "--at", "12:30"], { meeting: detail });
    expect(placed.frames[0]).toEqual({ type: "addMeetingMemo", meetingId: "latest", text: "Minji owns the budget", atMs: 750_000 });
    expect(placed.out).toBe("Memo line added (m_7f2)\n");

    const plain = await runCli(["meeting-memo", "m_7f2", "Send the deck"], { meeting: detail });
    expect(plain.frames[0]).toEqual({ type: "addMeetingMemo", meetingId: "m_7f2", text: "Send the deck" });

    const bad = await runCli(["meeting-memo", "m_7f2", "x", "--at", "soon"]);
    expect(bad.frames).toEqual([]);
    expect(bad.failures[0]?.code).toBe(64);
    expect((await runCli(["meeting-memo", "m_7f2", "   "])).failures[0]?.code).toBe(64);
  });

  it("replaces the whole memo with meeting-memo-set, clears it with an empty text, and no longer removes memos one by one", async () => {
    const detail = { ...summary, audio: [], folder: "/f", actions: [], runs: [] };
    const set = await runCli(["meeting-memo-set", "latest", "--", "- [x] Deck\n# Plan"], { meeting: detail });
    expect(set.frames[0]).toEqual({ type: "setMeetingMemo", meetingId: "latest", text: "- [x] Deck\n# Plan" });
    expect(set.out).toBe("Memo saved (m_7f2)\n");
    expect(MeetingCommandSchema.safeParse({ id: "c1", protocolVersion: PROTOCOL_VERSION, ...set.frames[0] }).success).toBe(true);

    const cleared = await runCli(["meeting-memo-set", "m_7f2", ""], { meeting: detail });
    expect(cleared.frames[0]).toEqual({ type: "setMeetingMemo", meetingId: "m_7f2", text: "" });
    expect(cleared.out).toBe("Memo cleared (m_7f2)\n");

    const tooLong = await runCli(["meeting-memo-set", "m_7f2", "a".repeat(20_001)]);
    expect(tooLong.frames).toEqual([]);
    expect(tooLong.failures[0]?.code).toBe(64);

    const removed = await runCli(["meeting-memo-remove", "m_7f2", "memo-1a2b3c4d"]);
    expect(removed.frames).toEqual([]);
    expect(removed.error).toBeDefined();
  });

  it("shows a text-only meeting as such, with its memo document", async () => {
    const textOnly = {
      ...summary, source: "imported", textOnly: true, transcriber: "file", visibleRunId: "run-file-1", audio: [], folder: "/f", actions: [],
      runs: [{ id: "run-file-1", meetingId: "m_7f2", transcriber: "file", state: "done", createdAt: local(15, 0) }],
      memo: "- 12:30 Minji owns the budget\n- Deck by Friday",
    };
    const run = await runCli(["meeting-show", "latest"], { meeting: textOnly });
    expect(run.out).toContain("[imported text]");
    expect(run.out).toContain("text transcript: no audio");
    expect(run.out).toContain("memo:\n- 12:30 Minji owns the budget\n- Deck by Friday");
  });

  it("covers every step 1 command with a frame the Host's schema accepts", async () => {
    const commands: Array<[string[], string]> = [
      [["meeting-list", "--upcoming"], "listMeetings"],
      [["meeting-show", "latest"], "getMeeting"],
      [["meeting-search", "quote", "--meeting", "m_1"], "searchMeetings"],
      [["meeting-transcript", "m_1"], "getMeetingTranscript"],
      [["meeting-record-start", "--title", "Sync"], "startMeetingRecording"],
      [["meeting-record-pause"], "pauseMeetingRecording"],
      [["meeting-record-resume", "m_1"], "resumeMeetingRecording"],
      [["meeting-record-stop"], "stopMeetingRecording"],
      [["meeting-import", "a.m4a", "--event", "google:e1", "--title", "T", "--at", "2026-11-04 10:00"], "importMeeting"],
      [["meeting-link", "m_1", "--event", "google:e1", "--title", "T", "--at", "2026-11-04 10:00"], "linkMeetingEvent"],
      [["meeting-unlink", "m_1"], "unlinkMeetingEvent"],
      [["meeting-plan", "Review", "--event", "google:e2", "--at", "2099-01-01T10:00:00Z", "--end", "2099-01-01T10:30:00Z"], "planMeeting"],
      [["meeting-plan-cancel", "m_1"], "cancelPlannedMeeting"],
      [["meeting-edit", "m_1", "--title", "T"], "editMeeting"],
      [["meeting-edit", "m_1", "--at", "2026-11-04 16:00"], "editMeeting"],
      [["meeting-retranscribe", "m_1", "--transcriber", "groq:whisper-large-v3"], "retranscribeMeeting"],
      [["meeting-use-transcript", "m_1", "run-1"], "useMeetingTranscript"],
      [["meeting-summarize", "m_1"], "summarizeMeeting"],
      [["meeting-finish-apple", "m_1"], "finishMeetingTranscriptWithApple"],
      [["meeting-memo", "m_1", "Minji owns the budget", "--at", "12:30"], "addMeetingMemo"],
      [["meeting-memo-set", "m_1", "--", "- [x] Deck"], "setMeetingMemo"],
      [["meeting-actions", "m_1"], "listMeetingActions"],
      [["meeting-action-add", "m_1", "Call back"], "addMeetingAction"],
      [["meeting-action-edit", "m_1", "2", "--owner", "Minji"], "editMeetingAction"],
      [["meeting-action-edit", "m_1", "2", "--kind", "mine"], "editMeetingAction"],
      [["meeting-action-done", "m_1", "2", "--undo"], "setMeetingActionDone"],
      [["meeting-action-remove", "m_1", "2"], "removeMeetingAction"],
      [["meeting-handoff", "m_1", "1", "2", "--group"], "handOffMeetingActions"],
      [["meeting-delete", "m_1", "--yes"], "deleteMeeting"],
      [["meeting-audio-delete", "m_1", "--yes"], "deleteMeetingAudio"],
      [["meeting-settings"], "getMeetingSettings"],
      [["meeting-settings", "--transcriber", "apple"], "setMeetingSettings"],
      [["meeting-settings", "--calendar-sync", "off", "--briefings", "on", "--brief-lead", "20m", "--detect-calls", "off", "--live-candidates", "on"], "setMeetingSettings"],
      [["meeting-sync"], "syncMeetingCalendar"],
      [["meeting-brief", "m_1", "--at", "2099-01-01T09:50:00Z"], "writeMeetingBriefing"],
      [["meeting-auto-record", "m_1", "on"], "setMeetingAutoRecord"],
      [["meeting-series"], "listExcludedMeetingSeries"],
      [["meeting-series-exclude", "m_1"], "setMeetingSeriesExcluded"],
      [["meeting-series-exclude", "--series", "google:weekly", "--undo"], "setMeetingSeriesExcluded"],
    ];
    for (const [argv, type] of commands) {
      const run = await runCli(argv, { meeting: { ...summary, event: { title: "T", start: local(10, 0), attendees: [], origin: "manual" }, audio: [], folder: "/f", actions: [], runs: [] }, settings: { transcriber: "apple" } });
      expect(run.failures, argv.join(" ")).toEqual([]);
      expect(run.frames.map((frame) => frame.type), argv.join(" ")).toEqual([type]);
    }
  });
});

describe("meeting planning commands", () => {
  it("changes only the settings named, reading the briefing lead in minutes or hours and on/off in plain words", () => {
    expect(buildMeetingSettingsCommand({})).toEqual({ type: "getMeetingSettings" });
    expect(buildMeetingSettingsCommand({ calendarSync: "off", briefings: "on", briefLead: "20m", detectCalls: "no", liveCandidates: "true" })).toEqual({
      type: "setMeetingSettings", calendarSync: false, briefings: true, briefingLeadMinutes: 20, detectCalls: false, liveCandidates: true,
    });
    expect(buildMeetingSettingsCommand({ briefLead: "1h" })).toEqual({ type: "setMeetingSettings", briefingLeadMinutes: 60 });
    expect(buildMeetingSettingsCommand({ briefAuto: "on" })).toEqual({ type: "setMeetingSettings", briefingAuto: true });
    expect(parseBriefLead("15")).toBe(15);
    for (const bad of ["", "0m", "3h", "soon", "10x"]) expect(() => parseBriefLead(bad), bad).toThrow(MeetingCliInputError);
    expect(() => buildMeetingSettingsCommand({ briefings: "maybe" })).toThrow(MeetingCliInputError);
  });

  it("writes a briefing now, arriving at --at when given, and not in the past", () => {
    expect(buildMeetingBriefCommand("m_1", {}, NOW)).toEqual({ type: "writeMeetingBriefing", meetingId: "m_1" });
    expect(buildMeetingBriefCommand("m_1", { at: "2026-11-04 16:00" }, NOW)).toEqual({ type: "writeMeetingBriefing", meetingId: "m_1", deliverAt: local(16, 0) });
    expect(() => buildMeetingBriefCommand("m_1", { at: "2026-11-04 10:00" }, NOW)).toThrow(MeetingCliInputError);
    expect(buildMeetingBriefCommand("m_1", { wait: true }, NOW)).toEqual({ type: "writeMeetingBriefing", meetingId: "m_1", wait: true });
  });

  it("adds a material from a link or a text, and writes a material's text, within their length", () => {
    expect(buildMeetingMaterialAddCommand("m_1", "  https://www.notion.so/team/faq  ", {})).toEqual({ type: "addMeetingMaterial", meetingId: "m_1", content: "https://www.notion.so/team/faq" });
    expect(buildMeetingMaterialAddCommand("m_1", "갱신일 2027-01-15", { title: " 계약 조건 " })).toEqual({ type: "addMeetingMaterial", meetingId: "m_1", content: "갱신일 2027-01-15", title: "계약 조건" });
    expect(buildMeetingMaterialTextCommand("m_1", "mat_1", "할인율 10%", {})).toEqual({ type: "setMeetingMaterialText", meetingId: "m_1", materialId: "mat_1", text: "할인율 10%" });
    for (const bad of [() => buildMeetingMaterialAddCommand("m_1", "   ", {}), () => buildMeetingMaterialAddCommand("m_1", "가".repeat(8001), {}),
      () => buildMeetingMaterialAddCommand("m_1", "글", { title: "가".repeat(201) }), () => buildMeetingMaterialTextCommand("m_1", "mat_1", " ", {})]) {
      expect(bad).toThrow(MeetingCliInputError);
    }
  });

  it("prints a material with where it stands and where it came from, and its text only when asked", () => {
    const base = { createdAt: "2026-11-04T01:40:00.000Z", updatedAt: "2026-11-04T01:40:00.000Z" };
    const read = { ...base, id: "mat_1", origin: "memo" as const, url: "https://www.notion.so/team/faq", title: "FAQ", state: "read" as const, text: "- 30일 전 공지\n- 메일로", textBy: "picky" as const };
    expect(describeMeetingMaterial(read, { text: true })).toBe("mat_1  read  memo  FAQ  https://www.notion.so/team/faq\n    - 30일 전 공지\n    - 메일로");
    expect(describeMeetingMaterial(read, { text: false })).toBe("mat_1  read  memo  FAQ  https://www.notion.so/team/faq");
    expect(describeMeetingMaterial({ ...base, id: "mat_2", origin: "added", url: "https://docs.google.com/document/d/1Qx/edit", title: "docs.google.com/document/d/1Qx/edit", state: "failed", failure: "noAccess" }, { text: true }))
      .toBe("mat_2  failed (noAccess)  added  docs.google.com/document/d/1Qx/edit  https://docs.google.com/document/d/1Qx/edit");
    expect(describeMeetingMaterial({ ...base, id: "mat_3", origin: "added", title: "계약 조건", state: "read", text: "갱신일", textBy: "user" }, { text: false })).toBe("mat_3  read  added, text by the user  계약 조건");
  });

  it("carries what the user asks of a briefing, and the standing briefing instructions, within their length", () => {
    expect(buildMeetingBriefCommand("m_1", { note: "  이 스레드도 봐 줘 https://example.slack.com/archives/C1/p1  " }, NOW)).toEqual({
      type: "writeMeetingBriefing", meetingId: "m_1", note: "이 스레드도 봐 줘 https://example.slack.com/archives/C1/p1",
    });
    expect(() => buildMeetingBriefCommand("m_1", { note: "   " }, NOW)).toThrow(MeetingCliInputError);
    expect(() => buildMeetingBriefCommand("m_1", { note: "가".repeat(2001) }, NOW)).toThrow(MeetingCliInputError);

    expect(buildMeetingSettingsCommand({ briefInstructions: "주간 회의는 #growth 채널을 훑어 줘" })).toEqual({ type: "setMeetingSettings", briefingInstructions: "주간 회의는 #growth 채널을 훑어 줘" });
    // An empty text clears them: it is still a change to send.
    expect(buildMeetingSettingsCommand({ briefInstructions: "" })).toEqual({ type: "setMeetingSettings", briefingInstructions: "" });
    expect(() => buildMeetingSettingsCommand({ briefInstructions: "가".repeat(2001) })).toThrow(MeetingCliInputError);
  });

  it("names the caller on auto-record so the Host can refuse it from the phone, and takes on or off only", () => {
    expect(buildMeetingAutoRecordCommand("m_1", "on", { ...context, callerContext: CALLER })).toEqual({ type: "setMeetingAutoRecord", meetingId: "m_1", on: true, callerContext: CALLER });
    expect(buildMeetingAutoRecordCommand("m_1", "off", context)).toEqual({ type: "setMeetingAutoRecord", meetingId: "m_1", on: false });
    expect(() => buildMeetingAutoRecordCommand("m_1", "sometimes", context)).toThrow(MeetingCliInputError);
    expect(buildMeetingSeriesCommand("m_1", {})).toEqual({ type: "setMeetingSeriesExcluded", meetingId: "m_1", excluded: true });
    expect(buildMeetingSeriesCommand(undefined, { series: "google:weekly", undo: true })).toEqual({ type: "setMeetingSeriesExcluded", seriesRef: "google:weekly", excluded: false });
    expect(() => buildMeetingSeriesCommand(undefined, {})).toThrow(MeetingCliInputError);
    expect(() => buildMeetingSeriesCommand("m_1", { series: "google:weekly" })).toThrow(MeetingCliInputError);
    expect(() => buildMeetingSeriesCommand(undefined, { series: "weekly" })).toThrow(MeetingCliInputError);
  });

  describe("their output", () => {
    afterEach(() => vi.restoreAllMocks());

    async function run(argv: string[], answer: Record<string, unknown>): Promise<string> {
      const out: string[] = [];
      vi.spyOn(process.stdout, "write").mockImplementation((chunk) => (out.push(String(chunk)), true));
      const program = new Command().exitOverride();
      registerMeetingCommands(program, {
        send: async (_frame, match) => {
          const result = match({ id: "e1", protocolVersion: PROTOCOL_VERSION, timestamp: NOW.toISOString(), type: "meetingCommandResult", commandId: "c1", ...answer }, "c1");
          if (!result) throw new Error("the answer was not a meetingCommandResult");
          return result;
        },
        run: async (action) => action(),
        fail: (message) => { throw new Error(message); },
      });
      await program.parseAsync(["node", "picky", ...argv]);
      return out.join("");
    }

    const planned = {
      id: "m_9", title: "Kickoff", source: "planned", status: "planned", interrupted: false, autoRecord: true, briefingItemId: "inbox-1", liveCandidates: [],
      event: { title: "Kickoff", start: local(16, 0), attendees: [], origin: "google", ref: "google:abc" },
      actionCounts: { total: 0, open: 0, handing: 0, running: 0, done: 0 }, bytes: 0, createdAt: local(9, 0), updatedAt: local(9, 0),
    };

    it("says what the calendar sync did, or why it did nothing, and lists the upcoming meetings", async () => {
      const synced = await run(["meeting-sync"], { calendar: { state: "synced", created: 2, updated: 1, cancelled: 0 }, meetings: [planned] });
      expect(synced).toContain("Calendar synced: 2 planned, 1 updated, 0 cancelled");
      expect(synced).toContain("m_9  planned");
      expect(synced).toContain("[records on its own]");
      expect(await run(["meeting-sync"], { calendar: { state: "notConnected", created: 0, updated: 0, cancelled: 0 }, meetings: [] })).toBe("No calendar is connected, so nothing changed\n");
      expect(await run(["meeting-sync"], { calendar: { state: "off", created: 0, updated: 0, cancelled: 0 }, meetings: [] })).toContain("--calendar-sync on");
      expect(JSON.parse(await run(["meeting-sync", "--json"], { calendar: { state: "synced", created: 1, updated: 0, cancelled: 0 }, meetings: [] }))).toEqual({
        schemaVersion: 1, meetings: [], calendar: { state: "synced", created: 1, updated: 0, cancelled: 0 },
      });
    });

    it("emits the listed calendar events as JSON", async () => {
      const calendarEvents = { state: "listed", events: [
        { ref: "google:a", title: "치과", start: local(9, 0), allDay: false, status: "confirmed", attendees: [] },
      ] };
      expect(JSON.parse(await run(["meeting-calendar", "--json"], { calendarEvents }))).toEqual({ schemaVersion: 1, calendarEvents });
    });

    it("prints every setting, and the briefing it wrote", async () => {
      const settings = { transcriber: "apple", calendarSync: true, briefings: false, briefingLeadMinutes: 15, detectCalls: true, liveCandidates: false };
      expect(await run(["meeting-settings"], { settings })).toBe(
        "transcriber: apple\ncalendar-sync: on\nbriefings: off\nbrief-auto: off\nbrief-lead: 15m\nbrief-instructions: (none)\ndetect-calls: on\nlive-candidates: off\n",
      );
      expect(await run(["meeting-settings"], { settings: { ...settings, briefingInstructions: "주간 회의는 #growth 채널을 훑어 줘" } })).toContain("brief-instructions: 주간 회의는 #growth 채널을 훑어 줘\n");
      expect(await run(["meeting-brief", "m_9"], { meeting: { ...planned, audio: [], folder: "/f", actions: [], runs: [] } })).toBe("Briefing written (m_9, inbox item inbox-1)\n");
      expect(await run(["meeting-auto-record", "m_9", "on"], { meeting: { ...planned, audio: [], folder: "/f", actions: [], runs: [] } })).toBe("Will record on its own when it starts (m_9)\n");
    });
  });
});

describe("meeting-calendar", () => {
  it("reads a week from the start of today by default, takes days or times, and refuses a range the Host would", () => {
    expect(buildMeetingCalendarCommand({}, NOW)).toEqual({
      type: "listCalendarEvents", from: new Date(2026, 10, 4).toISOString(), to: new Date(2026, 10, 11).toISOString(),
    });
    const frame = buildMeetingCalendarCommand({ from: "2026-11-01", to: "2026-11-05 18:00" }, NOW);
    expect(frame).toEqual({ type: "listCalendarEvents", from: new Date(2026, 10, 1).toISOString(), to: new Date(2026, 10, 5, 18, 0).toISOString() });
    expect(MeetingCommandSchema.safeParse({ id: "c1", protocolVersion: PROTOCOL_VERSION, ...frame }).success).toBe(true);
    expect(() => buildMeetingCalendarCommand({ from: "2026-11-05", to: "2026-11-01" }, NOW)).toThrow(MeetingCliInputError);
    expect(() => buildMeetingCalendarCommand({ from: "2026-01-01", to: "2026-11-01" }, NOW)).toThrow(/62 days/);
    expect(() => buildMeetingCalendarCommand({ from: "2026-02-30" }, NOW)).toThrow(/no such day/);
  });

  it("prints one line per event and says when no calendar is connected", () => {
    expect(describeCalendarEvents({ state: "notConnected", events: [] })).toMatch(/No Google calendar/);
    const text = describeCalendarEvents({ state: "listed", events: [
      { ref: "google:a", title: "치과", start: local(9, 0), allDay: false, status: "confirmed", attendees: [] },
      { ref: "google:b", title: "디자인 리뷰", start: local(13, 0), allDay: false, status: "confirmed",
        attendees: [{ name: "나", self: true }, { name: "마야" }] },
    ] });
    expect(text.split("\n")).toEqual(["google:a  2026-11-04 09:00  치과", "google:b  2026-11-04 13:00  디자인 리뷰  with 마야"]);
  });
});

describe("meeting-context", () => {
  it("sets the text, clears with --clear, and refuses both or neither", () => {
    expect(buildMeetingContextCommand("m_1", " 마야(PM), Altos ", {})).toEqual({ type: "setMeetingContext", meetingId: "m_1", text: "마야(PM), Altos" });
    expect(buildMeetingContextCommand("m_1", undefined, { clear: true })).toEqual({ type: "setMeetingContext", meetingId: "m_1", text: "" });
    expect(() => buildMeetingContextCommand("m_1", "x", { clear: true })).toThrow(MeetingCliInputError);
    expect(() => buildMeetingContextCommand("m_1", undefined, {})).toThrow(MeetingCliInputError);
    expect(MeetingCommandSchema.safeParse({ id: "c1", protocolVersion: PROTOCOL_VERSION, ...buildMeetingContextCommand("m_1", "x", {}) }).success).toBe(true);
  });
});

describe("meeting-speaker", () => {
  it("names a voice by number or speaker-N, marks the user with --me, forgets with --clear, and takes exactly one of them", () => {
    expect(buildMeetingSpeakerCommand("latest", "speaker-2", " 김도키 ", {})).toEqual({ type: "setMeetingVoiceName", meetingId: "latest", voice: 2, name: "김도키" });
    expect(buildMeetingSpeakerCommand("m_1", "1", undefined, { me: true, run: "run-1" })).toEqual({ type: "setMeetingVoiceName", meetingId: "m_1", voice: 1, runId: "run-1", me: true });
    expect(buildMeetingSpeakerCommand("m_1", "3", undefined, { clear: true })).toEqual({ type: "setMeetingVoiceName", meetingId: "m_1", voice: 3, name: "" });
    expect(() => buildMeetingSpeakerCommand("m_1", "0", "x", {})).toThrow(MeetingCliInputError);
    expect(() => buildMeetingSpeakerCommand("m_1", "화자1", "x", {})).toThrow(MeetingCliInputError);
    expect(() => buildMeetingSpeakerCommand("m_1", "1", "x", { me: true })).toThrow(MeetingCliInputError);
    expect(() => buildMeetingSpeakerCommand("m_1", "1", undefined, {})).toThrow(MeetingCliInputError);
    expect(MeetingCommandSchema.safeParse({ id: "c1", protocolVersion: PROTOCOL_VERSION, ...buildMeetingSpeakerCommand("m_1", "1", undefined, { me: true }) }).success).toBe(true);
  });
});
