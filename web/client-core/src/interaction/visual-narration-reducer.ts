/** Sentences tied to a drawing or a point: each step shows its caption and draws when its own words are read (`PickyInteractionVisualNarrationReducer.swift`). */
import { clearActiveVisualNarration, revealAnnotation } from "./annotation-reducer";
import type { InteractionEventOf } from "./interaction-event";
import type { VisualNarrationSegment, VisualNarrationSegmentIdentity } from "./interaction-state";
import { deviceControlHoldsPointer, hasActiveVoiceInput, pointerTargetOf, sameSegment, sameVisualTurn, visualTurnOf } from "./interaction-state";
import { narrationWeight } from "./narration-pace";
import { applyPointerRequested } from "./pointer-reducer";
import type { Reduction } from "./reduction";
import { MAXIMUM_AGENT_ANNOTATIONS, presentsReplyAtCursor, withEntry, withMember, without, withoutKey } from "./reduction";
import { enqueueOrSpeakReply } from "./speech-queue";
import { trimmed } from "./text";

/** The segment to change, new when unknown, or undefined when its id belongs to another identity. */
function segmentFor(r: Reduction, identity: VisualNarrationSegmentIdentity, change: string): VisualNarrationSegment | undefined {
  const segment = r.state.visualNarrationSegments.get(identity.segmentId);
  if (!segment) return { identity, sentences: [] };
  if (sameSegment(segment.identity, identity)) return segment;
  r.record("staleEvent", `Ignored mismatched visual narration ${change}`);
  return undefined;
}

function storeSegment(r: Reduction, segment: VisualNarrationSegment): void {
  const { segmentId } = segment.identity;
  r.state.visualNarrationSegments = withEntry(r.state.visualNarrationSegments, segmentId, segment);
  if (!r.state.visualNarrationOrder.includes(segmentId)) r.state.visualNarrationOrder = [...r.state.visualNarrationOrder, segmentId];
}

export function applySegmentPrepared(r: Reduction, { identity, visual }: InteractionEventOf<"visualNarrationSegmentPrepared">): void {
  if (!acceptVisualTurn(r, identity)) return;
  const known = segmentFor(r, identity, "prepare");
  if (!known) return;
  const segment = { ...known, visual };
  const isNew = !r.state.visualNarrationOrder.includes(identity.segmentId);
  storeSegment(r, segment);
  if (isNew) {
    const ordinal = (id: string): number => r.state.visualNarrationSegments.get(id)?.identity.ordinal ?? Number.MAX_SAFE_INTEGER;
    r.state.visualNarrationOrder = [...r.state.visualNarrationOrder].sort((left, right) => ordinal(left) - ordinal(right));
  }
  trimSegments(r);
  const [first] = segment.sentences;
  if (segment.expectedSentenceCount === 0) queueOrActivateWordless(r, identity);
  else if (first && first.playbackMode !== "incremental") activateVisualNarration(r, identity, contiguousSentenceCount(segment));
  else {
    // A sentence may start to play before its geometry arrives. Catch up to the furthest one that did.
    const started = [...r.state.visualNarrationSpeechMarkers.values()].filter((marker) => sameSegment(marker.identity, identity)).map(({ sentenceIndex }) => sentenceIndex);
    if (started.length > 0) activateVisualNarration(r, identity, Math.max(...started) + 1);
  }
  r.record("accepted", "Visual narration segment prepared");
}

export function applySegmentSentence(r: Reduction, event: InteractionEventOf<"visualNarrationSegmentSentence">): void {
  const { identity, index, originSource, sessionID, playbackMode } = event;
  if (!acceptVisualTurn(r, identity)) return;
  const text = trimmed(event.text);
  if (index < 0 || text === "") return r.record("staleEvent", "Ignored invalid visual narration sentence");
  const contextID = identity.contextId;
  const owner = r.ownerOf(contextID, originSource);
  const replyKind = event.replyKind ?? "main";
  if (hasActiveVoiceInput(r.state) || !presentsReplyAtCursor(owner, replyKind)) return r.record("accepted", "Visual narration sentence did not require presentation");
  const known = segmentFor(r, identity, "sentence");
  if (!known) return;
  if (known.sentences.some((sentence) => sentence.index === index)) return r.record("staleEvent", "Ignored duplicate visual narration sentence");
  const sentence = { index, text, precedingNarrationWeight: r.state.annotationNarrationWeight, playbackMode, originSource, replyKind, sessionID };
  const segment = { ...known, sentences: [...known.sentences, sentence].sort((left, right) => left.index - right.index) };
  storeSegment(r, segment);
  r.state.annotationNarrationWeight += narrationWeight(text);
  r.forgetPendingRequest(sessionID);
  if (playbackMode === "incremental") {
    enqueueOrSpeakReply(r, { contextID, text, replyKind, owner, visualNarrationMarker: { identity, sentenceIndex: index }, leadingBreak: "space" });
    r.state.streamedNarrationContextIDs = withMember(r.state.streamedNarrationContextIDs, contextID);
  } else {
    if (playbackMode === "finalReply") r.state.finalNarrationSpeechContextIDs = withMember(r.state.finalNarrationSpeechContextIDs, contextID);
    activateVisualNarration(r, identity, contiguousSentenceCount(segment));
  }
  r.record("accepted", "Visual narration sentence received");
}

export function applySegmentCommitted(r: Reduction, { identity, text, sentenceCount }: InteractionEventOf<"visualNarrationSegmentCommitted">): void {
  if (!acceptVisualTurn(r, identity)) return;
  if (sentenceCount < 0) return r.record("staleEvent", "Ignored invalid visual narration commit");
  const known = segmentFor(r, identity, "commit");
  if (!known) return;
  storeSegment(r, { ...known, committedText: text, expectedSentenceCount: sentenceCount });
  trimSegments(r);
  if (sentenceCount === 0) queueOrActivateWordless(r, identity);
  r.record("accepted", "Visual narration segment committed");
}

