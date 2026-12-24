/** `PickyVoiceInteractionMachine`: the cursor's own look in a voice turn (listening, thinking, speaking), its prompt bubble, and the aborts a new press asks for. */
import { MINIMUM_DISPLAY_SECONDS } from "./reduction";
import { presentText, trimmed } from "./text";

export type VoicePhase = "idle" | "pttInput" | "loading" | "speaking";
export type CursorVoiceState = "idle" | "listening" | "processing" | "responding";
export type PromptBubbleVisibility = "visible" | "hidden";

interface QueuedUtterance {
  readonly text: string;
  readonly speechID: string;
  readonly timerID: string;
  readonly inputID?: string;
}

export interface VoiceContext {
  readonly inputID?: string;
  readonly targetSessionID?: string;
  readonly transcript?: string;
  readonly promptBubbleText?: string;
  readonly promptBubbleVisibility: PromptBubbleVisibility;
  readonly responseBubbleText?: string;
  readonly pendingSince?: number;
  readonly activeSpeechID?: string;
  readonly activeSpeechTimerID?: string;
  readonly minimumDisplayUntil?: number;
  readonly isSpeechFinishPending: boolean;
  readonly speechQueue: readonly QueuedUtterance[];
}

export interface VoiceState {
  readonly phase: VoicePhase;
  readonly context: VoiceContext;
}

/** `now` is seconds on the caller's clock, the same one the interaction machine gets. */
export type VoiceEvent =
  | { readonly type: "pttPressed"; readonly inputID: string; readonly targetSessionID?: string }
  | { readonly type: "pttReleased"; readonly inputID: string }
  | { readonly type: "sttPartial"; readonly inputID: string; readonly text: string }
  | { readonly type: "sttFinal"; readonly inputID: string; readonly text: string; readonly now: number }
  | { readonly type: "sttFailed"; readonly inputID: string; readonly message: string }
  | {
      readonly type: "loadingStarted";
      readonly inputID?: string;
      readonly transcript?: string;
      readonly targetSessionID?: string;
      readonly now: number;
      readonly promptBubbleVisibility: PromptBubbleVisibility;
    }
  | ({ readonly type: "agentReply"; readonly shouldSpeak: boolean; readonly now: number } & QueuedUtterance)
  | { readonly type: "textReply"; readonly text: string }
  | { readonly type: "speechFinished"; readonly speechID: string; readonly now: number }
  | { readonly type: "speechFailed"; readonly speechID: string; readonly now: number }
  /** Playback was cut from outside. Unlike `reset` it changes nothing unless that utterance plays, so a late stop cannot end a newer turn. */
  | { readonly type: "speechInterrupted"; readonly speechID?: string }
  | { readonly type: "minimumDisplayTimerFired"; readonly timerID: string; readonly now: number }
  | { readonly type: "promptBubbleAutoHide" }
  | { readonly type: "abort" }
  | { readonly type: "reset" };

export type VoiceEffect =
  | { readonly type: "startDictation"; readonly inputID: string }
  | { readonly type: "stopDictation"; readonly inputID: string }
  | { readonly type: "captureContext"; readonly inputID: string; readonly transcript: string; readonly targetSessionID?: string }
  | { readonly type: "speak"; readonly speechID: string; readonly text: string }
  | { readonly type: "stopSpeech"; readonly speechID?: string }
  | { readonly type: "abortMainAgent" }
  | { readonly type: "abortPickle"; readonly sessionID: string }
  | { readonly type: "scheduleMinimumDisplay"; readonly timerID: string; readonly speechID: string; readonly inputID?: string; readonly delay: number }
  | { readonly type: "schedulePromptBubbleAutoHide" }
  | { readonly type: "scheduleTransientHide" };

export interface VoiceTransition {
  readonly state: VoiceState;
  readonly effects: readonly VoiceEffect[];
}

const EMPTY_CONTEXT: VoiceContext = { promptBubbleVisibility: "visible", isSpeechFinishPending: false, speechQueue: [] };
export const INITIAL_VOICE_STATE: VoiceState = { phase: "idle", context: EMPTY_CONTEXT };

