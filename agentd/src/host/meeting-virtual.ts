import { randomUUID } from "node:crypto";
import type {
  MeetingAudioRole,
  MeetingDetail,
  MeetingPersonaInput,
  MeetingReplier,
  MeetingReplyRequest,
  MeetingSegment,
  MeetingSummaryRequest,
  MeetingVirtual as MeetingVirtualSummary,
  MeetingVirtualPersona,
} from "../domain/meeting.js";
import { MEETING_NO_PERSONA_NAME, MEETING_PERSONA_VOICE } from "../domain/meeting.js";
import { meetingContext } from "../domain/meeting-context.js";
import { VIRTUAL_MEETING_HISTORY_LINE_MAX_CHARS, VIRTUAL_MEETING_HISTORY_MAX_LINES } from "../features/virtual-meeting/schema.js";
import type { LogField } from "../local-log.js";
import { createMeetingFolder } from "./meeting-folders.js";
import { MeetingError } from "./meeting-error.js";
import { longestDuration } from "./meeting-mappers.js";
import { MeetingPersonas } from "./meeting-personas.js";
import type { MeetingCommand } from "./meeting-protocol.js";
import type { MeetingDocuments } from "./meeting-documents.js";
import type { MeetingAudioRecord, MeetingPatch, MeetingRecord, MeetingStore, MeetingVirtualRecord } from "./meeting-store.js";

type Command<T extends MeetingCommand["type"]> = Extract<MeetingCommand, { type: T }>;

/** The run transcriber of a virtual meeting: its transcript is written while it runs, never by a transcriber. */
export const VIRTUAL_TRANSCRIBER = "virtual";

/** A worker event without its envelope (`MeetingWorkerClient.sendWorkerEvent`). */
interface WorkerClient {
  sendWorkerEvent(event: Record<string, unknown>): void;
}

/** The meeting service's side of a virtual meeting: its worker, its writes, and the parts a recorded meeting shares. */
export interface MeetingVirtualPort {
  worker(): WorkerClient | undefined;
  requireWorker(): WorkerClient;
  patch(record: MeetingRecord, patch: MeetingPatch): void;
  detail(record: MeetingRecord): MeetingDetail;
  newId(): string;
  /** The meeting's folder (`meetingFolder(...).root`). */
  folder(meetingId: string): string;
  /** `meetingCaptureRequested` for `record` as every capture request is built, `conversation` included. */
  captureEvent(record: MeetingRecord, action: "start" | "pause" | "resume" | "stop", conversation?: { replyPending: boolean; offsetMs: number }): Record<string, unknown>;
  startSummary(record: MeetingRecord): void;
  abortSummary(meetingId: string): void;
  /** The persona list changed: the snapshot carries it again. */
  changed(): void;
  /** Takes away a meeting whose start failed halfway, with its folder, as deleting it does. */
  discard(record: MeetingRecord): Promise<void>;
}

export interface MeetingVirtualOptions {
  store: MeetingStore;
  documents: MeetingDocuments;
  /** `<appSupportDir>/Host/meetings`. */
  rootDir: string;
  port: MeetingVirtualPort;
  /** The primary's conversation model. Without it every reply fails at once with an `error` chunk. */
  replier?: MeetingReplier | undefined;
  now: () => number;
  log?: ((event: string, fields?: Record<string, LogField>) => void) | undefined;
}

/** The reply being written for one meeting: there is at most one per meeting. */
interface Reply {
  turn: number;
  controller: AbortController;
}

/**
 * The capture requests of one meeting's generation that can carry a reply (`start`, `resume`), counted by kind as sent and as reported
 * (`started`, `resumed`: one report each, in the order they were sent), and the one with a reply on its way whose report the Host waits
 * for (VirtualTalk.tla, `hAwait`).
 */
interface Requests {
  generation: number;
  sent: { start: number; resume: number };
  reported: { start: number; resume: number };
  /** The request with `replyPending: true`: its kind and its number among that kind. Undefined when nothing is waited for. */
  awaited?: { kind: "start" | "resume"; number: number } | undefined;
}

/** The files a capture report names, as the service checked them. */
type CheckedFile = Omit<MeetingAudioRecord, "id" | "meetingId"> & { role: MeetingAudioRole };

const NO_REPLIER = "The conversation model is not connected.";
const EMPTY_REPLY = "The reply came back empty.";

