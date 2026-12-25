/**
 * This client's side of a virtual meeting's talk loop: a port of PickyTalkMachine.swift, which follows
 * tools/virtual-meeting/tla/VirtualTalk.tla. An event and the recording's position go in; the next state and what to do come out.
 *
 * - A sentence counts as heard once its sound started. One cut before that is not reported, and the user cuts in only on sound.
 * - While the user speaks, arriving sentences wait. If nothing was understood they play; if words were, the reply is cancelled.
 *
 * What leaves keeps the model's order: the cut sentence, the cancel, then the new utterance.
 */
export interface ReplyChunk { readonly generation: number; readonly turn: number; readonly index: number; readonly kind: "text" | "done" | "error"; readonly text?: string }
export interface Sentence { readonly turn: number; readonly text: string }
export interface Heard { readonly text: string; readonly startMs: number; readonly endMs: number; readonly typed?: boolean }
export interface Utterance { readonly generation: number; readonly turn: number; readonly text: string; readonly startMs: number; readonly endMs: number; readonly typed: boolean }
export interface Spoken { readonly generation: number; readonly turn: number; readonly text: string; readonly startMs: number; readonly endMs: number; readonly interrupted: boolean }
export interface CancelledReply { readonly generation: number; readonly turn: number }

export type TalkEvent =
  | { readonly type: "start"; readonly generation: number; readonly turn: number; readonly replyPending: boolean }
  | { readonly type: "pause" } | { readonly type: "stop" }
  | { readonly type: "resume"; readonly turn: number; readonly replyPending: boolean }
  | { readonly type: "reply"; readonly chunk: ReplyChunk }
  /** Of the sentence at the head of the queue: its first sound, its end, or its sound dropped by a device change. */
  | { readonly type: "sentenceStarted" } | { readonly type: "sentenceEnded"; readonly isPlayed: boolean } | { readonly type: "sentenceCut" }
  | { readonly type: "userBegan" }
  /** Undefined: nothing was understood. */
  | { readonly type: "userEnded"; readonly heard: Heard | undefined };

export type TalkEffect =
  | { readonly type: "speak"; readonly sentence: Sentence }
  | { readonly type: "prefetch"; readonly text: string }
  | { readonly type: "stopSpeaking" }
  | { readonly type: "spoken"; readonly spoken: Spoken }
  | { readonly type: "cancelReply"; readonly cancel: CancelledReply }
  | { readonly type: "utterance"; readonly utterance: Utterance }
  | { readonly type: "showSpoken"; readonly sentence: Sentence }
  | { readonly type: "failure"; readonly failure: "reply" | "voice" | undefined };

export class ConversationMachine {
  phase: "off" | "listening" | "thinking" | "speaking" | "paused" = "off";
  turn = 0;
  /** The user is speaking: arriving sentences wait. */
  isHolding = false;
  private generation = 0;
  private queue: Sentence[] = [];
  private isReplyOver = false;
  private headStartedAt?: number;
  private isHeadRequested = false;
  private nextIndex = 0;

  get isSounding(): boolean {
    return this.phase === "speaking" && this.headStartedAt !== undefined;
  }
  get isLive(): boolean {
    return this.phase === "listening" || this.phase === "thinking" || this.phase === "speaking";
  }

  handle(event: TalkEvent, now: number): TalkEffect[] {
    switch (event.type) {
      case "start": return this.start(event);
      case "pause": return this.pause(now);
      case "resume": return this.resume(event);
      case "stop": return this.stop(now);
      case "reply": return this.receive(event.chunk);
      case "sentenceStarted": return this.sentenceStarted(now);
      case "sentenceEnded": return this.sentenceEnded(event.isPlayed, now);
      case "sentenceCut": return this.sentenceCut(now);
      case "userBegan": return this.userBegan(now);
      case "userEnded": return this.userEnded(event.heard, now);
    }
  }

  private start({ generation, turn, replyPending }: Extract<TalkEvent, { type: "start" }>): TalkEffect[] {
    this.generation = generation;
    this.turn = turn;
    this.enter(replyPending ? "thinking" : "listening");
    return [{ type: "failure", failure: undefined }];
  }

  private pause(now: number): TalkEffect[] {
    if (!this.isLive) return [];
    const effects = this.cut(now);
    this.enter("paused");
    return effects;
  }

  private resume({ turn, replyPending }: Extract<TalkEvent, { type: "resume" }>): TalkEffect[] {
    if (this.phase !== "paused") return [];
    // Words finished while the pause settled reached the Host after it had made this resume: their reply is still owed.
    if (this.turn > turn) this.enter("thinking");
    else {
      this.turn = turn;
      this.enter(replyPending ? "thinking" : "listening");
    }
    return [];
  }

  private stop(now: number): TalkEffect[] {
    const effects = this.cut(now);
    this.enter("off");
    return effects;
  }

