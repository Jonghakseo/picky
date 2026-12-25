/**
 * Writes down what a phone recorded, with the speech service of this computer's settings (`PickyRemoteDictationTranscriber`), and keeps the
 * Host told whether it could, which is what the phone's microphone button follows. It never raises a question here: nobody may be sitting
 * in front of it.
 */
import { readFile } from "node:fs/promises";
import type { RemoteDictationOutcome, RemoteDictationReadiness } from "@src/host/remote-access-protocol";
import type { HostCommand, HostFrame } from "../host/host-client";
import { errorMessage, type Log } from "../log";
import type { AudioFilePort } from "../native/port";
import type { RecognizerPort } from "../voice/ports";
import { VoiceProblem } from "../voice/provider-errors";
import { hasSpeechLevel, isSilencePhrase, recordedSamples } from "../voice/speech-audio";
import { OnDeviceTranscriber, transcribe } from "../voice/transcription";
import { uploadService, type TranscriptionServiceOptions } from "../voice/transcription-services";
import { voiceText } from "../voice/voice-text";
import { azureURL, transcriptionChoice, type VoiceSettings } from "../voice/voice-settings";

/** Long enough for a voice memo, short enough that the phone's message box is not held for ever. */
const LIMIT_SECONDS = 120;

export interface PhoneDictationOptions extends TranscriptionServiceOptions {
  settings(): VoiceSettings;
  /** Which keys the system's store has. */
  hasKey(account: string): boolean;
  agentName(): string;
  /** The recognizer of this computer and what reads a recording for it, while there is a native helper with both. */
  onDevice(): { recognizer: RecognizerPort; files: AudioFilePort } | undefined;
  send(command: HostCommand): void;
  log: Log;
}

/** What each format is called and about how many bytes a second of it has, for Groq's limits, where the length is not written down. */
const FORMATS: ReadonlyArray<readonly [mime: RegExp, extension: string, bytesPerSecond: number]> = [
  [/wav/, "wav", 32_000], [/mp4|m4a|aac/, "m4a", 16_000], [/webm/, "webm", 4_000], [/ogg|opus/, "ogg", 4_000], [/mpeg|mp3/, "mp3", 16_000],
];

class UnreadableRecording extends Error {}
const readable = <Value>(reading: Promise<Value>): Promise<Value> => reading.catch((error: unknown) => { throw new UnreadableRecording(errorMessage(error)); });

export class PhoneDictation {
  private reported?: RemoteDictationReadiness;
  private isServed = false;

  constructor(private readonly options: PhoneDictationOptions) {}

  readiness(): RemoteDictationReadiness {
    const { settings, environment, hasKey, onDevice } = this.options;
    const choice = transcriptionChoice(settings(), environment);
    // The recognizer needs the helper to read what a phone records, and no permission of its own.
    if (choice.service === "onDevice") return onDevice() ? "ready" : "macUnavailable";
    if (choice.service === "azure" && azureURL(choice.azure, "audio/transcriptions") === undefined) return "macService";
    const { accounts, variable } = choice.key;
    return accounts.some(hasKey) || (variable !== undefined && (environment[variable] ?? "").trim() !== "") ? "ready" : "macService";
  }

  /** The settings, a key or the helper changed. */
  refresh(): void {
    if (!this.isServed) return;
    const readiness = this.readiness();
    if (readiness === this.reported) return;
    this.reported = readiness;
    this.options.send({ type: "reportRemoteDictation", readiness });
  }

  /** This Host runs remote access itself. */
  served(): void {
    if (this.isServed) return;
    this.isServed = true;
    this.refresh();
  }

  disconnected(): void {
    this.isServed = false;
    this.reported = undefined;
  }

  receive({ requestId, filePath, mime }: HostFrame): void {
    void this.write(String(filePath), String(mime)).then((outcome) => this.options.send({ type: "answerRemoteDictation", requestId, outcome }));
  }

  private async write(filePath: string, mime: string): Promise<RemoteDictationOutcome> {
    const refuse = (code: Extract<RemoteDictationOutcome, { ok: false }>["code"], message: string): RemoteDictationOutcome => ({ ok: false, code, message: message.slice(0, 2_000) });
    const readiness = this.readiness();
    if (readiness !== "ready") return refuse(readiness, "No speech service is ready.");
    const { clock, language, log } = this.options;
    const limit = new AbortController();
    const callOff = clock.after(LIMIT_SECONDS, () => limit.abort());
    try {
      const text = (await this.words(await readable(readFile(filePath)), filePath, mime, limit.signal)).trim();
      return text === "" || isSilencePhrase(text) ? refuse("noSpeech", voiceText(language(), "settings.remote.error.dictationNoSpeech")) : { ok: true, text };
    } catch (error) {
      log("a phone's recording was not written down", { error: errorMessage(error) });
      if (limit.signal.aborted) return refuse("failed", voiceText(language(), "settings.remote.error.dictationTimedOut"));
      if (error instanceof UnreadableRecording) return refuse("failed", voiceText(language(), "settings.remote.error.dictationUnreadable"));
      return refuse(error instanceof VoiceProblem && error.code === "notConfigured" ? "macService" : "failed", errorMessage(error));
    } finally {
      callOff();
    }
  }

  private async words(bytes: Buffer, filePath: string, mime: string, signal: AbortSignal): Promise<string> {
    const { options } = this;
    const samples = recordedSamples(bytes);
    if (samples && !hasSpeechLevel(samples)) return "";
    const settings = options.settings();
    const choice = transcriptionChoice(settings, options.environment);
    const hints = { agentName: options.agentName(), contextTerms: [] };
    if (choice.service === "onDevice") {
      const { recognizer, files } = options.onDevice()!;
      return await recognized(new OnDeviceTranscriber(recognizer), samples ?? await readable(files.decode(filePath, signal)), hints, signal);
    }
    const [, extension, bytesPerSecond] = FORMATS.find(([known]) => known.test(mime)) ?? [];
    if (extension === undefined) throw new UnreadableRecording(`unknown kind: ${mime}`);
    const service = uploadService(choice, settings, options);
    const text = await transcribe(service, { bytes, name: `picky-voice.${extension}`, type: mime }, service.fields(hints), options, signal);
    service.onAccepted?.(bytes.length / bytesPerSecond!);
    return text;
  }
}

/** The whole recording at once: the recognizer reads it as fast as it can. */
function recognized(transcriber: OnDeviceTranscriber, samples: Uint8Array, hints: Parameters<OnDeviceTranscriber["start"]>[0], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    transcriber.start(hints, { partial: () => {}, final: resolve, failed: reject }).then((session) => {
      signal.addEventListener("abort", () => { session.cancel(); reject(new Error("The speech service did not answer in time.")); }, { once: true });
      session.append(samples);
      session.finish();
    }, reject);
  });
}
