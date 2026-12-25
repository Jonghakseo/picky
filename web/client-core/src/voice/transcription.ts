/**
 * Speech to text for one utterance: `BuddyTranscriptionProvider` and its sessions. A network service gets the whole recording once, after
 * the release; the engine on this computer hears it as it is spoken.
 */
import { randomUUID } from "node:crypto";
import type { Log } from "../log";
import { errorMessage } from "../log";
import type { KeyCheck } from "../page/protocol";
import type { VoiceResponse } from "./http";
import { isSuccess, readAll, sendRequest } from "./http";
import type { Clock, RecognizerPort } from "./ports";
import { problemFields, VoiceProblem } from "./provider-errors";
import { hasSpeechLevel, isSilencePhrase, RECORDED_SAMPLE_RATE, wavFile } from "./speech-audio";
import type { KeySource, SecretPort, VoiceEnvironment } from "./voice-settings";
import { readKey } from "./voice-settings";
import type { TranscriptionHints } from "./vocabulary";

export interface TranscriptionListener {
  /** The whole text so far. */
  partial(text: string): void;
  /** Empty when nothing was said. */
  final(text: string): void;
  failed(error: Error): void;
}

export interface TranscriptionSession {
  /** How long after `finish` the dictation goes on with what it has. */
  readonly fallbackSeconds: number;
  append(pcm: Uint8Array): void;
  /** The user stopped talking. */
  finish(): void;
  /** Nothing is reported any more. */
  cancel(): void;
}

export interface Transcriber {
  /** Throws a `VoiceProblem` when the service is not set up. */
  start(hints: TranscriptionHints, listener: TranscriptionListener): Promise<TranscriptionSession>;
}

/** A service that takes a WAV file in a form and answers `{"text": …}`. */
export interface UploadService {
  readonly logName: string;
  readonly url: string;
  readonly key: KeySource;
  /** What to tell the user without a key. */
  readonly missingKey: string;
  readonly noAudio: string;
  authorization(key: string): Readonly<Record<string, string>>;
  /** The form's fields before the file, in order. */
  fields(hints: TranscriptionHints): readonly (readonly [name: string, value: string])[];
  problem(response: VoiceResponse, body: string): VoiceProblem;
  /** The service took this many seconds of audio. */
  readonly onAccepted?: (seconds: number) => void;
}

export interface UploadOptions {
  readonly secrets: SecretPort;
  readonly environment: VoiceEnvironment;
  readonly log: Log;
  readonly clock: Clock;
  readonly timeoutSeconds?: number;
}

const REQUEST_TIMEOUT_SECONDS = 30;
const UPLOAD_FALLBACK_SECONDS = 12;

async function keyOf({ key, missingKey }: UploadService, { secrets, environment }: UploadOptions): Promise<string> {
  const value = await readKey(key, secrets, environment);
  if (value === undefined) throw new VoiceProblem("notConfigured", missingKey);
  return value;
}

export interface AudioFile {
  readonly bytes: Buffer;
  readonly name: string;
  readonly type: string;
}
const recording = (pcm: Uint8Array): AudioFile => ({ bytes: wavFile(pcm), name: "picky-voice.wav", type: "audio/wav" });

/** Written here because `FormData` turns the line breaks of the prompt into CRLF, which the Mac does not send. */
function multipart(audio: AudioFile, fields: ReturnType<UploadService["fields"]>): { readonly body: Buffer; readonly type: string } {
  const boundary = `PickyVoiceBoundary-${randomUUID()}`;
  const texts = fields.map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  const file = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${audio.name}"\r\nContent-Type: ${audio.type}\r\n\r\n`;
  return { body: Buffer.concat([Buffer.from(texts.join("") + file), audio.bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]), type: `multipart/form-data; boundary=${boundary}` };
}

/** Sends the recording and returns what was heard, as the service wrote it. */
export async function transcribe(service: UploadService, audio: AudioFile, fields: ReturnType<UploadService["fields"]>, options: UploadOptions, signal: AbortSignal): Promise<string> {
  const { body: form, type } = multipart(audio, fields);
  const headers = { ...service.authorization(await keyOf(service, options)), "Content-Type": type };
  const response = await sendRequest({ url: service.url, method: "POST", headers, body: form, timeoutSeconds: options.timeoutSeconds ?? REQUEST_TIMEOUT_SECONDS }, signal);
  const body = (await readAll(response)).toString("utf8");
  if (!isSuccess(response)) throw service.problem(response, body);
  return readText(body).trim();
}

function readText(body: string): string {
  try {
    const answer = JSON.parse(body) as { readonly text?: unknown };
    if (typeof answer.text === "string") return answer.text;
  } catch {
    // Said below.
  }
  throw new VoiceProblem("unreadable", "The speech recognition service sent an answer Picky can't read.");
}

export class UploadTranscriber implements Transcriber {
  constructor(private readonly service: UploadService, private readonly options: UploadOptions) {}

