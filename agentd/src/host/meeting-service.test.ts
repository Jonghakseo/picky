/**
 * The Host's meetings through their command surface, on a real `picky.db` and real meeting folders: the invariants of the TLA+ models
 * (docs/meeting-mode-plan.md 4.7) by the names the models give them, then import, search, settings, and snapshots.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MeetingDetail, MeetingSummarizer, MeetingSummaryRequest, MeetingSummaryResult } from "../domain/meeting.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { InboxService } from "./inbox-service.js";
import { InboxStore } from "./inbox-store.js";
import { MeetingCommandSchema, type MeetingCommand } from "./meeting-protocol.js";
import {
  MeetingError,
  MeetingService,
  type MeetingCommandContext,
  type MeetingCommandResult,
  type MeetingsSnapshot,
  type MeetingWorkerClient,
} from "./meeting-service.js";
import { MeetingStore } from "./meeting-store.js";
import { PickyDatabase } from "./picky-db.js";

class FakeWorker implements MeetingWorkerClient {
  readonly events: Array<Record<string, unknown>> = [];
  sendWorkerEvent(event: Record<string, unknown>): void {
    this.events.push(event);
  }
  ofType(type: string): Array<Record<string, unknown>> {
    return this.events.filter((event) => event.type === type);
  }
  last(type: string): Record<string, unknown> {
    const found = this.ofType(type).at(-1);
    if (!found) throw new Error(`no ${type} event`);
    return found;
  }
}

/** A summarizer the test answers when it likes, like the primary taking its time. */
class FakeSummarizer implements MeetingSummarizer {
  readonly requests: MeetingSummaryRequest[] = [];
  private readonly waiting: Array<{ resolve: (result: MeetingSummaryResult) => void; reject: (error: Error) => void; signal: AbortSignal | undefined }> = [];
  summarize(request: MeetingSummaryRequest, signal?: AbortSignal): Promise<MeetingSummaryResult> {
    this.requests.push(request);
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject, signal }));
  }
  answer(result: MeetingSummaryResult): void {
    this.waiting.shift()?.resolve(result);
  }
  fail(message: string): void {
    this.waiting.shift()?.reject(new Error(message));
  }
}

/** Creates Pickles the way `PickleCreator` answers, or refuses, or holds the answer until released. */
class FakePickles {
  readonly created: Array<{ title: string; instructions: string; cwd: string }> = [];
  failWith: string | undefined;
  private gate: Promise<void> | undefined;
  private open: (() => void) | undefined;
  hold(): void {
    this.gate = new Promise((resolve) => { this.open = resolve; });
  }
  release(): void {
    this.open?.();
    this.gate = undefined;
  }
  defaultCwd(): string {
    return "/Users/me/work";
  }
  async create(request: { title: string; instructions: string; cwd: string }): Promise<{ sessionId: string }> {
    if (this.gate) await this.gate;
    if (this.failWith) throw new Error(this.failWith);
    this.created.push(request);
    return { sessionId: `session-${this.created.length}` };
  }
}

let root: string;
let database: PickyDatabase;
let inbox: InboxService;
let summarizer: FakeSummarizer;
let pickles: FakePickles;
let service: MeetingService;
let worker: FakeWorker;
/** Which folders exist for a hand-off; every folder does until a test says otherwise. */
let existingFolder: ((cwd: string) => boolean) | undefined;
let nowMs: number;
let counter: number;

function build(): MeetingService {
  return new MeetingService({
    store: new MeetingStore(database),
    rootDir: path.join(root, "Host", "meetings"),
    summarizer,
    mailbox: inbox,
    pickles,
    folderExists: (cwd) => existingFolder?.(cwd) ?? true,
    now: () => nowMs,
    checkIntervalMs: 5,
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-meetings-"));
  database = new PickyDatabase(path.join(root, "Host", "picky.db"));
  inbox = new InboxService({ store: new InboxStore(database), attachmentsDir: path.join(root, "Host", "inbox-attachments") });
  summarizer = new FakeSummarizer();
  pickles = new FakePickles();
  worker = new FakeWorker();
  existingFolder = undefined;
  nowMs = Date.parse("2026-11-05T10:00:00.000Z");
  counter = 0;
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
const meetingOf = async (result: Promise<MeetingCommandResult>): Promise<MeetingDetail> => (await result).meeting!;
const detail = async (meetingId: string): Promise<MeetingDetail> => meetingOf(call("getMeeting", { meetingId }));

async function recordingFile(): Promise<string> {
  counter += 1;
  const file = path.join(root, `recording-${counter}.m4a`);
  await writeFile(file, `audio bytes ${counter}`);
  return file;
}

async function importFile(fields: object = {}): Promise<MeetingDetail> {
  return meetingOf(call("importMeeting", { path: await recordingFile(), ...fields }));
}

/** The app finishes a capture it was asked to stop: the tracks are in `audio/` and reported. */
async function finishCapture(started: MeetingDetail): Promise<MeetingDetail> {
  const generation = worker.ofType("meetingCaptureRequested").filter((event) => event.meetingId === started.id).at(-1)!.generation as number;
  const system = path.join(started.folder, "audio", "system.m4a");
  const mic = path.join(started.folder, "audio", "mic.m4a");
  await writeFile(system, "system track");
  await writeFile(mic, "mic track");
  await asWorker("reportMeetingCapture", {
    meetingId: started.id, generation, state: "finished",
    files: [{ role: "system", path: system, bytes: 12, durationMs: 60_000 }, { role: "mic", path: mic, bytes: 9, durationMs: 60_000 }],
    startedAt: new Date(nowMs - 60_000).toISOString(), endedAt: new Date(nowMs).toISOString(),
  });
  return detail(started.id);
}

const SEGMENTS = [
  { startMs: 1_000, endMs: 5_000, speaker: "them", text: "다음 주까지 가격표를 보내드릴게요" },
  { startMs: 6_000, endMs: 9_000, speaker: "me", text: "네, 그럼 계약서는 제가 정리할게요" },
];

/** The app answers the open transcription request. */
async function submitTranscript(meetingId: string, segments: unknown[] = SEGMENTS): Promise<void> {
  const request = worker.ofType("meetingTranscriptionRequested").filter((event) => event.meetingId === meetingId).at(-1)!;
  await asWorker("submitMeetingTranscript", { meetingId, generation: request.generation, runId: request.runId, durationMs: 60_000, sentSeconds: 60, segments });
}

async function untilStatus(meetingId: string, status: string): Promise<MeetingDetail> {
  await expect.poll(async () => (await detail(meetingId)).status).toBe(status);
  return detail(meetingId);
}

const NOTES: MeetingSummaryResult = {
  summary: "가격표와 계약서 일정을 맞췄어요.",
  decisions: ["다음 주 화요일에 다시 만난다"],
  actions: [
    { title: "가격표 보내기", owner: "other", ownerName: "민지", evidenceMs: 1_000, quote: "가격표를 보내드릴게요" },
    { title: "계약서 정리", owner: "me", evidenceMs: 6_000, quote: "계약서는 제가 정리할게요" },
    { title: "회의록 공유", owner: "unknown" },
  ],
};

/** An imported meeting taken through transcription and the summary to `ready`. */
async function readyMeeting(result: MeetingSummaryResult = NOTES, fields: object = {}): Promise<MeetingDetail> {
  service.attachWorker(worker);
  const asked = summarizer.requests.length;
  const meeting = await importFile(fields);
  await expect.poll(() => worker.ofType("meetingTranscriptionRequested").some((event) => event.meetingId === meeting.id)).toBe(true);
  await submitTranscript(meeting.id);
  await expect.poll(() => summarizer.requests.length).toBeGreaterThan(asked);
  summarizer.answer(result);
  return untilStatus(meeting.id, "ready");
}

describe("RecordingIsCaptured", () => {
  it("refuses to record without the app, and records nothing", async () => {
    expect(await code(call("startMeetingRecording", { title: "주간 회의" }))).toBe("meetingNoWorker");
    expect((await call("listMeetings")).meetings).toEqual([]);
  });

  it("asks the app to capture into the meeting's folder, and the meeting is recording from then on", async () => {
    service.attachWorker(worker);
    const meeting = await meetingOf(call("startMeetingRecording", { title: "주간 회의" }));

    expect(meeting).toMatchObject({ status: "recording", source: "recorded", title: "주간 회의" });
    expect(worker.last("meetingCaptureRequested")).toMatchObject({ meetingId: meeting.id, action: "start", folder: meeting.folder, title: "주간 회의" });
    expect((await stat(path.join(meeting.folder, "recording"))).isDirectory()).toBe(true);
    expect((await stat(path.join(meeting.folder, "audio"))).isDirectory()).toBe(true);
  });

  // parity: P17-010, P17-117
  it("is one capture at a time: another start is refused, and switching hands the first to transcription before the second records", async () => {
    service.attachWorker(worker);
    const first = await meetingOf(call("startMeetingRecording", { title: "앞 회의" }));

    expect(await code(call("startMeetingRecording", { title: "다음 회의" }))).toBe("meetingRecordingBusy");
    expect((await call("listMeetings")).meetings).toHaveLength(1);

    const second = await meetingOf(call("startMeetingRecording", { title: "다음 회의", switchRecording: true }));
    const actions = worker.ofType("meetingCaptureRequested").map((event) => `${event.action}:${event.meetingId}`);
    expect(actions).toEqual([`start:${first.id}`, `stop:${first.id}`, `start:${second.id}`]);
    const all = (await call("listMeetings")).meetings!;
    expect(all.filter((meeting) => meeting.status === "recording" || meeting.status === "paused")).toHaveLength(1);
    expect(all.find((meeting) => meeting.id === first.id)?.status).toBe("transcribing");
  });

  // parity: P17-137
  it("pauses and resumes, and a late 'paused' report cannot undo a newer resume", async () => {
    service.attachWorker(worker);
    const meeting = await meetingOf(call("startMeetingRecording"));
    expect((await meetingOf(call("pauseMeetingRecording"))).status).toBe("paused");
    expect((await meetingOf(call("resumeMeetingRecording"))).status).toBe("recording");
    await asWorker("reportMeetingCapture", { meetingId: meeting.id, generation: worker.last("meetingCaptureRequested").generation, state: "paused" });
    expect((await detail(meeting.id)).status).toBe("recording");
  });

  // parity: P17-137, P18-029
  it("sends the finished tracks to the transcriber the settings name, with the attendees' names (not the title) for the prompt", async () => {
    await call("setMeetingSettings", { transcriber: "groq:whisper-large-v3-turbo" });
    service.attachWorker(worker);
    const started = await meetingOf(call("startMeetingRecording", { event: { title: "파트너 통화", start: "2026-11-05T10:00:00.000Z", attendees: [{ name: "김지원" }], origin: "google", ref: "google:t6" } }));
    await call("stopMeetingRecording");
    expect((await detail(started.id)).status).toBe("transcribing");

    const finished = await finishCapture(started);

    expect(finished).toMatchObject({ status: "transcribing", transcriber: "groq:whisper-large-v3-turbo", bytes: 21 });
    expect(finished.audio.map((file) => file.role).sort()).toEqual(["mic", "system"]);
    expect(worker.last("meetingTranscriptionRequested")).toMatchObject({
      meetingId: started.id, transcriber: "groq:whisper-large-v3-turbo", vocabulary: ["김지원"],
      audio: [{ role: "system", path: path.join(started.folder, "audio", "system.m4a") }, { role: "mic" }],
    });
  });

  it("asks the diarizer for as many voices as the meeting has attendees, until the user says how many", async () => {
    const event = { title: "주간 회의", start: "2026-11-05T10:00:00.000Z", origin: "google", ref: "google:s1", attendees: [{ name: "나", self: true }, { name: "김지원" }, { name: "마야" }] };
    const meeting = await readyMeeting(NOTES, { event });
    expect(worker.last("meetingTranscriptionRequested")).toMatchObject({ speakerCount: 3 });
    expect(await detail(meeting.id)).toMatchObject({ speakerCount: 3, speakerCountFromAttendees: true });

    const edited = await meetingOf(call("editMeeting", { meetingId: meeting.id, speakerCount: 2 }));
    expect(edited).toMatchObject({ speakerCount: 2, status: "ready" });
    expect(edited.speakerCountFromAttendees).toBeUndefined();
    await call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "apple" });
    expect(worker.last("meetingTranscriptionRequested")).toMatchObject({ transcriber: "apple", speakerCount: 2 });
    const asked = summarizer.requests.length;
    await submitTranscript(meeting.id);
    await expect.poll(() => summarizer.requests.length).toBeGreaterThan(asked);
    summarizer.answer(NOTES);
    await untilStatus(meeting.id, "ready");

    // 0 is the user's choice to let the diarizer count, even though the attendees are known.
    expect((await meetingOf(call("editMeeting", { meetingId: meeting.id, speakerCount: 0 }))).speakerCount).toBeUndefined();
    await call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "apple" });
    expect(worker.last("meetingTranscriptionRequested").speakerCount).toBeUndefined();
  });

  it("transcribes again with a new count while the notes are being written, and drops those notes", async () => {
    service.attachWorker(worker);
    const meeting = await importFile();
    await expect.poll(() => worker.ofType("meetingTranscriptionRequested").some((event) => event.meetingId === meeting.id)).toBe(true);
    await submitTranscript(meeting.id);
    await untilStatus(meeting.id, "summarizing");
    const asked = summarizer.requests.length;

    // The Hub saves the count and asks at once, whatever the meeting is doing.
    expect((await meetingOf(call("editMeeting", { meetingId: meeting.id, speakerCount: 5 }))).status).toBe("summarizing");
    expect((await meetingOf(call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "apple" }))).status).toBe("transcribing");
    expect(worker.last("meetingTranscriptionRequested")).toMatchObject({ transcriber: "apple", speakerCount: 5 });

    // The summary that was in flight answers late: the meeting still waits for the new transcript, and no notes came of it.
    summarizer.answer(NOTES);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await detail(meeting.id)).toMatchObject({ status: "transcribing", hasNotes: false });
    expect(summarizer.requests.length).toBe(asked);
  });

  it("lets the diarizer count when the attendee list says nothing about who spoke", async () => {
    const meeting = await readyMeeting();
    expect(worker.last("meetingTranscriptionRequested").speakerCount).toBeUndefined();
    const everyone = Array.from({ length: 11 }, (_, index) => ({ name: `참석자 ${index + 1}` }));
    expect((await meetingOf(call("editMeeting", { meetingId: meeting.id, attendees: everyone }))).speakerCount).toBeUndefined();
    expect(await meetingOf(call("editMeeting", { meetingId: meeting.id, attendees: everyone.slice(0, 10) }))).toMatchObject({ speakerCount: 10, speakerCountFromAttendees: true });
  });

  it("keeps a recording the app lost, and hands the app those meetings to recover when it registers again", async () => {
    service.attachWorker(worker);
    const meeting = await meetingOf(call("startMeetingRecording"));
    const restarted = new FakeWorker();
    service.detachWorker(worker);

    service.attachWorker(restarted);
    await expect.poll(() => restarted.ofType("meetingRecoveryRequested").length).toBe(1);

    expect(restarted.last("meetingRecoveryRequested")).toMatchObject({ meetings: [{ meetingId: meeting.id, folder: meeting.folder }] });
    expect((await detail(meeting.id)).status).toBe("recording");
  });

  it("fails a meeting whose recording produced no audio, and one the app reports failed", async () => {
    service.attachWorker(worker);
    const silent = await meetingOf(call("startMeetingRecording"));
    await call("stopMeetingRecording");
    await asWorker("reportMeetingCapture", { meetingId: silent.id, generation: worker.last("meetingCaptureRequested").generation, state: "finished", files: [] });
    expect(await detail(silent.id)).toMatchObject({ status: "failed", failure: "No audio was captured." });

    const broken = await meetingOf(call("startMeetingRecording"));
    await asWorker("reportMeetingCapture", { meetingId: broken.id, generation: worker.last("meetingCaptureRequested").generation, state: "failed", error: "Screen recording permission is off." });
    expect(await detail(broken.id)).toMatchObject({ status: "failed", failure: "Screen recording permission is off." });
  });

  it("refuses to delete a meeting while it is recorded or paused", async () => {
    service.attachWorker(worker);
    const meeting = await meetingOf(call("startMeetingRecording"));
    expect(await code(call("deleteMeeting", { meetingId: meeting.id }))).toBe("meetingWrongState");
    await call("pauseMeetingRecording");
    expect(await code(call("deleteMeeting", { meetingId: meeting.id }))).toBe("meetingWrongState");
    expect((await detail(meeting.id)).status).toBe("paused");
  });

  it("does not accept a worker's report from a client that is not the worker", async () => {
    service.attachWorker(worker);
    const meeting = await meetingOf(call("startMeetingRecording"));
    const impostor = call("reportMeetingCapture", { meetingId: meeting.id, generation: 1, state: "failed", error: "x" });
    expect(await code(impostor)).toBe("meetingCallerRejected");
    expect((await detail(meeting.id)).status).toBe("recording");
  });
});

