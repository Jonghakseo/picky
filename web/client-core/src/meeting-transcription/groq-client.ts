/**
 * One upload to Groq's Whisper (`PickyGroqTranscriptionClient`), paced so that meetings leave most of the request rate to dictation: at
 * most five a minute, and a "too many requests" waits for `retry-after` or 10 s, whichever is longer, doubling up to two minutes.
 */
import { randomUUID } from "node:crypto";
import { isSuccess, readAll, sendRequest } from "../voice/http";
import type { Clock } from "../voice/ports";
import { redacted } from "@src/domain/diagnostic-redaction";
import { TranscriptionProblem, type TranscribedLine } from "./types";

const REQUEST_INTERVAL_SECONDS = 12;
const FIRST_BACKOFF_SECONDS = 10;
const LONGEST_BACKOFF_SECONDS = 120;
const MAXIMUM_ATTEMPTS = 8;
const REQUEST_TIMEOUT_SECONDS = 600;
const SHOWN_BODY_CHARACTERS = 200;

/** Whisper doubts a line itself. The last two are its own limits for a second try: guesses, and text that repeats itself. */
const isSuspect = ({ no_speech_prob: noSpeech, avg_logprob: logprob, compression_ratio: ratio }: VerboseSegment): boolean =>
  (noSpeech ?? 0) > 0.6 || (logprob ?? 0) < -1 || (ratio ?? 0) > 2.4;

interface VerboseSegment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly no_speech_prob?: number | null;
  readonly avg_logprob?: number | null;
  readonly compression_ratio?: number | null;
}

export interface GroqUpload {
  readonly baseURL: URL;
  readonly apiKey: string;
  readonly model: string;
  readonly language?: string;
  readonly prompt?: string;
  readonly audio: Uint8Array;
  /** Where the piece begins in the recording, and how long it is. */
  readonly startSeconds: number;
  readonly seconds: number;
}

/** The lines of a `verbose_json` answer at their place in the recording. Text without lines is one line over the whole piece. */
export function readVerboseAnswer(body: string, startSeconds: number, seconds: number): TranscribedLine[] {
  const ms = (time: number): number => Math.max(0, Math.round((startSeconds + time) * 1_000));
  let lines: TranscribedLine[];
  let whole: string;
  try {
    const { text, segments } = JSON.parse(body) as { readonly text?: string | null; readonly segments?: readonly VerboseSegment[] | null };
    whole = (text ?? "").trim();
    lines = (segments ?? []).map((segment) => ({ startMs: ms(segment.start), endMs: Math.max(ms(segment.start), ms(segment.end)), text: segment.text.trim(), suspect: isSuspect(segment) }));
  } catch (error) {
    throw TranscriptionProblem.failed(`Groq sent an answer Picky cannot read: ${error instanceof Error ? error.message : String(error)}`);
  }
  const spoken = lines.filter(({ text }) => text !== "");
  if (spoken.length > 0 || whole === "") return spoken;
  return [{ startMs: ms(0), endMs: ms(seconds), text: whole, suspect: false }];
}

export class GroqClient {
  private nextRequestAt = 0;

  constructor(private readonly clock: Clock) {}

  async transcribe(upload: GroqUpload, signal: AbortSignal): Promise<TranscribedLine[]> {
    const request = requestFor(upload);
    let backoff = FIRST_BACKOFF_SECONDS;
    for (let attempt = 0; attempt < MAXIMUM_ATTEMPTS; attempt += 1) {
      await this.pace(signal);
      const response = await sendRequest(request, signal);
      const body = (await readAll(response)).toString("utf8");
      if (isSuccess(response)) return readVerboseAnswer(body, upload.startSeconds, upload.seconds);
      const { status } = response;
      if (status === 401 || status === 403) throw TranscriptionProblem.failed(`Groq did not accept the API key (HTTP ${status}).`);
      if (status !== 429) throw TranscriptionProblem.failed(`Groq answered HTTP ${status}: ${[...redacted(body)].slice(0, SHOWN_BODY_CHARACTERS).join("")}`);
      const advised = Number(response.headers.get("retry-after") ?? 0) || 0;
      // A used up hour or day. The Host shows the time and asks again then, instead of "transcribing" without an end.
      if (advised > LONGEST_BACKOFF_SECONDS) throw TranscriptionProblem.budget(new Date(this.clock.date().getTime() + advised * 1_000));
      await this.sleep(Math.max(advised, backoff), signal);
      backoff = Math.min(backoff * 2, LONGEST_BACKOFF_SECONDS);
    }
    throw TranscriptionProblem.failed('Groq kept answering "too many requests".');
  }

  private async pace(signal: AbortSignal): Promise<void> {
    const now = this.clock.now();
    const at = Math.max(now, this.nextRequestAt);
    this.nextRequestAt = at + REQUEST_INTERVAL_SECONDS;
    await this.sleep(at - now, signal);
  }

  private async sleep(seconds: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (seconds <= 0) return;
    await new Promise<void>((resolve, reject) => {
      const giveUp = (): void => {
        stop();
        reject(signal.reason as Error);
      };
      const stop = this.clock.after(seconds, () => {
        signal.removeEventListener("abort", giveUp);
        resolve();
      });
      signal.addEventListener("abort", giveUp, { once: true });
    });
  }
}

function requestFor({ baseURL, apiKey, model, language, prompt, audio }: GroqUpload): Parameters<typeof sendRequest>[0] {
  const boundary = `PickyMeeting-${randomUUID()}`;
  const fields = [["model", model], ["response_format", "verbose_json"], ["temperature", "0"], ["language", language], ["prompt", prompt]] as const;
  const texts = fields.filter(([, value]) => value !== undefined).map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  const file = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="meeting.m4a"\r\nContent-Type: audio/mp4\r\n\r\n`;
  return {
    url: `${baseURL.href.replace(/\/$/, "")}/v1/audio/transcriptions`,
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat([Buffer.from(texts.join("") + file), audio, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    timeoutSeconds: REQUEST_TIMEOUT_SECONDS,
  };
}
