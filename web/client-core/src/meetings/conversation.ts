/** The conversation engine of a virtual meeting (PickyMeetingConversation.swift): it runs the talk loop and does what that decides with the sound, the voice, and the listener. */
import type { Clock } from "../voice/ports";
import { ConversationLines, type TalkLine } from "./conversation-lines";
import { ConversationMachine, type CancelledReply, type ReplyChunk, type Spoken, type TalkEffect, type TalkEvent, type Utterance } from "./conversation-machine";
import type { ConversationListener, ListenerEvents } from "./listeners";
import { MeetingProblem, type CaptureResult, type ConversationAudio, type TalkMode } from "./ports";
import type { ConversationSpeaker } from "./speaker";
import { SilenceClock } from "./turn-detector";

export type TalkFloor = "off" | "listening" | "waitingForKey" | "thinking" | "speaking" | "paused";
/** `listening` and `audio` are said outside the card. */
export type TalkFailure = "reply" | "voice" | "listening" | "audio";

export interface ConversationStart {
  readonly meetingId: string;
  readonly generation: number;
  readonly folder: string;
  readonly mode: TalkMode;
  /** The last turn the Host has an utterance for. */
  readonly turn: number;
  readonly replyPending: boolean;
  readonly offsetMs: number;
}

/** The sound, the voice, and the ear of one run. `prepare` is over before the microphone opens. */
export interface ConversationParts {
  prepare(signal: AbortSignal): Promise<void>;
  open(events: ListenerEvents, stopped: (message: string) => void): Promise<{ readonly audio: ConversationAudio; readonly speaker: ConversationSpeaker; readonly listener: ConversationListener }>;
}

export interface ConversationHandlers {
  parts(start: ConversationStart): ConversationParts;
  utterance(meetingId: string, utterance: Utterance): void;
  spoken(meetingId: string, spoken: Spoken): void;
  cancelReply(meetingId: string, cancel: CancelledReply): void;
  /** Hands-free: nobody spoke for five minutes. The Host pauses, not this. */
  silence(meetingId: string): void;
  /** The sound stopped by itself. */
  stopped(meetingId: string, message: string): void;
  changed(): void;
}

const SETTLE_SECONDS = 1.5;
const TICK_SECONDS = 0.25;

type OpenParts = Awaited<ReturnType<ConversationParts["open"]>>;

export class Conversation {
  activeId?: string;
  /** The meeting whose start is still getting ready. */
  preparingId?: string;
  mode: TalkMode = "pushToTalk";
  elapsedMs = 0;
  failure?: TalkFailure;
  private words = new ConversationLines();
  private machine = new ConversationMachine();
  private parts?: OpenParts;
  private silence: SilenceClock;
  private isMicrophoneOpen = false;
  /** Hands-free: the talk key went to Picky, so the meeting does not listen. */
  private isHeld = false;
  private preparation?: AbortController;
  private stopClock?: () => void;
  private readonly waiting: TalkEvent[] = [];
  private isHandling = false;

  constructor(private readonly clock: Clock, private readonly handlers: ConversationHandlers) {
    this.silence = new SilenceClock(clock.now());
  }

  get lines(): readonly TalkLine[] {
    return this.words.lines;
  }

  get floor(): TalkFloor {
    const { phase, isHolding, isSounding } = this.machine;
    if (!this.parts || phase === "off") return "off";
    if (phase === "paused") return "paused";
    if (phase === "listening") return this.mode === "pushToTalk" && !this.isMicrophoneOpen ? "waitingForKey" : "listening";
    if (isSounding) return "speaking";
    return isHolding ? "listening" : "thinking";
  }

  async start(request: ConversationStart): Promise<void> {
    if (this.activeId !== undefined) throw new MeetingProblem("alreadyRecording", `Another meeting is already recording (${this.activeId}).`);
    const { meetingId, mode, offsetMs } = request;
    this.activeId = meetingId;
    this.preparingId = meetingId;
    this.mode = mode;
    this.words = new ConversationLines();
    this.failure = undefined;
    this.elapsedMs = offsetMs;
    this.isMicrophoneOpen = false;
    this.isHeld = false;
    this.handlers.changed();
    const preparation = new AbortController();
    this.preparation = preparation;
    try {
      const made = this.handlers.parts(request);
      await givenUp(made.prepare(preparation.signal), preparation.signal);
      this.preparation = undefined;
      this.parts = await made.open(this.listenerEvents(), (message) => this.audioStopped(message));
    } catch (error) {
      this.activeId = undefined;
      throw error;
    } finally {
      this.preparation = undefined;
      this.preparingId = undefined;
      this.handlers.changed();
    }
    this.machine = new ConversationMachine();
    this.silence = new SilenceClock(this.clock.now());
    this.handle({ type: "start", generation: request.generation, turn: request.turn, replyPending: request.replyPending });
    this.parts.listener.listen();
    this.tick();
  }

  /** The pending `start` rejects with `cancelled` at once. */
  cancelPreparation(): void {
    this.preparation?.abort();
  }

  async pause(): Promise<void> {
    await this.settle();
    const { parts } = this;
    if (!parts) return;
    this.handle({ type: "pause" });
    parts.listener.pause();
    parts.speaker.stop();
    await parts.audio.pause();
    this.refresh();
  }

  async resume(turn: number, replyPending: boolean): Promise<void> {
    const parts = this.running();
    await parts.audio.resume();
    this.handle({ type: "resume", turn, replyPending });
    this.silence.activity(this.clock.now());
    if (!this.isHeld) parts.listener.listen();
    this.refresh();
  }