describe("NothingAfterDelete", () => {
  it("drops the transcript and the summary that arrive for a meeting deleted meanwhile, and leaves no folder or row", async () => {
    service.attachWorker(worker);
    const meeting = await importFile();
    expect(await call("deleteMeeting", { meetingId: meeting.id })).toEqual({});

    await submitTranscriptOf(meeting);
    expect(await code(call("getMeeting", { meetingId: meeting.id }))).toBe("meetingNotFound");
    expect((await call("searchMeetings", { query: "가격표를" })).hits).toEqual([]);
    await expect(stat(meeting.folder)).rejects.toThrow();
    expect(summarizer.requests).toEqual([]);
  });

  it("drops a summary the primary answers after the meeting was deleted", async () => {
    service.attachWorker(worker);
    const meeting = await importFile();
    await submitTranscript(meeting.id);
    await expect.poll(() => summarizer.requests.length).toBe(1);
    await call("deleteMeeting", { meetingId: meeting.id });

    summarizer.answer(NOTES);

    expect(await code(call("getMeeting", { meetingId: meeting.id }))).toBe("meetingNotFound");
    expect(await inbox.list()).toEqual([]);
  });

  it("drops the results of an older transcription once the meeting is transcribed again", async () => {
    service.attachWorker(worker);
    const meeting = await importFile();
    const stale = worker.last("meetingTranscriptionRequested");

    await call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "groq:whisper-large-v3" });
    const fresh = worker.last("meetingTranscriptionRequested");
    expect(fresh).toMatchObject({ transcriber: "groq:whisper-large-v3" });
    expect(fresh.generation).toBeGreaterThan(stale.generation as number);

    await asWorker("submitMeetingTranscript", { meetingId: meeting.id, generation: stale.generation, runId: stale.runId, durationMs: 1000, segments: SEGMENTS });
    expect((await detail(meeting.id)).status).toBe("transcribing");
    expect((await call("getMeetingTranscript", { meetingId: meeting.id })).segments).toEqual([]);

    await asWorker("submitMeetingTranscript", { meetingId: meeting.id, generation: fresh.generation, runId: fresh.runId, durationMs: 1000, segments: [{ startMs: 0, endMs: 500, text: "새 전사" }] });
    expect((await call("getMeetingTranscript", { meetingId: meeting.id })).segments).toEqual([{ startMs: 0, endMs: 500, text: "새 전사" }]);
  });

  // parity: P23-260
  it("drops a capture report that names an older generation of the meeting, and a report for a meeting that no longer exists", async () => {
    service.attachWorker(worker);
    const meeting = await meetingOf(call("startMeetingRecording"));
    const generation = worker.last("meetingCaptureRequested").generation as number;

    await asWorker("reportMeetingCapture", { meetingId: meeting.id, generation: generation - 1, state: "failed", error: "from the last run of this meeting" });
    expect((await detail(meeting.id)).status).toBe("recording");

    await asWorker("reportMeetingCapture", { meetingId: "m_gone", generation: 1, state: "failed", error: "x" });
    expect((await call("listMeetings")).meetings).toHaveLength(1);
  });

  it("tells the worker to stop the transcription of a meeting deleted while it runs, for every run of it", async () => {
    service.attachWorker(worker);
    const meeting = await importFile();
    expect(worker.ofType("meetingTranscriptionRequested")).toHaveLength(1);

    await call("deleteMeeting", { meetingId: meeting.id });

    expect(worker.ofType("meetingTranscriptionCancelled")).toEqual([{ type: "meetingTranscriptionCancelled", meetingId: meeting.id }]);
  });

  it("does not send a cancellation for a meeting that has no transcription under way", async () => {
    const meeting = await readyMeeting();
    await call("deleteMeeting", { meetingId: meeting.id });
    expect(worker.ofType("meetingTranscriptionCancelled")).toEqual([]);
  });

  it("tells the worker to stop the run a new transcription replaces, by its run, before the new request", async () => {
    service.attachWorker(worker);
    const meeting = await importFile();
    const stale = worker.last("meetingTranscriptionRequested");

    await call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "groq:whisper-large-v3" });

    const order = worker.events.map((event) => event.type).filter((type) => type === "meetingTranscriptionCancelled" || type === "meetingTranscriptionRequested");
    expect(order).toEqual(["meetingTranscriptionRequested", "meetingTranscriptionCancelled", "meetingTranscriptionRequested"]);
    expect(worker.last("meetingTranscriptionCancelled")).toMatchObject({ meetingId: meeting.id, runId: stale.runId });
  });

  it("stops a newer transcription that a chosen earlier transcript replaces, and writes the notes from the chosen one", async () => {
    const meeting = await readyMeeting();
    const firstRun = (await detail(meeting.id)).visibleRunId!;
    await call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "groq:whisper-large-v3" });
    const newer = worker.last("meetingTranscriptionRequested");
    expect(newer.runId).not.toBe(firstRun);

    await call("useMeetingTranscript", { meetingId: meeting.id, runId: firstRun });

    expect(worker.last("meetingTranscriptionCancelled")).toMatchObject({ meetingId: meeting.id, runId: newer.runId });
    await expect.poll(() => summarizer.requests.length).toBe(2);
    summarizer.answer(NOTES);
    expect((await untilStatus(meeting.id, "ready")).visibleRunId).toBe(firstRun);
    // The worker stopped it, but even a report that still arrives changes nothing.
    await asWorker("submitMeetingTranscript", { meetingId: meeting.id, generation: newer.generation, runId: newer.runId, durationMs: 1000, segments: SEGMENTS });
    expect((await detail(meeting.id)).visibleRunId).toBe(firstRun);
  });

  // parity: P17-173
  it("keeps the earlier transcript as a run and shows the new one once it arrives", async () => {
    const meeting = await readyMeeting();
    const before = await detail(meeting.id);
    await call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "groq:whisper-large-v3-turbo" });
    await submitTranscript(meeting.id, [{ startMs: 0, endMs: 500, text: "Groq가 다시 받아쓴 글" }]);

    const after = await detail(meeting.id);
    expect(after.runs).toHaveLength(2);
    expect(after.visibleRunId).not.toBe(before.visibleRunId);
    expect((await call("getMeetingTranscript", { meetingId: meeting.id, runId: before.visibleRunId })).segments).toHaveLength(2);

    await call("useMeetingTranscript", { meetingId: meeting.id, runId: before.visibleRunId });
    expect((await detail(meeting.id)).visibleRunId).toBe(before.visibleRunId);
  });
});