const NO_SPEECH: Partial<VoiceContext> = {
  activeSpeechID: undefined,
  activeSpeechTimerID: undefined,
  minimumDisplayUntil: undefined,
  isSpeechFinishPending: false,
  speechQueue: [],
};

export type PromptBubble = { readonly type: "hidden" } | { readonly type: "recognizing" } | { readonly type: "recognized"; readonly text: string };

export interface VoiceProjection {
  readonly voiceState: CursorVoiceState;
  readonly promptBubble: PromptBubble;
}

export function projectVoice({ phase, context }: VoiceState): VoiceProjection {
  if (phase === "idle") return { voiceState: "idle", promptBubble: { type: "hidden" } };
  if (phase === "speaking") return { voiceState: "responding", promptBubble: { type: "hidden" } };
  const text = presentText(context.promptBubbleText);
  return { voiceState: phase === "pttInput" ? "listening" : "processing", promptBubble: text === undefined ? { type: "hidden" } : { type: "recognized", text } };
}

class VoiceReduction {
  readonly effects: VoiceEffect[] = [];

  constructor(public state: VoiceState) {}

  apply(event: VoiceEvent): void {
    switch (event.type) {
      case "pttPressed":
        return this.beginInput(event.inputID, event.targetSessionID);
      case "pttReleased":
      case "sttPartial":
      case "sttFinal":
      case "sttFailed":
        return this.applyInput(event);
      case "loadingStarted":
        return this.startLoading(event);
      case "agentReply":
        return this.applyReply(event);
      case "textReply":
        return this.update("idle", { responseBubbleText: presentText(event.text), promptBubbleText: undefined, activeSpeechID: undefined, speechQueue: [] });
      case "speechFinished":
      case "speechFailed":
        return this.completeSpeech(event.speechID, event.now);
      case "speechInterrupted":
        return this.interruptSpeech(event.speechID);
      case "minimumDisplayTimerFired":
        return this.finishMinimumDisplay(event.timerID, event.now);
      case "promptBubbleAutoHide":
        return this.update(this.state.phase, { promptBubbleText: undefined });
      case "abort":
        return this.abort();
      case "reset":
        return this.clear(false);
    }
  }

  private update(phase: VoicePhase, changes: Partial<VoiceContext>): void {
    this.state = { phase, context: { ...this.state.context, ...changes } };
  }

  private clear(hides: boolean): void {
    this.state = INITIAL_VOICE_STATE;
    if (hides) this.effects.push({ type: "scheduleTransientHide" });
  }

  private promptText(text: string | undefined, visibility = this.state.context.promptBubbleVisibility): string | undefined {
    return visibility === "visible" ? presentText(text) : undefined;
  }

  private applyInput(event: Extract<VoiceEvent, { type: "pttReleased" | "sttPartial" | "sttFinal" | "sttFailed" }>): void {
    const { inputID } = event;
    // Words and failures of an older input change nothing.
    if (this.state.context.inputID !== inputID) return;
    switch (event.type) {
      case "pttReleased":
        this.update("loading", {});
        this.effects.push({ type: "stopDictation", inputID });
        return;
      case "sttPartial":
        return this.update(this.state.phase, { transcript: event.text, promptBubbleText: this.promptText(event.text) });
      case "sttFinal": {
        const transcript = presentText(event.text);
        this.update("loading", { transcript, promptBubbleText: this.promptText(event.text), pendingSince: event.now });
        if (transcript === undefined) return;
        const { promptBubbleVisibility, targetSessionID } = this.state.context;
        if (promptBubbleVisibility === "visible") this.effects.push({ type: "schedulePromptBubbleAutoHide" });
        this.effects.push({ type: "captureContext", inputID, transcript, targetSessionID });
        return;
      }
      case "sttFailed":
        return this.clear(true);
    }
  }