  async stop(): Promise<CaptureResult> {
    await this.settle();
    const parts = this.running();
    this.handle({ type: "stop" });
    parts.listener.stop();
    parts.speaker.stop();
    this.stopClock?.();
    try {
      const result = await parts.audio.stop();
      this.elapsedMs = result.durationMs;
      return result;
    } finally {
      this.parts = undefined;
      this.activeId = undefined;
      this.handlers.changed();
    }
  }

  receive(chunk: ReplyChunk): void {
    this.handle({ type: "reply", chunk });
  }

  /** False when nobody would answer: paused, or not ready. */
  say(text: string): boolean {
    const { parts } = this;
    const words = text.trim();
    if (!parts || !this.machine.isLive || words === "") return false;
    const now = parts.audio.positionMs();
    this.silence.activity(this.clock.now());
    this.handle({ type: "userEnded", heard: { text: words, startMs: now, endMs: now, typed: true } });
    return true;
  }

  pushToTalk(isDown: boolean): void {
    if (this.mode === "pushToTalk" && (this.machine.isLive || !isDown)) this.parts?.listener.pushToTalk(isDown);
  }

  /** Words the user had begun were meant for Picky: they are dropped, and an answer that waited for them plays. */
  holdListening(isHeld: boolean): void {
    const { parts } = this;
    if (!parts || this.mode !== "handsFree" || isHeld === this.isHeld) return;
    this.isHeld = isHeld;
    if (isHeld) {
      parts.listener.pause();
      this.words.clearHearing();
      if (this.machine.isHolding) this.handle({ type: "userEnded", heard: undefined });
    } else {
      this.silence.activity(this.clock.now());
      if (this.machine.isLive) parts.listener.listen();
    }
    this.refresh();
  }

  private running(): OpenParts {
    if (!this.parts) throw new MeetingProblem("notRecording", "No meeting is recording.");
    return this.parts;
  }

  /** Words being heard become the user's turn before the floor is taken away. */
  private async settle(): Promise<void> {
    if (this.parts && this.machine.isLive) await this.parts.listener.settle(SETTLE_SECONDS);
  }

  private listenerEvents(): ListenerEvents {
    return {
      began: () => {
        this.silence.activity(this.clock.now());
        this.handle({ type: "userBegan" });
      },
      hearing: (text) => {
        if (this.machine.isLive) this.words.showHearing(text, this.machine.turn + 1);
        this.refresh();
      },
      ended: (heard) => {
        this.silence.activity(this.clock.now());
        if (!heard || !this.machine.isLive) this.words.clearHearing();
        this.handle({ type: "userEnded", heard });
      },
      microphone: (isOpen) => {
        this.isMicrophoneOpen = isOpen;
        this.refresh();
      },
      failed: () => this.fail("listening"),
    };
  }

  private audioStopped(message: string): void {
    this.fail("audio");
    if (this.activeId !== undefined) this.handlers.stopped(this.activeId, message);
  }

  private fail(failure: TalkFailure | undefined): void {
    this.failure = failure;
    this.handlers.changed();
  }

  /** What an effect raises (a voice that fails at once) waits, so messages leave in the machine's order. */
  private handle(event: TalkEvent): void {
    this.waiting.push(event);
    if (this.isHandling) return;
    this.isHandling = true;
    for (let next = this.waiting.shift(); next; next = this.waiting.shift()) {
      for (const effect of this.machine.handle(next, this.parts?.audio.positionMs() ?? 0)) this.run(effect);
    }
    this.isHandling = false;
    this.refresh();
  }

  private run(effect: TalkEffect): void {
    const { parts, activeId: meetingId } = this;
    if (!parts || meetingId === undefined) return;
    switch (effect.type) {
      case "speak":
        return parts.speaker.speak(effect.sentence.text, effect.sentence.turn, {
          started: () => this.handle({ type: "sentenceStarted" }),
          ended: (isPlayed) => this.handle({ type: "sentenceEnded", isPlayed }),
          cut: () => this.handle({ type: "sentenceCut" }),
        });
      case "prefetch": return parts.speaker.prefetch(effect.text);
      case "stopSpeaking": return parts.speaker.stop();
      case "spoken": return this.handlers.spoken(meetingId, effect.spoken);
      case "cancelReply": return this.handlers.cancelReply(meetingId, effect.cancel);
      case "utterance":
        this.words.showUtterance(effect.utterance.text, effect.utterance.turn, effect.utterance.typed);
        return this.handlers.utterance(meetingId, effect.utterance);
      case "showSpoken":
        this.silence.activity(this.clock.now());
        return this.words.showSpoken(effect.sentence.text, effect.sentence.turn);
      case "failure": this.failure = effect.failure;
    }
  }

  private tick(): void {
    this.stopClock = this.clock.after(TICK_SECONDS, () => {
      if (!this.parts) return;
      this.refresh();
      if (this.mode === "handsFree") {
        const now = this.clock.now();
        if (this.isHeld) this.silence.activity(now);
        if (this.silence.check(now, this.machine.phase === "listening" && !this.machine.isHolding && !this.isHeld)) this.handlers.silence(this.activeId!);
      }
      this.tick();
    });
  }

  private refresh(): void {
    if (this.parts) this.elapsedMs = this.parts.audio.positionMs();
    this.handlers.changed();
  }
}

/** Settles with the work, or as cancelled the moment nobody waits any more. */
function givenUp<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new MeetingProblem("cancelled")), { once: true });
    work.then(resolve, reject);
  });
}
