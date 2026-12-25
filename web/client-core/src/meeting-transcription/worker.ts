/**
 * The Host's transcription runs, one after another (`PickyMeetingCoordinator`, its transcription half). The Host answers for the
 * meeting: a run it cancelled reports nothing, and one that waits for Groq is asked for again at the time given here.
 */
import { errorMessage, type Log } from "../log";
import type { HostCommand } from "../host/host-client";
import type { GroqProgressStore } from "./groq-progress";
import type { MeetingTranscriber } from "./transcriber";
import { TranscriptionProblem, type TranscriptionOutput, type TranscriptionRequest } from "./types";

export interface TranscriptionWorkerOptions {
  readonly transcriber: Pick<MeetingTranscriber, "transcribe">;
  readonly progress: GroqProgressStore;
  /** Rejects when the Host did not take it; the Host then asks again when this worker registers next. */
  send(command: HostCommand): Promise<unknown>;
  /** How much of a waiting meeting is written, for its card: "first N min done". Undefined once it does not wait any more. */
  onWaiting?(meetingId: string, finishedMs: number | undefined): void;
  readonly log: Log;
}

export class TranscriptionWorker {
  private readonly runs = new Map<string, { readonly meetingId: string; readonly control: AbortController }>();
  private last: Promise<void> = Promise.resolve();

  constructor(private readonly options: TranscriptionWorkerOptions) {}

  /** `meetingTranscriptionRequested`. It replaces whatever this meeting still has. */
  requested(request: TranscriptionRequest): Promise<void> {
    const { meetingId, runId } = request;
    this.cancelled({ meetingId });
    const run = { meetingId, control: new AbortController() };
    this.runs.set(runId, run);
    this.last = this.last.then(async () => {
      if (!run.control.signal.aborted) await this.perform(request, run.control.signal);
      if (this.runs.get(runId) === run) this.runs.delete(runId);
    });
    return this.last;
  }

  /** `meetingTranscriptionCancelled`. Without a run it means every run of the meeting. */
  cancelled({ meetingId, runId }: { readonly meetingId: string; readonly runId?: string }): void {
    for (const [id, run] of this.runs) {
      if (run.meetingId !== meetingId || (runId !== undefined && id !== runId)) continue;
      run.control.abort();
      this.runs.delete(id);
    }
  }

  private async perform(request: TranscriptionRequest, signal: AbortSignal): Promise<void> {
    const { transcriber, progress, log, onWaiting } = this.options;
    const { meetingId, generation, runId } = request;
    const run = { meetingId, generation, runId };
    let report: HostCommand;
    let finishedMs: number | undefined;
    try {
      report = { type: "submitMeetingTranscript", ...run, ...transcript(await transcriber.transcribe(request, signal)) };
    } catch (error) {
      const resumeAt = error instanceof TranscriptionProblem ? error.resumeAt : undefined;
      if (resumeAt) finishedMs = await progress.finishedMs(runId);
      report = { type: "failMeetingTranscript", ...run, error: errorMessage(error), ...(resumeAt ? { retryAt: resumeAt.toISOString() } : {}) };
    }
    // The Host has moved on.
    if (signal.aborted) return;
    onWaiting?.(meetingId, finishedMs);
    try {
      await this.options.send(report);
      if (report.type === "submitMeetingTranscript") await progress.clear(runId);
    } catch (error) {
      log("meeting transcription not reported", { meetingId, runId, error: errorMessage(error) });
    }
  }
}

function transcript({ durationMs, sentSeconds, lines }: TranscriptionOutput) {
  return {
    durationMs,
    sentSeconds,
    segments: lines.map(({ startMs, endMs, speaker, voice, text, suspect }) => ({ startMs, endMs, ...(speaker ? { speaker } : {}), ...(voice === undefined ? {} : { voice }), text, ...(suspect ? { suspect } : {}) })),
  };
}