async function submitTranscriptOf(meeting: MeetingDetail): Promise<void> {
  const request = worker.ofType("meetingTranscriptionRequested").filter((event) => event.meetingId === meeting.id).at(-1)!;
  await asWorker("submitMeetingTranscript", { meetingId: meeting.id, generation: request.generation, runId: request.runId, durationMs: 1000, segments: SEGMENTS });
}

describe("TranscriptionProgresses", () => {
  it("waits for the app when none is connected, and goes on when one registers", async () => {
    const meeting = await importFile();
    expect(meeting).toMatchObject({ status: "waitingApp", wait: { reason: "needsApp" } });

    service.attachWorker(worker);
    const resumed = await untilStatus(meeting.id, "transcribing");

    expect(resumed.wait).toBeUndefined();
    expect(worker.last("meetingTranscriptionRequested")).toMatchObject({ meetingId: meeting.id, transcriber: "apple", audio: [{ role: "original" }] });
  });

  it("waits again when the app goes away mid-transcription, and a Host restart starts from waiting too", async () => {
    service.attachWorker(worker);
    const meeting = await importFile();
    expect(meeting.status).toBe("transcribing");

    service.detachWorker(worker);
    expect((await untilStatus(meeting.id, "waitingApp")).wait).toEqual({ reason: "needsApp" });

    service.attachWorker(worker);
    await untilStatus(meeting.id, "transcribing");
    service.stop();
    service = build();
    service.start();
    expect((await untilStatus(meeting.id, "waitingApp")).wait).toEqual({ reason: "needsApp" });
  });

  it("shows Groq's wait when the app reports its share used up, and asks again at that time on the Host's clock", async () => {
    service.attachWorker(worker);
    const meeting = await importFile({ transcriber: "groq:whisper-large-v3-turbo" });
    const request = worker.last("meetingTranscriptionRequested");
    const retryAt = new Date(nowMs + 60 * 60_000).toISOString();

    await asWorker("failMeetingTranscript", { meetingId: meeting.id, generation: request.generation, runId: request.runId, error: "Groq's hourly share is used up.", retryAt });
    const waiting = await detail(meeting.id);
    expect(waiting).toMatchObject({ status: "transcribing", wait: { reason: "groqBudget", resumeAt: retryAt } });
    expect(worker.ofType("meetingTranscriptionRequested")).toHaveLength(1);

    nowMs += 60 * 60_000 + 1;
    await expect.poll(() => worker.ofType("meetingTranscriptionRequested").length).toBe(2);
    expect(worker.last("meetingTranscriptionRequested")).toMatchObject({ runId: request.runId, transcriber: "groq:whisper-large-v3-turbo" });
    expect((await detail(meeting.id)).wait).toBeUndefined();
  });

  it("fails the meeting with the reason when the transcriber gives up, and a transcript again recovers it", async () => {
    service.attachWorker(worker);
    const meeting = await importFile();
    const request = worker.last("meetingTranscriptionRequested");
    await asWorker("failMeetingTranscript", { meetingId: meeting.id, generation: request.generation, runId: request.runId, error: "The file could not be read." });
    expect(await detail(meeting.id)).toMatchObject({ status: "failed", failure: "The file could not be read." });

    await call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "apple" });
    expect((await detail(meeting.id)).status).toBe("transcribing");
  });
});

describe("NoPhoneCapture", () => {
  it("refuses to start or resume a recording for a request that came from the phone, and starts nothing", async () => {
    service.attachWorker(worker);
    expect(await code(call("startMeetingRecording", {}, { remote: true }))).toBe("meetingRemoteRefused");
    expect((await call("listMeetings")).meetings).toEqual([]);
    expect(worker.ofType("meetingCaptureRequested")).toEqual([]);

    await call("startMeetingRecording");
    await call("pauseMeetingRecording", {}, { remote: true });
    expect(await code(call("resumeMeetingRecording", {}, { remote: true }))).toBe("meetingRemoteRefused");
    expect((await call("listMeetings")).meetings![0]!.status).toBe("paused");
  });

  it("refuses a text transcript import from the phone, and still imports audio from it", async () => {
    service.attachWorker(worker);
    const file = path.join(root, "phone.vtt");
    await writeFile(file, "WEBVTT\n\n00:00:02.000 --> 00:00:05.000\nhello\n");
    expect(await code(call("importMeeting", { path: file }, { remote: true }))).toBe("meetingRemoteRefused");
    expect((await call("listMeetings")).meetings).toEqual([]);

    const audio = await meetingOf(call("importMeeting", { path: await recordingFile() }, { remote: true }));
    expect(audio).toMatchObject({ source: "imported", status: "transcribing" });
  });
});

describe("the summary", () => {
  it("keeps diarized voices through the store, the summary, and search", async () => {
    service.attachWorker(worker);
    const meeting = await importFile({ title: "대면 회의" });
    await submitTranscript(meeting.id, [
      { startMs: 1_000, endMs: 5_000, speaker: "me", voice: 1, text: "다음 주까지 가격표를 보내드릴게요" },
      { startMs: 6_000, endMs: 9_000, speaker: "me", voice: 2, text: "네, 그럼 계약서는 제가 정리할게요" },
      { startMs: 10_000, endMs: 12_000, speaker: "me", text: "좋아요" },
    ]);
    await untilStatus(meeting.id, "summarizing");
    expect(summarizer.requests[0]!.transcript).toBe(
      "[00:01] speaker-1: 다음 주까지 가격표를 보내드릴게요\n[00:06] speaker-2: 네, 그럼 계약서는 제가 정리할게요\n[00:10] me: 좋아요",
    );
    const hits = (await call("searchMeetings", { query: "계약서는" })).hits!;
    expect(hits[0]!.segment).toMatchObject({ speaker: "me", voice: 2 });
  });

  // parity: P17-173, P23-264
  it("knows the user from the event, and writes the notes again with the names the user gives the voices", async () => {
    service.attachWorker(worker);
    const meeting = await importFile({
      event: {
        title: "대면 회의", start: "2026-11-05T10:00:00.000Z", origin: "google", ref: "google:room",
        attendees: [{ name: "김피키", email: "piki@example.com", self: true }, { name: "김도키", email: "doki@example.com" }],
      },
    });
    await submitTranscript(meeting.id, [
      { startMs: 1_000, endMs: 5_000, speaker: "me", voice: 1, text: "제가 오늘 안에 확인해볼게요" },
      { startMs: 6_000, endMs: 9_000, speaker: "me", voice: 2, text: "네, 부탁드려요" },
    ]);
    await untilStatus(meeting.id, "summarizing");
    // The user is not one of the attendees the summary reads, and no voice is anyone yet.
    expect(summarizer.requests[0]).toMatchObject({ attendees: ["김도키"], user: "김피키 <piki@example.com>" });
    expect(summarizer.requests[0]!.voiceNames).toBeUndefined();
    summarizer.answer(NOTES);
    await untilStatus(meeting.id, "ready");

    await call("setMeetingVoiceName", { meetingId: meeting.id, voice: 2, me: true });
    await call("setMeetingVoiceName", { meetingId: meeting.id, voice: 1, me: true });
    const named = await meetingOf(call("setMeetingVoiceName", { meetingId: meeting.id, voice: 2, name: "  김도키 " }));
    // The user is one voice at most: naming voice 1 the user took it from voice 2, which then got a name.
    expect(named.runs.find((run) => run.id === named.visibleRunId)?.voiceNames).toEqual([{ voice: 1, me: true }, { voice: 2, name: "김도키" }]);
    expect((await call("getMeetingTranscript", { meetingId: meeting.id })).voiceNames).toEqual([{ voice: 1, me: true }, { voice: 2, name: "김도키" }]);

    // Naming writes nothing by itself, however long the user stays: the notes are written once, with every name, when asked for.
    expect(named.status).toBe("ready");
    nowMs += 10 * 60_000;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(summarizer.requests).toHaveLength(1);
    expect((await meetingOf(call("summarizeMeeting", { meetingId: meeting.id }))).status).toBe("summarizing");
    expect(summarizer.requests).toHaveLength(2);
    expect(summarizer.requests[1]!.voiceNames).toEqual([{ voice: 1, me: true }, { voice: 2, name: "김도키" }]);
    summarizer.answer(NOTES);
    await untilStatus(meeting.id, "ready");

    // Forgetting a name, and a voice the transcript does not have.
    const cleared = await meetingOf(call("setMeetingVoiceName", { meetingId: meeting.id, voice: 2, name: "" }));
    expect(cleared.runs.find((run) => run.id === cleared.visibleRunId)?.voiceNames).toEqual([{ voice: 1, me: true }]);
    expect(await code(call("setMeetingVoiceName", { meetingId: meeting.id, voice: 3, name: "박민지" }))).toBe("meetingWrongState");
  });

  it("writes the notes at once when the user leaves the transcript after naming a voice, and only then", async () => {
    service.attachWorker(worker);
    const meeting = await importFile();
    await submitTranscript(meeting.id, [
      { startMs: 1_000, endMs: 5_000, speaker: "me", voice: 1, text: "제가 오늘 안에 확인해볼게요" },
      { startMs: 6_000, endMs: 9_000, speaker: "me", voice: 2, text: "네, 부탁드려요" },
    ]);
    // The first notes, and every list says so, so the dock can tell them from notes written again.
    expect((await untilStatus(meeting.id, "summarizing")).hasNotes).toBe(false);
    summarizer.answer(NOTES);
    expect((await untilStatus(meeting.id, "ready")).hasNotes).toBe(true);
    expect((await call("listMeetings")).meetings!.find((listed) => listed.id === meeting.id)?.hasNotes).toBe(true);

    // Leaving with nothing named runs nothing.
    expect((await meetingOf(call("summarizeMeeting", { meetingId: meeting.id, scheduledOnly: true }))).status).toBe("ready");
    expect(summarizer.requests).toHaveLength(1);

    await call("setMeetingVoiceName", { meetingId: meeting.id, voice: 2, name: "김도키" });
    const left = await meetingOf(call("summarizeMeeting", { meetingId: meeting.id, scheduledOnly: true }));
    expect(left).toMatchObject({ status: "summarizing", hasNotes: true });
    expect(summarizer.requests).toHaveLength(2);
    expect(summarizer.requests[1]!.voiceNames).toEqual([{ voice: 2, name: "김도키" }]);
    summarizer.answer(NOTES);
    await untilStatus(meeting.id, "ready");

    // The notes the naming waited for are written: leaving again asks for nothing more.
    expect((await meetingOf(call("summarizeMeeting", { meetingId: meeting.id, scheduledOnly: true }))).status).toBe("ready");
    expect(summarizer.requests).toHaveLength(2);
  });

  it("is asked for once the transcript is in, and lands as notes and numbered actions", async () => {
    service.attachWorker(worker);
    const meeting = await importFile({ title: "주간 회의" });
    await submitTranscript(meeting.id);
    expect(await untilStatus(meeting.id, "summarizing")).toMatchObject({ visibleRunId: expect.any(String) });
    expect(summarizer.requests[0]).toMatchObject({
      meetingId: meeting.id, title: "주간 회의", keptActions: [],
      transcript: "[00:01] them: 다음 주까지 가격표를 보내드릴게요\n[00:06] me: 네, 그럼 계약서는 제가 정리할게요",
    });

    summarizer.answer(NOTES);
    const ready = await untilStatus(meeting.id, "ready");

    expect(ready.notes).toMatchObject({ summary: NOTES.summary, decisions: NOTES.decisions });
    expect(ready.actions.map((action) => [action.number, action.title, action.owner, action.status])).toEqual([
      [1, "가격표 보내기", "other", "open"], [2, "계약서 정리", "me", "open"], [3, "회의록 공유", "unknown", "open"],
    ]);
    expect(ready.actionCounts).toMatchObject({ total: 3, open: 3 });
    // The notes stay with the meeting: nothing goes to the mailbox, and they count as unread until the user opens them in the app.
    expect(await inbox.list()).toEqual([]);
    expect(ready.notesUnread).toBe(true);
  });

  // parity: P23-269
  it("stays unread until the app marks the notes read, which leaves the meeting's updatedAt alone", async () => {
    const ready = await readyMeeting();
    expect((await call("listMeetings")).meetings!.find((meeting) => meeting.id === ready.id)?.notesUnread).toBe(true);

    nowMs += 60_000;
    const read = (await call("markMeetingNotesRead", { meetingId: ready.id })).meeting!;
    expect(read.notesUnread).toBe(false);
    expect(read.updatedAt).toBe(ready.updatedAt);
    expect((await call("listMeetings")).meetings!.find((meeting) => meeting.id === ready.id)?.notesUnread).toBe(false);

    // Notes written again are not news: the meeting the user already read stays read.
    await call("summarizeMeeting", { meetingId: ready.id });
    summarizer.answer({ ...NOTES, summary: "다시 쓴 정리" });
    const rewritten = await untilStatus(ready.id, "ready");
    expect(rewritten.notes?.summary).toBe("다시 쓴 정리");
    expect(rewritten.notesUnread).toBe(false);
  });

  it("uses the summarizer's title only for a meeting nobody named", async () => {
    const unnamed = await readyMeeting({ ...NOTES, suggestedTitle: "파트너 가격 협의" });
    expect(unnamed.title).toBe("파트너 가격 협의");

    const named = await readyMeeting({ ...NOTES, suggestedTitle: "다른 제목" }, { title: "내가 붙인 제목" });
    expect(named.title).toBe("내가 붙인 제목");
  });

  it("fails with the primary's reason, and summarizing again from the button or CLI tries again", async () => {
    service.attachWorker(worker);
    const meeting = await importFile();
    await submitTranscript(meeting.id);
    await expect.poll(() => summarizer.requests.length).toBe(1);
    summarizer.fail("The main Picky is not reachable.");
    expect(await untilStatus(meeting.id, "failed")).toMatchObject({ failure: "The main Picky is not reachable." });

    await call("summarizeMeeting", { meetingId: meeting.id });
    await expect.poll(() => summarizer.requests.length).toBe(2);
    summarizer.answer(NOTES);
    expect((await untilStatus(meeting.id, "ready")).failure).toBeUndefined();
  });
});

