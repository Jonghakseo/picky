/**
 * The Host's one meeting worker (PickyMeetingCoordinator.swift). The Host decides what happens to a meeting; this does what only a
 * computer can (record it, hold its conversation, turn its sound into text) and reports each outcome with the generation it was asked for.
 *
 * - What touches the recorder runs one after another in the Host's order: a switch is a stop and then a start, and a reply's sentences
 *   never reach a conversation that has not begun. Transcription has a line of its own.
 * - What a conversation heard and said leaves in its order, before the report that it paused or ended.
 * - A conversation never outlives what the Host knows of it. When the connection ends it stops at once, so the microphone is not open
 *   while nobody can answer. Its result and unsent messages wait in memory until the Host asks to recover the meeting.
 */
import type { MeetingSettings } from "@src/domain/meeting";
import { errorMessage, type Log } from "../log";
import type { HostFrame } from "../host/host-client";
import type { Clock } from "../voice/ports";
import { Conversation, type ConversationParts, type ConversationStart, type TalkFloor } from "./conversation";
import type { ReplyChunk } from "./conversation-machine";
import { LiveTextBatches, LiveTranscript } from "./live-transcript";
import { GroqBudgetProblem, MeetingProblem, type CaptureResult, type MeetingPorts, type MeetingProblemCode, type Recording, type SpeechLanguage, type TranscriptionJob } from "./ports";

export interface MeetingWorkerOptions {
  readonly ports: MeetingPorts;
  readonly clock: Clock;
  /** Rejects when the Host refused it or it could not be sent. */
  readonly send: (command: HostFrame) => Promise<void>;
  readonly parts: (start: ConversationStart) => ConversationParts;
  readonly settings: () => MeetingSettings | null;
  readonly language: () => SpeechLanguage;
  /** The other side is about to use the loudspeaker: Picky stops speaking. */
  readonly conversationStarts: () => void;
  readonly changed: () => void;
  readonly log: Log;
}

interface CaptureRequest {
  meetingId: string;
  generation: number;
  action: "start" | "pause" | "resume" | "stop";
  folder: string;
  conversation?: { mode: ConversationStart["mode"]; turn: number; replyPending: boolean; offsetMs: number };
}
type TranscriptionRequest = TranscriptionJob & { generation: number };
interface RecoveryItem { meetingId: string; generation: number; folder: string }

const WORKER_FRAMES: ReadonlySet<string> = new Set(["meetingCaptureRequested", "meetingReplyChunk", "meetingTranscriptionRequested", "meetingTranscriptionCancelled", "meetingRecoveryRequested"]);
export const isWorkerFrame = ({ type }: HostFrame): boolean => WORKER_FRAMES.has(type);

const LIVE_TEXT_CHECK_SECONDS = 20;

/** The Host keeps these sentences; the pages have words of their own for each (`failure.ts` in web/ui). */
const REASONS: Partial<Record<MeetingProblemCode, string>> = {
  systemSoundDenied: "Screen Recording is off for Picky. Turn it on in System Settings > Privacy & Security > Screen & System Audio Recording, then record again.",
  microphoneDenied: "Microphone access is off for Picky. Turn it on in System Settings > Privacy & Security > Microphone, then record again.",
  groqKeyMissing: "No Groq API key is saved. Add one in Picky's settings, or transcribe with Apple instead.",
  handsFreeUnavailable: "Hands-free needs macOS 26 or later. Use push to talk instead.",
  languageUnsupported: "Speech recognition does not support this language on this Mac.",
};
const NOTHING_RECOVERED = "Nothing could be recovered from this recording.";
const plainText = (error: unknown): string => (error instanceof MeetingProblem ? REASONS[error.code] : undefined) ?? errorMessage(error);

interface Recorded { readonly meetingId: string; readonly generation: number; readonly recording: Recording; readonly live: LiveTranscript; stopReports: () => void }

