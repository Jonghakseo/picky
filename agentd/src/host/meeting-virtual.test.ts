/**
 * Virtual meetings in the Host, through the meeting service's commands on a real `picky.db` and real meeting folders. The first four
 * tests are the counterexamples TLC found in the first design (docs/virtual-meeting-implementation.md 3, in the table's order), named
 * after the invariant each one broke; the rest cover the other rules of 6.1. A fake `MeetingReplier` lets each test decide when the
 * primary says a sentence, ends, or fails.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  MeetingDetail,
  MeetingReplier,
  MeetingReplyRequest,
  MeetingSummarizer,
  MeetingSummaryRequest,
  MeetingSummaryResult,
} from "../domain/meeting.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { InboxService } from "./inbox-service.js";
import { InboxStore } from "./inbox-store.js";
import { MeetingCommandSchema } from "./meeting-protocol.js";
import { MeetingError, MeetingService, type MeetingCommandContext, type MeetingCommandResult, type MeetingsSnapshot, type MeetingWorkerClient } from "./meeting-service.js";
import { MeetingStore } from "./meeting-store.js";
import { PickyDatabase } from "./picky-db.js";

type Event = Record<string, unknown>;

class FakeWorker implements MeetingWorkerClient {
  readonly events: Event[] = [];
  sendWorkerEvent(event: Event): void {
    this.events.push(event);
  }
  ofType(type: string): Event[] {
    return this.events.filter((event) => event.type === type);
  }
  captures(): Event[] {
    return this.ofType("meetingCaptureRequested");
  }
  /** The reply chunks of one turn, as `kind:text`. */
  chunks(turn?: number): string[] {
    return this.ofType("meetingReplyChunk")
      .filter((event) => turn === undefined || event.turn === turn)
      .map((event) => (event.kind === "text" ? `${String(event.turn)}:${String(event.text)}` : `${String(event.turn)}:${String(event.kind)}`));
  }
}

/** The primary's conversation model, answered by the test a sentence at a time. */
class FakeReplier implements MeetingReplier {
  readonly calls: Array<{ request: MeetingReplyRequest; say: (text: string) => void; end: () => void; fail: (message: string) => void; signal: AbortSignal | undefined }> = [];
  reply(request: MeetingReplyRequest, onSentence: (text: string) => void, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
      this.calls.push({ request, say: onSentence, end: resolve, fail: (message) => reject(new Error(message)), signal });
    });
  }
  last(): FakeReplier["calls"][number] {
    const call = this.calls.at(-1);
    if (!call) throw new Error("no reply was asked for");
    return call;
  }
}

class FakeSummarizer implements MeetingSummarizer {
  readonly requests: MeetingSummaryRequest[] = [];
  private readonly waiting: Array<(result: MeetingSummaryResult) => void> = [];
  summarize(request: MeetingSummaryRequest): Promise<MeetingSummaryResult> {
    this.requests.push(request);
    return new Promise((resolve) => this.waiting.push(resolve));
  }
  answer(result: MeetingSummaryResult): void {
    this.waiting.shift()?.(result);
  }
}

let root: string;
let database: PickyDatabase;
let inbox: InboxService;
let summarizer: FakeSummarizer;
let replier: FakeReplier;
let service: MeetingService;
let worker: FakeWorker;
let nowMs: number;

