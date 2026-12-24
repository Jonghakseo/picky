/** Drawings of a reply: buffering until the narration reaches them, the captured scene, and the buddy's visits (`PickyInteractionAnnotationReducer.swift`). */
import { annotationAnchor } from "./geometry";
import type { InteractionEventOf } from "./interaction-event";
import type { AgentAnnotation, AnnotationSceneIdentity, PendingAgentAnnotation, PointerTarget } from "./interaction-state";
import { deviceControlHoldsPointer, presentsAnnotations, sameScene, sameVisualTurn } from "./interaction-state";
import { SECONDS_PER_WEIGHT_UNIT, SPEECH_PREROLL_SECONDS } from "./narration-pace";
import type { Reduction } from "./reduction";
import { MAXIMUM_AGENT_ANNOTATIONS, appendedWithin, filteredMap, withMember, without } from "./reduction";

const MAXIMUM_INVALIDATED_VISUAL_TURNS = 16;
/** About as long as a drawing takes to appear. */
const HOVER_SECONDS = 0.5;

export function applyAgentAnnotationsRequested(r: Reduction, { mode, annotations }: InteractionEventOf<"agentAnnotationsRequested">): void {
  if (mode === "clear") clearAgentAnnotations(r);
  else {
    if (mode === "replace") {
      discardDrawings(r);
      r.removeOverlayReason("activeAgentAnnotations");
    }
    if (mode === "replace" || annotations.length > 0) r.state.agentAnnotationsDismissible = false;
    for (const annotation of annotations) bufferAnnotation(r, annotation);
  }
  r.record("stateChanged", `Agent annotations ${mode}`);
}

export function applyAnnotationScenePrepared(r: Reduction, { identity }: InteractionEventOf<"agentAnnotationScenePrepared">): void {
  if (!sameScene(r.state.annotationSceneIdentity, identity)) {
    discardDrawings(r);
    clearVisualAnnotationNarration(r);
    endAnnotationPointerTurn(r);
  }
  r.state.annotationSceneIdentity = identity;
  r.state.annotationScenePhase = "validating";
  r.state.annotationSceneRecoveryAllowed = true;
  r.state.agentAnnotationsDismissible = false;
  r.removeOverlayReason("activeAgentAnnotations");
  r.record("stateChanged", "Agent annotation scene validating");
}

export function applyAnnotationSceneMatched(r: Reduction, { identity }: InteractionEventOf<"agentAnnotationSceneMatched">): void {
  if (!sameScene(r.state.annotationSceneIdentity, identity)) return r.record("staleEvent", "Ignored stale annotation scene match");
  const wasValidating = r.state.annotationScenePhase === "validating";
  r.state.annotationScenePhase = "visible";
  if (r.state.agentAnnotations.length > 0) {
    r.addOverlayReason("activeAgentAnnotations");
    if (wasValidating && r.speechActive) enqueueAnnotationPointerTargets(r, r.state.agentAnnotations);
  }
  r.record("stateChanged", wasValidating ? "Agent annotation scene validated" : "Agent annotations resumed");
}

export function applyAnnotationSceneMismatched(r: Reduction, { identity, reason }: InteractionEventOf<"agentAnnotationSceneMismatched">): void {
  if (!sameScene(r.state.annotationSceneIdentity, identity)) return r.record("staleEvent", "Ignored stale annotation scene mismatch");
  if (!r.state.annotationSceneRecoveryAllowed) {
    cancelAnnotationPointer(r);
    clearAgentAnnotations(r);
    return r.record("stateChanged", `Agent annotations cleared after narration: ${reason}`);
  }
  r.state.annotationScenePhase = "suspended";
  r.removeOverlayReason("activeAgentAnnotations");
  cancelAnnotationPointer(r);
  r.record("stateChanged", `Agent annotations suspended: ${reason}`);
}

function discardDrawings(r: Reduction): void {
  r.state.pendingAgentAnnotations = [];
  r.state.dueAgentAnnotationIDs = new Set();
  r.state.agentAnnotations = [];
}

