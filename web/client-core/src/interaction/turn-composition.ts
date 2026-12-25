/**
 * One turn, composed: how the interaction machine and the cursor machine are connected. In Swift this wiring is `CompanionManager`
 * with its extensions, spread over callbacks and tasks; here it is one function of a state, an input and a time.
 *
 * - The interaction machine decides. Its events queue and apply one at a time after the input that caused them; after each one the
 *   projection reaches the cursor first (`publish`), then the effects run, and what they report queues behind.
 * - The cursor machine follows. It gets only semantic events (pressed, loading, reply, speech ended, interrupted), and its own effects
 *   are not run: the interaction machine owns capture, delivery and speech, and the stop below owns the aborts.
 * - Minimum display, 0.35 s: only the interaction machine's timer runs. The cursor machine has the same rule, but nothing sends it
 *   its timer; when its speech ended too early it stays on "speaking" until the interaction machine moves on and `publish` interrupts
 *   it. Picky's own notices, which the interaction machine does not know, end past the rule at once.
 * - Ownership: `generation` belongs to the turn, `inputID` to the voice input, `workInputID` to the capture or delivery awaited, a
 *   token to a Pickle dispatch, `speechID` to an utterance. A late result with another id settles only its own bookkeeping.
 */
import type { CursorVoiceInputs } from "./cursor-voice-policy";
import { resolveCursorVoiceState } from "./cursor-voice-policy";
import type { InteractionCorrelation, InteractionEvent } from "./interaction-event";
import type { InteractionState } from "./interaction-state";
import type { InteractionProjection, ReadingPosition } from "./interaction-projection";
import { projectInteraction } from "./interaction-projection";
import { reduceInteraction } from "./interaction-reducer";
import { MINIMUM_DISPLAY_SECONDS, withEntry, withoutKey, without } from "./reduction";
import { sanitizedTextForSpeech } from "./speech-text";
import { presentText, trimmed } from "./text";
import { runInteractionEffect } from "./turn-effects";
import { TURN_INPUTS } from "./turn-inputs";
import type { ArmedTarget, MainTurnCancellation, TurnContext, TurnEffect, TurnInput, TurnNotice, TurnState } from "./turn-state";
import type { CursorVoiceState, PromptBubble, VoiceEvent } from "./voice-machine";
import { projectVoice, reduceVoice } from "./voice-machine";

/** A result that arrives sooner waits, so that the thinking cursor does not flash. */
const MINIMUM_PROCESSING_SECONDS = 1;
const PROMPT_BUBBLE_SECONDS = 3;
const DEFERRED_SPEECH_RETRY_SECONDS = 0.05;
const DEFERRED_SPEECH_LIMIT_SECONDS = 2;

export interface TurnEnvironment {
  /** Seconds, on the clock the timers run on. */
  readonly now: number;
  readonly makeID: () => string;
  /** Picky's own sentence in the user's language. */
  readonly notice: (notice: TurnNotice) => string;
  /** Every event of the interaction machine with the states around it, for diagnostics. */
  readonly observe?: (step: { readonly event: InteractionEvent; readonly correlation: InteractionCorrelation; readonly previousState: InteractionState; readonly state: InteractionState }) => void;
}

export interface TurnTransition {
  readonly state: TurnState;
  readonly effects: readonly TurnEffect[];
}

export interface TurnView {
  readonly cursor: CursorVoiceState;
  readonly promptBubble: PromptBubble;
  /** The reply bubble. `identity` changes with the reply, and the bubble may shrink only then. */
  readonly bubble: TurnState["bubble"];
  readonly reading?: ReadingPosition;
  /** A main turn runs that a stop would end. */
  readonly isTurnInFlight: boolean;
  readonly isReplyDismissed: boolean;
  readonly projection: InteractionProjection;
}

/** Reply text is in the bubble while its sentences still arrive. */
export function isProgressive({ state, latestDisplayText }: InteractionProjection): boolean {
  return latestDisplayText !== undefined && (state.activeVisualNarrationIdentity !== undefined || state.streamedResponseText !== undefined);
}

export function isCapturingVoice({ isKeyHeld, dictation }: TurnState): boolean {
  return isKeyHeld || dictation === "recording";
}

