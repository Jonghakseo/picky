/**
 * What of an interaction event may be in the trace (`PickyInteractionTraceMapper`): its name, ids, sizes and outcome. The table has a row
 * for every event, so a new one does not compile until somebody decided what it shows.
 */
import type { InteractionCorrelation, InteractionEvent, InteractionEventOf, InteractionEventType } from "../interaction/interaction-event";
import type { InteractionState } from "../interaction/interaction-state";
import type { TraceFacts } from "./trace-record";

/** One event and the states around it. */
export interface InteractionSample {
  readonly event: InteractionEvent;
  readonly correlation: InteractionCorrelation;
  readonly previousState: InteractionState;
  readonly state: InteractionState;
}

type Facts = Omit<TraceFacts, "name">;
const [audio, text] = [{ modality: "audio" }, { modality: "text" }] as const;
const reply = (event: InteractionEventOf<"quickReply" | "narrationChunk" | "streamedQuickReplyFinal">): Facts =>
  ({ contextId: event.contextID, sessionId: event.sessionID, textLength: event.text.length, outcome: event.replyKind, target: event.originSource });
const captured = ({ inputID, text: { length }, context }: InteractionEventOf<"externalContextCaptured" | "guideContextCaptured">): Facts => ({ ...text, inputId: inputID, contextId: context.id, textLength: length });
const nothing = (): Facts => ({});

