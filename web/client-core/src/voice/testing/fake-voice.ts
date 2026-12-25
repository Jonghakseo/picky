import type { SpeechListener, SpeechVoice } from "../speech-voice";

/** A voice that speaks until the test ends it. */
export class FakeVoice implements SpeechVoice {
  isIncremental = true;
  /** It does not even start. */
  refuses = false;
  readonly spoken: string[] = [];
  readonly prefetched: string[] = [];
  readonly replies: (string | undefined)[] = [];
  warmed = 0;
  /** How often a sound was cut. */
  silenced = 0;
  private listener?: SpeechListener;

  get isSounding(): boolean {
    return this.listener !== undefined;
  }

  speak(text: string, listener: SpeechListener): boolean {
    if (this.refuses) return false;
    this.spoken.push(text);
    this.listener = listener;
    return true;
  }

  /** Its sound is made and the first of it is heard. */
  sound(service = "edge"): void {
    this.listener?.synthesized?.(service);
    this.listener?.started?.(service);
  }

  end(isSaid = true): void {
    const { listener } = this;
    this.listener = undefined;
    listener?.over(isSaid);
  }

  prefetch(text: string): void {
    this.prefetched.push(text);
  }

  warm(): void {
    this.warmed += 1;
  }

  setReply(replyID: string | undefined): void {
    this.replies.push(replyID);
  }

  stop(): void {
    if (this.listener) this.silenced += 1;
    this.listener = undefined;
  }
}