/** Keeps a drawing off the overlay until the narration reaches its place in the reply. */
function bufferAnnotation(r: Reduction, annotation: AgentAnnotation): void {
  const pending: PendingAgentAnnotation = {
    id: r.makeID(),
    annotation,
    precedingNarrationWeight: r.state.annotationNarrationWeight,
    silentTurnSequence: r.state.annotationArrivalSequence,
  };
  r.state.annotationArrivalSequence += 1;
  r.state.pendingAgentAnnotations = appendedWithin(r.state.pendingAgentAnnotations, pending, MAXIMUM_AGENT_ANNOTATIONS);
  const waiting = new Set(r.state.pendingAgentAnnotations.map(({ id }) => id));
  r.state.dueAgentAnnotationIDs = new Set([...r.state.dueAgentAnnotationIDs].filter((id) => waiting.has(id)));
  if (r.state.annotationSpeechAnchor !== undefined) scheduleReveal(r, pending, r.state.annotationSpeechAnchor);
}

/** The turn's first speech anchors every reveal. */
export function applyAnnotationSpeechStarted(r: Reduction): void {
  if (r.state.annotationSpeechAnchor !== undefined) return;
  r.state.agentAnnotationsDismissible = false;
  r.state.annotationSpeechAnchor = r.now;
  for (const pending of r.state.pendingAgentAnnotations) scheduleReveal(r, pending, r.now);
}

function scheduleReveal(r: Reduction, pending: PendingAgentAnnotation, anchor: number): void {
  const revealAt = anchor + (SPEECH_PREROLL_SECONDS + pending.precedingNarrationWeight * SECONDS_PER_WEIGHT_UNIT);
  r.emit({ type: "scheduleAnnotationReveal", id: pending.id, delay: Math.max(0, revealAt - r.now) });
}

export function applyAnnotationRevealDue(r: Reduction, { id }: InteractionEventOf<"agentAnnotationRevealDue">): void {
  if (!r.state.pendingAgentAnnotations.some((pending) => pending.id === id)) return r.record("staleEvent", "Ignored stale annotation reveal");
  r.state.dueAgentAnnotationIDs = withMember(r.state.dueAgentAnnotationIDs, id);
  // Timers can fire in any order. A due drawing waits for every earlier one, so drawings and visits keep the reply's order.
  for (let [pending] = r.state.pendingAgentAnnotations; pending && r.state.dueAgentAnnotationIDs.has(pending.id); [pending] = r.state.pendingAgentAnnotations) {
    r.state.dueAgentAnnotationIDs = without(r.state.dueAgentAnnotationIDs, pending.id);
    r.state.pendingAgentAnnotations = r.state.pendingAgentAnnotations.slice(1);
    revealAnnotation(r, pending.annotation);
  }
}

/** Adds a drawing or updates the one with its id, and sends the buddy to it while its scene is on screen. */
export function revealAnnotation(r: Reduction, annotation: AgentAnnotation, visit = true): void {
  const shown = r.state.agentAnnotations;
  r.state.agentAnnotations = shown.some(({ id }) => id === annotation.id)
    ? shown.map((known) => (known.id === annotation.id ? annotation : known))
    : appendedWithin(shown, annotation, MAXIMUM_AGENT_ANNOTATIONS);
  if (presentsAnnotations(r.state.annotationScenePhase)) {
    r.addOverlayReason("activeAgentAnnotations");
    if (visit) enqueueAnnotationPointerTargets(r, [annotation]);
  }
  r.record("stateChanged", "Annotation revealed");
}

/** The turn has its last word. Narration is over now, or when the speech still queued has drained. */
export function markAnnotationTurnSettled(r: Reduction): void {
  r.state.annotationTurnSettled = true;
  concludeAnnotationTurnIfSettled(r);
}

export function concludeAnnotationTurnIfSettled(r: Reduction): void {
  if (r.state.annotationTurnSettled && !r.speechActive) concludeAnnotationTurn(r);
}

function concludeAnnotationTurn(r: Reduction): void {
  const hadSpeech = r.state.annotationSpeechAnchor !== undefined;
  const waiting = r.state.pendingAgentAnnotations;
  r.state.pendingAgentAnnotations = [];
  for (const { annotation } of waiting) revealAnnotation(r, annotation, false);
  if (hadSpeech) r.state.agentAnnotations = r.state.agentAnnotations.map((annotation) => ({ ...annotation, spotlight: false }));
  r.state.dueAgentAnnotationIDs = new Set();
  resetNarrationTiming(r);
  r.state.agentAnnotationsDismissible = r.state.annotationScenePhase !== "suspended" && r.state.agentAnnotations.length > 0;
  endAnnotationPointerTurn(r);
  // Recovery ends with the narration: hidden drawings go now, visible ones at the first change. Swift keeps an unused 30 s grace.
  if (r.state.annotationSceneIdentity) expireAnnotationRecovery(r, r.state.annotationSceneIdentity);
}

