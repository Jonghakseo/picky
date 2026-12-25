/**
 * One run from audio files to lines (`PickyMeetingAudioTranscriber`, `PickyMeetingGroqTranscriber`, `PickyMeetingDiarizingTranscriber`):
 * the tracks become one mix, Groq or this computer writes it down, the tracks' loudness says who spoke, and the diarizer adds voices.
 */
import { errorMessage, type Log } from "../log";
import type { Clock } from "../voice/ports";
import { MAXIMUM_UPLOAD_BYTES, planChunks, spellingPrompt } from "./chunk-planner";
import { billedSeconds, type GroqAudioBudget } from "./groq-budget";
import type { GroqClient } from "./groq-client";
import { finishedThroughMs, planSignature, type GroqProgress, type GroqProgressStore } from "./groq-progress";
import { powerDB, speakerBetween } from "./levels";
import { TranscriptionProblem, type MeetingAudioPort, type MeetingMix, type TranscribedLine, type TranscriptionOutput, type TranscriptionRequest } from "./types";
import { attributeVoices } from "./voice-attribution";

/** `PickyMeetingFailureCopy.AppReason`: the page knows this sentence and shows its own. */
const NO_KEY = "No Groq API key is saved. Add one in Picky's settings, or transcribe with Apple instead.";
/** Less than this after Groq's last piece is the silence at the end. */
const SHORTEST_REMAINDER_MS = 1_000;
const DEFAULT_WAIT_MS = 3_600_000;

/** Read for every run, so that what is saved in Settings counts for the next one. */
export interface GroqConfiguration {
  readonly baseURL: URL;
  apiKey(): Promise<string | undefined>;
  /** The "Groq dictation language" of Settings. */
  languageSetting(): string | undefined;
  /** The language Picky is shown in, such as `ko` or `en-US`. */
  appLanguage(): string;
}

export interface TranscriberOptions {
  readonly audio: MeetingAudioPort;
  readonly groq: GroqConfiguration;
  readonly client: GroqClient;
  readonly budget: GroqAudioBudget;
  readonly progress: GroqProgressStore;
  readonly clock: Clock;
  readonly log: Log;
}

/** The language set for Groq wins; else the app's, as two letters. */
export function groqLanguage(setting: string | undefined, appLanguage: string): string {
  return setting?.trim() || new Intl.Locale(appLanguage).language;
}

export class MeetingTranscriber {
  constructor(private readonly options: TranscriberOptions) {}

  async transcribe(request: TranscriptionRequest, signal: AbortSignal): Promise<TranscriptionOutput> {
    const { transcriber, remainder } = request;
    const isLocal = remainder === "apple" || transcriber === "apple";
    // Before the audio is touched: without a key nothing would come of it.
    const apiKey = isLocal ? undefined : (await this.options.groq.apiKey())?.trim();
    if (!isLocal && !apiKey) throw new TranscriptionProblem("groqKeyMissing", NO_KEY);
    const mix = await this.options.audio.mix(request.audio, signal);
    let output: TranscriptionOutput;
    try {
      const written = apiKey ? await this.onGroq(request, transcriber.slice("groq:".length), apiKey, mix, signal) : await this.onThisComputer(request, mix, signal);
      output = { ...written, lines: written.lines.map((line) => ({ ...line, speaker: speakerBetween(mix.tracks, line.startMs, line.endMs) })) };
    } finally {
      await mix.dispose();
    }
    return { ...output, lines: await this.withVoices(request, output.lines, signal) };
  }

  /** What Groq finished stays; only the recording after it is done here. Without anything saved that is all of it. */
  private async onThisComputer({ runId, remainder }: TranscriptionRequest, mix: MeetingMix, signal: AbortSignal): Promise<TranscriptionOutput> {
    const kept = remainder ? await this.options.progress.read(runId) : undefined;
    const startMs = kept ? finishedThroughMs(kept) : 0;
    const isWorthIt = !remainder || startMs + SHORTEST_REMAINDER_MS < mix.durationMs;
    const rest = isWorthIt ? await this.options.audio.recognize(mix, startMs / 1_000, signal) : [];
    const moved = rest.map((line) => ({ ...line, ...later(line, startMs), ...(line.words ? { words: line.words.map((word) => ({ ...word, ...later(word, startMs) })) } : {}) }));
    return {
      durationMs: mix.durationMs,
      sentSeconds: kept?.sentSeconds ?? 0,
      lines: [...(kept?.segments ?? []), ...moved].sort((left, right) => left.startMs - right.startMs),
    };
  }

  private async onGroq({ runId, vocabulary }: TranscriptionRequest, model: string, apiKey: string, mix: MeetingMix, signal: AbortSignal): Promise<TranscriptionOutput> {
    const { groq, client, budget, progress, clock } = this.options;
    const common = { baseURL: groq.baseURL, apiKey, model, language: groqLanguage(groq.languageSetting(), groq.appLanguage()), prompt: spellingPrompt(vocabulary) };
    const chunks = planChunks(mix.mix.map(powerDB));
    const plan = planSignature(chunks);
    const state: GroqProgress = await progress.resume(runId, model, plan) ?? { model, plan, finishedChunks: 0, sentSeconds: 0, segments: [] };
    for (const { start, end } of chunks.slice(state.finishedChunks)) {
      signal.throwIfAborted();
      const seconds = end - start;
      const billed = billedSeconds(seconds);
      this.requireRoom(billed);
      const audio = await mix.encode(start, end, signal);
      if (audio.length > MAXIMUM_UPLOAD_BYTES) throw TranscriptionProblem.failed(`A piece of audio is ${Math.trunc(audio.length / 1_000_000)} MB, over Groq's 25 MB upload limit.`);
      const lines = await client.transcribe({ ...common, audio, startSeconds: start, seconds }, signal);
      budget.record(billed, "meeting", clock.date());
      state.finishedChunks += 1;
      state.sentSeconds += seconds;
      state.segments.push(...lines.map(({ startMs, endMs, text, suspect }) => ({ startMs, endMs, text, suspect })));
      // After every piece: a wait, a failure, and the end of this process all go on from here.
      await progress.save(runId, state);
    }
    return { durationMs: mix.durationMs, sentSeconds: state.sentSeconds, lines: state.segments };
  }

  private requireRoom(seconds: number): void {
    const { budget, clock } = this.options;
    const now = clock.date();
    if (budget.meetingRoom(now) < seconds) throw TranscriptionProblem.budget(budget.meetingTimeFor(seconds, now) ?? new Date(now.getTime() + DEFAULT_WAIT_MS));
  }

  /** The voices are an extra: without them the transcript goes out as it is. */
  private async withVoices({ audio, runId, speakerCount }: TranscriptionRequest, lines: readonly TranscribedLine[], signal: AbortSignal): Promise<readonly TranscribedLine[]> {
    if (lines.length === 0) return lines;
    try {
      return attributeVoices(await this.options.audio.voiceTurns(audio, speakerCount, signal), lines);
    } catch (error) {
      signal.throwIfAborted();
      this.options.log("meeting diarization skipped", { runId, error: errorMessage(error) });
      return lines;
    }
  }
}

const later = ({ startMs, endMs }: { readonly startMs: number; readonly endMs: number }, by: number) => ({ startMs: startMs + by, endMs: endMs + by });