function cursorOf(state: TurnState, projection: InteractionProjection): CursorVoiceState {
  const inputs: CursorVoiceInputs = {
    machineState: projectVoice(state.voice).voiceState,
    isCapturingVoiceInput: isCapturingVoice(state),
    isFinalizingTranscript: state.dictation === "finalizing" || state.dictation === "preparing",
    hasPendingAgentResponse: state.waitingSince !== undefined,
    isCoordinatorSpeaking: projection.isSpeaking,
    isWaitingForCursorResponse: projection.isWaitingForCursorResponse,
    isShowingProgressiveResponse: isProgressive(projection),
  };
  return resolveCursorVoiceState(inputs);
}

export function viewTurn(state: TurnState): TurnView {
  const projection = projectInteraction(state.interaction);
  const cursor = cursorOf(state, projection);
  const waits = state.waitingSince !== undefined || projection.isWaitingForCursorResponse;
  return {
    cursor,
    promptBubble: projectVoice(state.voice).promptBubble,
    bubble: state.bubble,
    reading: projection.readingPosition,
    isTurnInFlight: waits || state.hasLiveActivity || state.followUpSessionID !== undefined || cursor === "processing" || cursor === "responding",
    isReplyDismissed: state.overlayContextID !== undefined && state.interaction.dismissedReplyContextIDs.includes(state.overlayContextID),
    projection,
  };
}

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };

/** One input's pass. The handlers of turn-inputs.ts work on it. */
export class TurnPass {
  readonly state: Mutable<TurnState>;
  readonly effects: TurnEffect[] = [];
  private readonly queue: { readonly event: InteractionEvent; readonly correlation: InteractionCorrelation; readonly inTurn?: () => void }[] = [];

  constructor(
    state: TurnState,
    readonly env: TurnEnvironment,
  ) {
    this.state = { ...state };
  }

  emit(...effects: readonly TurnEffect[]): void {
    this.effects.push(...effects);
  }

  get cursor(): CursorVoiceState {
    return viewTurn(this.state).cursor;
  }

  /** Queues an event for the interaction machine. `inTurn` runs right after that event has shown and done its part. */
  accept(event: InteractionEvent, correlation: Partial<InteractionCorrelation> = {}, inTurn?: () => void): void {
    this.queue.push({ event, correlation: { source: "system", ...correlation }, inTurn });
  }

  drain(): void {
    for (let next = this.queue.shift(); next; next = this.queue.shift()) {
      const { now, makeID } = this.env;
      const envelope = { id: makeID(), occurredAt: now, event: next.event, correlation: next.correlation };
      const previousState = this.state.interaction;
      const { state, effects } = reduceInteraction(previousState, envelope, makeID);
      this.state.interaction = state;
      this.env.observe?.({ event: next.event, correlation: next.correlation, previousState, state });
      this.publish(projectInteraction(state));
      for (const effect of effects) runInteractionEffect(this, effect);
      next.inTurn?.();
    }
  }

  // The cursor machine.

  applyVoice(event: VoiceEvent): void {
    this.state.voice = reduceVoice(this.state.voice, event).state;
    if (projectVoice(this.state.voice).promptBubble.type === "hidden") this.state.promptTimerID = undefined;
    // A streamed reply owns the bubble. One sentence of it here would make the bubble shrink for a frame.
    const text = presentText(this.state.voice.context.responseBubbleText);
    if (text !== undefined && this.state.interaction.streamedResponseText === undefined) this.showText(this.state.voice.context.responseBubbleText ?? "");
  }

  showText(text: string): void {
    this.state.bubble = { ...this.state.bubble, text };
  }

  private hidePrompt(): void {
    if (projectVoice(this.state.voice).promptBubble.type !== "hidden") this.applyVoice({ type: "promptBubbleAutoHide" });
  }

  private showReply({ latestDisplayText: text, latestDisplayIdentity: identity }: InteractionProjection): void {
    if (text !== undefined) this.state.bubble = { text, identity };
  }

  private publish(projection: InteractionProjection): void {
    const { output } = projection.state;
    if (isProgressive(projection)) {
      this.showReply(projection);
      this.hidePrompt();
    }
    if (output.type === "showingTextReply" || output.type === "speaking" || output.type === "suppressedReply") this.endWait();
    if (output.type === "showingTextReply") this.showReply(projection);
    if (output.type === "speaking") {
      this.state.interactionSpeechID = output.speechID;
      this.showReply(projection);
      this.state.promptPreview = undefined;
      this.hidePrompt();
      return;
    }
    // The interaction machine moved on, so the cursor may not stay on that utterance. A notice has another id and plays on.
    const stale = this.state.interactionSpeechID;
    if (stale === undefined) return;
    if (this.state.voice.phase === "speaking") this.applyVoice({ type: "speechInterrupted", speechID: stale });
    this.state.interactionSpeechID = undefined;
    this.emit({ type: "offerTransientHide" });
  }