export function expireAnnotationRecovery(r: Reduction, identity: AnnotationSceneIdentity): void {
  if (!sameScene(r.state.annotationSceneIdentity, identity) || !r.state.annotationSceneRecoveryAllowed) {
    return r.record("staleEvent", "Ignored stale annotation recovery expiry");
  }
  if (r.state.annotationScenePhase === "suspended") {
    clearAgentAnnotations(r);
    return r.record("stateChanged", "Suspended agent annotations cleared after recovery grace");
  }
  r.state.annotationSceneRecoveryAllowed = false;
  r.state.agentAnnotationsDismissible = r.state.agentAnnotations.length > 0;
  r.record("stateChanged", "Annotation recovery grace elapsed; scene locked");
}

export function clearAgentAnnotationsForUserInput(r: Reduction): void {
  clearAgentAnnotations(r);
  clearProgressiveNarration(r);
  r.record("stateChanged", "Agent annotations cleared for user input");
}

function clearAgentAnnotations(r: Reduction): void {
  discardDrawings(r);
  r.state.annotationSceneIdentity = undefined;
  r.state.annotationScenePhase = "inactive";
  r.state.annotationSceneRecoveryAllowed = false;
  r.state.agentAnnotationsDismissible = false;
  resetNarrationTiming(r);
  clearVisualAnnotationNarration(r);
  r.removeOverlayReason("activeAgentAnnotations");
  endAnnotationPointerTurn(r);
}

function resetNarrationTiming(r: Reduction): void {
  r.state.annotationNarrationWeight = 0;
  r.state.annotationSpeechAnchor = undefined;
  r.state.annotationTurnSettled = false;
  r.state.annotationArrivalSequence = 0;
}

/** Forgets the segments that draw. Those that point stay. */
function clearVisualAnnotationNarration(r: Reduction): void {
  const drawing = new Set([...r.state.visualNarrationSegments].filter(([, { visual }]) => visual?.type === "annotations").map(([id]) => id));
  if (drawing.size === 0) return;
  r.state.visualNarrationSegments = filteredMap(r.state.visualNarrationSegments, (_, id) => !drawing.has(id));
  r.state.visualNarrationOrder = r.state.visualNarrationOrder.filter((id) => !drawing.has(id));
  r.state.visualNarrationSpeechMarkers = filteredMap(r.state.visualNarrationSpeechMarkers, ({ identity }) => !drawing.has(identity.segmentId));
  r.state.pendingVisualOnlyNarrationIdentities = r.state.pendingVisualOnlyNarrationIdentities.filter(({ segmentId }) => !drawing.has(segmentId));
  if (r.state.activeVisualNarrationIdentity && drawing.has(r.state.activeVisualNarrationIdentity.segmentId)) clearActiveVisualNarration(r);
}

export function clearActiveVisualNarration(r: Reduction): void {
  r.state.activeVisualNarrationIdentity = undefined;
  r.state.activeVisualNarrationSentenceCount = 0;
}

function clearProgressiveNarration(r: Reduction): void {
  invalidateActiveVisualNarrationTurn(r);
  r.state.streamedResponseContextID = undefined;
  r.state.streamedResponseText = undefined;
  r.state.finalNarrationSpeechContextIDs = new Set();
  r.state.visualNarrationSegments = new Map();
  r.state.visualNarrationOrder = [];
  clearActiveVisualNarration(r);
  r.state.visualNarrationSpeechMarkers = new Map();
  r.state.visualNarrationClearSpeechIDs = new Set();
  r.state.pendingVisualOnlyNarrationIdentities = [];
  r.state.streamedNarrationContextIDs = new Set();
}

/** Ends the visual turn, of `contextID` only when it is given, so that its late events draw nothing. */
export function invalidateActiveVisualNarrationTurn(r: Reduction, contextID?: string): void {
  const active = r.state.activeVisualNarrationTurnIdentity;
  if (!active || (contextID !== undefined && active.contextId !== contextID)) return;
  if (!r.state.invalidatedVisualNarrationTurnIdentities.some((turn) => sameVisualTurn(turn, active))) {
    r.state.invalidatedVisualNarrationTurnIdentities = appendedWithin(r.state.invalidatedVisualNarrationTurnIdentities, active, MAXIMUM_INVALIDATED_VISUAL_TURNS);
  }
  r.state.activeVisualNarrationTurnIdentity = undefined;
}