  async start(hints: TranscriptionHints, listener: TranscriptionListener): Promise<TranscriptionSession> {
    // Only looked at, so that a missing key shows while the key is held. The request reads it again.
    await keyOf(this.service, this.options);
    return new UploadSession(this.service, this.options, hints, listener);
  }
}

class UploadSession implements TranscriptionSession {
  readonly fallbackSeconds = UPLOAD_FALLBACK_SECONDS;
  private readonly recorded: Uint8Array[] = [];
  private readonly control = new AbortController();
  private isFinished = false;

  constructor(private readonly service: UploadService, private readonly options: UploadOptions, private readonly hints: TranscriptionHints, private readonly listener: TranscriptionListener) {}

  append(pcm: Uint8Array): void {
    if (!this.isFinished) this.recorded.push(pcm.slice());
  }

  finish(): void {
    if (this.isFinished || this.control.signal.aborted) return;
    this.isFinished = true;
    const pcm = Buffer.concat(this.recorded);
    const { logName: provider, noAudio } = this.service;
    if (pcm.length === 0) return this.listener.failed(new VoiceProblem("noAudio", noAudio));
    if (!hasSpeechLevel(pcm)) {
      this.options.log("sttRequestSkipped", { provider, reason: "noSpeechLevelAudio", audioBytes: pcm.length });
      return this.deliver("");
    }
    void this.upload(pcm);
  }

  cancel(): void {
    this.control.abort();
    this.recorded.length = 0;
  }

  private async upload(pcm: Buffer): Promise<void> {
    const { service, options, control } = this;
    const { log, clock } = options;
    const audio = recording(pcm);
    const startedAt = clock.now();
    const fields = () => ({ provider: service.logName, ms: Math.round((clock.now() - startedAt) * 1000), audioBytes: audio.bytes.length });
    log("sttRequestStarted", { provider: service.logName, audioBytes: audio.bytes.length });
    try {
      const text = await transcribe(service, audio, service.fields(this.hints), options, control.signal);
      log("sttRequestFinished", { ...fields(), chars: text.length });
      service.onAccepted?.(pcm.length / 2 / RECORDED_SAMPLE_RATE);
      if (control.signal.aborted) return;
      if (isSilencePhrase(text)) {
        log("sttTranscriptDropped", { provider: service.logName, reason: "silenceHallucination", chars: text.length });
        this.deliver("");
      } else this.deliver(text);
    } catch (error) {
      if (control.signal.aborted) return;
      log("sttRequestFailed", { ...fields(), ...problemFields(error) });
      this.listener.failed(error instanceof Error ? error : new Error(errorMessage(error)));
    }
  }

  private deliver(text: string): void {
    this.listener.partial(text);
    this.listener.final(text);
  }
}

/** Settings' "Check connection": a second of silence. Any answer proves the key, the address and the model; its text does not matter. */
export async function checkTranscription(service: UploadService, options: UploadOptions, signal: AbortSignal): Promise<KeyCheck> {
  const startedAt = options.clock.now();
  try {
    // Neither a language nor hints: only the model is under test.
    const model = service.fields({ agentName: "", contextTerms: [] }).filter(([name]) => name === "model" || name === "model_id");
    await transcribe(service, recording(new Uint8Array(RECORDED_SAMPLE_RATE * 2)), model, options, signal);
    return { result: "connected", milliseconds: Math.round((options.clock.now() - startedAt) * 1000) };
  } catch (error) {
    if (!(error instanceof VoiceProblem)) throw error;
    if (error.code === "rateLimited") return { result: "rateLimited" };
    if (error.code === "notConfigured" || error.status === 401 || error.status === 403) return { result: "invalidKey" };
    return { result: "failed", status: error.status };
  }
}

const RECOGNIZER_FALLBACK_SECONDS = 1.8;

/** The engine behind `RecognizerPort`. When it breaks off after the release, what it had understood counts (`AppleSpeechTranscriptionProvider`). */
export class OnDeviceTranscriber implements Transcriber {
  constructor(private readonly recognizer: RecognizerPort) {}

  async start(hints: TranscriptionHints, listener: TranscriptionListener): Promise<TranscriptionSession> {
    let latest = "";
    let isFinished = false;
    let isOver = false;
    const end = (report: () => void): void => {
      if (isOver) return;
      isOver = true;
      report();
    };
    const stream = await this.recognizer.open([hints.agentName, ...hints.contextTerms], {
      partial: (text) => {
        // An empty update takes nothing back.
        if (isOver || text.trim() === "") return;
        latest = text;
        listener.partial(text);
      },
      final: (text) => end(() => listener.final(text.trim() === "" ? latest : text)),
      failed: (message) => end(() => (isFinished && latest !== "" ? listener.final(latest) : listener.failed(new Error(message)))),
    });
    return {
      fallbackSeconds: RECOGNIZER_FALLBACK_SECONDS,
      append: (pcm) => { if (!isFinished) stream.write(pcm); },
      finish: () => {
        if (isFinished || isOver) return;
        isFinished = true;
        stream.finish();
      },
      cancel: () => end(() => stream.cancel()),
    };
  }
}