  /** The answer is here: no result waits for the processing minimum any more. */
  private endWait(): void {
    this.state.deferredResult = undefined;
    this.state.waitingSince = undefined;
    this.state.followUpSessionID = undefined;
  }

  clearPointer(): void {
    if (this.state.pointerID !== undefined) this.emit({ type: "clearPointer" });
    this.state.pointerID = undefined;
    this.emit({ type: "offerTransientHide" });
  }

  startTimer(timer: Extract<TurnEffect, { type: "startTimer" }>["timer"], delay: number): void {
    this.emit({ type: "startTimer", timer, delay });
  }

  /** A Pickle that got screenshots may draw on them: the main turn's drawings leave and its context becomes the newest. */
  prepareDrawing(context: TurnContext, sessionID: string): boolean {
    if (!context.hasScreenshots) return false;
    this.accept({ type: "agentAnnotationsClearedForUserInput" }, { contextID: context.id, sessionID, source: "agent" });
    this.noteOverlayContext(context);
    return true;
  }

  noteOverlayContext(context: TurnContext): void {
    this.state.overlayContextID = context.id;
    this.state.overlayGeneration = 0;
  }

  /** Whether drawings of this context and capture still fit the screen. An accepted one makes older captures stale. */
  acceptsOverlay(contextID: string | undefined, generation: number | undefined): boolean {
    const { overlayContextID, overlayGeneration, interaction } = this.state;
    if (contextID !== undefined && interaction.dismissedReplyContextIDs.includes(contextID)) return false;
    if (contextID === undefined || generation === undefined) return overlayContextID === undefined;
    if ((overlayContextID !== undefined && contextID !== overlayContextID) || generation < overlayGeneration) return false;
    this.state.overlayContextID = contextID;
    this.state.overlayGeneration = generation;
    return true;
  }

  // Speech.

  /** Voice input has the floor or is about to. */
  get silencesSpeech(): boolean {
    return this.state.isKeyHeld || this.state.isSpeechSuppressed || this.isDictating;
  }

  get isDictating(): boolean {
    return this.state.dictation !== "idle" || this.state.isComposerListening;
  }

  speakReply(speechID: string, text: string, contextID: string | undefined): void {
    this.state.deferredSpeech = undefined;
    const spoken = sanitizedTextForSpeech(text);
    // Nothing in it can be read, for example a lone link in parentheses: go on to the next sentence.
    if (spoken === "") this.accept({ type: "speechFinished", speechID }, { contextID, speechID });
    else this.startOrDeferSpeech(speechID, spoken, contextID, this.env.now);
  }

  startOrDeferSpeech(speechID: string, text: string, contextID: string | undefined, requestedAt: number): void {
    this.state.deferredSpeech = undefined;
    const { output } = this.state.interaction;
    if (output.type !== "speaking" || output.speechID !== speechID) return;
    if (this.silencesSpeech) {
      if (this.env.now - requestedAt >= DEFERRED_SPEECH_LIMIT_SECONDS) return this.accept({ type: "speechFailed", speechID }, { contextID, speechID });
      const timerID = this.env.makeID();
      this.state.deferredSpeech = { timerID, speechID, text, contextID, requestedAt };
      return this.startTimer({ kind: "deferredSpeech", timerID }, DEFERRED_SPEECH_RETRY_SECONDS);
    }
    // No stop first: it would throw away the audio prefetched for this very sentence.
    this.state.interactionSpeechID = speechID;
    this.startSpeech(speechID, "reply", text, contextID);
  }

  private startSpeech(speechID: string, kind: "reply" | "notice", text: string, contextID?: string): void {
    this.state.activeSpeech = { id: speechID, kind, contextID };
    this.applyVoice({ type: "agentReply", text, shouldSpeak: true, speechID, timerID: speechID, inputID: this.state.inputID, now: this.env.now });
    this.emit({ type: "speak", speechID, text, contextID });
    // A last resort for a voice that never reports its end, so it is generous.
    const characters = Math.max(1, [...trimmed(text)].length);
    this.startTimer({ kind: "speechWatchdog", speechID }, this.state.speech.isSystemVoice ? Math.min(characters / 8 + 8, 90) : Math.min(characters / 4 + 10, 300));
  }