function cancelAnnotationPointer(r: Reduction): void {
  const active = r.state.activeAnnotationPointerID;
  forgetAnnotationPointerTurn(r);
  if (active === undefined) return;
  r.emit({ type: "cancelPointerAnimation", pointerID: active });
  r.state.pointer = { type: "idle" };
  r.removeOverlayReason("activePointerAnimation");
}

export function forgetAnnotationPointerTurn(r: Reduction): void {
  r.state.pendingAnnotationPointerTargets = [];
  r.state.activeAnnotationPointerID = undefined;
  r.state.activeAnnotationPointerReturnsToCursor = true;
  r.state.annotationPointerTurnActive = false;
  r.state.annotationPointerIsParked = false;
  r.state.activeAnnotationPointerParksAtTarget = false;
}

/** `PickyAnnotationPointerTarget.make`. The empty bubble text keeps the pointer's own label away: the drawing carries it. */
function annotationPointerTarget(annotation: AgentAnnotation): PointerTarget | undefined {
  const screenLocation = annotationAnchor(annotation);
  return (
    screenLocation && {
      id: `annotation-${annotation.id}`,
      source: "agent",
      screenLocation,
      displayFrame: annotation.displayFrame,
      bubbleText: "",
      duration: HOVER_SECONDS,
      returnsToCursor: true,
      parksAtTarget: false,
    }
  );
}

function enqueueAnnotationPointerTargets(r: Reduction, annotations: readonly AgentAnnotation[]): void {
  // The shapes are drawn either way; only the visit is skipped while device control holds the mascot.
  if (deviceControlHoldsPointer(r.state)) return;
  const targets = annotations.map(annotationPointerTarget).filter((target) => target !== undefined);
  if (targets.length === 0) return;
  r.state.annotationPointerTurnActive = true;
  r.state.pendingAnnotationPointerTargets = [...r.state.pendingAnnotationPointerTargets, ...targets];
  if (r.state.activeAnnotationPointerID !== undefined) hopOnFrom(r, r.state.activeAnnotationPointerID);
  startNextAnnotationPointer(r);
}

/** Another drawing arrived while the buddy was on its last visit: it goes on from there instead of flying back. */
function hopOnFrom(r: Reduction, pointerID: string): void {
  r.state.activeAnnotationPointerParksAtTarget = false;
  r.emit({ type: "setPointerParksAtTarget", pointerID, parksAtTarget: false });
  if (r.state.activeAnnotationPointerReturnsToCursor) {
    r.state.activeAnnotationPointerReturnsToCursor = false;
    r.emit({ type: "setPointerReturnsToCursor", pointerID, returnsToCursor: false });
  }
  if (r.state.annotationPointerIsParked) {
    r.state.annotationPointerIsParked = false;
    r.emit({ type: "advancePointerAnimation", pointerID });
  }
}

export function startNextAnnotationPointer(r: Reduction): void {
  const [next, ...later] = r.state.pendingAnnotationPointerTargets;
  if (r.state.pointer.type !== "idle" || !next) return;
  const isLast = later.length === 0;
  const turnActive = r.state.annotationPointerTurnActive;
  const target: PointerTarget = { ...next, returnsToCursor: !turnActive && isLast, parksAtTarget: turnActive && isLast };
  r.state.pendingAnnotationPointerTargets = later;
  r.state.pointer = { type: "requested", target };
  r.state.activeAnnotationPointerID = target.id;
  r.state.activeAnnotationPointerReturnsToCursor = target.returnsToCursor;
  r.state.activeAnnotationPointerParksAtTarget = target.parksAtTarget;
  r.state.annotationPointerIsParked = false;
  r.addOverlayReason("activePointerAnimation");
  r.emit({ type: "startPointerAnimation", target });
}

/** Drops the visits still to make. The one under way finishes and springs back by itself. */
function endAnnotationPointerTurn(r: Reduction): void {
  const active = r.state.activeAnnotationPointerID;
  if (!r.state.annotationPointerTurnActive && active === undefined) return;
  r.state.annotationPointerTurnActive = false;
  r.state.pendingAnnotationPointerTargets = [];
  r.state.annotationPointerIsParked = false;
  r.state.activeAnnotationPointerParksAtTarget = false;
  if (active === undefined) return;
  r.state.activeAnnotationPointerReturnsToCursor = true;
  r.emit(
    { type: "setPointerParksAtTarget", pointerID: active, parksAtTarget: false },
    { type: "setPointerReturnsToCursor", pointerID: active, returnsToCursor: true },
  );
}
