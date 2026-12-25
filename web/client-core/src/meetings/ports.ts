/**
 * What meetings need from the computer: recording a meeting, the sound of a spoken one, and playing a saved recording. The native helper
 * answers them (`../native/port.ts`); until it does, only the fakes in `testing/` do. Each port names the Swift type it stands for.
 *
 * Folders are the Host's: a recording writes its tracks under `<folder>/recording/` while it runs and `<folder>/audio/` when it ends.
 * Positions are milliseconds of the recording, without its pauses. A call that cannot be done rejects with a `MeetingProblem`.
 */
import type { PlaybackPort } from "../voice/ports";

export type TalkMode = "pushToTalk" | "handsFree";
export type SpeechLanguage = "ko" | "en";

export type MeetingProblemCode =
  | "microphoneDenied"
  | "systemSoundDenied"
  | "alreadyRecording" | "notRecording" | "alreadyPaused" | "notPaused"
  | "folderUnavailable" | "captureFailed" | "archiveFailed"
  /** Hands-free: this computer cannot find the end of speech, or not in this language. */
  | "handsFreeUnavailable" | "languageUnsupported"
  | "groqKeyMissing" | "failed"
  /** The caller gave up. */
  | "cancelled";

export class MeetingProblem extends Error {
  constructor(readonly code: MeetingProblemCode, message: string = code) {
    super(message);
    this.name = "MeetingProblem";
  }
}

/** `PickyMeetingCaptureResult`. */
export interface CaptureResult {
  /** The archived `audio/system.m4a` and `audio/mic.m4a` that exist. */
  readonly files: readonly TrackFile[];
  /** ISO. */
  readonly startedAt: string;
  readonly endedAt: string;
  readonly durationMs: number;
  /** Ended before anybody asked, or was rebuilt from what a crash left. */
  readonly interrupted: boolean;
}
export interface TrackFile {
  readonly role: "system" | "mic";
  readonly path: string;
  readonly bytes: number;
  readonly durationMs: number;
}

/** `PickyMeetingCapture`: the computer's sound (without Picky's own) and the microphone, on two tracks, with live words beside them. */
export interface RecorderPort {
  start(options: { readonly folder: string; readonly language: SpeechLanguage }, listener: (event: RecorderEvent) => void): Promise<Recording>;
  /** What an earlier run left in the folder, archived now; null when there is nothing. */
  recover(folder: string): Promise<CaptureResult | null>;
}
export interface Recording {
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<CaptureResult>;
}
export type RecorderEvent =
  /** About four times a second while it runs. */
  | { readonly type: "elapsed"; readonly ms: number }
  /** At least twice a second while it runs: the louder of the two tracks, dBFS. */
  | { readonly type: "level"; readonly db: number }
  /** The stretch being said. It replaces the last one that was not final. `speaker` is absent where neither track was loud enough. */
  | { readonly type: "text"; readonly text: string; readonly isFinal: boolean; readonly speaker?: "me" | "them" }
  /** No live words from here on. The recording goes on. */
  | { readonly type: "liveUnavailable"; readonly reason: string }
  /** The recording broke off. `stop` still archives what there is. */
  | { readonly type: "stopped"; readonly message: string };