  private speakNotice(text: string): void {
    this.stopSpeech();
    if (!this.silencesSpeech) this.startSpeech(this.env.makeID(), "notice", text);
  }

  /** Ends the sound only. The cursor machine hears of it as an interruption, which a turn that has moved on ignores. */
  stopSpeech(): void {
    const speechID = this.state.activeSpeech?.id;
    this.state.activeSpeech = undefined;
    this.state.deferredSpeech = undefined;
    this.emit({ type: "stopSpeaking" });
    this.applyVoice({ type: "speechInterrupted", speechID });
  }

  stopReplySpeech(requested: string | undefined): void {
    const speechID = requested ?? this.state.interactionSpeechID ?? this.state.activeSpeech?.id;
    this.stopSpeech();
    if (speechID !== undefined) this.accept({ type: "speechFailed", speechID }, { speechID });
  }

  /** Stops whatever is said now, settling the reply it belongs to. */
  silence(): void {
    const { output } = this.state.interaction;
    const speechID = this.state.interactionSpeechID;
    if (speechID !== undefined && output.type === "speaking" && output.speechID === speechID) this.stopReplySpeech(speechID);
    else this.stopSpeech();
  }

  endSpeech(speechID: string, didFinish: boolean): void {
    const active = this.state.activeSpeech;
    if (active?.id !== speechID) return;
    const isNotice = active.kind === "notice";
    const type = didFinish ? "speechFinished" : "speechFailed";
    // Nobody fires the cursor machine's own minimum display timer, so a notice ends as if that time had passed.
    this.applyVoice({ type, speechID, now: this.env.now + (isNotice ? MINIMUM_DISPLAY_SECONDS + 0.01 : 0) });
    this.state.activeSpeech = undefined;
    if (isNotice) return this.emit({ type: "offerTransientHide" });
    if (this.state.interactionSpeechID === speechID) this.state.interactionSpeechID = undefined;
    this.accept({ type, speechID }, { contextID: active.contextID, speechID });
  }

  suppressSpeech(isActive: boolean): void {
    this.state.isSpeechSuppressed = isActive;
    if (isActive) this.stopSpeech();
  }

  // The voice turn.

  /** Brings the cursor machine in line with the key and the recorder, which change on their own time. */
  alignVoice(): void {
    const { state } = this;
    const isCapturing = isCapturingVoice(state);
    this.suppressSpeech(isCapturing || this.isDictating);
    if (isCapturing) {
      if (state.voice.phase !== "pttInput" && state.inputID !== undefined) this.applyVoice({ type: "pttPressed", inputID: state.inputID, targetSessionID: state.utteranceSessionID });
    } else if (state.dictation !== "idle" || state.waitingSince !== undefined) {
      if (state.voice.phase === "idle") this.startLoading(state.promptPreview);
    } else if (state.voice.phase !== "speaking") this.applyVoice({ type: "reset" });
    // The utterance's target stays: between the release and the transcript the cursor can be idle for a moment.
    if (this.cursor === "idle" && state.waitingSince === undefined) this.emit({ type: "offerTransientHide" });
  }

  startLoading(transcript: string | undefined): void {
    const { inputID, utteranceSessionID } = this.state;
    this.applyVoice({ type: "loadingStarted", inputID, transcript, targetSessionID: utteranceSessionID, now: this.env.now, promptBubbleVisibility: "visible" });
  }

  beginGeneration(): void {
    this.state.generation += 1;
    this.state.dispatch = undefined;
  }

  beginWait(transcript: string): void {
    this.beginGeneration();
    const text = presentText(transcript);
    this.state.followUpSessionID = this.state.utteranceSessionID;
    this.state.deferredResult = undefined;
    if (!this.isDictating) this.suppressSpeech(false);
    this.stopSpeech();
    this.state.promptPreview = text;
    this.state.waitingSince = this.env.now;
    this.showText(this.env.notice("preparingResponse"));
    this.startLoading(text);
    if (text === undefined) return;
    this.state.promptTimerID = this.env.makeID();
    this.startTimer({ kind: "promptBubble", timerID: this.state.promptTimerID }, PROMPT_BUBBLE_SECONDS);
  }

