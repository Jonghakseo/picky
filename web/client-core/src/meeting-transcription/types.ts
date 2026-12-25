/**
 * The final transcript of a meeting, as whoever records works it out (`Picky/Meetings/Transcription`): the Host asks for a run, the
 * worker answers with lines or with a reason. Everything here is arithmetic, HTTP, and one small file; what touches audio is behind
 * `MeetingAudioPort`, which the native helper answers.
 */
import type { z } from "zod";
import type { MeetingTranscriptionRequestedEventSchema } from "@src/host/meeting-protocol";

export type TranscriptionRequest = Pick<
  z.infer<typeof MeetingTranscriptionRequestedEventSchema>,
  "meetingId" | "generation" | "runId" | "transcriber" | "audio" | "vocabulary" | "remainder" | "speakerCount"
>;
export type TrackFile = TranscriptionRequest["audio"][number];
export type TrackSpeaker = "me" | "them";

/** A recognized word (or a few) with its time. `text` keeps its leading space, so the words of a line join back into it. */
export interface TimedWord {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

export interface TranscribedLine {
  readonly startMs: number;
  readonly endMs: number;
  /** From which recorded track was louder; absent for an imported file and for room noise. */
  readonly speaker?: TrackSpeaker;
  /** The diarized voice, from 1 in the order first heard; absent without diarization and for the user's own voice. */
  readonly voice?: number;
  readonly text: string;
  /** The recognizer itself doubts it. */
  readonly suspect: boolean;
  /** Only from a recognizer that times words. */
  readonly words?: readonly TimedWord[];
}

/** A stretch the diarizer gave to one voice; `voice` is its own cluster id, in no order. */
export interface VoiceTurn {
  readonly startMs: number;
  readonly endMs: number;
  readonly voice: number;
}

export interface TranscriptionOutput {
  readonly durationMs: number;
  /** Seconds of audio a service took; 0 when all was done on this computer. */
  readonly sentSeconds: number;
  readonly lines: readonly TranscribedLine[];
}

/** The tracks added into one 16 kHz mono recording on disk, and how loud everything was (`PickyMeetingMixdown`). */
export interface MeetingMix {
  readonly durationMs: number;
  /** Mean square of the samples (-1...1) of every 100 ms of the mix. */
  readonly mix: readonly number[];
  /** The same of each recorded track. None for an imported file, which has nobody to tell apart. */
  readonly tracks: { readonly mic?: readonly number[]; readonly system?: readonly number[] };
  /** AAC in an m4a, 16 kHz mono at 32 kbit/s. */
  encode(startSeconds: number, endSeconds: number, signal: AbortSignal): Promise<Uint8Array>;
  /** Removes the file. Called once, however the run ends. */
  dispose(): Promise<void>;
}

/** What needs the computer's audio. All of it stops soon after `signal` aborts, by rejecting. */
export interface MeetingAudioPort {
  /** Rejects with a `TranscriptionProblem` "unreadableAudio" when a file cannot be read. */
  mix(files: readonly TrackFile[], signal: AbortSignal): Promise<MeetingMix>;
  /** The recognizer on this computer, over the mix from there to its end. Its times count from `startSeconds`. */
  recognize(mix: MeetingMix, startSeconds: number, signal: AbortSignal): Promise<readonly TranscribedLine[]>;
  /** Exactly `speakerCount` voices when it is given, as many as it hears otherwise. Rejects when the models are missing. */
  voiceTurns(files: readonly TrackFile[], speakerCount: number | undefined, signal: AbortSignal): Promise<readonly VoiceTurn[]>;
}

/** `PickyMeetingTranscriptionError`. The message is what the Host keeps as the reason; pages word the known ones themselves. */
export class TranscriptionProblem extends Error {
  constructor(readonly code: "groqBudget" | "groqKeyMissing" | "unreadableAudio" | "failed", message: string, readonly resumeAt?: Date) {
    super(message);
    this.name = "TranscriptionProblem";
  }

  static failed(message: string): TranscriptionProblem {
    return new TranscriptionProblem("failed", message);
  }

  /** The meeting's share of Groq's limits is used up. What is finished is kept. */
  static budget(resumeAt: Date): TranscriptionProblem {
    const time = resumeAt.toLocaleTimeString(undefined, { timeStyle: "short" });
    return new TranscriptionProblem("groqBudget", `Groq's hourly share for meetings is used up until ${time}.`, resumeAt);
  }

  static unreadable(reason: string): TranscriptionProblem {
    return new TranscriptionProblem("unreadableAudio", `The audio cannot be read: ${reason}`);
  }
}