function build(options: { replier?: MeetingReplier | null } = {}): MeetingService {
  return new MeetingService({
    store: new MeetingStore(database),
    rootDir: path.join(root, "Host", "meetings"),
    summarizer,
    mailbox: inbox,
    pickles: { defaultCwd: () => "/Users/me/work", create: async () => ({ sessionId: "session-1" }) },
    ...(options.replier === null ? {} : { replier: options.replier ?? replier }),
    now: () => nowMs,
    checkIntervalMs: 5,
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-virtual-meetings-"));
  database = new PickyDatabase(path.join(root, "Host", "picky.db"));
  inbox = new InboxService({ store: new InboxStore(database), attachmentsDir: path.join(root, "Host", "inbox-attachments") });
  summarizer = new FakeSummarizer();
  replier = new FakeReplier();
  worker = new FakeWorker();
  workers.length = 0;
  workers.push(worker);
  nowMs = Date.parse("2026-11-22T06:00:00.000Z");
  service = build();
  service.attachWorker(worker);
});
afterEach(async () => {
  service.stop();
  inbox.stop();
  database.close();
  await rm(root, { recursive: true, force: true });
});

let commandCounter = 0;
const call = (type: string, fields: object = {}, context: MeetingCommandContext = {}): Promise<MeetingCommandResult> => {
  commandCounter += 1;
  return service.handle(MeetingCommandSchema.parse({ id: `c${commandCounter}`, protocolVersion: PROTOCOL_VERSION, type, ...fields }), context);
};
const asWorker = (type: string, fields: object, from: FakeWorker = worker): Promise<MeetingCommandResult> => call(type, fields, { worker: from });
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
const transcript = async (meetingId: string): Promise<string[]> =>
  ((await call("getMeetingTranscript", { meetingId })).segments ?? []).map((segment) => `${segment.speaker === "me" ? "me" : `voice-${String(segment.voice)}`}: ${segment.text}`);

async function start(fields: object = {}): Promise<MeetingDetail> {
  return (await call("startVirtualMeeting", { title: "면접 연습", mode: "handsFree", ...fields })).meeting!;
}

/** Every worker the test registered: the generation the app was last told for a meeting may have gone to an earlier one. */
const workers: FakeWorker[] = [];
const generationOf = (meetingId: string): number =>
  workers.flatMap((each) => each.captures()).filter((event) => event.meetingId === meetingId).at(-1)!.generation as number;

let clock = 0;
async function say(meeting: MeetingDetail, turn: number, text: string, from: FakeWorker = worker): Promise<void> {
  clock += 1_000;
  await asWorker("submitMeetingUtterance", { meetingId: meeting.id, generation: generationOf(meeting.id), turn, text, startMs: clock, endMs: clock + 500 }, from);
}
async function heard(meeting: MeetingDetail, turn: number, text: string, interrupted = false): Promise<void> {
  clock += 1_000;
  await asWorker("reportMeetingSpoken", { meetingId: meeting.id, generation: generationOf(meeting.id), turn, text, startMs: clock, endMs: clock + 500, ...(interrupted ? { interrupted } : {}) });
}
/** The app archived the tracks of the conversation and says the capture is over. */
async function finish(meeting: MeetingDetail, from: FakeWorker = worker, options: { interrupted?: boolean } = {}): Promise<void> {
  const mic = path.join(meeting.folder, "audio", "mic.m4a");
  const system = path.join(meeting.folder, "audio", "system.m4a");
  await writeFile(mic, "my voice");
  await writeFile(system, "persona voice");
  await asWorker("reportMeetingCapture", {
    meetingId: meeting.id, generation: generationOf(meeting.id), state: "finished",
    files: [{ role: "mic", path: mic, bytes: 8, durationMs: 90_000 }, { role: "system", path: system, bytes: 13, durationMs: 90_000 }],
    ...(options.interrupted ? { interrupted: true } : {}),
  }, from);
}
/** Lets the replier's settled promise reach the service. */
const replyFlushed = () => new Promise((resolve) => setTimeout(resolve, 0));

const NOTES: MeetingSummaryResult = { summary: "면접 답을 연습했어요.", decisions: [], actions: [], feedback: "- 근거를 수치로 말했어요." };

describe("the counterexamples of the first design", () => {
  it("NoStaleSpeech: talking again before the reply comes stops the first reply, so its words are never played as the answer to the second", async () => {
    const meeting = await start();
    await say(meeting, 1, "자기소개부터 할게요");
    const first = replier.last();
    await say(meeting, 2, "아니, 질문부터 해 주세요");
    const second = replier.last();

    expect(first.signal?.aborted).toBe(true);
    first.say("자기소개 잘 들었어요.");
    second.say("좋아요, 첫 질문입니다.");
    second.end();
    await replyFlushed();

    expect(worker.chunks()).toEqual(["2:좋아요, 첫 질문입니다.", "2:done"]);
    expect(second.request.history).toEqual([{ speaker: "me", text: "자기소개부터 할게요 아니, 질문부터 해 주세요" }]);
  });

  it("NoUnanswered: an utterance the app died before hearing an answer to is answered when the meeting is continued", async () => {
    const meeting = await start();
    await say(meeting, 1, "제 강점은 장애 대응이에요");
    const lost = replier.last();

    // The app goes away mid-reply and registers again: it finishes the meeting from what its recording kept.
    service.detachWorker(worker);
    expect(lost.signal?.aborted).toBe(true);
    const back = new FakeWorker();
    workers.push(back);
    service.attachWorker(back);
    await expect.poll(() => back.ofType("meetingRecoveryRequested").length).toBe(1);
    await finish(meeting, back, { interrupted: true });
    await expect.poll(() => summarizer.requests.length).toBe(1);
    summarizer.answer(NOTES);
    await expect.poll(async () => (await detail(meeting.id)).status).toBe("ready");

    await call("continueVirtualMeeting", { meetingId: meeting.id });
    const restart = back.captures().at(-1)!;
    expect(restart).toMatchObject({ action: "start", generation: 2, conversation: { turn: 1, replyPending: true, offsetMs: 90_000 } });
    const answer = replier.last();
    expect(answer.request.history.at(-1)).toEqual({ speaker: "me", text: "제 강점은 장애 대응이에요" });
    answer.say("어떤 장애였나요?");
    answer.end();
    await replyFlushed();
    expect(back.ofType("meetingReplyChunk")).toEqual([
      { type: "meetingReplyChunk", meetingId: meeting.id, generation: 2, turn: 1, index: 0, kind: "text", text: "어떤 장애였나요?" },
      { type: "meetingReplyChunk", meetingId: meeting.id, generation: 2, turn: 1, index: 1, kind: "done" },
    ]);
  });

  it("NoUnanswered: pausing while the reply is on its way answers the utterance again when the meeting resumes", async () => {
    const meeting = await start();
    await say(meeting, 1, "지원 동기를 말씀드릴게요");
    const cut = replier.last();
    await call("pauseMeetingRecording", { meetingId: meeting.id });
    expect(cut.signal?.aborted).toBe(true);
    cut.say("지원 동기 좋네요.");

    await call("resumeMeetingRecording", { meetingId: meeting.id });
    expect(worker.captures().at(-1)).toMatchObject({ action: "resume", conversation: { turn: 1, replyPending: true } });
    replier.last().say("왜 지금 회사를 떠나려 하세요?");
    replier.last().end();
    await replyFlushed();
    expect(worker.chunks()).toEqual(["1:왜 지금 회사를 떠나려 하세요?", "1:done"]);
  });

  it("HeardIsWritten: a sentence cut by ending the meeting is still written, so the notes read everything the user heard", async () => {
    const meeting = await start();
    await say(meeting, 1, "결제 시스템을 다시 만들었어요");
    replier.last().say("수치로 말해 주세요.");
    replier.last().say("그리고 본인 역할은요?");
    await heard(meeting, 1, "수치로 말해 주세요.");
    await call("stopMeetingRecording", { meetingId: meeting.id });
    // The app reports the sentence the end cut, then that the capture finished.
    await heard(meeting, 1, "그리고 본인", true);
    await finish(meeting);

    expect(await transcript(meeting.id)).toEqual(["me: 결제 시스템을 다시 만들었어요", "voice-1: 수치로 말해 주세요.", "voice-1: 그리고 본인"]);
    await expect.poll(() => summarizer.requests.length).toBe(1);
    expect(summarizer.requests[0]!.transcript).toContain("speaker-1: 그리고 본인");
  });
});

describe("starting a virtual meeting", () => {
  // parity: P23-284, P23-286
  it("copies the persona, keeps the agenda as the title, and lets a persona that opens speak first at turn 0", async () => {
    const saved = (await call("saveMeetingPersona", { persona: { name: "면접관", description: "근거를 파고든다", opens: "persona", feedback: "구조를 봐 줘" } })).personas![0]!;
    const meeting = await start({ personaId: saved.id, contextText: "2차 면접", materials: ["이력서 요약: 결제 5년"] });

    expect(meeting).toMatchObject({
      title: "면접 연습", source: "virtual", status: "recording", transcriber: "virtual",
      virtual: { personaName: "면접관", mode: "handsFree" },
      persona: { id: saved.id, description: "근거를 파고든다", opens: "persona", feedback: "구조를 봐 줘" },
      context: "2차 면접",
    });
    expect(meeting.materials.map((material) => material.text)).toEqual(["이력서 요약: 결제 5년"]);
    expect(worker.captures().at(-1)).toMatchObject({ action: "start", generation: 1, conversation: { mode: "handsFree", personaName: "면접관", turn: 0, replyPending: true, offsetMs: 0 } });
    expect(replier.last().request).toMatchObject({ opening: true, history: [], persona: { name: "면접관", description: "근거를 파고든다" }, context: "2차 면접" });
    replier.last().say("자기소개 부탁드립니다.");
    replier.last().end();
    await replyFlushed();
    expect(worker.chunks(0)).toEqual(["0:자기소개 부탁드립니다.", "0:done"]);

    // Changing the persona later leaves the meeting as it started.
    const changed = (await call("saveMeetingPersona", { personaId: saved.id, persona: { name: "다정한 면접관", description: "격려한다", opens: "me" } })).personas!;
    expect(changed.map((persona) => [persona.id, persona.name])).toEqual([[saved.id, "다정한 면접관"]]);
    expect((await detail(meeting.id)).virtual?.personaName).toBe("면접관");
  });

  // parity: P17-170
  it("talks as Picky with no persona and waits for the user, and saves a one-time persona only when asked", async () => {
    const plain = await start({ mode: "pushToTalk" });
    expect(plain).toMatchObject({ virtual: { personaName: "Picky", mode: "pushToTalk" }, persona: { description: "", opens: "me", feedback: "" } });
    expect(worker.captures().at(-1)).toMatchObject({ conversation: { replyPending: false } });
    expect(replier.calls).toHaveLength(0);
    await call("stopMeetingRecording", { meetingId: plain.id });
    await finish(plain);

    const once = await start({ persona: { name: "코치", description: "짧게 묻는다", opens: "me" } });
    expect(once.persona?.id).toBeUndefined();
    expect((await call("listMeetingPersonas")).personas).toEqual([]);
    await call("stopMeetingRecording", { meetingId: once.id });
    await finish(once);

    const kept = await start({ persona: { name: "코치", description: "짧게 묻는다", opens: "me" }, savePersona: true });
    const personas = (await call("listMeetingPersonas")).personas!;
    expect(personas.map((persona) => persona.name)).toEqual(["코치"]);
    expect(kept.persona?.id).toBe(personas[0]!.id);
  });

  // parity: P17-049
  it("is refused from the phone, without the app, and while another meeting records", async () => {
    expect(await code(call("startVirtualMeeting", { title: "x", mode: "handsFree" }, { remote: true }))).toBe("meetingRemoteRefused");
    await start();
    expect(await code(start())).toBe("meetingRecordingBusy");
    service.detachWorker(worker);
    expect(await code(start())).toBe("meetingNoWorker");
  });

  it("names a missing persona with meetingPersonaNotFound", async () => {
    expect(await code(start({ personaId: "p_gone" }))).toBe("meetingPersonaNotFound");
  });

  it("leaves no meeting behind when its context or materials are refused, so the next start is not busy", async () => {
    expect(await code(start({ materials: ["   "] }))).toBe("meetingInvalid");
    const links = Array.from({ length: 11 }, (_, index) => `https://example.com/doc-${index}`).join("\n");
    const texts = Array.from({ length: 10 }, (_, index) => `메모 ${index}`);
    expect(await code(start({ contextText: links, materials: texts }))).toBe("meetingInvalid");

    expect((await call("listMeetings")).meetings).toEqual([]);
    expect(worker.captures()).toEqual([]);
    expect((await start()).status).toBe("recording");
  });

  it("does not keep a persona saved with a start whose materials were refused, so trying again saves it once", async () => {
    const coach = { persona: { name: "코치", description: "짧게 묻는다", opens: "me" }, savePersona: true };
    expect(await code(start({ ...coach, materials: ["   "] }))).toBe("meetingInvalid");
    expect((await call("listMeetingPersonas")).personas).toEqual([]);

    const meeting = await start({ ...coach, materials: ["이력서 요약"] });
    const personas = (await call("listMeetingPersonas")).personas!;
    expect(personas.map((persona) => persona.name)).toEqual(["코치"]);
    expect(meeting.persona?.id).toBe(personas[0]!.id);
  });

  it("fails every reply at once with an error chunk when no conversation model is connected", async () => {
    service.stop();
    service = build({ replier: null });
    worker = new FakeWorker();
    workers.push(worker);
    service.attachWorker(worker);
    const meeting = await start();
    await say(meeting, 1, "안녕하세요");
    expect(worker.ofType("meetingReplyChunk")).toEqual([
      { type: "meetingReplyChunk", meetingId: meeting.id, generation: 1, turn: 1, index: 0, kind: "error", text: "The conversation model is not connected." },
    ]);
  });
});

describe("the talk", () => {
  it("NoStuckWaiting: a reply always ends, with done after its sentences or error when it failed or said nothing", async () => {
    const meeting = await start();
    await say(meeting, 1, "첫 질문");
    replier.last().fail("model overloaded");
    await replyFlushed();
    await say(meeting, 2, "다시 물어볼게요");
    replier.last().end();
    await replyFlushed();
    expect(worker.chunks()).toEqual(["1:error", "2:error"]);
    expect(worker.ofType("meetingReplyChunk").map((event) => event.text)).toEqual(["model overloaded", "The reply came back empty."]);
  });

  it("NoStaleSpeech: a cancel stops only the reply of its own turn", async () => {
    const meeting = await start();
    await say(meeting, 1, "질문 있어요");
    const reply = replier.last();
    await asWorker("cancelMeetingReply", { meetingId: meeting.id, generation: 1, turn: 0 });
    expect(reply.signal?.aborted).toBe(false);
    await asWorker("cancelMeetingReply", { meetingId: meeting.id, generation: 1, turn: 1 });
    expect(reply.signal?.aborted).toBe(true);
    reply.say("늦은 답");
    await replyFlushed();
    expect(worker.chunks()).toEqual([]);
  });

  it("NoStuckWaiting: a cancel the app sent before it handled a resume does not stop the reply the resume started", async () => {
    const meeting = await start();
    const report = (type: string, fields: object) => asWorker(type, { meetingId: meeting.id, generation: 1, ...fields });
    await say(meeting, 1, "첫 질문");
    replier.last().say("좋은 질문이에요.");
    // Paused while the persona speaks turn 1, then resumed at once: the Host writes turn 1's reply again and asks the app to wait for it.
    await call("pauseMeetingRecording", { meetingId: meeting.id });
    await call("resumeMeetingRecording", { meetingId: meeting.id });
    expect(worker.captures().at(-1)).toMatchObject({ action: "resume", conversation: { turn: 1, replyPending: true } });
    const again = replier.last();

    // The app had not seen the pause yet: the user talked over the old reply, and its cancel of turn 1 comes before the app's reports.
    await report("reportMeetingSpoken", { turn: 1, text: "좋은", startMs: 2_000, endMs: 2_400, interrupted: true });
    await report("cancelMeetingReply", { turn: 1 });
    expect(again.signal?.aborted).toBe(false);
    await report("reportMeetingCapture", { state: "paused" });
    await report("reportMeetingCapture", { state: "resumed" });
    again.say("다시 답할게요.");
    await replyFlushed();
    expect(worker.chunks()).toEqual(["1:좋은 질문이에요.", "1:다시 답할게요."]);

    // Once the app reported the resume, a cancel of turn 1 is about this reply.
    await report("cancelMeetingReply", { turn: 1 });
    expect(again.signal?.aborted).toBe(true);
  });

  it("NoStuckWaiting: a resumed report of an earlier resume does not end the wait for a later one", async () => {
    const meeting = await start();
    const report = (type: string, fields: object) => asWorker(type, { meetingId: meeting.id, generation: 1, ...fields });
    await say(meeting, 1, "첫 질문");
    replier.last().end();
    await call("pauseMeetingRecording", { meetingId: meeting.id });
    await call("resumeMeetingRecording", { meetingId: meeting.id });
    await call("pauseMeetingRecording", { meetingId: meeting.id });
    await call("resumeMeetingRecording", { meetingId: meeting.id });
    const again = replier.last();
    expect(again.request.history.at(-1)).toEqual({ speaker: "me", text: "첫 질문" });

    // The app reports the first pause and resume; it has not handled the second pause and resume yet.
    await report("reportMeetingCapture", { state: "paused" });
    await report("reportMeetingCapture", { state: "resumed" });
    await report("cancelMeetingReply", { turn: 1 });
    expect(again.signal?.aborted).toBe(false);
    await report("reportMeetingCapture", { state: "paused" });
    await report("reportMeetingCapture", { state: "resumed" });
    await report("cancelMeetingReply", { turn: 1 });
    expect(again.signal?.aborted).toBe(true);
  });

  it("TranscriptInOrder: words said while paused are written but not answered, and reports of an older generation are dropped", async () => {
    const meeting = await start();
    await call("pauseMeetingRecording", { meetingId: meeting.id });
    await say(meeting, 1, "혼잣말");
    expect(replier.calls).toHaveLength(0);
    await asWorker("submitMeetingUtterance", { meetingId: meeting.id, generation: 0, turn: 2, text: "옛 세대", startMs: 1, endMs: 2 });
    expect(await transcript(meeting.id)).toEqual(["me: 혼잣말"]);
  });

  it("AgreeAtRest: a silence pause shows on the meeting until it resumes or ends", async () => {
    const meeting = await start();
    await call("pauseMeetingRecording", { meetingId: meeting.id, reason: "silence" });
    expect((await detail(meeting.id)).virtual).toEqual({ personaName: "Picky", mode: "handsFree", pausedBySilence: true });
    expect(worker.captures().at(-1)).toMatchObject({ action: "pause", conversation: { mode: "handsFree" } });
    await call("resumeMeetingRecording", { meetingId: meeting.id });
    expect((await detail(meeting.id)).virtual?.pausedBySilence).toBeUndefined();
  });

  it("HWorkerBack: words the app sent just before it went away are written, and the app that comes back is not answered them", async () => {
    const meeting = await start();
    // The utterance waits in the line of changes while the app goes away and registers again (the model's UCrash, then workerBack).
    clock += 1_000;
    const sent = asWorker("submitMeetingUtterance", { meetingId: meeting.id, generation: generationOf(meeting.id), turn: 1, text: "마지막 말", startMs: clock, endMs: clock + 500 });
    service.detachWorker(worker);
    const back = new FakeWorker();
    workers.push(back);
    service.attachWorker(back);
    await sent;

    expect(await transcript(meeting.id)).toEqual(["me: 마지막 말"]);
    expect(replier.calls).toHaveLength(0);
    // It is answered when the recovered meeting is continued (NoUnanswered).
    await expect.poll(() => back.ofType("meetingRecoveryRequested").length).toBe(1);
  });

  it("TranscriptInOrder: words that cut in before the cut sentence's start are written after it, so the reply and a resume answer them", async () => {
    const meeting = await start();
    const report = (type: string, fields: object) => asWorker(type, { meetingId: meeting.id, generation: 1, ...fields });
    await report("submitMeetingUtterance", { turn: 1, text: "첫 말", startMs: 9_000, endMs: 9_800 });
    await report("reportMeetingSpoken", { turn: 1, text: "문장 A.", startMs: 10_000, endMs: 14_000 });
    await report("reportMeetingSpoken", { turn: 1, text: "문장 B", startMs: 14_300, endMs: 14_900, interrupted: true });
    await report("cancelMeetingReply", { turn: 1 });
    // The recognizer heard the user start before B began to play; the cut-in was noticed only after.
    await report("submitMeetingUtterance", { turn: 2, text: "두 번째 말", startMs: 14_100, endMs: 16_000 });

    expect(await transcript(meeting.id)).toEqual(["me: 첫 말", "voice-1: 문장 A.", "voice-1: 문장 B", "me: 두 번째 말"]);
    const segments = (await call("getMeetingTranscript", { meetingId: meeting.id })).segments!;
    expect(segments.at(-1)).toMatchObject({ startMs: 14_300, endMs: 16_000 });
    expect(replier.last().request.history.at(-1)).toEqual({ speaker: "me", text: "두 번째 말" });

    await call("pauseMeetingRecording", { meetingId: meeting.id });
    await call("resumeMeetingRecording", { meetingId: meeting.id });
    expect(worker.captures().at(-1)).toMatchObject({ action: "resume", conversation: { turn: 2, replyPending: true } });
    expect(replier.last().request.history.at(-1)).toEqual({ speaker: "me", text: "두 번째 말" });
  });

  it("sends the primary history lines within its limits, keeping the latest words of a long stretch", async () => {
    const meeting = await start();
    await call("pauseMeetingRecording", { meetingId: meeting.id });
    for (let turn = 1; turn <= 6; turn += 1) await say(meeting, turn, `${String(turn)}`.repeat(7_000));
    await call("resumeMeetingRecording", { meetingId: meeting.id });

    const history = replier.last().request.history;
    expect(history).toHaveLength(1);
    expect(history[0]!.text.length).toBeLessThanOrEqual(40_000);
    expect(history[0]!.text.endsWith("6".repeat(7_000))).toBe(true);
  });

  it("NoUnanswered: a persona that opens is asked again on resume when the pause came before its first words", async () => {
    const saved = (await call("saveMeetingPersona", { persona: { name: "면접관", description: "파고든다", opens: "persona" } })).personas![0]!;
    const meeting = await start({ personaId: saved.id });
    const opening = replier.last();
    await call("pauseMeetingRecording", { meetingId: meeting.id });
    expect(opening.signal?.aborted).toBe(true);

    await call("resumeMeetingRecording", { meetingId: meeting.id });
    expect(worker.captures().at(-1)).toMatchObject({ action: "resume", conversation: { turn: 0, replyPending: true } });
    expect(replier.calls).toHaveLength(2);
    expect(replier.last().request).toMatchObject({ opening: true, history: [] });
    replier.last().say("자기소개 부탁드립니다.");
    replier.last().end();
    await replyFlushed();
    expect(worker.chunks(0)).toEqual(["0:자기소개 부탁드립니다.", "0:done"]);
  });

  it("NoUnanswered: a persona that opens is asked again when a meeting it never spoke in is continued", async () => {
    const saved = (await call("saveMeetingPersona", { persona: { name: "면접관", description: "파고든다", opens: "persona" } })).personas![0]!;
    const meeting = await start({ personaId: saved.id });
    await call("stopMeetingRecording", { meetingId: meeting.id });
    await finish(meeting);
    expect((await detail(meeting.id)).status).toBe("ready");

    await call("continueVirtualMeeting", { meetingId: meeting.id });
    expect(worker.captures().at(-1)).toMatchObject({ action: "start", generation: 2, conversation: { turn: 0, replyPending: true } });
    expect(replier.last().request).toMatchObject({ opening: true, history: [] });
  });

  it("only the worker may report the talk", async () => {
    const meeting = await start();
    expect(await code(call("submitMeetingUtterance", { meetingId: meeting.id, generation: 1, turn: 1, text: "x", startMs: 0, endMs: 1 }))).toBe("meetingCallerRejected");
  });
});

describe("after the talk", () => {
  // parity: P23-292
  it("writes notes with the persona's feedback, and refuses to transcribe the conversation again", async () => {
    const meeting = await start({ persona: { name: "코치", description: "짧게 묻는다", opens: "me", feedback: "말의 길이를 봐 줘" } });
    await say(meeting, 1, "준비됐어요");
    await call("stopMeetingRecording", { meetingId: meeting.id });
    await finish(meeting);
    await expect.poll(() => summarizer.requests.length).toBe(1);
    expect(summarizer.requests[0]!.virtual).toEqual({ personaName: "코치", description: "짧게 묻는다", feedback: "말의 길이를 봐 줘" });
    summarizer.answer({ ...NOTES, suggestedTitle: "다른 제목" });
    await expect.poll(async () => (await detail(meeting.id)).status).toBe("ready");

    const done = await detail(meeting.id);
    expect(done).toMatchObject({ title: "면접 연습", notes: { feedback: "- 근거를 수치로 말했어요." }, durationMs: 90_000 });
    expect(done.audio.map((file) => file.role)).toEqual(["mic", "system"]);
    expect(done.runs).toMatchObject([{ transcriber: "virtual", state: "done", voiceNames: [{ voice: 1, name: "코치" }] }]);
    expect(await code(call("retranscribeMeeting", { meetingId: meeting.id, transcriber: "apple" }))).toBe("meetingWrongState");
  });

  it("goes straight to ready without notes when the user never spoke", async () => {
    const meeting = await start();
    await call("stopMeetingRecording", { meetingId: meeting.id });
    await finish(meeting);
    expect((await detail(meeting.id)).status).toBe("ready");
    expect(summarizer.requests).toHaveLength(0);
  });

  // parity: P17-154
  it("continues only a finished virtual meeting, as a new generation the old reports cannot reach", async () => {
    const meeting = await start();
    expect(await code(call("continueVirtualMeeting", { meetingId: meeting.id }))).toBe("meetingWrongState");
    await say(meeting, 1, "첫 말");
    replier.last().say("답");
    replier.last().end();
    await replyFlushed();
    await heard(meeting, 1, "답");
    await call("stopMeetingRecording", { meetingId: meeting.id });
    await finish(meeting);
    await expect.poll(() => summarizer.requests.length).toBe(1);
    summarizer.answer(NOTES);
    await expect.poll(async () => (await detail(meeting.id)).status).toBe("ready");

    expect(await code(call("continueVirtualMeeting", { meetingId: meeting.id }, { remote: true }))).toBe("meetingRemoteRefused");
    const continued = (await call("continueVirtualMeeting", { meetingId: meeting.id, mode: "pushToTalk" })).meeting!;
    expect(continued).toMatchObject({ status: "recording", virtual: { mode: "pushToTalk" } });
    expect(worker.captures().at(-1)).toMatchObject({ generation: 2, conversation: { mode: "pushToTalk", turn: 1, replyPending: false, offsetMs: 90_000 } });
    expect(replier.calls).toHaveLength(1);
    await asWorker("reportMeetingSpoken", { meetingId: meeting.id, generation: 1, turn: 1, text: "늦은 보고", startMs: 1, endMs: 2 });
    await say(meeting, 2, "이어서요");
    expect(await transcript(meeting.id)).toEqual(["me: 첫 말", "voice-1: 답", "me: 이어서요"]);
  });

  it("continues the latest virtual meeting for `latest`, even when a recorded meeting is newer", async () => {
    const meeting = await start();
    await call("stopMeetingRecording", { meetingId: meeting.id });
    await finish(meeting);
    const store = new MeetingStore(database);
    store.insertMeeting({
      id: "m_recorded", title: "주간 회의", titleSet: true, source: "recorded", status: "ready", generation: 1, startedAt: nowMs + 60_000, bytes: 0,
      interrupted: false, awaitingCapture: false, nextActionNumber: 1, autoRecord: false, notesUnread: false, createdAt: nowMs + 60_000, updatedAt: nowMs + 60_000,
    });

    expect((await call("continueVirtualMeeting", { meetingId: "latest" })).meeting).toMatchObject({ id: meeting.id, status: "recording" });
    expect((await detail("latest")).id).toBe("m_recorded");
  });

  // parity: P17-049
  it("recording again an ordinary meeting is refused until the virtual one ends", async () => {
    await start();
    expect(await code(call("startMeetingRecording", {}))).toBe("meetingRecordingBusy");
  });
});

describe("personas", () => {
  // parity: P17-169, P17-170
  it("takes the app's starting personas once, then keeps the user's list, and the snapshot carries it", async () => {
    const snapshots: MeetingsSnapshot[] = [];
    service.attach({ sendMeetingsSnapshot: (snapshot) => snapshots.push(snapshot) });
    const seeds = [{ name: "면접관", description: "파고든다" }, { name: "생각 정리 상대", description: "질문한다", opens: "me" }];
    const first = (await call("seedMeetingPersonas", { personas: seeds })).personas!;
    expect(first.map((persona) => [persona.name, persona.opens])).toEqual([["면접관", "persona"], ["생각 정리 상대", "me"]]);

    await call("deleteMeetingPersona", { personaId: first[0]!.id });
    const again = (await call("seedMeetingPersonas", { personas: seeds })).personas!;
    expect(again.map((persona) => persona.name)).toEqual(["생각 정리 상대"]);
    expect(snapshots.at(-1)!.personas.map((persona) => persona.name)).toEqual(["생각 정리 상대"]);
  });

  it("keeps at most 50 personas, and still lets one of them be changed", async () => {
    let last = "";
    for (let index = 0; index < 50; index += 1) {
      last = (await call("saveMeetingPersona", { persona: { name: `상대 ${String(index)}`, description: "질문한다" } })).personas!.at(-1)!.id;
    }
    expect(await code(call("saveMeetingPersona", { persona: { name: "하나 더", description: "질문한다" } }))).toBe("meetingInvalid");
    expect(await code(start({ persona: { name: "하나 더", description: "질문한다", opens: "me" }, savePersona: true }))).toBe("meetingInvalid");
    expect((await call("listMeetings")).meetings).toEqual([]);
    const changed = (await call("saveMeetingPersona", { personaId: last, persona: { name: "바뀐 상대", description: "질문한다" } })).personas!;
    expect(changed).toHaveLength(50);
    expect(changed.some((persona) => persona.name === "바뀐 상대")).toBe(true);
  });

  it("refuses to change a persona that is not in the list instead of adding one", async () => {
    const result = call("saveMeetingPersona", { personaId: "p_gone", persona: { name: "코치", description: "짧게 묻는다" } });
    expect(await code(result)).toBe("meetingPersonaNotFound");
    expect((await call("listMeetingPersonas")).personas).toEqual([]);
  });
});