describe("OnePicklePerAction", () => {
  it("hands each action to its own Pickle, or all of them to one, and both carry the meeting's words", async () => {
    const meeting = await readyMeeting(NOTES, { title: "주간 회의" });

    const each = await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1, 2], mode: "each", cwd: "/Users/me/deals" });
    expect(each.pickles).toEqual([{ numbers: [1], sessionId: "session-1" }, { numbers: [2], sessionId: "session-2" }]);
    expect(pickles.created.map((created) => created.cwd)).toEqual(["/Users/me/deals", "/Users/me/deals"]);
    expect(pickles.created[0]!.instructions).toContain("가격표 보내기");
    expect(pickles.created[0]!.instructions).toContain("가격표를 보내드릴게요");
    // Any Pickle may write an email, and every one is told to leave it as an unsent draft.
    for (const created of pickles.created) expect(created.instructions).toContain("create a Gmail draft only. Never send it");
    // Someone else's promise is for following up, not for doing in their place; the user's own carries no such line.
    expect(pickles.created[0]!.instructions).toContain("This was 민지's promise, not the user's.");
    expect(pickles.created[1]!.instructions).not.toContain("promise, not the user's");
    // The Pickle can read the rest of the meeting through the same link the app copies.
    expect(pickles.created[0]!.instructions).toContain(`picky meeting-show picky://meeting/${meeting.id}`);

    const group = await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [3], mode: "group" });
    expect(group.pickles).toEqual([{ numbers: [3], sessionId: "session-3" }]);
    expect(pickles.created[2]!.cwd).toBe("/Users/me/work");
    expect(pickles.created[2]!.instructions).toContain("가격표와 계약서 일정을 맞췄어요.");
  });

  // parity: P17-149
  it("makes one Pickle for a group of actions", async () => {
    const meeting = await readyMeeting();
    const result = await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1, 2, 3], mode: "group", cwd: "/Users/me/deals" });
    expect(result.pickles).toEqual([{ numbers: [1, 2, 3], sessionId: "session-1" }]);
    expect(pickles.created.map(({ cwd }) => cwd)).toEqual(["/Users/me/deals"]);
    expect(pickles.created[0]!.instructions).toMatch(/1\. 가격표 보내기[\s\S]*2\. 계약서 정리[\s\S]*3\. 회의록 공유/);
  });

  it("claims the actions at once: a second hand-off of the same action made while the first is creating its Pickle is refused", async () => {
    const meeting = await readyMeeting();
    pickles.hold();
    const first = call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each" });
    await expect.poll(async () => (await detail(meeting.id)).actionCounts.handing).toBe(1);

    expect(await code(call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1, 2], mode: "each" }))).toBe("meetingActionBusy");
    expect((await detail(meeting.id)).actionCounts).toMatchObject({ handing: 1, open: 2 });

    pickles.release();
    await first;
    expect(pickles.created).toHaveLength(1);
    expect(await code(call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each" }))).toBe("meetingActionBusy");
  });

  it("puts an action back to open with the reason when its Pickle cannot be made, and it can be handed off again", async () => {
    const meeting = await readyMeeting();
    pickles.failWith = "The Pickle's daemon did not start.";
    expect(await code(call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each" }))).toBe("meetingWriteFailed");
    const failed = (await detail(meeting.id)).actions[0]!;
    expect(failed).toMatchObject({ status: "open", reason: "The Pickle's daemon did not start." });
    expect(failed.pickleSessionId).toBeUndefined();

    pickles.failWith = undefined;
    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each" });
    expect((await detail(meeting.id)).actions[0]).toMatchObject({ status: "running", pickleSessionId: "session-1" });
    expect((await detail(meeting.id)).actions[0]!.reason).toBeUndefined();
  });

  it("refuses a folder that is gone and says which one, so a Pickle's child does not recreate it empty, and the action can be handed off again", async () => {
    const meeting = await readyMeeting();
    existingFolder = (cwd) => cwd !== "/Users/me/work/billing";
    expect(await code(call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1, 2], mode: "group", cwd: "/Users/me/work/billing" }))).toBe("meetingWriteFailed");
    expect(pickles.created).toEqual([]);
    const actions = (await detail(meeting.id)).actions;
    for (const number of [1, 2]) {
      expect(actions.find((action) => action.number === number)).toMatchObject({ status: "open", reason: "Working folder does not exist: /Users/me/work/billing" });
    }

    // The default folder is checked the same way, and another folder takes the same actions.
    existingFolder = (cwd) => cwd === "/Users/me/deals";
    expect(await code(call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each" }))).toBe("meetingWriteFailed");
    expect((await detail(meeting.id)).actions[0]).toMatchObject({ reason: "Working folder does not exist: /Users/me/work" });
    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each", cwd: "/Users/me/deals" });
    expect((await detail(meeting.id)).actions[0]).toMatchObject({ status: "running", pickleSessionId: "session-1" });
    expect((await detail(meeting.id)).actions[0]!.reason).toBeUndefined();
  });

  it("gives the actions of a handoff the Host never finished back as open, with a reason, when it starts again", async () => {
    const meeting = await readyMeeting();
    pickles.hold();
    void call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1, 2], mode: "each" }).catch(() => undefined);
    await expect.poll(async () => (await detail(meeting.id)).actionCounts.handing).toBe(2);

    service.stop();
    service = build();
    service.start();

    await expect.poll(async () => (await detail(meeting.id)).actionCounts.handing).toBe(0);
    const actions = (await detail(meeting.id)).actions;
    expect(actions.map((action) => action.status)).toEqual(["open", "open", "open"]);
    expect(actions[0]!.reason).toBe("Picky restarted before the Pickle could be created.");
    expect(actions[0]!.pickleSessionId).toBeUndefined();
    // The first Host's creations are still held (it is "dead"): they are never released, so they cannot write over the new Host's rows.
  });

  it("records each Pickle as running as soon as it exists, so one that finishes while the next is still being made ends done", async () => {
    const meeting = await readyMeeting();
    const create = pickles.create.bind(pickles);
    let releaseSecond!: () => void;
    const secondMayStart = new Promise<void>((resolve) => { releaseSecond = resolve; });
    pickles.create = async (request) => {
      if (pickles.created.length >= 1) await secondMayStart;
      return create(request);
    };

    const handoff = call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1, 2], mode: "each" });
    await expect.poll(() => pickles.created.length).toBe(1);
    await expect.poll(async () => (await detail(meeting.id)).actionCounts.running).toBe(1);

    await service.pickleCompleted("session-1");
    releaseSecond();
    const result = await handoff;

    expect(result.pickles).toEqual([{ numbers: [1], sessionId: "session-1" }, { numbers: [2], sessionId: "session-2" }]);
    expect((await detail(meeting.id)).actions.map((action) => action.status)).toEqual(["done", "running", "open"]);
  });

  it("ends an action done when its Pickle finishes before the Host has answered the Pickle's creation", async () => {
    // The Host answers a creation only once every client shows the new Pickle (up to seconds), and a short turn can end before that.
    const meeting = await readyMeeting();
    const create = pickles.create.bind(pickles);
    pickles.create = async (request) => {
      const created = await create(request);
      await service.pickleCompleted(created.sessionId);
      return created;
    };

    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each" });

    expect((await detail(meeting.id)).actions[0]).toMatchObject({ status: "done", pickleSessionId: "session-1" });
  });

  it("refuses an action that is not open, and hands off none of the others named with it", async () => {
    const meeting = await readyMeeting();
    await call("setMeetingActionDone", { meetingId: meeting.id, number: 2, done: true });
    expect(await code(call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1, 2], mode: "each" }))).toBe("meetingActionBusy");
    expect(pickles.created).toEqual([]);
    expect((await detail(meeting.id)).actions.map((action) => action.status)).toEqual(["open", "done", "open"]);
  });
});