  private startLoading({ inputID, targetSessionID, now, promptBubbleVisibility, ...event }: Extract<VoiceEvent, { type: "loadingStarted" }>): void {
    const transcript = presentText(event.transcript);
    const promptBubbleText = this.promptText(transcript, promptBubbleVisibility);
    this.update("loading", { ...NO_SPEECH, inputID, targetSessionID, transcript, promptBubbleVisibility, promptBubbleText, pendingSince: now, responseBubbleText: undefined });
    if (promptBubbleText !== undefined) this.effects.push({ type: "schedulePromptBubbleAutoHide" });
  }

  private applyReply({ shouldSpeak, speechID, timerID, inputID, now, ...event }: Extract<VoiceEvent, { type: "agentReply" }>): void {
    const text = trimmed(event.text);
    if (text === "") return;
    this.update(this.state.phase, { pendingSince: undefined });
    if (!shouldSpeak) {
      this.update("idle", { ...NO_SPEECH, responseBubbleText: text, promptBubbleText: undefined });
      this.effects.push({ type: "scheduleTransientHide" });
    } else if (this.state.phase === "speaking") this.update("speaking", { speechQueue: [...this.state.context.speechQueue, { text, speechID, timerID, inputID }] });
    else this.speak({ text, speechID, timerID, inputID }, now);
  }

  private speak({ text, speechID, timerID, inputID }: QueuedUtterance, now: number): void {
    this.update("speaking", {
      activeSpeechID: speechID,
      activeSpeechTimerID: timerID,
      responseBubbleText: text,
      promptBubbleText: undefined,
      minimumDisplayUntil: now + MINIMUM_DISPLAY_SECONDS,
      isSpeechFinishPending: false,
    });
    this.effects.push({ type: "scheduleMinimumDisplay", timerID, speechID, inputID, delay: MINIMUM_DISPLAY_SECONDS }, { type: "speak", speechID, text });
  }

  private interruptSpeech(speechID: string | undefined): void {
    if (this.state.phase === "speaking" && (speechID === undefined || speechID === this.state.context.activeSpeechID)) this.clear(true);
  }

  private completeSpeech(speechID: string, now: number): void {
    const { activeSpeechID, minimumDisplayUntil } = this.state.context;
    if (activeSpeechID !== speechID || this.state.phase !== "speaking") return;
    if (minimumDisplayUntil !== undefined && now < minimumDisplayUntil) this.update("speaking", { isSpeechFinishPending: true });
    else this.speakNextOrClear(now);
  }

  private finishMinimumDisplay(timerID: string, now: number): void {
    if (this.state.context.activeSpeechTimerID !== timerID) return;
    const finished = this.state.context.isSpeechFinishPending;
    this.update(this.state.phase, { minimumDisplayUntil: undefined, isSpeechFinishPending: false });
    if (finished) this.speakNextOrClear(now);
  }

  private speakNextOrClear(now: number): void {
    const [next, ...later] = this.state.context.speechQueue;
    if (!next) return this.clear(true);
    this.update(this.state.phase, { speechQueue: later });
    this.speak(next, now);
  }

  private beginInput(inputID: string, targetSessionID: string | undefined): void {
    if (this.state.phase === "speaking" || this.state.phase === "loading") this.abortTurn();
    this.state = { phase: "pttInput", context: { ...EMPTY_CONTEXT, inputID, targetSessionID } };
    this.effects.push({ type: "startDictation", inputID });
  }

  private abort(): void {
    if (this.state.phase === "speaking" || this.state.phase === "loading") this.abortTurn();
    else this.stopActiveSpeech();
    this.clear(true);
  }

  private abortTurn(): void {
    this.stopActiveSpeech();
    this.effects.push({ type: "abortMainAgent" });
    const { targetSessionID } = this.state.context;
    if (targetSessionID !== undefined) this.effects.push({ type: "abortPickle", sessionID: targetSessionID });
  }

  private stopActiveSpeech(): void {
    const { activeSpeechID } = this.state.context;
    if (activeSpeechID !== undefined) this.effects.push({ type: "stopSpeech", speechID: activeSpeechID });
  }
}

export function reduceVoice(state: VoiceState, event: VoiceEvent): VoiceTransition {
  const reduction = new VoiceReduction(state);
  reduction.apply(event);
  return { state: reduction.state, effects: reduction.effects };
}