export class MeetingWorker {
  readonly conversation: Conversation;
  /** How far Groq got before its share ran out, by meeting. */
  readonly groqFinishedMs = new Map<string, number>();
  private recorded?: Recorded;
  private talkGeneration = 0;
  private captures: Promise<void> = Promise.resolve();
  private transcriptions: Promise<void> = Promise.resolve();
  private readonly runs = new Map<string, { readonly meetingId: string; readonly runId: string; readonly control: AbortController }>();
  private readonly finished = new Set<string>();
  private reports: Promise<void> = Promise.resolve();
  /** Messages that wait for the recovery, by meeting. An entry exists from the moment its conversation is stopped for a lost connection. */
  private readonly held = new Map<string, HostFrame[]>();
  /** Archived tracks whose end the Host has not heard of. */
  private readonly kept = new Map<string, { readonly generation: number; readonly result: CaptureResult }>();
  private readonly abandoned = new Set<string>();

  constructor(private readonly options: MeetingWorkerOptions) {
    const { clock, parts, changed } = options;
    this.conversation = new Conversation(clock, {
      parts, changed,
      utterance: (meetingId, utterance) => this.report({ type: "submitMeetingUtterance", meetingId, ...utterance }),
      spoken: (meetingId, spoken) => this.report({ type: "reportMeetingSpoken", meetingId, ...spoken }),
      cancelReply: (meetingId, cancel) => this.report({ type: "cancelMeetingReply", meetingId, ...cancel }),
      // Not behind the reports: the Host answers it only after the pause it sends back was carried out.
      silence: (meetingId) => void this.trySend({ type: "pauseMeetingRecording", meetingId, reason: "silence" }),
      stopped: (meetingId, message) => this.capture(async () => {
        if (this.conversation.activeId === meetingId) await this.endEarly(meetingId, this.talkGeneration, new MeetingProblem("captureFailed", message));
      }),
    });
  }

  get recording(): { readonly meetingId: string; readonly live: LiveTranscript } | undefined {
    return this.recorded;
  }

  receive(frame: HostFrame): void {
    switch (frame.type) {
      case "meetingCaptureRequested": return this.captureRequested(frame as HostFrame & CaptureRequest);
      case "meetingReplyChunk": {
        const { meetingId, ...chunk } = frame as HostFrame & ReplyChunk & { meetingId: string };
        return this.capture(async () => { if (this.conversation.activeId === meetingId) this.conversation.receive(chunk); });
      }
      case "meetingTranscriptionRequested": return this.transcriptionRequested(frame as HostFrame & TranscriptionRequest);
      case "meetingTranscriptionCancelled": return this.cancelRuns(frame.meetingId as string, frame.runId as string | undefined);
      case "meetingRecoveryRequested":
        for (const item of frame.meetings as RecoveryItem[]) this.capture(() => this.recover(item));
    }
  }

  /** A recording goes on: it needs nobody. A conversation would wait for ever. */
  disconnected(): void {
    const { conversation } = this;
    conversation.cancelPreparation();
    const meetingId = conversation.activeId;
    if (meetingId === undefined || conversation.preparingId !== undefined) return;
    const generation = this.talkGeneration;
    if (!this.held.has(meetingId)) this.held.set(meetingId, []);
    this.capture(async () => {
      if (conversation.activeId !== meetingId) return;
      try {
        this.kept.set(meetingId, { generation, result: { ...await conversation.stop(), interrupted: true } });
      } catch (error) {
        // The tracks stay where the recovery finds them.
        this.options.log("a conversation could not be archived after the connection ended", { meetingId, error: errorMessage(error) });
      }
    });
  }

  /** The helper is gone, and its microphone with it: the Host asks the next worker to recover. */
  stop(): void {
    this.recorded?.stopReports();
    this.recorded = undefined;
    this.conversation.cancelPreparation();
    for (const { control } of this.runs.values()) control.abort();
    this.runs.clear();
  }

  /** What the talk key may do with the conversation now. */
  get shortcut(): "none" | "pushToTalk" | "handsFree" {
    const idle: readonly TalkFloor[] = ["off", "paused"];
    return idle.includes(this.conversation.floor) ? "none" : this.conversation.mode;
  }

  /** Resolves when everything asked for so far is done. For tests. */
  async settled(): Promise<void> {
    await this.captures;
    await this.transcriptions;
    await this.reports;
  }

  // MARK: Recording

  private capture(work: () => Promise<void>): void {
    this.captures = this.captures.then(work).catch((error: unknown) => this.options.log("a meeting request failed", { error: errorMessage(error) }));
  }