describe("RunningHasPickle", () => {
  it("finishes the actions a Pickle ran when it completes, and only those", async () => {
    const meeting = await readyMeeting();
    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each" });
    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [2, 3], mode: "group" });

    await service.pickleCompleted("session-2");

    const actions = (await detail(meeting.id)).actions;
    expect(actions.map((action) => action.status)).toEqual(["running", "done", "done"]);
    expect(actions[0]).toMatchObject({ pickleSessionId: "session-1" });
    expect(actions[1]).toMatchObject({ pickleSessionId: "session-2" });
  });

  it("sends the unfinished actions of a deleted Pickle back to open with a reason, and leaves finished ones", async () => {
    const meeting = await readyMeeting();
    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1, 2, 3], mode: "group" });
    await call("setMeetingActionDone", { meetingId: meeting.id, number: 3, done: true });

    await service.sessionDeleted("session-1");

    const actions = (await detail(meeting.id)).actions;
    expect(actions.map((action) => action.status)).toEqual(["open", "open", "done"]);
    expect(actions[0]!.reason).toBe("The Pickle was deleted.");
    expect(actions[0]!.pickleSessionId).toBeUndefined();
    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1, 2], mode: "group" });
    expect((await detail(meeting.id)).actions.map((action) => action.status)).toEqual(["running", "running", "done"]);
  });

  it("moves the meeting's time when a Pickle finishing or being deleted changes its actions, so a client holding the meeting reads it again", async () => {
    // No command answers with the meeting here, and a client reads a meeting's detail again only when the snapshot's `updatedAt`
    // is newer than its copy's: a meeting that kept its time left an open card showing the action as running.
    const meeting = await readyMeeting();
    const snapshots: MeetingsSnapshot[] = [];
    service.attach({ sendMeetingsSnapshot: (snapshot) => snapshots.push(snapshot) });
    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each" });
    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [2], mode: "each" });
    const handedAt = (await detail(meeting.id)).updatedAt;

    nowMs += 60_000;
    await service.pickleCompleted("session-1");
    const completedAt = (await detail(meeting.id)).updatedAt;
    expect(Date.parse(completedAt)).toBeGreaterThan(Date.parse(handedAt));
    expect(snapshots.at(-1)?.meetings[0]).toMatchObject({ id: meeting.id, updatedAt: completedAt, actionCounts: { running: 1, done: 1 } });

    nowMs += 60_000;
    await service.sessionDeleted("session-2");
    const deletedAt = (await detail(meeting.id)).updatedAt;
    expect(Date.parse(deletedAt)).toBeGreaterThan(Date.parse(completedAt));
    expect(snapshots.at(-1)?.meetings[0]).toMatchObject({ id: meeting.id, updatedAt: deletedAt, actionCounts: { running: 0, open: 2, done: 1 } });
  });

  // parity: P23-274
  it("never reports running without a Pickle, however the user changes the actions", async () => {
    const meeting = await readyMeeting();
    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each" });
    await call("setMeetingActionDone", { meetingId: meeting.id, number: 1, done: true });
    await call("setMeetingActionDone", { meetingId: meeting.id, number: 1, done: false });
    for (const action of (await detail(meeting.id)).actions) {
      expect(action.status === "running" ? action.pickleSessionId : "n/a").toBeTruthy();
    }
    expect((await detail(meeting.id)).actions[0]).toMatchObject({ status: "open" });
    expect(await code(call("editMeetingAction", { meetingId: meeting.id, number: 99, title: "x" }))).toBe("meetingNotFound");
  });
});

describe("NoLostPickle", () => {
  it("summarizing again replaces the open actions only: a handed-off or finished action keeps its number and its Pickle", async () => {
    const meeting = await readyMeeting();
    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each" });
    await call("setMeetingActionDone", { meetingId: meeting.id, number: 2, done: true });

    await call("summarizeMeeting", { meetingId: meeting.id });
    await expect.poll(() => summarizer.requests.length).toBe(2);
    expect(summarizer.requests[1]!.keptActions).toEqual(["가격표 보내기", "계약서 정리"]);
    summarizer.answer({
      summary: "다시 정리한 요약", decisions: [],
      actions: [
        { title: "가격표 보내기", owner: "me" },
        { title: "새 할 일", owner: "unknown" },
      ],
    });
    const again = await untilStatus(meeting.id, "ready");

    expect(again.notes?.summary).toBe("다시 정리한 요약");
    expect(again.actions.map((action) => [action.number, action.title, action.status])).toEqual([
      [1, "가격표 보내기", "running"], [2, "계약서 정리", "done"], [4, "새 할 일", "open"],
    ]);
    expect(again.actions[0]!.pickleSessionId).toBe("session-1");
  });
});

describe("removing an action", () => {
  // parity: P17-146, P23-274
  it("takes it out of the list and the counts for good: summarizing again does not bring it back", async () => {
    const meeting = await readyMeeting();
    await call("setMeetingActionDone", { meetingId: meeting.id, number: 3, done: true });

    const left = (await call("removeMeetingAction", { meetingId: meeting.id, number: 1 })).actions!;
    expect(left.map((action) => [action.number, action.status])).toEqual([[2, "open"], [3, "done"]]);
    // A finished action can go too.
    await call("removeMeetingAction", { meetingId: meeting.id, number: 3 });
    const after = await detail(meeting.id);
    expect(after.actions.map((action) => action.number)).toEqual([2]);
    expect(after.actionCounts).toMatchObject({ total: 1, open: 1, done: 0 });
    expect(await code(call("removeMeetingAction", { meetingId: meeting.id, number: 1 }))).toBe("meetingNotFound");

    await call("summarizeMeeting", { meetingId: meeting.id });
    await expect.poll(() => summarizer.requests.length).toBe(2);
    expect(summarizer.requests[1]!.keptActions).toEqual(["가격표 보내기", "회의록 공유"]);
    // The summarizer writes the removed one again anyway, in other letter case and spacing.
    summarizer.answer({ ...NOTES, actions: [{ title: " 가격표  보내기", owner: "me" }, { title: "계약서 정리", owner: "unknown" }, { title: "새 할 일", owner: "me" }] });
    const again = await untilStatus(meeting.id, "ready");
    expect(again.actions.map((action) => [action.number, action.title, action.status])).toEqual([[4, "계약서 정리", "open"], [5, "새 할 일", "open"]]);
  });

  it("refuses an action a Pickle works on", async () => {
    const meeting = await readyMeeting();
    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each" });
    expect(await code(call("removeMeetingAction", { meetingId: meeting.id, number: 1 }))).toBe("meetingActionBusy");
    expect((await detail(meeting.id)).actions.map((action) => action.status)).toEqual(["running", "open", "open"]);
    // Its Pickle finishing still finds it.
    await service.pickleCompleted("session-1");
    expect((await detail(meeting.id)).actions[0]).toMatchObject({ status: "done" });
  });
});

describe("importing a file", () => {
  it("copies it into the meeting folder and leaves the user's file where it is", async () => {
    service.attachWorker(worker);
    const source = await recordingFile();
    const meeting = await meetingOf(call("importMeeting", { path: source, at: "2026-11-04T14:00:00.000Z" }));

    expect(meeting).toMatchObject({ source: "imported", status: "transcribing", startedAt: "2026-11-04T14:00:00.000Z", title: path.basename(source, ".m4a") });
    expect(meeting.audio).toEqual([{ role: "original", path: path.join(meeting.folder, "audio", "original.m4a"), bytes: (await stat(source)).size }]);
    expect(await readFile(meeting.audio[0]!.path, "utf8")).toBe(await readFile(source, "utf8"));
    expect((await stat(source)).isFile()).toBe(true);
    expect(meeting.folder).toBe(path.join(root, "Host", "meetings", meeting.id));
  });

  // parity: P17-171, P23-267
  it("opens the existing meeting for a file with the same content, and makes no second one", async () => {
    const source = await recordingFile();
    const first = (await call("importMeeting", { path: source })).meeting!;
    const copy = path.join(root, "copy-of-recording.m4a");
    await writeFile(copy, await readFile(source));

    const again = await call("importMeeting", { path: copy, title: "다른 이름" });

    expect(again).toMatchObject({ duplicate: true, meeting: { id: first.id } });
    expect((await call("listMeetings")).meetings).toHaveLength(1);
    expect((await call("importMeeting", { path: source })).duplicate).toBe(true);
  });

  it("makes one meeting when the same content is imported twice at once, and answers the second as a duplicate", async () => {
    const source = await recordingFile();
    const copy = path.join(root, "same-content.m4a");
    await writeFile(copy, await readFile(source));

    const [first, second] = await Promise.all([call("importMeeting", { path: source }), call("importMeeting", { path: copy })]);

    expect([first.duplicate, second.duplicate].sort()).toEqual([false, true]);
    expect(first.meeting!.id).toBe(second.meeting!.id);
    expect((await call("listMeetings")).meetings).toHaveLength(1);
    expect(await readdir(path.join(root, "Host", "meetings"))).toEqual([first.meeting!.id]);
  });

  it("does not hold the other commands while a file is being copied", async () => {
    const source = await recordingFile();
    const kept = await meetingOf(call("planMeeting", { event: { title: "다음 회의", start: "2026-11-06T10:00:00.000Z", attendees: [], origin: "google", ref: "google:t7" } }));
    const importing = call("importMeeting", { path: source });
    const reading = call("getMeeting", { meetingId: kept.id });
    // The read finishes without waiting for the import's hashing and copying, which start before any command gets its turn.
    expect((await Promise.race([reading, importing.then(() => "import first")])) as unknown).not.toBe("import first");
    await importing;
  });

  it("refuses a missing file, a folder, a relative path, and a type it cannot read", async () => {
    expect(await code(call("importMeeting", { path: path.join(root, "nope.m4a") }))).toBe("meetingImportInvalid");
    await mkdir(path.join(root, "folder.m4a"));
    expect(await code(call("importMeeting", { path: path.join(root, "folder.m4a") }))).toBe("meetingImportInvalid");
    expect(await code(call("importMeeting", { path: "recording.m4a" }))).toBe("meetingImportInvalid");
    const document = path.join(root, "notes.pdf");
    await writeFile(document, "not audio");
    expect(await code(call("importMeeting", { path: document }))).toBe("meetingImportInvalid");
    expect((await call("listMeetings")).meetings).toEqual([]);
  });

  // parity: P17-172
  it("deletes the audio but keeps the notes, actions, and transcript, and lets the same file be imported again", async () => {
    const source = await recordingFile();
    const meeting = await readyMeeting(NOTES, { path: source });
    expect(await code(call("deleteMeetingAudio", { meetingId: "nope" }))).toBe("meetingNotFound");

    const deleted = await meetingOf(call("deleteMeetingAudio", { meetingId: meeting.id }));

    expect(deleted).toMatchObject({ audio: [], bytes: 0, status: "ready" });
    expect(deleted.notes?.summary).toBe(NOTES.summary);
    expect(deleted.actions).toHaveLength(3);
    expect((await call("getMeetingTranscript", { meetingId: meeting.id })).segments).toHaveLength(2);
    await expect(stat(path.join(meeting.folder, "audio"))).rejects.toThrow();
    expect(await code(call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "apple" }))).toBe("meetingWrongState");
    const again = await call("importMeeting", { path: source });
    expect(again.duplicate).toBe(false);
    expect(again.meeting!.id).not.toBe(meeting.id);
  });
});