/**
 * Consecutive lines of one side, joined: the history a reply request carries. It stays inside what the primary takes
 * (`features/virtual-meeting/schema.ts`), which refuses the whole request otherwise: a line keeps its latest words, and the history its
 * latest lines.
 */
export function replyHistory(segments: readonly MeetingSegment[]): MeetingReplyRequest["history"] {
  const history: MeetingReplyRequest["history"] = [];
  for (const segment of segments) {
    const text = segment.text.trim();
    if (text === "") continue;
    const speaker = segment.speaker === "me" ? "me" : "persona";
    const last = history.at(-1);
    if (last?.speaker === speaker) last.text = `${last.text} ${text}`;
    else history.push({ speaker, text });
  }
  for (const line of history) {
    if (line.text.length > VIRTUAL_MEETING_HISTORY_LINE_MAX_CHARS) line.text = line.text.slice(line.text.length - VIRTUAL_MEETING_HISTORY_LINE_MAX_CHARS).trimStart();
  }
  return history.slice(-VIRTUAL_MEETING_HISTORY_MAX_LINES);
}

/**
 * Virtual meetings in the Host (docs/virtual-meeting-implementation.md 6.1): starting and continuing one, the transcript the app writes
 * while it runs (`submitMeetingUtterance`, `reportMeetingSpoken`), and the persona's replies, which the Host asks of the primary
 * (`MeetingReplier`) and passes to the app a sentence at a time (`meetingReplyChunk`).
 *
 * The rules come from tools/virtual-meeting/tla/VirtualTalk.tla. A reply carries its turn; a new utterance, a cancel, a pause, an end,
 * the worker going away, and the meeting being deleted each stop the reply being written, and a stopped reply sends nothing more. A
 * resume and a continue answer the user's last words when the transcript ends with them, and a cancel that comes before the app reported
 * that resume or start is dropped: the app sent it about the reply it played before. Words and heard sentences are written while
 * the meeting records, is paused, or has been told to end and waits for its capture to finish. Every method is called inside the meeting
 * service's line of changes; only a reply's sentences come later, from the primary, and they only send.
 */
export class MeetingVirtual {
  readonly personas: MeetingPersonas;
  private readonly replies = new Map<string, Reply>();
  private readonly requests = new Map<string, Requests>();

  constructor(private readonly options: MeetingVirtualOptions) {
    this.personas = new MeetingPersonas({ store: options.store, now: options.now });
  }

  private get store(): MeetingStore {
    return this.options.store;
  }

  private get port(): MeetingVirtualPort {
    return this.options.port;
  }

  // MARK: What the meeting shows

  static summary(record: MeetingRecord): { virtual?: MeetingVirtualSummary } {
    if (!record.virtual) return {};
    return { virtual: { personaName: record.virtual.personaName, mode: record.virtual.mode, ...(record.virtual.pausedBySilence ? { pausedBySilence: true } : {}) } };
  }

  static persona(record: MeetingRecord): { persona?: MeetingVirtualPersona } {
    if (!record.virtual) return {};
    const { id, description, opens, feedback } = record.virtual;
    return { persona: { ...(id !== undefined ? { id } : {}), description, opens, feedback } };
  }

  /** What a capture request tells the app's conversation engine. */
  conversation(record: MeetingRecord, replyPending: boolean, offsetMs: number): Record<string, unknown> | undefined {
    if (!record.virtual) return undefined;
    return { mode: record.virtual.mode, personaName: record.virtual.personaName, turn: record.virtual.lastTurn, replyPending, offsetMs };
  }

  /** What the notes of a virtual meeting ask of the summarizer besides a recorded meeting's. */
  summaryRequest(record: MeetingRecord): Pick<MeetingSummaryRequest, "virtual"> {
    if (!record.virtual) return {};
    return { virtual: { personaName: record.virtual.personaName, description: record.virtual.description, feedback: record.virtual.feedback } };
  }

  // MARK: Starting and continuing