  private captureRequested(request: CaptureRequest): void {
    const { meetingId, generation, action, conversation: talk } = request;
    if (talk && action === "stop" && this.conversation.preparingId === meetingId) {
      // The end does not wait behind a download.
      this.abandoned.add(key(meetingId, generation));
      this.conversation.cancelPreparation();
    }
    this.capture(() => (talk ? this.talk(request, talk) : this.record(request)));
  }

  private async record(request: CaptureRequest): Promise<void> {
    const { meetingId, generation, action } = request;
    try {
      if (action === "start") return await this.startRecording(request);
      if (action === "stop") return await this.stopRecording(request);
      const { recorded } = this;
      if (recorded?.meetingId !== meetingId) throw new MeetingProblem("notRecording", "No meeting is recording.");
      if (action === "pause") await recorded.recording.pause();
      else {
        await recorded.recording.resume();
        recorded.live.resumed();
      }
      await this.tryState(meetingId, generation, action === "pause" ? "paused" : "resumed");
    } catch (error) {
      this.options.log("a meeting recording step failed", { meetingId, action, error: errorMessage(error) });
      if (this.recorded?.meetingId === meetingId) await this.recorded.recording.stop().catch(() => {});
      this.forgetRecording(meetingId);
      await this.reportFailure(meetingId, generation, error);
    }
  }

  private async startRecording({ meetingId, generation, folder }: CaptureRequest): Promise<void> {
    const { ports, clock, language, changed } = this.options;
    const other = this.conversation.activeId ?? this.recorded?.meetingId;
    if (other !== undefined) throw new MeetingProblem("alreadyRecording", `Another meeting is already recording (${other}).`);
    this.finished.delete(key(meetingId, generation));
    const live = new LiveTranscript(() => clock.now());
    const recording = await ports.recorder.start({ folder, language: language() }, (event) => {
      if (event.type === "stopped") return this.recordingStopped(meetingId, event.message);
      live.receive(event);
      changed();
    });
    this.recorded = { meetingId, generation, recording, live, stopReports: this.reportLiveText(meetingId, generation, live) };
    changed();
    // A lost connection does not end a recording: the Host finds it running when it is back.
    await this.tryState(meetingId, generation, "started");
  }

  private async stopRecording({ meetingId, generation, folder }: CaptureRequest): Promise<void> {
    if (this.finished.has(key(meetingId, generation))) return;
    // Ended some other way, as in an earlier run: what the folder holds counts.
    const result = this.recorded?.meetingId === meetingId ? await this.recorded.recording.stop() : await this.options.ports.recorder.recover(folder);
    if (!result) throw new MeetingProblem("notRecording", "No meeting is recording.");
    await this.reportFinished(meetingId, generation, result);
  }

  private recordingStopped(meetingId: string, message: string): void {
    this.options.log("a recording broke off", { meetingId, error: message });
    this.capture(async () => {
      const { recorded } = this;
      if (recorded?.meetingId !== meetingId) return;
      try {
        await this.reportFinished(meetingId, recorded.generation, { ...await recorded.recording.stop(), interrupted: true });
      } catch (error) {
        this.forgetRecording(meetingId);
        await this.reportFailure(meetingId, recorded.generation, error);
      }
    });
  }

  private forgetRecording(meetingId: string): void {
    if (this.recorded?.meetingId !== meetingId) return;
    this.recorded.stopReports();
    this.recorded = undefined;
    this.options.changed();
  }

  /** Settled lines go to the Host about every two minutes. Off, they stay unreported, so turning it on starts with what is still there. */
  private reportLiveText(meetingId: string, generation: number, live: LiveTranscript): () => void {
    const { clock, settings } = this.options;
    const batches = new LiveTextBatches(clock.now());
    let cancel = (): void => {};
    const look = (): void => {
      cancel = clock.after(LIVE_TEXT_CHECK_SECONDS, () => {
        const lines = settings()?.liveCandidates === true ? batches.next(live.lines, clock.now()) : undefined;
        if (lines) void this.trySend({ type: "reportMeetingLiveText", meetingId, generation, lines });
        look();
      });
    };
    look();
    return () => cancel();
  }

  // MARK: Reports

  private async trySend(command: HostFrame): Promise<boolean> {
    try {
      await this.options.send(command);
      return true;
    } catch (error) {
      this.options.log("a meeting report was not sent", { type: command.type, error: errorMessage(error) });
      return false;
    }
  }

