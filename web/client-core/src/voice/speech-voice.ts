/** The voices and how they stand in for each other: `PickySpeechPlaybackProvider`, its fallback, muted and system providers, and `PickyOutputSilenceGate`. */
import type { Player, Sound } from "./player";
import type { Clock, SystemVoicePort } from "./ports";

export interface SpeechListener {
  /** The whole sound is there, for diagnostics. It may already be heard. */
  synthesized?(service: string): void;
  /** The first sound was heard, for diagnostics. Drawings follow the moment `speak` accepted the text, as on the Mac. */
  started?(service: string): void;
  /** Said to its end, or not at all. Not called for a text that was replaced or stopped. */
  over(isSaid: boolean): void;
}

export interface SpeechVoice {
  /** Quick enough with one sentence to speak a reply that is still being written. */
  readonly isIncremental: boolean;
  /** Replaces what is being said. False: it cannot say this at all, and does not report. */
  speak(text: string, listener: SpeechListener): boolean;
  /** Gets the sound of a text that comes soon. */
  prefetch(text: string): void;
  /** The user started to talk, so an answer is a few seconds away. */
  warm(): void;
  /** The reply that the next text belongs to; none for Picky's own words. */
  setReply(replyID: string | undefined): void;
  /** Also drops what was prefetched. */
  stop(): void;
}

/** "Read replies aloud" is off: a reply stays up for as long as it takes to read. */
export class SilentVoice implements SpeechVoice {
  readonly isIncremental = false;
  private cancel?: () => void;

  constructor(private readonly clock: Clock) {}

  speak(text: string, listener: SpeechListener): boolean {
    this.stop();
    this.cancel = this.clock.after(readingSeconds(text), () => listener.over(true));
    return true;
  }

  stop(): void {
    this.cancel?.();
    this.cancel = undefined;
  }

  prefetch(): void {}
  warm(): void {}
  setReply(): void {}
}

const graphemes = new Intl.Segmenter();

export function readingSeconds(text: string): number {
  return Math.min(Math.max([...graphemes.segment(text.trim())].length / 10, 2.5), 6);
}

const SYSTEM_PREROLL_SECONDS = 0.5;

export class SystemVoice implements SpeechVoice {
  readonly isIncremental = true;
  private active?: { readonly control: AbortController; sound?: Sound };

  constructor(private readonly port: SystemVoicePort, private readonly player: Player, private readonly clock: Clock) {}

  speak(text: string, listener: SpeechListener): boolean {
    this.stop();
    const words = text.trim();
    if (words === "") return false;
    const active: NonNullable<SystemVoice["active"]> = { control: new AbortController() };
    this.active = active;
    const finish = (isSaid: boolean): void => {
      if (this.active !== active) return;
      this.active = undefined;
      listener.over(isSaid);
    };
    const pause = new Promise<void>((resolve) => { this.clock.after(SYSTEM_PREROLL_SECONDS, resolve); });
    Promise.all([this.port.synthesize(words, active.control.signal), pause]).then(
      ([{ pcm, sampleRate }]) => {
        if (this.active !== active) return;
        listener.synthesized?.("system");
        active.sound = this.player.play({ encoding: "pcm16", sampleRate }, { started: () => listener.started?.("system"), over: finish });
        active.sound.write(pcm);
        active.sound.end();
      },
      () => finish(false),
    );
    return true;
  }

  stop(): void {
    const { active } = this;
    this.active = undefined;
    active?.control.abort();
    active?.sound?.stop();
  }

  prefetch(): void {}
  warm(): void {}
  setReply(): void {}
}

/**
 * The chosen voice, and another when that one cannot say a text. They sound like two people, so the rest of the reply stays with the
 * second; the next reply tries the chosen one again.
 */
export class FallbackVoice implements SpeechVoice {
  private speaking = 0;
  private replyID?: string;
  private lostReplyID?: string;

  constructor(readonly primary: SpeechVoice, readonly fallback: SpeechVoice) {}

  get isIncremental(): boolean {
    return this.primary.isIncremental && this.fallback.isIncremental;
  }

  private get isLost(): boolean {
    return this.replyID !== undefined && this.lostReplyID === this.replyID;
  }

  setReply(replyID: string | undefined): void {
    this.replyID = replyID;
    if (this.lostReplyID !== replyID) this.lostReplyID = undefined;
  }

  speak(text: string, listener: SpeechListener): boolean {
    // Not the primary: its stop would drop the sound it prefetched for this very text.
    this.fallback.stop();
    this.speaking += 1;
    const id = this.speaking;
    const { replyID } = this;
    if (this.isLost) return this.speakFallback(id, text, listener);
    const isStarted = this.primary.speak(text, {
      synthesized: listener.synthesized,
      started: listener.started,
      over: (isSaid) => {
        if (this.speaking !== id) return;
        if (isSaid) return listener.over(true);
        this.lostReplyID = replyID;
        if (!this.speakFallback(id, text, listener)) listener.over(false);
      },
    });
    if (isStarted) return true;
    this.lostReplyID = replyID;
    return this.speakFallback(id, text, listener);
  }

  private speakFallback(id: number, text: string, listener: SpeechListener): boolean {
    this.primary.stop();
    return this.fallback.speak(text, { synthesized: listener.synthesized, started: listener.started, over: (isSaid) => { if (this.speaking === id) listener.over(isSaid); } });
  }

  stop(): void {
    this.speaking += 1;
    this.primary.stop();
    this.fallback.stop();
  }

  prefetch(text: string): void {
    if (!this.isLost) this.primary.prefetch(text);
    this.fallback.prefetch(text);
  }

  warm(): void {
    this.primary.warm();
    this.fallback.warm();
  }
}

/** "Skip while muted": nobody would hear a paid sentence, so it passes in silence. Each sentence looks at the output anew. */
export class MuteGate implements SpeechVoice {
  constructor(readonly paid: SpeechVoice, private readonly silent: SpeechVoice, private readonly isMuted: () => boolean) {}

  get isIncremental(): boolean {
    return this.paid.isIncremental;
  }

  speak(text: string, listener: SpeechListener): boolean {
    const [used, unused] = this.isMuted() ? [this.silent, this.paid] : [this.paid, this.silent];
    unused.stop();
    return used.speak(text, listener);
  }

  prefetch(text: string): void {
    if (!this.isMuted()) this.paid.prefetch(text);
  }

  warm(): void {
    this.paid.warm();
  }

  setReply(replyID: string | undefined): void {
    this.paid.setReply(replyID);
  }

  stop(): void {
    this.paid.stop();
    this.silent.stop();
  }
}