  async start(command: Command<"startVirtualMeeting">, remote: boolean): Promise<MeetingDetail> {
    if (remote) throw new MeetingError("meetingRemoteRefused", "A request from the phone cannot start a virtual meeting on the Mac. Start it on the Mac.");
    const worker = this.port.requireWorker();
    this.refuseIfBusy();
    const persona = this.resolvePersona(command);
    const now = this.options.now();
    const id = this.port.newId();
    const virtual: MeetingVirtualRecord = { mode: command.mode, ...persona, pausedBySilence: false, lastTurn: 0 };
    const run = { id: `run-${randomUUID().slice(0, 12)}`, meetingId: id, transcriber: VIRTUAL_TRANSCRIBER, state: "running" as const, createdAt: now };
    await createMeetingFolder(this.options.rootDir, id);
    this.store.transaction(() => {
      this.store.insertMeeting({
        // The agenda is the title, and stays: a summary's suggested title does not replace it.
        id, title: command.title, titleSet: true, source: "virtual", status: "recording", generation: 1, startedAt: now, bytes: 0,
        interrupted: false, awaitingCapture: false, nextActionNumber: 1, autoRecord: false, notesUnread: false, transcriber: VIRTUAL_TRANSCRIBER,
        virtual, createdAt: now, updatedAt: now,
      });
      this.store.insertRun(run);
      this.store.setRunVoiceNames(run.id, [{ voice: MEETING_PERSONA_VOICE, name: virtual.personaName }]);
      this.store.updateMeeting(id, { visibleRunId: run.id });
    });
    let record = this.store.getMeeting(id)!;
    this.port.patch(record, {});
    try {
      const context = command.contextText !== undefined ? meetingContext(command.contextText) : null;
      if (context !== null) this.options.documents.setContext(record, context);
      for (const content of command.materials ?? []) {
        record = this.store.getMeeting(id)!;
        this.options.documents.addMaterial(record, { type: "addMeetingMaterial", id: command.id, protocolVersion: command.protocolVersion, meetingId: id, content });
      }
    } catch (error) {
      // A material refused (an empty one, or more than a meeting keeps) fails the start. The meeting was not started on the app yet; left
      // `recording`, it would hold the microphone for every later start (`meetingRecordingBusy`). A persona this start saved goes too:
      // left, trying again would save a second one of the same name, and `--persona <name>` would no longer find one.
      await this.port.discard(this.store.getMeeting(id) ?? record);
      const savedNow = command.savePersona && command.personaId === undefined ? persona.id : undefined;
      if (savedNow !== undefined && this.personas.delete(savedNow)) this.port.changed();
      throw error;
    }
    record = this.store.getMeeting(id)!;
    const opening = virtual.opens === "persona";
    worker.sendWorkerEvent(this.port.captureEvent(record, "start", { replyPending: opening, offsetMs: 0 }));
    if (opening) this.startReply(record, 0, true);
    this.log("virtual meeting started", { meetingId: id, mode: command.mode });
    return this.port.detail(record);
  }

  /** A finished virtual meeting records again as a new generation; the talk goes on from its transcript. */
  continue(command: Command<"continueVirtualMeeting">, record: MeetingRecord, remote: boolean): MeetingDetail {
    if (remote) throw new MeetingError("meetingRemoteRefused", "A request from the phone cannot continue a virtual meeting on the Mac. Continue it on the Mac.");
    const worker = this.port.requireWorker();
    if (!record.virtual) throw new MeetingError("meetingWrongState", "Only a virtual meeting can be continued.");
    if (record.status !== "ready" && record.status !== "failed") throw new MeetingError("meetingWrongState", `The meeting is ${record.status}; only a finished virtual meeting can be continued.`);
    this.refuseIfBusy();
    this.port.abortSummary(record.id);
    if (record.visibleRunId !== undefined) this.store.updateRun(record.visibleRunId, { state: "running" });
    this.port.patch(record, {
      status: "recording", generation: record.generation + 1, awaitingCapture: false, failure: null, endedAt: null, waitReason: null, waitResumeAt: null,
      pausedBySilence: false, ...(command.mode !== undefined ? { talkMode: command.mode } : {}),
    });
    const updated = this.store.getMeeting(record.id)!;
    const answer = this.pending(updated);
    worker.sendWorkerEvent(this.port.captureEvent(updated, "start", { replyPending: answer, offsetMs: updated.durationMs ?? 0 }));
    if (answer) this.answerPending(updated);
    this.log("virtual meeting continued", { meetingId: record.id, generation: updated.generation });
    return this.port.detail(updated);
  }