  /** Shows the end of a wait, and says it. `hold`: not before the thinking cursor was up for a second. */
  finishWait(visibleText: string, spokenText: string | undefined, hold = false, sessionID?: string): void {
    const waited = this.state.waitingSince === undefined ? Number.POSITIVE_INFINITY : this.env.now - this.state.waitingSince;
    if (hold && waited < MINIMUM_PROCESSING_SECONDS) {
      const timerID = this.env.makeID();
      this.state.deferredResult = { timerID, visibleText, spokenText, sessionID };
      return this.startTimer({ kind: "deferredResult", timerID }, MINIMUM_PROCESSING_SECONDS - waited);
    }
    this.endWait();
    this.state.promptPreview = undefined;
    this.showText(visibleText);
    const spoken = presentText(spokenText);
    if (spoken !== undefined && !this.silencesSpeech) return this.speakNotice(spoken);
    if (spoken !== undefined) this.stopSpeech();
    this.applyVoice({ type: "textReply", text: visibleText });
    if (!this.silencesSpeech) this.emit({ type: "offerTransientHide" });
  }

  /** Ends the wait without showing anything. */
  releaseWait(): void {
    this.state.deferredResult = undefined;
    this.state.waitingSince = undefined;
    this.state.promptPreview = undefined;
    if (this.state.voice.phase === "loading") this.applyVoice({ type: "reset" });
  }

  /** Forgets the input's own bookkeeping. True when it was the one that owns the cursor. */
  retireInput(inputID: string): boolean {
    this.state.targets = withoutKey(this.state.targets, inputID);
    this.state.removedTargetInputIDs = without(this.state.removedTargetInputIDs, inputID);
    if (this.state.workInputID === inputID) this.state.workInputID = undefined;
    if (this.state.inputID !== inputID) return false;
    this.state.inputID = undefined;
    return true;
  }

  /** A capture or delivery nobody waits for any more has ended. */
  dropVoiceWork(inputID: string): void {
    if (this.state.removedTargetInputIDs.has(inputID)) this.retireInput(inputID);
    else this.state.targets = withoutKey(this.state.targets, inputID);
  }

  disarm(target: ArmedTarget | undefined): void {
    if (target && !target.isSticky) this.emit({ type: "disarmTarget", sessionID: target.sessionID, revision: target.revision });
  }

  setTarget(inputID: string, target: ArmedTarget | undefined): void {
    this.state.targets = withEntry(this.state.targets, inputID, target);
  }

  // Stopping.

  prepareStop(): { readonly cancellation: MainTurnCancellation; readonly sessionID?: string } {
    const { followUpSessionID, utteranceSessionID, waitingSince, generation, dispatch } = this.state;
    const { isTurnInFlight, cursor } = viewTurn(this.state);
    // A voice target counts only while its answer is due, or a late press would cancel a Pickle that is done.
    const isAnswerDue = waitingSince !== undefined || cursor === "responding";
    return {
      cancellation: { settlesTurn: isTurnInFlight, generation, dispatchToken: dispatch?.token },
      sessionID: followUpSessionID ?? (isAnswerDue ? utteranceSessionID : undefined),
    };
  }

  requestStop({ cancellation, sessionID }: ReturnType<TurnPass["prepareStop"]>): void {
    const token = this.env.makeID();
    this.state.cancellations = withEntry(this.state.cancellations, token, cancellation);
    this.emit({ type: "abortTurn", token, sessionID });
  }

  settleStoppedTurn(): void {
    this.endWait();
    this.emit({ type: "clearActivity" });
    this.state.promptPreview = undefined;
    this.applyVoice({ type: "abort" });
    this.accept({ type: "mainAgentSessionReset" });
  }
}

export function composeTurn(state: TurnState, input: TurnInput, env: TurnEnvironment): TurnTransition {
  const pass = new TurnPass(state, env);
  handle(pass, input.type, input);
  pass.drain();
  return { state: pass.state, effects: pass.effects };
}

function handle<Type extends TurnInput["type"]>(pass: TurnPass, type: Type, input: Extract<TurnInput, { type: Type }>): void {
  TURN_INPUTS[type](pass, input);
}