  private async tryState(meetingId: string, generation: number, state: "started" | "paused" | "resumed"): Promise<void> {
    await this.trySend({ type: "reportMeetingCapture", meetingId, generation, state });
  }

  private reportState(meetingId: string, generation: number, state: "started" | "paused" | "resumed"): Promise<void> {
    return this.options.send({ type: "reportMeetingCapture", meetingId, generation, state });
  }

  private async reportFinished(meetingId: string, generation: number, { files, interrupted, startedAt, endedAt }: CaptureResult): Promise<void> {
    this.finished.add(key(meetingId, generation));
    this.forgetRecording(meetingId);
    await this.options.send({ type: "reportMeetingCapture", meetingId, generation, state: "finished", files, interrupted, startedAt, endedAt });
  }

  private async reportFailure(meetingId: string, generation: number, error: unknown): Promise<void> {
    await this.trySend({ type: "reportMeetingCapture", meetingId, generation, state: "failed", error: plainText(error) });
  }

  // MARK: Conversations

  private async talk(request: CaptureRequest, { mode, turn, replyPending, offsetMs }: NonNullable<CaptureRequest["conversation"]>): Promise<void> {
    const { meetingId, generation, action, folder } = request;
    const { conversation, recorded, options } = this;
    try {
      if (action === "stop") return await this.stopTalk(request);
      if (action === "start") {
        if (recorded) throw new MeetingProblem("alreadyRecording", `Another meeting is already recording (${recorded.meetingId}).`);
        this.finished.delete(key(meetingId, generation));
        this.kept.delete(meetingId);
        this.held.delete(meetingId);
        this.talkGeneration = generation;
        options.conversationStarts();
        await conversation.start({ meetingId, generation, folder, mode, turn, replyPending, offsetMs });
      } else {
        if (conversation.activeId !== meetingId) throw new MeetingProblem("notRecording", "No meeting is recording.");
        if (action === "pause") await conversation.pause();
        else await conversation.resume(turn, replyPending);
      }
      // A cancel from before must not reach the Host after this, which would take it for one of the reply it starts now.
      await this.reports;
      await this.reportState(meetingId, generation, action === "start" ? "started" : action === "pause" ? "paused" : "resumed");
    } catch (error) {
      // Given up by the Host's stop or a lost connection, which say what happened.
      if (action === "start" && error instanceof MeetingProblem && error.code === "cancelled") return;
      options.log("a conversation step failed", { meetingId, action, error: errorMessage(error) });
      await this.endEarly(meetingId, generation, error);
    }
  }

  private async stopTalk({ meetingId, generation, folder }: CaptureRequest): Promise<void> {
    if (this.finished.has(key(meetingId, generation))) return;
    const kept = this.kept.get(meetingId);
    this.kept.delete(meetingId);
    const wasAbandoned = this.abandoned.delete(key(meetingId, generation));
    let result: CaptureResult | null;
    if (this.conversation.activeId === meetingId) result = await this.conversation.stop();
    else if (kept?.generation === generation) result = kept.result;
    else if (wasAbandoned) {
      const at = this.options.clock.date().toISOString();
      result = { files: [], startedAt: at, endedAt: at, durationMs: 0, interrupted: false };
    } else result = await this.options.ports.recorder.recover(folder);
    if (!result) throw new MeetingProblem("notRecording", "No meeting is recording.");
    await this.reportTalkFinished(meetingId, generation, result);
  }

  /** It cannot go on: what was recorded is kept, and the microphone and the talk key are free again. */
  private async endEarly(meetingId: string, generation: number, failure: unknown): Promise<void> {
    if (this.conversation.activeId === meetingId) {
      try {
        const result = await this.conversation.stop();
        return await this.reportTalkFinished(meetingId, generation, { ...result, interrupted: true });
      } catch (error) {
        this.options.log("a conversation could not be saved", { meetingId, error: errorMessage(error) });
      }
    }
    await this.reports;
    await this.reportFailure(meetingId, generation, failure);
  }