  private refuseIfBusy(): void {
    const active = this.store.activeRecording();
    if (active) throw new MeetingError("meetingRecordingBusy", `"${active.title}" is being recorded. End it first.`);
  }

  /** The persona the meeting copies: a saved one, a one-time one (saved too when asked), or none, which is Picky as itself. */
  private resolvePersona(command: Command<"startVirtualMeeting">): Omit<MeetingVirtualRecord, "mode" | "pausedBySilence" | "lastTurn"> {
    if (command.personaId !== undefined && command.persona !== undefined) throw new MeetingError("meetingInvalid", "Name a saved persona or describe one, not both.");
    if (command.personaId !== undefined) {
      const saved = this.personas.get(command.personaId);
      return { id: saved.id, personaName: saved.name, description: saved.description, opens: saved.opens, feedback: saved.feedback };
    }
    if (command.persona !== undefined) {
      const name = command.persona.name?.replace(/\s+/g, " ").trim() || undefined;
      const input = { ...command.persona, name: name ?? MEETING_NO_PERSONA_NAME };
      if (command.savePersona) {
        if (name === undefined) throw new MeetingError("meetingInvalid", "A persona to save needs a name.");
        const saved = this.personas.save(input as MeetingPersonaInput);
        this.port.changed();
        return { id: saved.id, personaName: saved.name, description: saved.description, opens: saved.opens, feedback: saved.feedback };
      }
      return { personaName: input.name, description: input.description.trim(), opens: input.opens, feedback: input.feedback.trim() };
    }
    return { personaName: MEETING_NO_PERSONA_NAME, description: "", opens: "me", feedback: "" };
  }

  // MARK: The worker's reports

  /**
   * The user said something. Written while the meeting is live; while it records, it also answers this turn instead of the last.
   * `fromWorker` is false when the app that sent it went away before its turn in the line came and another registered since: the
   * words stay, but the app now recovering the meeting is not sent a reply (VirtualTalk.tla, HWorkerBack after UCrash).
   */
  utterance(command: Command<"submitMeetingUtterance">, fromWorker = true): void {
    const record = this.live(command.meetingId, command.generation, "utterance");
    if (!record) return;
    this.write(record, { startMs: command.startMs, endMs: Math.max(command.startMs, command.endMs), speaker: "me", text: command.text.trim() || command.text });
    if (command.turn > record.virtual!.lastTurn) this.store.updateMeeting(record.id, { lastTurn: command.turn });
    this.stopReply(record.id);
    if (record.status === "recording" && fromWorker) this.startReply(this.store.getMeeting(record.id)!, command.turn, false);
  }

  /** One sentence the user heard, to its end or until it was cut. */
  spoken(command: Command<"reportMeetingSpoken">): void {
    const record = this.live(command.meetingId, command.generation, "spoken sentence");
    if (!record) return;
    this.write(record, { startMs: command.startMs, endMs: Math.max(command.startMs, command.endMs), speaker: "them", voice: MEETING_PERSONA_VOICE, text: command.text });
  }

  /**
   * The user talked over the reply to `turn`. A cancel for another turn's reply changes nothing, and neither does one that came before
   * the worker reported the resume or start that asked it to wait for a reply (`NoStuckWaiting`): one connection keeps its order, so
   * the app sent it before it handled that request, about the reply it played before, of the same turn number.
   */
  cancel(command: Command<"cancelMeetingReply">): void {
    const record = this.store.getMeeting(command.meetingId);
    if (!record || record.generation !== command.generation) return;
    if (this.waitingForWorker(record.id, record.generation)) {
      this.log("virtual meeting cancel dropped", { meetingId: record.id, turn: command.turn, reason: "sent before the app handled the resume" });
      return;
    }
    if (this.replies.get(record.id)?.turn === command.turn) this.stopReply(record.id);
  }

  /**
   * A capture request goes to the worker (the service builds every one, and sends it at once). A `start` begins its generation's count;
   * one with `replyPending` is the one the Host waits for until the worker reports it. A pause stops the reply, so nothing is waited for
   * until a resume asks again; a stop ends the talk.
   */
  captureRequested(record: MeetingRecord, action: "start" | "pause" | "resume" | "stop", replyPending: boolean): void {
    if (!record.virtual) return;
    let requests = this.requests.get(record.id);
    if (action === "start" || requests?.generation !== record.generation) {
      requests = { generation: record.generation, sent: { start: 0, resume: 0 }, reported: { start: 0, resume: 0 } };
      this.requests.set(record.id, requests);
    }
    if (action === "pause" || action === "stop") {
      requests.awaited = undefined;
      return;
    }
    requests.sent[action] += 1;
    if (replyPending) requests.awaited = { kind: action, number: requests.sent[action] };
  }

