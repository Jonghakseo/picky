/** What each effect of the interaction machine becomes in the composed turn. */
import type { InteractionEffect } from "./interaction-event";
import { sanitizedTextForSpeech } from "./speech-text";
import type { TurnPass } from "./turn-composition";
import type { TurnContext } from "./turn-state";

type EffectOf<Type extends InteractionEffect["type"]> = Extract<InteractionEffect, { type: Type }>;

function submitVoiceToPickle(pass: TurnPass, { inputID, sessionID, transcript, ...effect }: EffectOf<"followUpPickle">): void {
  if (pass.state.removedTargetInputIDs.has(inputID)) return pass.dropVoiceWork(inputID);
  pass.state.workInputID = inputID;
  const context = effect.context as TurnContext;
  const target = pass.state.targets.get(inputID);
  const isArmed = target?.sessionID === sessionID;
  const canDraw = isArmed && pass.prepareDrawing(context, sessionID);
  pass.emit({ type: "submitVoiceToPickle", inputID, sessionID, mode: isArmed ? target.mode : "followUp", canDraw, transcript, context });
}

/** The visit a command is for, while it is still the one on screen. */
function visitOf(pass: TurnPass, pointerID: string): string | undefined {
  return pass.state.pointerID === pointerID ? pointerID : undefined;
}

/** The press and the release run the recorder themselves, and ownership and overlay reasons are in the state. */
function isInState(): void {}

const RUNNERS: { readonly [Type in InteractionEffect["type"]]: (pass: TurnPass, effect: EffectOf<Type>) => void } = {
  startDictation: isInState,
  stopDictation: isInState,
  recordContextOwnership: isInState,
  showOverlay: isInState,
  scheduleTransientHide: isInState,
  cancelTransientHide: isInState,
  captureTextContext: (pass, effect) => pass.emit(effect),
  submitText: (pass, { inputID, text, context }) => {
    pass.noteOverlayContext(context as TurnContext);
    pass.emit({ type: "submitText", inputID, text, context: context as TurnContext });
  },
  captureVoiceContext: (pass, { inputID, transcript, targetSessionID }) => {
    pass.state.workInputID = inputID;
    pass.emit({ type: "captureVoiceContext", inputID, transcript, sessionID: targetSessionID });
  },
  submitMain: (pass, { inputID, transcript, context }) => {
    pass.state.workInputID = inputID;
    pass.noteOverlayContext(context as TurnContext);
    pass.emit({ type: "submitVoice", inputID, transcript, context: context as TurnContext });
  },
  followUpPickle: submitVoiceToPickle,
  speak: (pass, { speechID, text, contextID }) => pass.speakReply(speechID, text, contextID),
  prefetchSpeech: (pass, effect) => {
    // The same text that will be spoken, or the voice would not find it again.
    const text = sanitizedTextForSpeech(effect.text);
    if (text !== "") pass.emit({ type: "prefetchSpeech", text });
  },
  stopSpeech: (pass, { speechID }) => pass.stopReplySpeech(speechID),
  scheduleMinimumDisplay: (pass, { timerID, speechID, inputID, delay }) => pass.startTimer({ kind: "minimumDisplay", timerID, speechID, inputID }, delay),
  scheduleAnnotationReveal: (pass, { id, delay }) => pass.startTimer({ kind: "drawingReveal", id }, delay),
  scheduleAnnotationRecoveryExpiry: (pass, { identity, delay }) => pass.startTimer({ kind: "drawingRecovery", identity }, delay),
  startPointerAnimation: (pass, { target }) => {
    pass.state.pointerID = target.id;
    pass.emit({ type: "startPointer", target });
  },
  cancelPointerAnimation: (pass, { pointerID }) => {
    if (pointerID === undefined || visitOf(pass, pointerID) !== undefined) pass.clearPointer();
  },
  advancePointerAnimation: (pass, effect) => {
    const pointerID = visitOf(pass, effect.pointerID);
    if (pointerID !== undefined) pass.accept({ type: "pointerAnimationFinished", pointerID }, { pointerID, source: "pointer" });
  },
  setPointerParksAtTarget: (pass, { pointerID, parksAtTarget }) => {
    if (visitOf(pass, pointerID) !== undefined) pass.emit({ type: "changePointer", pointerID, parksAtTarget });
  },
  setPointerReturnsToCursor: (pass, { pointerID, returnsToCursor }) => {
    if (visitOf(pass, pointerID) !== undefined) pass.emit({ type: "changePointer", pointerID, returnsToCursor });
  },
};

export function runInteractionEffect<Type extends InteractionEffect["type"]>(pass: TurnPass, effect: EffectOf<Type>): void {
  (RUNNERS[effect.type] as (pass: TurnPass, effect: EffectOf<Type>) => void)(pass, effect);
}
