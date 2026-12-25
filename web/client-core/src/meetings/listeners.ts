/**
 * How a conversation hears the user (PickyConversationListener.swift). Push to talk feeds the dictation service of the settings while the
 * key is down. Hands-free listens to the recognizer and ends the user's words by itself (`TurnDetector`): speech begins with its first
 * words, not with loudness, so what is left of the other side's voice cuts nobody off.
 */
import { errorMessage } from "../log";
import type { Clock } from "../voice/ports";
import type { Transcriber, TranscriptionSession } from "../voice/transcription";
import { BASE_CONTEXT_TERMS } from "../voice/vocabulary";
import type { Heard } from "./conversation-machine";
import type { ConversationAudio, SpeechLanguage } from "./ports";
import { hasWords, TurnDetector, type TurnOutcome } from "./turn-detector";

export interface ListenerEvents {
  began(): void;
  /** The words so far, which may still change. */
  hearing(text: string): void;
  /** Undefined: nothing was understood. */
  ended(heard: Heard | undefined): void;
  microphone(isOpen: boolean): void;
  failed(message: string): void;
}
export interface ConversationListener {
  listen(): void;
  pause(): void;
  stop(): void;
  pushToTalk(isDown: boolean): void;
  /** Words still being heard end now, within the limit, and come out through `ended`. */
  settle(limitSeconds: number): Promise<void>;
}

const CHECK_SECONDS = 0.15;
const wait = (clock: Clock, seconds: number): Promise<void> => new Promise((resolve) => { clock.after(seconds, resolve); });

export class HandsFree implements ConversationListener {
  private readonly detector = new TurnDetector();
  private stopHearing?: () => void;
  private stopTimer?: () => void;

  constructor(private readonly audio: ConversationAudio, private readonly language: SpeechLanguage, private readonly clock: Clock, private readonly events: ListenerEvents) {}

  listen(): void {
    if (this.stopHearing) return;
    this.events.microphone(true);
    let isCurrent = true;
    const stop = this.audio.listen(this.language, {
      heard: (result) => {
        if (!isCurrent) return;
        if (this.detector.observe(result, this.clock.now())) this.events.began();
        if (this.detector.isInProgress) this.events.hearing(this.detector.hearing);
      },
      failed: (message) => { if (isCurrent) this.events.failed(message); },
    });
    this.stopHearing = () => {
      isCurrent = false;
      stop();
    };
    this.tick();
  }

  pause(): void {
    this.stopTimer?.();
    this.stopTimer = undefined;
    this.detector.reset();
    const stop = this.stopHearing;
    this.stopHearing = undefined;
    stop?.();
    this.events.microphone(false);
  }

  stop(): void {
    this.pause();
  }

  pushToTalk(): void {}

  async settle(limitSeconds: number): Promise<void> {
    const deadline = this.clock.now() + limitSeconds;
    while (this.detector.isInProgress && this.detector.hasUnsettled && this.clock.now() < deadline) await wait(this.clock, 0.03);
    this.deliver(this.detector.finishNow());
  }

  private tick(): void {
    this.stopTimer = this.clock.after(CHECK_SECONDS, () => {
      this.deliver(this.detector.check(this.clock.now()));
      if (this.stopHearing) this.tick();
    });
  }

  private deliver(outcome: TurnOutcome): void {
    if (outcome !== undefined) this.events.ended(outcome ? { ...outcome } : undefined);
  }
}

/** Shorter is a slip of the finger. */
const MINIMUM_PRESS_SECONDS = 0.3;

interface Press {
  readonly startMs: number;
  readonly startedAt: number;
  endMs?: number;
  isReleased: boolean;
  session?: TranscriptionSession;
  /** Heard before the service was ready. */
  waiting: Uint8Array[];
  latest: string;
  final?: string;
  stopFallback?: () => void;
  readonly over: Promise<void>;
  end(): void;
}

export interface PushToTalkOptions {
  readonly audio: ConversationAudio;
  readonly transcriber: Transcriber;
  readonly agentName: string;
  readonly clock: Clock;
}

