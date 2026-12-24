/**
 * One voice input from the open microphone to its words: `BuddyDictationManager`. The microphone and the service open side by side, and
 * what is said before the service is ready waits, so no first syllable is lost. Whoever starts an input hears its end exactly once.
 */
import type { DictationPhase } from "../interaction/turn-state";
import type { Log } from "../log";
import { errorMessage } from "../log";
import type { CapturePort, Clock, Microphone } from "./ports";
import { CaptureProblem } from "./ports";
import { problemMessage } from "./provider-errors";
import type { Transcriber, TranscriptionSession } from "./transcription";
import type { TranscriptionHints } from "./vocabulary";

/** `shortcut`: the words are sent. `composer`: the words are added to a draft (P13-164). */
export type DictationSource = "shortcut" | "composer";

export interface DictationListener {
  phaseChanged(phase: DictationPhase, source: DictationSource): void;
  transcript(inputID: string, text: string, source: DictationSource): void;
  /** `message` is for the user. */
  failed(inputID: string, message: string, source: DictationSource): void;
  /** Too short, called off, or a composer that heard nothing. */
  discarded(inputID: string, source: DictationSource): void;
}

export interface DictationOptions {
  readonly capture: CapturePort;
  readonly clock: Clock;
  readonly log: Log;
  /** The service of the settings as they are when an input starts. */
  readonly transcriber: () => Transcriber;
  readonly hints: () => TranscriptionHints;
  readonly noSpeechMessage: () => string;
  readonly listener: DictationListener;
}

/** Shorter is a slip of the finger. */
export const MINIMUM_RECORDING_SECONDS = 1;
/** Frames kept while the service opens, as in the meeting's relay on the Mac. */
const WAITING_FRAMES = 600;
/** The last frames of a closing microphone. */
const CLOSE_SECONDS = 0.3;

const CAPTURE_MESSAGES: Readonly<Record<CaptureProblem["code"], string>> = {
  accessDenied: "microphone permission is required for push to talk.",
  noDevice: "couldn't find a microphone.",
  deviceBusy: "another app is using the microphone.",
  deviceLost: "couldn't recover from audio device change.",
  failed: "couldn't start voice input. try again.",
};

interface Input {
  readonly id: string;
  readonly source: DictationSource;
  readonly waiting: Uint8Array[];
  microphone?: Microphone;
  session?: TranscriptionSession;
  recordingSince?: number;
  isFinishing: boolean;
  /** Every frame was handed over. */
  isClosed: boolean;
  text: string;
  cancelFallback?: () => void;
}

export class Dictation {
  private input?: Input;
  private current: DictationPhase = "idle";

  constructor(private readonly options: DictationOptions) {}

  get phase(): DictationPhase {
    return this.current;
  }

  get source(): DictationSource | undefined {
    return this.input?.source;
  }

  /** Does nothing while another input is under way. */
  start(inputID: string, source: DictationSource): void {
    if (this.input) return;
    const input: Input = { id: inputID, source, waiting: [], isFinishing: false, isClosed: false, text: "" };
    this.input = input;
    this.setPhase("preparing");
    void this.open(input);
  }

  stop(source: DictationSource): void {
    const { input } = this;
    if (!input || input.source !== source || input.isFinishing) return;
    const { clock, log } = this.options;
    const seconds = input.recordingSince === undefined ? 0 : clock.now() - input.recordingSince;
    log("recordingStopRequested", { source, recordingMs: Math.round(seconds * 1000) });
    if (seconds < MINIMUM_RECORDING_SECONDS) return this.cancel();
    input.isFinishing = true;
    this.setPhase("finalizing");
    void this.closeMicrophone(input).then(() => {
      input.isClosed = true;
      this.finishSession(input);
    });
  }

  cancel(): void {
    const { input } = this;
    if (!input) return;
    this.release(input);
    this.options.listener.discarded(input.id, input.source);
  }

  private async open(input: Input): Promise<void> {
    const { capture, clock, log, transcriber, hints } = this.options;
    const isCurrent = (): boolean => this.input === input;
    const microphone = capture.open({
      frames: (pcm) => this.takeFrames(input, pcm),
      failed: (problem) => this.fail(input, problem),
    }).then((opened) => {
      if (!isCurrent()) return void opened.close().catch(() => {});
      input.microphone = opened;
      input.recordingSince = clock.now();
      log("recordingStarted", { source: input.source });
      this.setPhase("recording");
    });
    const session = transcriber().start(hints(), {
      partial: (text) => { if (isCurrent()) input.text = text; },
      final: (text) => {
        if (!isCurrent()) return;
        input.text = text;
        if (input.isFinishing) this.finish(input);
      },
      failed: (error) => {
        if (input.isFinishing && input.text.trim() !== "") this.finish(input);
        else this.fail(input, error);
      },
    }).then((opened) => {
      if (!isCurrent()) return opened.cancel();
      input.session = opened;
      for (const frame of input.waiting.splice(0)) opened.append(frame);
      if (input.isClosed) this.finishSession(input);
    });
    try {
      await Promise.all([microphone, session]);
    } catch (error) {
      this.fail(input, error);
    }
  }

  private takeFrames(input: Input, pcm: Uint8Array): void {
    if (this.input !== input) return;
    if (input.session) return input.session.append(pcm);
    // The port may reuse its buffer.
    if (input.waiting.length < WAITING_FRAMES) input.waiting.push(pcm.slice());
  }

  /** Called when the microphone closed and when the service opened: the later of the two finishes. */
  private finishSession(input: Input): void {
    if (this.input !== input || !input.session) return;
    input.cancelFallback = this.options.clock.after(input.session.fallbackSeconds, () => this.finish(input));
    input.session.finish();
  }

  private finish(input: Input): void {
    if (this.input !== input) return;
    const { listener, noSpeechMessage } = this.options;
    const text = input.text.trim();
    this.release(input);
    if (text !== "") listener.transcript(input.id, text, input.source);
    else if (input.source === "composer") listener.discarded(input.id, input.source);
    else listener.failed(input.id, noSpeechMessage(), input.source);
  }

  private fail(input: Input, error: unknown): void {
    if (this.input !== input) return;
    const { listener, log } = this.options;
    log("dictationFailed", { source: input.source, code: error instanceof CaptureProblem ? error.code : "service" });
    const message = error instanceof CaptureProblem ? CAPTURE_MESSAGES[error.code] : problemMessage(error, input.isFinishing ? "couldn't transcribe that. try again." : "couldn't start voice input. try again.");
    this.release(input);
    listener.failed(input.id, message, input.source);
  }

  private release(input: Input): void {
    this.input = undefined;
    input.cancelFallback?.();
    input.session?.cancel();
    if (!input.isFinishing) void this.closeMicrophone(input);
    this.setPhase("idle", input.source);
  }

  private async closeMicrophone({ microphone }: Input): Promise<void> {
    if (!microphone) return;
    const closed = microphone.close().catch((error: unknown) => this.options.log("microphone close failed", { error: errorMessage(error) }));
    await Promise.race([closed, new Promise<void>((resolve) => { this.options.clock.after(CLOSE_SECONDS, resolve); })]);
  }

  private setPhase(phase: DictationPhase, source = this.input?.source): void {
    if (phase === this.current || source === undefined) return;
    this.current = phase;
    this.options.listener.phaseChanged(phase, source);
  }
}