/** `PickyConversationAudio` and the recognizer of hands-free. One conversation at a time, never beside a recording. */
export interface ConversationPort {
  /** Hands-free: the recognizer gets ready, which may download its model. Rejects with `handsFreeUnavailable` or `languageUnsupported`. */
  prepareHandsFree(language: SpeechLanguage, signal: AbortSignal): Promise<void>;
  /** `offsetMs`: how long the meeting's recording already is. New sound goes after it, or after a longer one found in the folder. */
  open(options: { readonly folder: string; readonly offsetMs: number; readonly mode: TalkMode }, listener: ConversationAudioListener): Promise<ConversationAudio>;
}
export interface ConversationAudioListener {
  /** The microphone while it is open: 16 kHz mono signed 16-bit little-endian. Push to talk only. */
  frames(pcm: Uint8Array): void;
  /** The sound stopped and could not start again. `stop` still archives what there is. */
  stopped(message: string): void;
}
export interface ConversationAudio {
  /** The other side's voice. What is heard from it goes on the system track and never into the microphone. */
  readonly playback: PlaybackPort;
  /** Now, between two reports of the helper too. */
  positionMs(): number;
  /** Push to talk: open only while the key is down. */
  openMicrophone(): Promise<void>;
  closeMicrophone(): Promise<void>;
  /** Hands-free: the microphone is open until the function that comes back is called. */
  listen(language: SpeechLanguage, listener: HandsFreeListener): () => void;
  pause(): Promise<void>;
  resume(): Promise<void>;
  /** `durationMs` has the earlier part of a continued meeting in it. */
  stop(): Promise<CaptureResult>;
}
export interface HandsFreeListener {
  heard(result: HeardResult): void;
  failed(message: string): void;
}
/** One result of the recognizer. An unsettled one replaces the unsettled one before it. */
export interface HeardResult {
  readonly text: string;
  readonly isFinal: boolean;
  readonly startMs?: number;
  readonly endMs?: number;
  /** Where the recording was when it arrived. */
  readonly heardAtMs: number;
}

/** `AVAudioPlayer`s in `PickyMeetingPlayback`: the tracks of one meeting as one recording, as long as the longest. */
export interface SavedRecordingPort {
  /** Leaves out what cannot be opened; null when that is all of it. */
  open(paths: readonly string[], listener: SavedRecordingListener): Promise<SavedRecording | null>;
  /** Of a file to import: its length, and when it was recorded if the recording itself says so. Null for no recording. */
  inspect(path: string): Promise<{ readonly durationMs: number; readonly recordedAt?: string } | null>;
}
export interface SavedRecordingListener {
  /** Ten times a second while it plays. */
  position(ms: number): void;
  ended(): void;
}
export interface SavedRecording {
  readonly durationMs: number;
  /** All tracks start at one moment of the device. */
  play(fromMs: number): void;
  /** Resolves with where it stopped. */
  pause(): Promise<number>;
  close(): void;
}

/** Turning a saved recording into text (`PickyMeetingTranscribing`). */
export interface TranscriptionPort {
  /** Rejects with a `GroqBudgetProblem` when Groq's share is used up. An aborted one reports nothing. */
  transcribe(job: TranscriptionJob, signal: AbortSignal): Promise<Transcript>;
}
export interface TranscriptionJob {
  readonly meetingId: string;
  readonly runId: string;
  readonly transcriber: string;
  readonly audio: readonly { readonly role: string; readonly path: string; readonly bytes: number; readonly durationMs?: number }[];
  readonly vocabulary: readonly string[];
  /** Keep what Groq finished of this run and do the rest on this computer. */
  readonly remainder?: "apple";
  readonly speakerCount?: number;
}
export interface Transcript {
  readonly durationMs: number;
  readonly sentSeconds?: number;
  readonly segments: readonly { readonly startMs: number; readonly endMs: number; readonly text: string; readonly speaker?: "me" | "them"; readonly voice?: number; readonly suspect?: boolean }[];
}
export class GroqBudgetProblem extends Error {
  constructor(readonly resumeAt: string, readonly finishedMs: number) {
    super(`Groq's share is used up until ${resumeAt}.`);
    this.name = "GroqBudgetProblem";
  }
}

/** An app that holds the microphone as a call does (`PickyMeetingCallDetector`). `id` tells one call of an app from its next. */
export interface CallPort {
  /** Each change: the call going on, or null. Listening costs something, so it ends with the function that comes back. */
  watch(listener: (call: DetectedCall | null) => void): () => void;
}
export interface DetectedCall { readonly id: string; readonly appName: string }

export interface MeetingPorts {
  readonly recorder: RecorderPort;
  readonly conversation: ConversationPort;
  readonly saved: SavedRecordingPort;
  readonly transcription: TranscriptionPort;
  readonly calls: CallPort;
}