export class PushToTalk implements ConversationListener {
  private isListening = false;
  private press?: Press;

  constructor(private readonly options: PushToTalkOptions, private readonly events: ListenerEvents) {}

  /** What the microphone hears. */
  frames(pcm: Uint8Array): void {
    const { press } = this;
    if (press?.session) press.session.append(pcm);
    else press?.waiting.push(pcm.slice());
  }

  listen(): void {
    this.isListening = true;
  }

  pause(): void {
    this.isListening = false;
    const { press } = this;
    if (!press) return;
    this.close(press);
    this.events.microphone(false);
  }

  stop(): void {
    this.pause();
  }

  pushToTalk(isDown: boolean): void {
    if (isDown) this.keyDown();
    else this.keyUp();
  }

  async settle(limitSeconds: number): Promise<void> {
    const { press } = this;
    if (!press) return;
    // A key that is still down counts as released now.
    this.keyUp();
    await Promise.race([press.over, wait(this.options.clock, limitSeconds)]);
    this.finish(press, true);
  }

  private keyDown(): void {
    // The last press is still being transcribed: its words come first.
    if (!this.isListening || this.press) return;
    const { audio, transcriber, agentName, clock } = this.options;
    let end!: () => void;
    const over = new Promise<void>((resolve) => { end = resolve; });
    const press: Press = { startMs: audio.positionMs(), startedAt: clock.now(), isReleased: false, waiting: [], latest: "", over, end };
    this.press = press;
    this.events.began();
    this.events.microphone(true);
    const failed = (error: unknown): void => {
      if (this.press !== press) return;
      this.events.failed(errorMessage(error));
      this.finish(press, false);
    };
    audio.openMicrophone().catch(failed);
    transcriber.start({ agentName, contextTerms: BASE_CONTEXT_TERMS }, {
      partial: (text) => {
        if (this.press !== press) return;
        press.latest = text;
        this.events.hearing(text);
      },
      final: (text) => {
        if (this.press !== press) return;
        press.final = text;
        if (press.isReleased) this.finish(press, true);
      },
      failed: (error) => {
        if (this.press !== press) return;
        // After the release what was understood so far counts.
        if (press.isReleased && press.latest.trim() !== "") return this.finish(press, true);
        this.events.failed(errorMessage(error));
        if (press.isReleased) this.finish(press, false);
      },
    }).then((session) => {
      if (this.press !== press) return session.cancel();
      press.session = session;
      for (const pcm of press.waiting.splice(0)) session.append(pcm);
      if (press.isReleased) this.askFinal(press, session);
    }, failed);
  }

  private keyUp(): void {
    const { press } = this;
    if (!press || press.isReleased) return;
    const { audio, clock } = this.options;
    press.isReleased = true;
    press.endMs = audio.positionMs();
    this.events.microphone(false);
    const isSlip = clock.now() - press.startedAt < MINIMUM_PRESS_SECONDS;
    void audio.closeMicrophone().catch(() => {}).then(() => {
      if (this.press !== press) return;
      if (isSlip) this.finish(press, false);
      else if (press.session) this.askFinal(press, press.session);
    });
  }

  private askFinal(press: Press, session: TranscriptionSession): void {
    if (press.stopFallback) return;
    press.stopFallback = this.options.clock.after(session.fallbackSeconds, () => this.finish(press, true));
    session.finish();
  }

  private finish(press: Press, isHeard: boolean): void {
    if (this.press !== press) return;
    const wasOpen = !press.isReleased;
    const endMs = press.endMs ?? this.options.audio.positionMs();
    this.close(press);
    if (wasOpen) this.events.microphone(false);
    const text = (press.final ?? press.latest).trim();
    this.events.ended(isHeard && hasWords(text) ? { text, startMs: press.startMs, endMs: Math.max(press.startMs, endMs) } : undefined);
  }

  private close(press: Press): void {
    this.press = undefined;
    press.stopFallback?.();
    press.session?.cancel();
    if (!press.isReleased) void this.options.audio.closeMicrophone().catch(() => {});
    press.end();
  }
}