describe("search", () => {
  it("finds a word of three characters or more inside Korean text, as a substring", async () => {
    const meeting = await readyMeeting();
    const hits = (await call("searchMeetings", { query: "가격표" })).hits!;
    expect(hits).toMatchObject([{ meetingId: meeting.id, segment: { startMs: 1_000, speaker: "them", text: "다음 주까지 가격표를 보내드릴게요" } }]);
    expect((await call("searchMeetings", { query: "계약서는 제가" })).hits).toHaveLength(1);
    expect((await call("searchMeetings", { query: "가격표", meetingId: meeting.id })).hits).toHaveLength(1);
  });

  it("finds a two-character word, which the trigram index cannot, and treats quotes and wildcards as text", async () => {
    await readyMeeting();
    expect((await call("searchMeetings", { query: "가격" })).hits).toHaveLength(1);
    expect((await call("searchMeetings", { query: "제가" })).hits).toHaveLength(1);
    expect((await call("searchMeetings", { query: "%" })).hits).toEqual([]);
    expect((await call("searchMeetings", { query: '"가격표" OR -x' })).hits).toEqual([]);
    expect((await call("searchMeetings", { query: "없는말입니다" })).hits).toEqual([]);
  });

  // parity: P17-173
  it("searches the transcript a meeting shows, not an earlier one", async () => {
    const meeting = await readyMeeting();
    await call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "groq:whisper-large-v3" });
    await submitTranscript(meeting.id, [{ startMs: 0, endMs: 500, text: "완전히 다른 새 전사" }]);
    expect((await call("searchMeetings", { query: "가격표" })).hits).toEqual([]);
    expect((await call("searchMeetings", { query: "새 전사" })).hits).toHaveLength(1);
  });
});

describe("listing and reading", () => {
  // parity: P23-255
  it("lists the recording meeting first, then the newest, and `latest` is the newest recorded or imported one", async () => {
    service.attachWorker(worker);
    const older = await importFile({ at: "2026-11-01T09:00:00.000Z", title: "지난주" });
    const newer = await importFile({ at: "2026-11-04T09:00:00.000Z", title: "어제" });
    const planned = (await call("planMeeting", { event: { title: "내일 회의", start: "2026-11-06T09:00:00.000Z", origin: "google", ref: "google:t8" } })).meeting!;
    const recording = await meetingOf(call("startMeetingRecording", { title: "지금" }));

    expect((await call("listMeetings")).meetings!.map((meeting) => meeting.id)).toEqual([recording.id, planned.id, newer.id, older.id]);
    expect((await call("listMeetings", { upcoming: true })).meetings!.map((meeting) => meeting.id)).toEqual([planned.id]);
    expect((await call("listMeetings", { imported: true })).meetings!.map((meeting) => meeting.id)).toEqual([newer.id, older.id]);
    expect((await call("listMeetings", { since: "2026-11-03T00:00:00.000Z", imported: true })).meetings!.map((meeting) => meeting.id)).toEqual([newer.id]);
    expect((await detail("latest")).id).toBe(recording.id);
  });

  it("takes the picky://meeting link the app copies wherever a command names a meeting", async () => {
    const meeting = await readyMeeting();
    expect((await detail(`picky://meeting/${meeting.id}`)).id).toBe(meeting.id);
    const range = await call("getMeetingTranscript", { meetingId: `picky://meeting/${meeting.id}?t=00:05`, fromMs: 5_500, toMs: 20_000 });
    expect(range.segments!.map((segment) => segment.text)).toEqual(["네, 그럼 계약서는 제가 정리할게요"]);
    expect(await code(call("getMeeting", { meetingId: "picky://meeting/m_missing" }))).toBe("meetingNotFound");
  });

  it("returns the segments of a time range", async () => {
    const meeting = await readyMeeting();
    const range = await call("getMeetingTranscript", { meetingId: meeting.id, fromMs: 5_500, toMs: 20_000 });
    expect(range.segments!.map((segment) => segment.text)).toEqual(["네, 그럼 계약서는 제가 정리할게요"]);
  });
});

describe("events and planned meetings", () => {
  // parity: P17-172
  it("plans, records, links an event to a recording, and edits attendees and title without a calendar", async () => {
    service.attachWorker(worker);
    const planned = (await call("planMeeting", { event: { title: "파트너 통화", start: "2026-11-05T15:00:00.000Z", attendees: [{ name: "김지원" }], origin: "google", ref: "google:t9" } })).meeting!;
    expect(planned).toMatchObject({ status: "planned", source: "planned", title: "파트너 통화" });

    const recording = await meetingOf(call("startMeetingRecording", { meetingId: planned.id }));
    expect(recording).toMatchObject({ id: planned.id, status: "recording", source: "recorded", event: { title: "파트너 통화" } });
    expect(await code(call("cancelPlannedMeeting", { meetingId: planned.id }))).toBe("meetingWrongState");

    const stray = await importFile();
    const review = { title: "분기 리뷰", start: "2026-11-02T10:00:00.000Z", attendees: [{ name: "박서준" }], origin: "google", ref: "google:review" };
    const linked = await meetingOf(call("linkMeetingEvent", { meetingId: stray.id, event: review }));
    expect(linked).toMatchObject({ title: "분기 리뷰", event: { title: "분기 리뷰", ref: "google:review" }, attendees: [{ name: "박서준" }] });
    const edited = await meetingOf(call("editMeeting", { meetingId: stray.id, title: "분기 리뷰 (1차)" }));
    expect(edited).toMatchObject({ title: "분기 리뷰 (1차)", attendees: [{ name: "박서준" }] });
    expect((await meetingOf(call("unlinkMeetingEvent", { meetingId: stray.id }))).event).toBeUndefined();

    const another = (await call("planMeeting", { event: { title: "취소할 회의", start: "2026-11-09T09:00:00.000Z", origin: "google", ref: "google:t10" } })).meeting!;
    await call("cancelPlannedMeeting", { meetingId: another.id });
    expect(await code(call("getMeeting", { meetingId: another.id }))).toBe("meetingNotFound");
  });
});

describe("a meeting's time, attendees, and Google event", () => {
  const event = (ref: string, attendees: Array<{ name: string; self?: boolean }> = []) => ({ title: "CHRO 1:1", start: "2026-11-04T07:00:00.000Z", end: "2026-11-04T08:00:00.000Z", attendees, origin: "google", ref });

  it("moves an import's start to when it was really recorded, keeping its length, and refuses it while recording", async () => {
    const imported = await importFile();
    const moved = await meetingOf(call("editMeeting", { meetingId: imported.id, startedAt: "2026-11-04T07:00:00.000Z" }));
    expect(moved.startedAt).toBe("2026-11-04T07:00:00.000Z");
    if (imported.durationMs !== undefined) expect(Date.parse(moved.endedAt!) - Date.parse(moved.startedAt!)).toBe(imported.durationMs);
    // The list orders it by the new start too.
    expect((await call("listMeetings")).meetings!.find((meeting) => meeting.id === imported.id)?.startedAt).toBe("2026-11-04T07:00:00.000Z");

    service.attachWorker(worker);
    const recording = await meetingOf(call("startMeetingRecording", { title: "지금 회의" }));
    expect(await code(call("editMeeting", { meetingId: recording.id, startedAt: "2026-11-04T07:00:00.000Z" }))).toBe("meetingWrongState");
  });

  it("takes the attendees from the linked event until the user sets the meeting's own, which then outlive the event", async () => {
    const imported = await importFile();
    await call("linkMeetingEvent", { meetingId: imported.id, event: event("google:chro", [{ name: "나", self: true }, { name: "공필선" }]) });
    expect((await meetingOf(call("getMeeting", { meetingId: imported.id }))).attendees).toEqual([{ name: "나", self: true }, { name: "공필선" }]);

    const own = await meetingOf(call("editMeeting", { meetingId: imported.id, attendees: [{ name: "공필선" }, { name: "CHRO" }] }));
    expect(own.attendees).toEqual([{ name: "공필선" }, { name: "CHRO" }]);
    // The event keeps what the calendar said; the meeting keeps the user's list, also once the event is gone.
    expect(own.event?.attendees).toEqual([{ name: "나", self: true }, { name: "공필선" }]);
    expect((await meetingOf(call("unlinkMeetingEvent", { meetingId: imported.id }))).attendees).toEqual([{ name: "공필선" }, { name: "CHRO" }]);
  });

  it("shows the linked event's place until the user writes the meeting's own, which then outlives the event", async () => {
    const imported = await importFile();
    expect((await meetingOf(call("getMeeting", { meetingId: imported.id }))).location).toBeUndefined();
    await call("linkMeetingEvent", { meetingId: imported.id, event: { ...event("google:chro"), location: "3층 회의실" } });
    expect((await meetingOf(call("getMeeting", { meetingId: imported.id }))).location).toBe("3층 회의실");

    expect((await meetingOf(call("editMeeting", { meetingId: imported.id, location: " 강남 오피스 " }))).location).toBe("강남 오피스");
    expect((await meetingOf(call("unlinkMeetingEvent", { meetingId: imported.id }))).location).toBe("강남 오피스");
    // Cleared by the user: the event's place does not come back.
    await call("linkMeetingEvent", { meetingId: imported.id, event: { ...event("google:chro"), location: "3층 회의실" } });
    expect((await meetingOf(call("editMeeting", { meetingId: imported.id, location: "" }))).location).toBeUndefined();
  });

  it("gives a Google event to the meeting it is linked to: its planned meeting goes, and a recorded one keeps it", async () => {
    const planned = (await call("planMeeting", { event: event("google:chro") })).meeting!;
    const imported = await importFile();
    await call("linkMeetingEvent", { meetingId: imported.id, event: event("google:chro") });
    expect(await code(call("getMeeting", { meetingId: planned.id }))).toBe("meetingNotFound");
    expect((await call("listMeetings")).meetings!.filter((meeting) => meeting.event?.ref === "google:chro").map((meeting) => meeting.id)).toEqual([imported.id]);

    const other = await importFile();
    expect(await code(call("linkMeetingEvent", { meetingId: other.id, event: event("google:chro") }))).toBe("meetingWrongState");
    // Planning it again finds that it already has its meeting.
    expect(await code(call("planMeeting", { event: event("google:chro") }))).toBe("meetingWrongState");
  });

  it("links only Google calendar events", async () => {
    const imported = await importFile();
    await expect((async () => call("linkMeetingEvent", { meetingId: imported.id, event: { title: "화면에서 읽은 일정", start: "2026-11-04T07:00:00.000Z", origin: "screen" } }))()).rejects.toThrow(/google/);
  });
});

describe("settings", () => {
  it("defaults to Apple, keeps the choice, and applies it to the next import unless that import names its own", async () => {
    expect((await call("getMeetingSettings")).settings).toMatchObject({ transcriber: "apple" });
    expect((await call("setMeetingSettings", { transcriber: "groq:whisper-large-v3-turbo" })).settings).toMatchObject({ transcriber: "groq:whisper-large-v3-turbo" });
    service.stop();
    service = build();
    expect((await call("getMeetingSettings")).settings).toMatchObject({ transcriber: "groq:whisper-large-v3-turbo" });

    service.attachWorker(worker);
    const byDefault = await importFile();
    const explicit = await importFile({ transcriber: "apple" });
    expect(byDefault.transcriber).toBe("groq:whisper-large-v3-turbo");
    expect(explicit.transcriber).toBe("apple");
  });
});