const FACTS: { readonly [Type in InteractionEventType]: (event: InteractionEventOf<Type>) => Facts } = {
  appStarted: nothing,
  permissionsChanged: ({ permissions: { accessibilityGranted, screenRecordingGranted, microphoneGranted, speechRecognitionGranted } }) =>
    ({ outcome: `ax${Number(accessibilityGranted)} screen${Number(screenRecordingGranted)} mic${Number(microphoneGranted)} speech${Number(speechRecognitionGranted)}` }),
  cursorPreferenceChanged: ({ enabled }) => ({ outcome: enabled ? "enabled" : "disabled" }),
  voicePressed: ({ targetSessionID }) => ({ ...audio, sessionId: targetSessionID }),
  voiceStartFailed: ({ inputID }) => ({ ...audio, inputId: inputID, outcome: "failed" }),
  voiceReleased: ({ inputID }) => ({ ...audio, inputId: inputID }),
  transcriptFinal: (event) => ({ ...audio, inputId: event.inputID, textLength: event.text.length }),
  transcriptFailed: ({ inputID }) => ({ ...audio, inputId: inputID, outcome: "failed" }),
  textSubmitted: (event) => ({ ...text, inputId: event.inputID, textLength: event.text.length }),
  textContextCaptured: ({ inputID, context }) => ({ ...text, inputId: inputID, contextId: context.id }),
  textSubmissionAccepted: ({ inputID, contextID }) => ({ ...text, inputId: inputID, contextId: contextID, outcome: "accepted" }),
  textSubmissionFailed: ({ inputID }) => ({ ...text, inputId: inputID, outcome: "failed" }),
  pickleInputSubmitted: ({ sessionID }) => ({ ...text, sessionId: sessionID }),
  guideStepCompleted: () => text,
  voiceContextCaptured: ({ inputID, context, targetSessionID, transcript }) => ({ ...audio, inputId: inputID, contextId: context.id, sessionId: targetSessionID, textLength: transcript.length }),
  externalContextCaptured: captured,
  guideContextCaptured: captured,
  remoteContextCaptured: ({ context }) => ({ ...text, contextId: context.id }),
  agentSubmissionAccepted: ({ inputID, contextID, sessionID }) => ({ inputId: inputID, contextId: contextID, sessionId: sessionID, outcome: "accepted" }),
  quickReply: (event) => ({ ...reply(event), inputId: event.inputID }),
  narrationChunk: reply,
  streamedQuickReplyFinal: (event) => ({ ...reply(event), inputId: event.inputID }),
  passiveAgentSummary: (event) => ({ sessionId: event.sessionID, textLength: event.text.length }),
  pickleCompleted: ({ sessionID, summary }) => ({ sessionId: sessionID, textLength: summary?.length, outcome: "completed" }),
  mainTurnSettled: ({ contextID }) => ({ contextId: contextID, outcome: "settled" }),
  replyDismissed: ({ contextID }) => ({ contextId: contextID, outcome: "dismissed" }),
  mainAgentSessionReset: () => ({ outcome: "reset" }),
  sessionTerminated: ({ sessionID }) => ({ sessionId: sessionID, outcome: "terminated" }),
  pointerRequested: ({ target }) => ({ target: target.id }),
  pointerCancelled: ({ pointerID, reason }) => ({ outcome: reason, target: pointerID }),
  pointerAnimationParked: ({ pointerID }) => ({ target: pointerID }),
  pointerAnimationFinished: ({ pointerID }) => ({ target: pointerID }),
  visualNarrationSegmentPrepared: ({ identity }) => ({ contextId: identity.contextId, target: identity.segmentId }),
  visualNarrationSegmentSentence: ({ identity, index, playbackMode, sessionID, text: { length } }) => ({ contextId: identity.contextId, sessionId: sessionID, textLength: length, outcome: `${playbackMode}#${index}`, target: identity.segmentId }),
  visualNarrationSegmentCommitted: ({ identity, sentenceCount, text: said }) => ({ contextId: identity.contextId, textLength: said?.length, outcome: `sentences=${sentenceCount}`, target: identity.segmentId }),
  agentAnnotationsRequested: ({ mode, annotations }) => ({ outcome: `${mode}#${annotations.length}` }),
  agentAnnotationScenePrepared: ({ identity }) => ({ contextId: identity.contextID }),
  agentAnnotationSceneMatched: ({ identity }) => ({ contextId: identity.contextID, outcome: "matched" }),
  agentAnnotationSceneMismatched: ({ identity, reason }) => ({ contextId: identity.contextID, outcome: reason }),
  agentAnnotationRecoveryExpired: ({ identity }) => ({ contextId: identity.contextID, outcome: "expired" }),
  agentAnnotationRevealDue: ({ id }) => ({ target: id }),
  agentAnnotationsClearedForUserInput: () => ({ outcome: "cleared" }),
  speechStarted: (event) => ({ contextId: event.sourceContextID, textLength: event.text.length, target: event.speechID }),
  speechFinished: ({ speechID }) => ({ outcome: "finished", target: speechID }),
  speechFailed: ({ speechID }) => ({ outcome: "failed", target: speechID }),
  minimumDisplayTimerFired: ({ timerID, inputID }) => ({ inputId: inputID, target: timerID }),
  overlayShown: ({ reason }) => ({ outcome: reason }),
  overlayHidden: ({ reason }) => ({ outcome: reason }),
  transientHideTimerFired: ({ timerID }) => ({ target: timerID }),
};

export const overlayLabel = ({ overlay }: InteractionState): string => (overlay.type === "visible" ? `visible#${overlay.reasons.size}` : overlay.type);

/** Where the turn is, not the state itself. */
const phases = (state: InteractionState): string => `in=${state.input.type} out=${state.output.type} overlay=${overlayLabel(state)}`;

export function interactionTrace({ event, correlation, previousState, state }: InteractionSample): TraceFacts {
  const facts = (FACTS[event.type] as (event: InteractionEvent) => Facts)(event);
  // A press names no input: the machine made one, which the new state holds.
  const created = event.type === "voicePressed" && state.input.type === "voiceListening" ? state.input.inputID : undefined;
  return {
    ...facts,
    name: `interaction.${event.type}`,
    inputId: facts.inputId ?? correlation.inputID ?? created,
    contextId: facts.contextId ?? correlation.contextID,
    sessionId: facts.sessionId ?? correlation.sessionID,
    state: phases(state),
    previousState: phases(previousState),
    event: correlation.source,
  };
}