  private sentenceStarted(now: number): TalkEffect[] {
    const head = this.requestedHead();
    if (!head || this.headStartedAt !== undefined) return [];
    this.headStartedAt = now;
    return [{ type: "showSpoken", sentence: head }];
  }

  private sentenceEnded(isPlayed: boolean, now: number): TalkEffect[] {
    const head = this.requestedHead();
    if (!head) return [];
    const effects: TalkEffect[] = [];
    if (isPlayed) {
      if (this.headStartedAt === undefined) effects.push({ type: "showSpoken", sentence: head });
      effects.push(this.spoken(head, this.headStartedAt ?? now, now, false));
    } else effects.push({ type: "failure", failure: "voice" });
    return [...effects, ...this.advance()];
  }

  private sentenceCut(now: number): TalkEffect[] {
    const head = this.requestedHead();
    if (!head) return [];
    const heard = this.headStartedAt === undefined ? [] : [this.spoken(head, this.headStartedAt, now, true)];
    return [...heard, ...this.advance()];
  }

  /** The sentence the voice was asked for. */
  private requestedHead(): Sentence | undefined {
    return this.phase === "speaking" && this.isHeadRequested ? this.queue[0] : undefined;
  }

  private userBegan(now: number): TalkEffect[] {
    if (!this.isLive) return [];
    this.isHolding = true;
    if (this.isSounding) {
      const effects: TalkEffect[] = [...this.cut(now), { type: "cancelReply", cancel: { generation: this.generation, turn: this.turn } }];
      this.phase = "listening";
      this.clearReply();
      return effects;
    }
    // A sentence that is still being made would start over the user's words.
    if (this.phase !== "speaking" || !this.isHeadRequested) return [];
    this.isHeadRequested = false;
    return [{ type: "stopSpeaking" }];
  }

  private userEnded(heard: Heard | undefined, now: number): TalkEffect[] {
    const wasHolding = this.isHolding;
    this.isHolding = false;
    if (!this.isLive) return [];
    const text = heard?.text.trim() ?? "";
    if (!heard || text === "") return wasHolding && this.phase === "speaking" && this.queue.length > 0 && !this.isHeadRequested ? this.speakHead() : [];
    const effects = this.cut(now);
    if (this.phase !== "listening") effects.push({ type: "cancelReply", cancel: { generation: this.generation, turn: this.turn } });
    this.turn += 1;
    effects.push(
      { type: "utterance", utterance: { generation: this.generation, turn: this.turn, text, startMs: heard.startMs, endMs: Math.max(heard.startMs, heard.endMs), typed: heard.typed === true } },
      { type: "failure", failure: undefined },
    );
    this.phase = "thinking";
    this.clearReply();
    return effects;
  }

  /** Only the reply to the current turn, while it is waited for or played. */
  private receive({ generation, turn, index, kind, text = "" }: ReplyChunk): TalkEffect[] {
    if (generation !== this.generation || turn !== this.turn || (this.phase !== "thinking" && this.phase !== "speaking") || this.isReplyOver) return [];
    if (kind !== "text") {
      if (this.queue.length === 0) this.phase = "listening";
      else this.isReplyOver = true;
      return kind === "error" ? [{ type: "failure", failure: "reply" }] : [];
    }
    const words = text.trim();
    // The same index again is the same sentence again.
    if (words === "" || index < this.nextIndex) return [];
    this.nextIndex = index + 1;
    this.phase = "speaking";
    this.queue.push({ turn, text: words });
    return this.queue.length === 1 && !this.isHolding ? this.speakHead() : [{ type: "prefetch", text: words }];
  }

  private advance(): TalkEffect[] {
    this.queue.shift();
    this.headStartedAt = undefined;
    this.isHeadRequested = false;
    if (this.queue.length > 0) return this.isHolding ? [] : this.speakHead();
    if (this.isReplyOver) {
      this.phase = "listening";
      this.isReplyOver = false;
    }
    return [];
  }

  private speakHead(): TalkEffect[] {
    this.isHeadRequested = true;
    this.headStartedAt = undefined;
    return [{ type: "speak", sentence: this.queue[0]! }];
  }

  private cut(now: number): TalkEffect[] {
    const [head] = this.queue;
    if (this.phase !== "speaking" || !head) return [];
    return [{ type: "stopSpeaking" }, ...(this.headStartedAt === undefined ? [] : [this.spoken(head, this.headStartedAt, now, true)])];
  }

  private spoken({ turn, text }: Sentence, startMs: number, now: number, interrupted: boolean): TalkEffect {
    return { type: "spoken", spoken: { generation: this.generation, turn, text, startMs, endMs: Math.max(now, startMs), interrupted } };
  }

  private enter(phase: ConversationMachine["phase"]): void {
    this.phase = phase;
    this.isHolding = false;
    this.clearReply();
  }

  private clearReply(): void {
    this.queue = [];
    this.isReplyOver = false;
    this.headStartedAt = undefined;
    this.isHeadRequested = false;
    this.nextIndex = 0;
  }
}