describe("the snapshot", () => {
  it("is sent when a client registers and after every change, newest revision last", async () => {
    const snapshots: MeetingsSnapshot[] = [];
    service.attach({ sendMeetingsSnapshot: (snapshot) => snapshots.push(snapshot) });
    expect(snapshots).toMatchObject([{ meetings: [], settings: { transcriber: "apple" } }]);

    service.attachWorker(worker);
    const meeting = await importFile({ title: "스냅샷 회의" });
    expect(snapshots.at(-1)?.meetings).toMatchObject([{ id: meeting.id, title: "스냅샷 회의", status: "transcribing" }]);

    await submitTranscript(meeting.id);
    await expect.poll(() => snapshots.at(-1)?.meetings[0]?.status).toBe("summarizing");
    summarizer.answer(NOTES);
    await expect.poll(() => snapshots.at(-1)?.meetings[0]?.status).toBe("ready");
    expect(snapshots.at(-1)?.meetings[0]?.actionCounts).toMatchObject({ total: 3, open: 3 });

    await call("setMeetingSettings", { transcriber: "groq:whisper-large-v3" });
    expect(snapshots.at(-1)?.settings.transcriber).toBe("groq:whisper-large-v3");
    const revisions = snapshots.map((snapshot) => snapshot.revision);
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
    expect(new Set(revisions.slice(1)).size).toBe(revisions.length - 1);
  });

  it("is not sent for a read", async () => {
    const snapshots: MeetingsSnapshot[] = [];
    service.attach({ sendMeetingsSnapshot: (snapshot) => snapshots.push(snapshot) });
    await call("listMeetings");
    await call("getMeetingSettings");
    expect(snapshots).toHaveLength(1);
  });
});

describe("importing a text transcript", () => {
  const VTT = [
    "WEBVTT", "",
    "00:00:02.000 --> 00:00:05.000", "<v 마야>다음 주까지 가격표를 보내드릴게요</v>", "",
    "00:00:30.000 --> 00:00:34.000", "<v 하르샤>계약서는 제가 정리할게요</v>", "",
  ].join("\n");

  async function transcriptFile(content: string, name = "weekly.vtt"): Promise<string> {
    const file = path.join(root, name);
    await writeFile(file, content);
    return file;
  }

  // parity: P17-171
  it("needs no app and no transcriber: the transcript is kept as a finished run and the notes are written at once", async () => {
    const meeting = await meetingOf(call("importMeeting", { path: await transcriptFile(VTT), title: "주간 회의" }));

    expect(meeting).toMatchObject({ source: "imported", status: "summarizing", textOnly: true, transcriber: "file", durationMs: 34_000, audio: [] });
    expect(meeting.runs).toMatchObject([{ transcriber: "file", state: "done" }]);
    expect(meeting.visibleRunId).toBe(meeting.runs[0]!.id);
    expect(worker.ofType("meetingTranscriptionRequested")).toEqual([]);
    expect(await readFile(path.join(meeting.folder, "transcript", "original.vtt"), "utf8")).toBe(VTT);
    await expect(stat(path.join(meeting.folder, "audio"))).rejects.toThrow();

    await expect.poll(() => summarizer.requests.length).toBe(1);
    expect(summarizer.requests[0]!.transcript).toBe("[00:02] 마야: 다음 주까지 가격표를 보내드릴게요\n[00:30] 하르샤: 계약서는 제가 정리할게요");
    summarizer.answer(NOTES);
    const ready = await untilStatus(meeting.id, "ready");
    expect(ready).toMatchObject({ textOnly: true, notes: { summary: NOTES.summary } });
    expect(ready.actions).toHaveLength(3);
  });

  it("finds what was said in it, with the speaker's name in the text and none as speaker", async () => {
    const meeting = await meetingOf(call("importMeeting", { path: await transcriptFile(VTT) }));

    const hits = (await call("searchMeetings", { query: "계약서" })).hits!;
    expect(hits).toMatchObject([{ meetingId: meeting.id, segment: { startMs: 30_000, text: "하르샤: 계약서는 제가 정리할게요" } }]);
    expect(hits[0]!.segment.speaker).toBeUndefined();
    expect((await call("getMeetingTranscript", { meetingId: meeting.id })).segments).toHaveLength(2);
  });

  // parity: P23-267
  it("cannot be transcribed again or lose its audio, because it has none", async () => {
    service.attachWorker(worker);
    const meeting = await meetingOf(call("importMeeting", { path: await transcriptFile(VTT) }));

    expect(await code(call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "apple" }))).toBe("meetingWrongState");
    expect(await code(call("deleteMeetingAudio", { meetingId: meeting.id }))).toBe("meetingWrongState");
    expect(worker.ofType("meetingTranscriptionRequested")).toEqual([]);
  });

  it("imports the same text once, whatever the file is called, and still summarizes from a text with no times", async () => {
    const plain = "마야: 가격표는 제가 보낼게요\n하르샤: 계약서는 제가 정리할게요\n";
    const first = await call("importMeeting", { path: await transcriptFile(plain, "notes.txt") });
    const again = await call("importMeeting", { path: await transcriptFile(plain, "other-name.md") });

    expect(again).toMatchObject({ duplicate: true, meeting: { id: first.meeting!.id } });
    await expect.poll(() => summarizer.requests.length).toBe(1);
    expect(summarizer.requests[0]!.transcript).toBe("마야: 가격표는 제가 보낼게요\n하르샤: 계약서는 제가 정리할게요");
    expect(first.meeting!.durationMs).toBeUndefined();
  });

  it("refuses a file with no text, and leaves no meeting or folder behind", async () => {
    expect(await code(call("importMeeting", { path: await transcriptFile("\n  \n", "empty.txt") }))).toBe("meetingImportInvalid");
    expect((await call("listMeetings")).meetings).toEqual([]);
    expect(await readdir(path.join(root, "Host", "meetings")).catch(() => [])).toEqual([]);
  });

  it("can be summarized again after a failure, like any imported meeting", async () => {
    const meeting = await meetingOf(call("importMeeting", { path: await transcriptFile(VTT) }));
    await expect.poll(() => summarizer.requests.length).toBe(1);
    summarizer.fail("The primary is busy.");
    expect(await untilStatus(meeting.id, "failed")).toMatchObject({ failure: "The primary is busy." });

    await call("summarizeMeeting", { meetingId: meeting.id });
    await expect.poll(() => summarizer.requests.length).toBe(2);
    summarizer.answer(NOTES);
    expect((await untilStatus(meeting.id, "ready")).textOnly).toBe(true);
  });
});

describe("the memo", () => {
  const PLANNED = { event: { title: "내일 회의", start: "2026-11-06T09:00:00.000Z", origin: "google", ref: "google:t11" } };

  // parity: P17-141
  it("gets one line per added memo: timed while recording, plain once the meeting is over", async () => {
    service.attachWorker(worker);
    const started = await meetingOf(call("startMeetingRecording", { title: "주간 회의" }));
    nowMs += 125_000;

    const during = await meetingOf(call("addMeetingMemo", { meetingId: started.id, text: "  마야가 예산\n결정권자  " }));
    expect(during.memo).toBe("- 02:05 마야가 예산 결정권자");

    const named = await meetingOf(call("addMeetingMemo", { meetingId: started.id, text: "여기서 가격 이야기", atMs: 40_000 }));
    expect(named.memo).toBe("- 02:05 마야가 예산 결정권자\n- 00:40 여기서 가격 이야기");

    await call("stopMeetingRecording");
    const after = await meetingOf(call("addMeetingMemo", { meetingId: started.id, text: "회의 끝나고 떠오른 것" }));
    expect(after.memo).toBe("- 02:05 마야가 예산 결정권자\n- 00:40 여기서 가격 이야기\n- 회의 끝나고 떠오른 것");
    expect((await detail(started.id)).memo).toBe(after.memo);
  });

  it("refuses a memo that is blank or would pass the limit, and a meeting with no memo has none", async () => {
    const meeting = await importFile();
    expect(meeting.memo).toBeUndefined();
    expect(await code(call("addMeetingMemo", { meetingId: meeting.id, text: "   " }))).toBe("meetingInvalid");

    await call("setMeetingMemo", { meetingId: meeting.id, text: "가".repeat(19_990) });
    expect(await code(call("addMeetingMemo", { meetingId: meeting.id, text: "나".repeat(100) }))).toBe("meetingInvalid");
    expect((await detail(meeting.id)).memo).toBe("가".repeat(19_990));
  });

  it("is replaced by setMeetingMemo, line breaks made plain and the ends trimmed, and an empty text clears it", async () => {
    const meeting = await importFile();
    await call("addMeetingMemo", { meetingId: meeting.id, text: "지울 메모" });

    const saved = await meetingOf(call("setMeetingMemo", { meetingId: meeting.id, text: "\r\n# 제목\r\n- [x] 발표자료 보내기\r\n" }));
    expect(saved.memo).toBe("# 제목\n- [x] 발표자료 보내기");

    const cleared = await meetingOf(call("setMeetingMemo", { meetingId: meeting.id, text: "  " }));
    expect(cleared.memo).toBeUndefined();
    expect(() => command("setMeetingMemo", { meetingId: meeting.id, text: "가".repeat(20_001) })).toThrow();
  });

  it("can be written for a planned meeting, before anything is recorded", async () => {
    const planned = await meetingOf(call("planMeeting", PLANNED));
    expect((await meetingOf(call("setMeetingMemo", { meetingId: planned.id, text: "- 물어볼 것: 가격" }))).memo).toBe("- 물어볼 것: 가격");
    expect((await meetingOf(call("addMeetingMemo", { meetingId: planned.id, text: "자료 챙기기" }))).memo).toBe("- 물어볼 것: 가격\n- 자료 챙기기");
  });

  describe("saved with the text the editor opened on", () => {
    it("takes the new text when nothing changed since", async () => {
      const meeting = await importFile();
      await call("setMeetingMemo", { meetingId: meeting.id, text: "첫 줄" });
      const saved = await meetingOf(call("setMeetingMemo", { meetingId: meeting.id, text: "첫 줄 고침", base: "첫 줄" }));
      expect(saved.memo).toBe("첫 줄 고침");
    });

    // parity: P17-174
    it("keeps the lines the card added while the editor was open, after the saved text", async () => {
      const meeting = await importFile();
      await call("setMeetingMemo", { meetingId: meeting.id, text: "- 첫 줄\n- 둘째 줄" });
      await call("addMeetingMemo", { meetingId: meeting.id, text: "편집 중에 추가" });
      await call("addMeetingMemo", { meetingId: meeting.id, text: "또 추가" });

      const saved = await meetingOf(call("setMeetingMemo", { meetingId: meeting.id, text: "- 첫 줄 고침\n- 둘째 줄", base: "- 첫 줄\n- 둘째 줄" }));
      expect(saved.memo).toBe("- 첫 줄 고침\n- 둘째 줄\n- 편집 중에 추가\n- 또 추가");

      const emptied = await meetingOf(call("setMeetingMemo", { meetingId: meeting.id, text: "", base: saved.memo! }));
      expect(emptied.memo).toBeUndefined();
    });

    it("keeps lines appended to a memo the editor opened empty", async () => {
      const meeting = await importFile();
      await call("addMeetingMemo", { meetingId: meeting.id, text: "카드에서" });
      const saved = await meetingOf(call("setMeetingMemo", { meetingId: meeting.id, text: "직접 쓴 글", base: "" }));
      expect(saved.memo).toBe("직접 쓴 글\n- 카드에서");
    });

    it("fails with meetingMemoChanged when the memo was edited elsewhere, and leaves it as it is", async () => {
      const meeting = await importFile();
      await call("setMeetingMemo", { meetingId: meeting.id, text: "- 원래 글" });
      await call("setMeetingMemo", { meetingId: meeting.id, text: "- 다른 곳에서 고친 글" });

      expect(await code(call("setMeetingMemo", { meetingId: meeting.id, text: "- 내가 고친 글", base: "- 원래 글" }))).toBe("meetingMemoChanged");
      expect((await detail(meeting.id)).memo).toBe("- 다른 곳에서 고친 글");
    });

    it("counts the last line being edited as a change, not as an appended line", async () => {
      const meeting = await importFile();
      await call("setMeetingMemo", { meetingId: meeting.id, text: "- 가격은 100" });
      await call("setMeetingMemo", { meetingId: meeting.id, text: "- 가격은 1000" });
      expect(await code(call("setMeetingMemo", { meetingId: meeting.id, text: "x", base: "- 가격은 100" }))).toBe("meetingMemoChanged");
    });

    it("refuses a merged memo that passes the limit", async () => {
      const meeting = await importFile();
      await call("setMeetingMemo", { meetingId: meeting.id, text: "가" });
      await call("addMeetingMemo", { meetingId: meeting.id, text: "나".repeat(50) });
      expect(await code(call("setMeetingMemo", { meetingId: meeting.id, text: "가".repeat(19_990), base: "가" }))).toBe("meetingInvalid");
    });
  });

  it("reaches the summarizer as it is, and again on a new summary", async () => {
    service.attachWorker(worker);
    const meeting = await importFile();
    await call("addMeetingMemo", { meetingId: meeting.id, text: "마야가 예산 결정권자", atMs: 750_000 });
    await call("addMeetingMemo", { meetingId: meeting.id, text: "가격표는 금요일까지" });

    await submitTranscript(meeting.id);
    await expect.poll(() => summarizer.requests.length).toBe(1);
    expect(summarizer.requests[0]!.memo).toBe("- 12:30 마야가 예산 결정권자\n- 가격표는 금요일까지");
    expect(summarizer.requests[0]).not.toHaveProperty("memos");
    summarizer.answer(NOTES);
    await untilStatus(meeting.id, "ready");

    await call("setMeetingMemo", { meetingId: meeting.id, text: "- [x] 계약서는 법무팀 확인" });
    await call("summarizeMeeting", { meetingId: meeting.id });
    await expect.poll(() => summarizer.requests.length).toBe(2);
    expect(summarizer.requests[1]!.memo).toBe("- [x] 계약서는 법무팀 확인");
  });

  it("is left out of the summary request when there is none", async () => {
    await readyMeeting();
    expect(summarizer.requests[0]).not.toHaveProperty("memo");
  });

  it("is kept in picky.db across a Host restart", async () => {
    const meeting = await importFile();
    await call("addMeetingMemo", { meetingId: meeting.id, text: "남아야 하는 메모", atMs: 5_000 });
    service.stop();
    service = build();
    expect((await detail(meeting.id)).memo).toBe("- 00:05 남아야 하는 메모");
  });
});