/** A plain sentence after a drawing step starts: the step's caption leaves now, not when the sentence was queued. */
export function applyBarrierSpeechStarted(r: Reduction, speechID: string): void {
  if (!r.state.visualNarrationClearSpeechIDs.has(speechID)) return;
  r.state.visualNarrationClearSpeechIDs = without(r.state.visualNarrationClearSpeechIDs, speechID);
  clearActiveVisualNarration(r);
}

export function applyVisualSpeechStarted(r: Reduction, speechID: string): void {
  const marker = r.state.visualNarrationSpeechMarkers.get(speechID);
  const segment = marker && r.state.visualNarrationSegments.get(marker.identity.segmentId);
  if (!segment || !sameSegment(segment.identity, marker.identity)) return;
  if (marker.sentenceIndex < contiguousSentenceCount(segment)) activateVisualNarration(r, marker.identity, marker.sentenceIndex + 1);
}

/** Shows the segment's first `sentenceCount` sentences, and on its first time draws it or points. */
function activateVisualNarration(r: Reduction, identity: VisualNarrationSegmentIdentity, sentenceCount: number): void {
  const segment = r.state.visualNarrationSegments.get(identity.segmentId);
  if (!segment?.visual || !sameSegment(segment.identity, identity)) return;
  if (sentenceCount <= 0 && segment.expectedSentenceCount !== 0) return;
  if (!sameSegment(r.state.activeVisualNarrationIdentity, identity)) {
    r.state.activeVisualNarrationIdentity = identity;
    r.state.activeVisualNarrationSentenceCount = 0;
    if (segment.visual.type === "point") applyPointerRequested(r, segment.visual);
    else {
      withdrawStandalonePointer(r);
      for (const annotation of segment.visual.annotations) revealAnnotation(r, annotation);
    }
  }
  r.state.activeVisualNarrationSentenceCount = Math.max(r.state.activeVisualNarrationSentenceCount, Math.min(sentenceCount, contiguousSentenceCount(segment)));
}

function withdrawStandalonePointer(r: Reduction): void {
  const pointerID = pointerTargetOf(r.state.pointer)?.id;
  if (pointerID === undefined || r.state.activeAnnotationPointerID !== undefined || deviceControlHoldsPointer(r.state)) return;
  r.emit({ type: "cancelPointerAnimation", pointerID });
  r.state.pointer = { type: "idle" };
  r.removeOverlayReason("activePointerAnimation");
}

/** A step without words waits for the speech before it. */
function queueOrActivateWordless(r: Reduction, identity: VisualNarrationSegmentIdentity): void {
  const segment = r.state.visualNarrationSegments.get(identity.segmentId);
  if (!segment?.visual || !sameSegment(segment.identity, identity) || segment.expectedSentenceCount !== 0) return;
  if (!r.speechActive) activateVisualNarration(r, identity, 0);
  else if (!r.state.pendingVisualOnlyNarrationIdentities.some((pending) => sameSegment(pending, identity))) {
    r.state.pendingVisualOnlyNarrationIdentities = [...r.state.pendingVisualOnlyNarrationIdentities, identity];
  }
}

/**
 * Shows waiting steps without words in their order. After the segment `afterOrdinal`, only the unbroken run that follows it: a later
 * one must not draw before a step still waiting for its own speech. Without it the narration is over, and all of them show.
 */
export function activateWaitingWordless(r: Reduction, contextID: string | undefined, afterOrdinal?: number): void {
  const waiting = r.state.pendingVisualOnlyNarrationIdentities
    .filter((identity) => contextID === undefined || identity.contextId === contextID)
    .sort((left, right) => left.ordinal - right.ordinal);
  const gap = afterOrdinal === undefined ? -1 : waiting.findIndex(({ ordinal }, index) => ordinal !== afterOrdinal + 1 + index);
  const due = gap === -1 ? waiting : waiting.slice(0, gap);
  if (due.length === 0) return;
  r.state.pendingVisualOnlyNarrationIdentities = r.state.pendingVisualOnlyNarrationIdentities.filter((pending) => !due.some((identity) => sameSegment(identity, pending)));
  for (const identity of due) activateVisualNarration(r, identity, 0);
}

function contiguousSentenceCount({ sentences }: VisualNarrationSegment): number {
  const gap = sentences.findIndex(({ index }, position) => index !== position);
  return gap === -1 ? sentences.length : gap;
}

function trimSegments(r: Reduction): void {
  while (r.state.visualNarrationOrder.length > MAXIMUM_AGENT_ANNOTATIONS) {
    const [removed, ...rest] = r.state.visualNarrationOrder;
    r.state.visualNarrationOrder = rest;
    if (r.state.activeVisualNarrationIdentity?.segmentId !== removed) r.state.visualNarrationSegments = withoutKey(r.state.visualNarrationSegments, removed);
  }
}

function acceptVisualTurn(r: Reduction, identity: VisualNarrationSegmentIdentity): boolean {
  const turn = visualTurnOf(identity);
  const refuse = (why: string): false => {
    r.record("staleEvent", `Ignored visual narration event from ${why} turn`);
    return false;
  };
  if (r.state.invalidatedVisualNarrationTurnIdentities.some((ended) => sameVisualTurn(ended, turn))) return refuse("invalidated");
  const active = r.state.activeVisualNarrationTurnIdentity;
  if (active && !sameVisualTurn(active, turn)) return refuse("non-active");
  r.state.activeVisualNarrationTurnIdentity = turn;
  return true;
}