  /** The worker reported a `start` (`started`) or a `resume` (`resumed`) handled. */
  captureReported(meetingId: string, generation: number, kind: "start" | "resume"): void {
    const requests = this.requests.get(meetingId);
    if (requests?.generation !== generation) return;
    requests.reported[kind] += 1;
    const awaited = requests.awaited;
    if (awaited?.kind === kind && requests.reported[kind] >= awaited.number) requests.awaited = undefined;
  }

  private waitingForWorker(meetingId: string, generation: number): boolean {
    const requests = this.requests.get(meetingId);
    return requests?.generation === generation && requests.awaited !== undefined;
  }

  /**
   * The virtual meeting a worker's report may be written to: the same generation, and still recording, paused, or told to end and
   * waiting for its capture (`HeardIsWritten`: a sentence cut by the end is still in the recording). Anything else is dropped.
   */
  private live(meetingId: string, generation: number, kind: string): MeetingRecord | undefined {
    const record = this.store.getMeeting(meetingId);
    const live = record?.virtual !== undefined && record.generation === generation && record.visibleRunId !== undefined
      && (record.status === "recording" || record.status === "paused" || record.awaitingCapture);
    if (!live) {
      this.log("virtual meeting report dropped", { meetingId, kind, reason: record ? "not live or older generation" : "meeting deleted" });
      return undefined;
    }
    return record;
  }

  /**
   * Writes one line after every line the run already has (`TranscriptInOrder`). The transcript is read by its start, and the app's
   * times can go back: words the user began before the sentence they cut started playing are reported after it, with the earlier start.
   * Such a line starts where the last one written did, so the transcript, the reply's history, and a resume read the order it was said in.
   */
  private write(record: MeetingRecord, segment: MeetingSegment): void {
    const runId = record.visibleRunId!;
    const floor = this.store.lastSegmentStart(runId) ?? 0;
    const startMs = Math.max(segment.startMs, floor);
    this.store.insertSegments(runId, [{ ...segment, startMs, endMs: Math.max(segment.endMs, startMs) }]);
  }

  // MARK: Pause, resume, end

  /**
   * Whether a reply is owed (`NoUnanswered`): the transcript ends with the user's words, or the persona opens the meeting and has not
   * been heard yet (a pause, an end, or the app going away before its first words).
   */
  pending(record: MeetingRecord): boolean {
    if (!record.virtual || record.visibleRunId === undefined) return false;
    const last = this.store.segments(record.visibleRunId).at(-1);
    return last ? last.speaker === "me" : record.virtual.opens === "persona";
  }

  /** Starts the reply `pending` says is owed: to the user's last words, or the persona's opening (turn 0) when nothing was said. */
  answerPending(record: MeetingRecord): void {
    const opening = record.visibleRunId === undefined || this.store.segments(record.visibleRunId).length === 0;
    this.startReply(record, record.virtual!.lastTurn, opening);
  }

  /**
   * The capture ended (`finished`, or `interrupted` when the app came back from a crash). A virtual meeting is not transcribed: the
   * tracks are kept, the transcript is done, and the notes are written when the user said anything at all.
   */
  finished(record: MeetingRecord, files: readonly CheckedFile[], times: { startedAt?: number | undefined; endedAt: number; interrupted: boolean }): void {
    this.stopReply(record.id);
    this.requests.delete(record.id);
    const segments = record.visibleRunId !== undefined ? this.store.segments(record.visibleRunId) : [];
    const lastEnd = segments.reduce((end, segment) => Math.max(end, segment.endMs), 0);
    const durationMs = longestDuration(files) ?? Math.max(record.durationMs ?? 0, lastEnd);
    this.store.transaction(() => {
      if (files.length > 0) {
        this.store.clearAudio(record.id);
        for (const file of files) this.store.addAudio({ meetingId: record.id, ...file });
      }
      if (record.visibleRunId !== undefined) this.store.updateRun(record.visibleRunId, { state: "done", finishedAt: this.options.now(), error: null });
    });
    this.port.patch(record, {
      awaitingCapture: false, endedAt: times.endedAt, interrupted: times.interrupted, pausedBySilence: false, durationMs, failure: null,
      ...(files.length > 0 ? { bytes: files.reduce((sum, file) => sum + file.bytes, 0) } : {}),
      ...(times.startedAt !== undefined && record.generation === 1 ? { startedAt: times.startedAt } : {}),
    });
    const updated = this.store.getMeeting(record.id)!;
    if (segments.some((segment) => segment.speaker === "me")) this.port.startSummary(updated);
    else this.port.patch(updated, { status: "ready" });
  }