  /** After everything the conversation said. The tracks are saved, so a report that does not arrive waits instead of failing the meeting. */
  private async reportTalkFinished(meetingId: string, generation: number, result: CaptureResult): Promise<void> {
    await this.reports;
    if (await this.sendHeld(meetingId)) {
      try {
        return await this.reportFinished(meetingId, generation, result);
      } catch (error) {
        this.options.log("the end of a conversation was not sent", { meetingId, error: errorMessage(error) });
        this.finished.delete(key(meetingId, generation));
      }
    }
    this.kept.set(meetingId, { generation, result });
  }

  private report(command: HostFrame & { meetingId: string }): void {
    this.reports = this.reports.then(async () => {
      const held = this.held.get(command.meetingId);
      if (held) return void held.push(command);
      if (!(await this.trySend(command))) this.held.get(command.meetingId)?.push(command);
    });
  }

  private async sendHeld(meetingId: string): Promise<boolean> {
    const held = this.held.get(meetingId) ?? [];
    while (held.length > 0) {
      if (!(await this.trySend(held[0]!))) return false;
      held.shift();
    }
    this.held.delete(meetingId);
    return true;
  }

  // MARK: Recovery

  private async recover({ meetingId, generation, folder }: RecoveryItem): Promise<void> {
    await this.reports;
    const kept = this.kept.get(meetingId);
    this.kept.delete(meetingId);
    if (kept?.generation === generation) return await this.reportTalkFinished(meetingId, generation, kept.result);
    if (this.conversation.activeId === meetingId) {
      // The Host lost it: it ends as if this app had died.
      if (this.talkGeneration === generation) await this.endEarly(meetingId, generation, new MeetingProblem("captureFailed", "The connection to the Host ended."));
      return;
    }
    if (this.recorded?.meetingId === meetingId || !(await this.sendHeld(meetingId))) return;
    try {
      const result = await this.options.ports.recorder.recover(folder);
      if (!result) return await this.reportFailure(meetingId, generation, new Error(NOTHING_RECOVERED));
      await this.reportFinished(meetingId, generation, { ...result, interrupted: true });
    } catch (error) {
      await this.reportFailure(meetingId, generation, error);
    }
  }

  // MARK: Transcription

  /** Without a run: every one of the meeting. A cancelled one reports nothing. */
  private cancelRuns(meetingId: string, runId?: string): void {
    for (const [id, run] of this.runs) {
      if (run.meetingId !== meetingId || (runId !== undefined && run.runId !== runId)) continue;
      run.control.abort();
      this.runs.delete(id);
    }
  }

  private transcriptionRequested({ meetingId, generation, runId, transcriber, audio, vocabulary, remainder, speakerCount }: TranscriptionRequest): void {
    // A newer request replaces what the meeting still has under way.
    this.cancelRuns(meetingId);
    const control = new AbortController();
    const id = key(meetingId, runId);
    this.runs.set(id, { meetingId, runId, control });
    const job: TranscriptionJob = { meetingId, runId, transcriber, audio, vocabulary, ...(remainder ? { remainder } : {}), ...(speakerCount === undefined ? {} : { speakerCount }) };
    this.transcriptions = this.transcriptions.then(async () => {
      if (!control.signal.aborted) await this.transcribe(job, generation, control.signal);
      if (this.runs.get(id)?.control === control) this.runs.delete(id);
    });
  }

  private async transcribe(job: TranscriptionJob, generation: number, signal: AbortSignal): Promise<void> {
    const { meetingId, runId } = job;
    const { ports, changed } = this.options;
    const fail = (error: string, retryAt?: string): Promise<boolean> => this.trySend({ type: "failMeetingTranscript", meetingId, generation, runId, error, ...(retryAt === undefined ? {} : { retryAt }) });
    try {
      const transcript = await ports.transcription.transcribe(job, signal);
      if (signal.aborted) return;
      this.groqFinishedMs.delete(meetingId);
      await this.trySend({ type: "submitMeetingTranscript", meetingId, generation, runId, ...transcript });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof GroqBudgetProblem) {
        this.groqFinishedMs.set(meetingId, error.finishedMs);
        await fail(error.message, error.resumeAt);
      } else {
        this.groqFinishedMs.delete(meetingId);
        await fail(plainText(error));
      }
    }
    changed();
  }
}

const key = (meetingId: string, part: number | string): string => `${meetingId}#${part}`;
