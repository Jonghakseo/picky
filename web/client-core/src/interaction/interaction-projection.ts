/** `PickyInteractionProjection`: what the state means for a screen. Everything a page draws of a turn comes from here. */
import type { AgentAnnotation, InteractionState, PointerTarget } from "./interaction-state";
import { drawsOnScreen, pointerTargetOf, presentsAnnotations, sameSegment, usesCursorResponsePresentation } from "./interaction-state";
import { presentText } from "./text";

/** The sentence being read and the ones of the same reply after it, as given to the voice (Markdown). */
export interface ReadingPosition {
  readonly current: string;
  readonly upcoming: readonly string[];
}

export interface InteractionProjection {
  readonly state: InteractionState;
  /** The reply bubble's text. It stays after the turn; whether the overlay is up decides if it is on screen. */
  readonly latestDisplayText?: string;
  /** Stays the same while one reply grows and changes with the reply or drawing step, so the bubble knows when it may shrink. */
  readonly latestDisplayIdentity?: string;
  readonly readingPosition?: ReadingPosition;
  readonly overlayVisible: boolean;
  readonly pointerTarget?: PointerTarget;
  readonly agentAnnotations: readonly AgentAnnotation[];
  readonly showsAgentAnnotationDismissControl: boolean;
  readonly hasActivePointVisualNarration: boolean;
  readonly hasPendingTextSubmission: boolean;
  readonly isWaitingForCursorResponse: boolean;
  readonly isSpeaking: boolean;
}

interface Display {
  readonly text?: string;
  readonly identity?: string;
}

function displayOf(state: InteractionState): Display {
  const active = state.activeVisualNarrationIdentity;
  const segment = active && state.visualNarrationSegments.get(active.segmentId);
  if (active && segment && sameSegment(segment.identity, active)) {
    const caption = segment.sentences.slice(0, state.activeVisualNarrationSentenceCount).map(({ text }) => text);
    return { text: presentText(caption.join(" ")), identity: `segment:${active.segmentId}` };
  }
  const streamed = presentText(state.streamedResponseText);
  if (streamed !== undefined) {
    const { streamedResponseContextID } = state;
    return { text: streamed, identity: streamedResponseContextID === undefined ? undefined : `reply:${streamedResponseContextID}` };
  }
  const { output, lastDisplayMessage } = state;
  switch (output.type) {
    case "idle":
    case "waitingForAgent":
      return { text: lastDisplayMessage?.text, identity: lastDisplayMessage && `reply:${lastDisplayMessage.contextID ?? lastDisplayMessage.id}` };
    case "showingTextReply": {
      const { contextID, text, minimumDisplayTimerID } = output;
      return { text, identity: minimumDisplayTimerID === undefined ? `reply:${contextID}` : `reply:${contextID}#${minimumDisplayTimerID}` };
    }
    case "speaking":
      // The step's caption was not ready when its voice started; showing the bare sentence would flash.
      return state.visualNarrationSpeechMarkers.has(output.speechID) ? {} : { text: output.text, identity: `speech:${output.speechID}` };
    case "suppressedReply":
      return { text: output.text, identity: `reply:${output.contextID}` };
  }
}

function readingPositionOf({ output, queuedSpeechReplies, visualNarrationSpeechMarkers }: InteractionState): ReadingPosition | undefined {
  if (output.type !== "speaking") return undefined;
  if (visualNarrationSpeechMarkers.has(output.speechID)) return { current: output.text, upcoming: [] };
  const following = queuedSpeechReplies.filter((queued) => queued.contextID === output.contextID && !queued.visualNarrationMarker);
  return { current: output.text, upcoming: following.map(({ text }) => text) };
}

function waitsAtCursor({ output, pendingTextInputs, contextOwnership }: InteractionState): boolean {
  if (output.type !== "waitingForAgent") return false;
  if (output.inputID !== undefined && pendingTextInputs.get(output.inputID)?.source === "quickInput") return true;
  const owner = output.contextID === undefined ? undefined : contextOwnership.get(output.contextID);
  return owner !== undefined && usesCursorResponsePresentation(owner);
}

export function projectInteraction(state: InteractionState): InteractionProjection {
  const display = displayOf(state);
  const isShown = display.text !== undefined;
  const agentAnnotations = presentsAnnotations(state.annotationScenePhase) ? state.agentAnnotations : [];
  const active = state.activeVisualNarrationSentenceCount > 0 ? state.activeVisualNarrationIdentity : undefined;
  return {
    state,
    latestDisplayText: display.text,
    latestDisplayIdentity: isShown ? display.identity : undefined,
    readingPosition: isShown ? readingPositionOf(state) : undefined,
    overlayVisible: state.overlay.type !== "hidden",
    pointerTarget: pointerTargetOf(state.pointer),
    agentAnnotations,
    showsAgentAnnotationDismissControl: state.agentAnnotationsDismissible && agentAnnotations.some(drawsOnScreen),
    hasActivePointVisualNarration: active !== undefined && state.visualNarrationSegments.get(active.segmentId)?.visual?.type === "point",
    hasPendingTextSubmission: state.pendingTextInputs.size > 0,
    isWaitingForCursorResponse: waitsAtCursor(state),
    isSpeaking: state.output.type === "speaking",
  };
}