  /** The capture failed or the meeting is being taken away: no reply goes on, and the transcript so far is the meeting's. */
  ended(record: MeetingRecord): void {
    this.stopReply(record.id);
    this.requests.delete(record.id);
    if (record.visibleRunId !== undefined && this.store.getRun(record.visibleRunId)?.state === "running") {
      this.store.updateRun(record.visibleRunId, { state: "done", finishedAt: this.options.now() });
    }
  }

  // MARK: Replies

  /**
   * Asks the primary for the reply to `turn` and passes it to the worker a sentence at a time, then `done`, or `error` when it failed or
   * said nothing. Whatever reply was being written for the meeting stops first (`NoStaleSpeech`).
   */
  startReply(record: MeetingRecord, turn: number, opening: boolean): void {
    this.stopReply(record.id);
    const worker = this.port.worker();
    if (!worker || !record.virtual) return;
    const meetingId = record.id;
    const generation = record.generation;
    const send = (index: number, kind: "text" | "done" | "error", text?: string): void => {
      worker.sendWorkerEvent({ type: "meetingReplyChunk", meetingId, generation, turn, index, kind, ...(text !== undefined ? { text: text.slice(0, 4000) } : {}) });
    };
    const replier = this.options.replier;
    if (!replier) {
      send(0, "error", NO_REPLIER);
      return;
    }
    const reply: Reply = { turn, controller: new AbortController() };
    this.replies.set(meetingId, reply);
    const current = (): boolean => !reply.controller.signal.aborted && this.replies.get(meetingId) === reply;
    let index = 0;
    const finish = (error?: string): void => {
      if (!current()) return;
      this.replies.delete(meetingId);
      if (error === undefined && index > 0) send(index, "done");
      else send(index, "error", error ?? EMPTY_REPLY);
    };
    const onSentence = (sentence: string): void => {
      const text = sentence.trim();
      if (text === "" || !current()) return;
      send(index, "text", text);
      index += 1;
    };
    let written: Promise<void>;
    try {
      written = replier.reply(this.replyRequest(record, opening), onSentence, reply.controller.signal);
    } catch (error) {
      written = Promise.reject(error);
    }
    written.then(
      () => finish(),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (current()) this.log("virtual meeting reply failed", { meetingId, turn, error: message });
        finish(message || "The reply failed.");
      },
    );
  }

  /** Stops the reply being written for the meeting, if any: nothing more of it is sent. */
  stopReply(meetingId: string): void {
    const reply = this.replies.get(meetingId);
    if (!reply) return;
    this.replies.delete(meetingId);
    reply.controller.abort();
  }

  /** The worker went away or the Host stops: every reply stops, and no report of the old worker is waited for. */
  stopAll(): void {
    for (const meetingId of [...this.replies.keys()]) this.stopReply(meetingId);
    this.requests.clear();
  }

  private replyRequest(record: MeetingRecord, opening: boolean): MeetingReplyRequest {
    const virtual = record.virtual!;
    const segments = record.visibleRunId !== undefined ? this.store.segments(record.visibleRunId) : [];
    return {
      meetingId: record.id,
      title: record.title,
      persona: { name: virtual.personaName, description: virtual.description },
      mode: virtual.mode,
      ...(record.context ? { context: record.context } : {}),
      ...(record.memo ? { memo: record.memo } : {}),
      ...this.options.documents.promptMaterials(record.id, { readOnly: true }),
      history: replyHistory(segments),
      opening,
    };
  }

  private log(event: string, fields?: Record<string, LogField>): void {
    this.options.log?.(event, fields);
  }
}
