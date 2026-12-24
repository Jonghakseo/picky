/** `PickyInteractionReducer`: the machine that decides what a turn shows and says. Pure: time and timers come in as events and go out as effects. */
import {
  applyAgentAnnotationsRequested,
  applyAnnotationRevealDue,
  applyAnnotationSceneMatched,
  applyAnnotationSceneMismatched,
  applyAnnotationScenePrepared,
  applyAnnotationSpeechStarted,
  clearAgentAnnotationsForUserInput,
  expireAnnotationRecovery,
} from "./annotation-reducer";
import {
  applyAgentSubmissionAccepted,
  applyExternalContextCaptured,
  applyRemoteContextCaptured,
  applyTextContextCaptured,
  applyTextSubmissionAccepted,
  applyTextSubmissionFailed,
  applyTextSubmitted,
  applyTranscriptFailed,
  applyTranscriptFinal,
  applyVoiceContextCaptured,
  applyVoicePressed,
  applyVoiceReleased,
  applyVoiceStartFailed,
  withdrawReply,
} from "./input-reducer";
import type { InteractionEffect, InteractionEnvelope, InteractionEventOf, InteractionEventType, InteractionJournalRecord } from "./interaction-event";
import type { InteractionState } from "./interaction-state";
import { applyPointerCancelled, applyPointerFinished, applyPointerParked, applyPointerRequested } from "./pointer-reducer";
import { Reduction } from "./reduction";
import {
  absorbDismissedReplyEvent,
  applyMainTurnSettled,
  applyNarrationChunk,
  applyPassiveSummary,
  applyPickleCompleted,
  applyQuickReply,
  applyReplyDismissed,
  applySessionReset,
  applySessionTerminated,
  applyStreamedReplyFinal,
  presentedContextID,
} from "./reply-reducer";
import { applyMinimumDisplayTimerFired, applySpeechCompleted } from "./speech-queue";
import { applyBarrierSpeechStarted, applySegmentCommitted, applySegmentPrepared, applySegmentSentence, applyVisualSpeechStarted } from "./visual-narration-reducer";

export interface InteractionTransition {
  readonly state: InteractionState;
  /** To run in this order. */
  readonly effects: readonly InteractionEffect[];
  readonly journal: readonly InteractionJournalRecord[];
}

const HANDLERS: { readonly [Type in InteractionEventType]: (r: Reduction, event: InteractionEventOf<Type>) => void } = {
  appStarted: (r) => r.record("accepted", "App interaction model started"),
  permissionsChanged: (r) => r.record("accepted", "Interaction environment changed"),
  cursorPreferenceChanged: (r) => r.record("accepted", "Interaction environment changed"),
  voicePressed: applyVoicePressed,
  voiceStartFailed: applyVoiceStartFailed,
  voiceReleased: applyVoiceReleased,
  transcriptFinal: applyTranscriptFinal,
  transcriptFailed: applyTranscriptFailed,
  textSubmitted: applyTextSubmitted,
  textContextCaptured: applyTextContextCaptured,
  textSubmissionAccepted: applyTextSubmissionAccepted,
  textSubmissionFailed: applyTextSubmissionFailed,
  pickleInputSubmitted: (r) => withdrawReply(r, "Pickle input submitted"),
  guideStepCompleted: (r) => withdrawReply(r, "Guide step completed"),
  voiceContextCaptured: applyVoiceContextCaptured,
  externalContextCaptured: (r, event) => applyExternalContextCaptured(r, event, "cli"),
  guideContextCaptured: (r, event) => applyExternalContextCaptured(r, event, "guide"),
  remoteContextCaptured: applyRemoteContextCaptured,
  agentSubmissionAccepted: applyAgentSubmissionAccepted,
  quickReply: applyQuickReply,
  narrationChunk: applyNarrationChunk,
  visualNarrationSegmentPrepared: applySegmentPrepared,
  visualNarrationSegmentSentence: applySegmentSentence,
  visualNarrationSegmentCommitted: applySegmentCommitted,
  streamedQuickReplyFinal: applyStreamedReplyFinal,
  passiveAgentSummary: applyPassiveSummary,
  pickleCompleted: applyPickleCompleted,
  mainTurnSettled: applyMainTurnSettled,
  replyDismissed: applyReplyDismissed,
  mainAgentSessionReset: applySessionReset,
  sessionTerminated: applySessionTerminated,
  pointerRequested: applyPointerRequested,
  pointerCancelled: applyPointerCancelled,
  pointerAnimationParked: applyPointerParked,
  pointerAnimationFinished: applyPointerFinished,
  agentAnnotationsRequested: applyAgentAnnotationsRequested,
  agentAnnotationScenePrepared: applyAnnotationScenePrepared,
  agentAnnotationSceneMatched: applyAnnotationSceneMatched,
  agentAnnotationSceneMismatched: applyAnnotationSceneMismatched,
  agentAnnotationRecoveryExpired: (r, { identity }) => expireAnnotationRecovery(r, identity),
  agentAnnotationRevealDue: applyAnnotationRevealDue,
  agentAnnotationsClearedForUserInput: clearAgentAnnotationsForUserInput,
  speechStarted: (r, { speechID }) => {
    applyAnnotationSpeechStarted(r);
    applyBarrierSpeechStarted(r, speechID);
    applyVisualSpeechStarted(r, speechID);
    r.record("accepted", "Speech provider started");
  },
  speechFinished: (r, { speechID }) => applySpeechCompleted(r, speechID),
  speechFailed: (r, { speechID }) => applySpeechCompleted(r, speechID),
  minimumDisplayTimerFired: (r, { timerID }) => applyMinimumDisplayTimerFired(r, timerID),
  overlayShown: (r, { reason }) => {
    r.addOverlayReason(reason);
    r.record("stateChanged", "Overlay reason shown");
  },
  overlayHidden: (r, { reason }) => {
    r.removeOverlayReason(reason);
    r.record("stateChanged", "Overlay reason hidden");
  },
  transientHideTimerFired: (r, { timerID }) => {
    const { overlay } = r.state;
    if (overlay.type !== "hiding" || overlay.timerID !== timerID) return r.record("staleEvent", "Ignored stale transient hide timer");
    r.removeOverlayReason(overlay.reason);
    r.record("stateChanged", "Transient hide timer fired");
  },
};

/** Calls the handler of the event's own type, which TypeScript cannot follow through an indexed lookup without this type parameter. */
function handle<Type extends InteractionEventType>(r: Reduction, type: Type, event: InteractionEventOf<Type>): void {
  HANDLERS[type](r, event);
}

/** `makeID` names the reveal timer of each buffered drawing (Swift uses a random UUID); it must not repeat an id. */
export function reduceInteraction(state: InteractionState, envelope: InteractionEnvelope, makeID: () => string): InteractionTransition {
  const r = new Reduction(state, envelope, makeID);
  const contextID = presentedContextID(envelope.event);
  if (contextID !== undefined && state.dismissedReplyContextIDs.includes(contextID)) absorbDismissedReplyEvent(r, contextID);
  else handle(r, envelope.event.type, envelope.event);
  return { state: r.state, effects: r.effects, journal: r.records };
}