describe("finishing a Groq wait with Apple", () => {
  const GROQ = "groq:whisper-large-v3-turbo";

  async function waitingOnGroq(): Promise<{ meeting: MeetingDetail; request: Record<string, unknown> }> {
    service.attachWorker(worker);
    const meeting = await importFile({ transcriber: GROQ });
    const request = worker.last("meetingTranscriptionRequested");
    await asWorker("failMeetingTranscript", {
      meetingId: meeting.id, generation: request.generation, runId: request.runId, error: "Groq's hourly share is used up.", retryAt: new Date(nowMs + 3_600_000).toISOString(),
    });
    expect((await detail(meeting.id)).wait?.reason).toBe("groqBudget");
    return { meeting, request };
  }

  it("asks the app again for the same run with the remainder for Apple, and the wait ends", async () => {
    const { meeting, request } = await waitingOnGroq();

    const finishing = await meetingOf(call("finishMeetingTranscriptWithApple", { meetingId: meeting.id }));

    expect(finishing).toMatchObject({ status: "transcribing" });
    expect(finishing.wait).toBeUndefined();
    expect(worker.ofType("meetingTranscriptionRequested")).toHaveLength(2);
    expect(worker.last("meetingTranscriptionRequested")).toMatchObject({ runId: request.runId, generation: request.generation, transcriber: GROQ, remainder: "apple" });

    // The Groq clock no longer asks for this run again at the old time.
    nowMs += 3_600_001;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(worker.ofType("meetingTranscriptionRequested")).toHaveLength(2);

    // What the app then submits for that run is the transcript, and the Mac finished it, so the run and the meeting say `apple`.
    await submitTranscript(meeting.id);
    await expect.poll(() => summarizer.requests.length).toBe(1);
    expect(await detail(meeting.id)).toMatchObject({ transcriber: "apple", runs: [{ id: request.runId, transcriber: "apple" }] });
  });

  it("is refused unless the run waits for Groq's share", async () => {
    service.attachWorker(worker);
    const transcribing = await importFile();
    expect(await code(call("finishMeetingTranscriptWithApple", { meetingId: transcribing.id }))).toBe("meetingWrongState");

    const groqRunning = await importFile({ transcriber: GROQ });
    expect(await code(call("finishMeetingTranscriptWithApple", { meetingId: groqRunning.id }))).toBe("meetingWrongState");

    const ready = await readyMeeting();
    expect(await code(call("finishMeetingTranscriptWithApple", { meetingId: ready.id }))).toBe("meetingWrongState");
    expect(worker.ofType("meetingTranscriptionRequested").filter((event) => event.remainder !== undefined)).toEqual([]);
  });

  it("keeps the wait when the app is away, since the request would be lost", async () => {
    const { meeting } = await waitingOnGroq();
    service.detachWorker(worker);

    expect(await code(call("finishMeetingTranscriptWithApple", { meetingId: meeting.id }))).toBe("meetingNoWorker");
    expect((await detail(meeting.id)).wait?.reason).toBe("groqBudget");
  });
});

describe("meeting context", () => {
  const LONG = "이번 회의는 다음 분기 결제 연동 방식을 B안으로 정하려고 열었고 디자인팀과 결제팀이 함께 들어왔다";

  it("joins the transcriber's vocabulary and the summary from the next run on, and empty text clears it", async () => {
    service.attachWorker(worker);
    const meeting = await importFile();
    await expect.poll(() => worker.ofType("meetingTranscriptionRequested").length).toBe(1);
    expect(worker.last("meetingTranscriptionRequested").vocabulary).not.toContain("Altos 결제 연동");

    const saved = await meetingOf(call("setMeetingContext", { meetingId: meeting.id, text: ` 마야(PM), Altos 결제 연동\r\n${LONG} ` }));
    expect(saved.context).toBe(`마야(PM), Altos 결제 연동\n${LONG}`);

    await submitTranscript(meeting.id);
    await expect.poll(() => summarizer.requests.length).toBe(1);
    expect(summarizer.requests[0]!.context).toBe(saved.context);
    summarizer.answer(NOTES);
    await untilStatus(meeting.id, "ready");

    // Transcribing again carries its short terms; a long sentence is not a word to expect.
    await call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "apple" });
    await expect.poll(() => worker.ofType("meetingTranscriptionRequested").length).toBe(2);
    const vocabulary = worker.last("meetingTranscriptionRequested").vocabulary as string[];
    expect(vocabulary).toEqual(expect.arrayContaining(["마야(PM)", "Altos 결제 연동"]));
    expect(vocabulary).not.toContain(LONG);

    const cleared = await meetingOf(call("setMeetingContext", { meetingId: meeting.id, text: "   " }));
    expect(cleared.context).toBeUndefined();
  });
});

describe("unclear transcript lines", () => {
  const TITLE = "DX 조직 리더 포지션 세 번째 면담";
  const HALLUCINATED = [
    { startMs: 1_000, endMs: 5_000, speaker: "them", text: "다음 주까지 가격표를 보내드릴게요" },
    { startMs: 6_000, endMs: 8_000, speaker: "them", text: "세 번째 면담" },
    { startMs: 9_000, endMs: 12_000, speaker: "them", text: "면담을 통해 면담을 통해 면담을 통해" },
    { startMs: 90_000, endMs: 91_000, speaker: "them", text: "감사합니다" },
    { startMs: 120_000, endMs: 125_000, speaker: "them", text: "계약서는 제가 정리할게요" },
  ];

  it("keeps every line stored and marked, and leaves them out of the summary input, search, and a handoff's context", async () => {
    service.attachWorker(worker);
    const meeting = await importFile({ title: TITLE });
    await expect.poll(() => worker.ofType("meetingTranscriptionRequested").length).toBe(1);
    expect(worker.last("meetingTranscriptionRequested").vocabulary).not.toContain(TITLE);

    await submitTranscript(meeting.id, HALLUCINATED);
    await expect.poll(() => summarizer.requests.length).toBe(1);

    const stored = (await call("getMeetingTranscript", { meetingId: meeting.id })).segments!;
    expect(stored.map((segment) => [segment.text, segment.suspect === true])).toEqual([
      ["다음 주까지 가격표를 보내드릴게요", false], ["세 번째 면담", true], ["면담을 통해", true], ["감사합니다", true], ["계약서는 제가 정리할게요", false],
    ]);
    expect(summarizer.requests[0]!.transcript).toBe("[00:01] them: 다음 주까지 가격표를 보내드릴게요\n[02:00] them: 계약서는 제가 정리할게요");
    expect((await call("searchMeetings", { query: "면담을 통해" })).hits).toEqual([]);
    expect((await call("searchMeetings", { query: "계약서는" })).hits).toHaveLength(1);

    summarizer.answer({ ...NOTES, actions: [{ title: "계약서 정리", owner: "unknown", evidenceMs: 120_000 }] });
    await untilStatus(meeting.id, "ready");
    await call("handOffMeetingActions", { meetingId: meeting.id, numbers: [1], mode: "each" });
    expect(pickles.created[0]!.instructions).toContain("계약서는 제가 정리할게요");
    expect(pickles.created[0]!.instructions).not.toContain("감사합니다");
  });

  it("marks the lines of a transcript stored before the policy once, without resummarizing, and never again", async () => {
    const meeting = await readyMeeting(NOTES, { title: TITLE });
    const runId = new MeetingStore(database).getMeeting(meeting.id)!.visibleRunId!;
    const store = new MeetingStore(database);
    store.replaceSegments(runId, HALLUCINATED.map((segment) => ({ ...segment, speaker: "them" as const })));
    service.stop();
    const asked = summarizer.requests.length;

    service = build();
    service.start();
    await expect.poll(async () => (await call("getMeetingTranscript", { meetingId: meeting.id })).segments!.filter((segment) => segment.suspect).length).toBe(3);

    expect((await call("getMeetingTranscript", { meetingId: meeting.id })).segments).toHaveLength(5);
    expect((await call("searchMeetings", { query: "면담을 통해" })).hits).toEqual([]);
    expect(summarizer.requests.length).toBe(asked);
    expect((await detail(meeting.id)).status).toBe("ready");

    // The pass is recorded: lines stored later are not touched by a restart.
    store.replaceSegments(runId, HALLUCINATED.map((segment) => ({ ...segment, speaker: "them" as const })));
    service.stop();
    service = build();
    service.start();
    await call("getMeeting", { meetingId: meeting.id });
    expect((await call("getMeetingTranscript", { meetingId: meeting.id })).segments!.filter((segment) => segment.suspect)).toEqual([]);
  });

  it("leaves a text transcript the user imported as it is", async () => {
    service.attachWorker(worker);
    const file = path.join(root, "interview.txt");
    await writeFile(file, "[00:01] 마야: 세 번째 면담\n[00:30] 마야: 감사합니다\n");
    const meeting = await meetingOf(call("importMeeting", { path: file, title: TITLE }));
    await expect.poll(() => summarizer.requests.length).toBe(1);
    service.stop();
    service = build();
    service.start();
    await call("getMeeting", { meetingId: meeting.id });
    expect((await call("getMeetingTranscript", { meetingId: meeting.id })).segments!.filter((segment) => segment.suspect)).toEqual([]);
  });
});
