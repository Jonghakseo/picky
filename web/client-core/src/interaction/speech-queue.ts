/** What is said and in which order, and how the bubble moves with the voice from one reply to the next. */
import { clearActiveVisualNarration, concludeAnnotationTurnIfSettled } from "./annotation-reducer";
import type { ContextOwner, DisplaySource, NarrationLeadingBreak, QueuedSpeechReply, QuickReplyKind, VisualNarrationSpeechMarker } from "./interaction-state";
import { usesCursorResponsePresentation } from "./interaction-state";
import type { Reduction } from "./reduction";
import { MINIMUM_DISPLAY_SECONDS, filteredMap, withEntry, without, withoutKey } from "./reduction";
import { presentText } from "./text";
import { activateWaitingWordless } from "./visual-narration-reducer";

const JOINERS: Readonly<Record<NarrationLeadingBreak, string>> = { paragraph: "\n\n", line: "\n", space: " ", none: "" };

export function displaySourceOf(replyKind: QuickReplyKind | undefined, owner: ContextOwner): DisplaySource {
  if (replyKind === "pickleCompletion") return "pickleCompletion";
  return usesCursorResponsePresentation(owner) ? "textReply" : "voiceReply";
}

export interface SpokenReply {
  readonly contextID: string;
  readonly text: string;
  readonly replyKind?: QuickReplyKind;
  readonly owner: ContextOwner;
  readonly inputID?: string;
  readonly visualNarrationMarker?: VisualNarrationSpeechMarker;
  readonly leadingBreak: NarrationLeadingBreak;
}

export function enqueueOrSpeakReply(r: Reduction, reply: SpokenReply): void {
  const { contextID, text, inputID, visualNarrationMarker, leadingBreak } = reply;
  const displaySource = displaySourceOf(reply.replyKind, reply.owner);
  const queued: QueuedSpeechReply = { contextID, text, timerID: r.envelope.id, speechID: r.newSpeechID, inputID, displaySource, visualNarrationMarker, leadingBreak };
  if (r.speaking) {
    r.state.queuedSpeechReplies = [...r.state.queuedSpeechReplies, queued];
    r.emit({ type: "prefetchSpeech", text });
    r.record("accepted", "Voice quick reply queued");
  } else {
    startSpeaking(r, queued);
    r.record("stateChanged", "Voice quick reply is speaking");
  }
}

function startSpeaking(r: Reduction, reply: QueuedSpeechReply): void {
  const { contextID, speechID, text, timerID, visualNarrationMarker: marker } = reply;
  // A drawing step outranks everything in the bubble, so the previous reply's step must not stay under this voice.
  const activeVisual = r.state.activeVisualNarrationIdentity;
  if (activeVisual && activeVisual.contextId !== contextID) clearActiveVisualNarration(r);
  moveBubbleTo(r, reply);
  r.removeOverlayReason("waitingForVoiceResponse");
  r.addOverlayReason("speakingResponse");
  r.setOutput({
    type: "speaking",
    contextID,
    speechID,
    text,
    minimumDisplayTimerID: timerID,
    minimumDisplayUntil: r.now + MINIMUM_DISPLAY_SECONDS,
    finishPending: false,
  });
  if (marker) r.state.visualNarrationSpeechMarkers = withEntry(r.state.visualNarrationSpeechMarkers, speechID, marker);
  else if (!r.state.streamedNarrationContextIDs.has(contextID) || r.state.lastDisplayMessage?.contextID !== contextID) {
    r.state.lastDisplayMessage = { id: contextID, contextID, text, source: reply.displaySource, updatedAt: r.now };
  }
  r.emit(
    { type: "scheduleMinimumDisplay", timerID, speechID, inputID: reply.inputID, delay: MINIMUM_DISPLAY_SECONDS },
    { type: "speak", speechID, text, contextID },
  );
}

function startNextQueued(r: Reduction): boolean {
  const [next, ...later] = r.state.queuedSpeechReplies;
  if (!next) return false;
  r.state.queuedSpeechReplies = later;
  startSpeaking(r, next);
  return true;
}

/** Puts `text` on the first plain sentence of `contextID` still queued, for when that sentence takes the bubble over. */
export function carryTakeoverText(r: Reduction, contextID: string, text: string): void {
  const index = r.state.queuedSpeechReplies.findIndex((queued) => queued.contextID === contextID && !queued.visualNarrationMarker);
  if (index !== -1) r.state.queuedSpeechReplies = r.state.queuedSpeechReplies.map((queued, at) => (at === index ? { ...queued, takeoverText: text } : queued));
}

/** The bubble moves with the voice: the previous reply's text leaves, and a streamed reply that waited shows all it has received. */
function moveBubbleTo(r: Reduction, reply: QueuedSpeechReply): void {
  const { contextID, displaySource } = reply;
  const leavingContextID = r.state.streamedResponseContextID;
  if (leavingContextID === contextID) return;
  // The reply cut into may resume later. Its next sentence then brings the whole text back.
  const leavingText = presentText(r.state.streamedResponseText);
  if (leavingContextID !== undefined && leavingText !== undefined) carryTakeoverText(r, leavingContextID, leavingText);
  r.state.streamedResponseContextID = undefined;
  r.state.streamedResponseText = undefined;
  if (reply.visualNarrationMarker || !r.state.streamedNarrationContextIDs.has(contextID)) return;
  const waiting = r.state.queuedSpeechReplies.filter((queued) => queued.contextID === contextID && !queued.visualNarrationMarker);
  const takeoverText = [reply, ...waiting].find((queued) => queued.takeoverText !== undefined)?.takeoverText;
  const narrated = waiting.reduce((text, queued) => text + JOINERS[queued.leadingBreak] + queued.text, reply.text);
  appendStreamedResponse(r, contextID, takeoverText ?? narrated, displaySource, "space");
}

export function appendStreamedResponse(r: Reduction, contextID: string, text: string, source: DisplaySource, leadingBreak: NarrationLeadingBreak): void {
  const previous = r.state.streamedResponseContextID === contextID ? presentText(r.state.streamedResponseText) : undefined;
  const accumulated = previous === undefined ? text : previous + JOINERS[leadingBreak] + text;
  r.state.streamedResponseContextID = contextID;
  r.state.streamedResponseText = accumulated;
  r.state.lastDisplayMessage = { id: contextID, contextID, text: accumulated, source, updatedAt: r.now };
}

export function applySpeechCompleted(r: Reduction, speechID: string): void {
  const completedOrdinal = r.state.visualNarrationSpeechMarkers.get(speechID)?.identity.ordinal;
  r.state.visualNarrationSpeechMarkers = withoutKey(r.state.visualNarrationSpeechMarkers, speechID);
  r.state.visualNarrationClearSpeechIDs = without(r.state.visualNarrationClearSpeechIDs, speechID);
  const { speaking } = r;
  if (speaking?.speechID !== speechID) return r.record("staleEvent", "Ignored stale speech completion");
  const { contextID, minimumDisplayTimerID, minimumDisplayUntil } = speaking;
  activateWaitingWordless(r, contextID, completedOrdinal);
  if (minimumDisplayTimerID !== undefined && minimumDisplayUntil !== undefined && r.now < minimumDisplayUntil) {
    r.setOutput({ ...speaking, finishPending: true });
    r.record("stateChanged", "Speech completed before minimum display");
  } else if (startNextQueued(r)) r.record("stateChanged", "Queued voice quick reply started");
  else {
    if (contextID !== undefined) r.state.streamedNarrationContextIDs = without(r.state.streamedNarrationContextIDs, contextID);
    concludeSpeech(r, contextID);
    r.record("stateChanged", "Speech completed");
  }
}

function concludeSpeech(r: Reduction, contextID: string | undefined): void {
  r.goIdle();
  if (contextID !== undefined) concludeProgressiveNarration(r, contextID);
  r.removeOverlayReason("speakingResponse");
  concludeAnnotationTurnIfSettled(r);
}

export function applyMinimumDisplayTimerFired(r: Reduction, timerID: string): void {
  const { output } = r.state;
  const shown = output.type === "showingTextReply" || output.type === "suppressedReply" || output.type === "speaking" ? output : undefined;
  if (shown?.minimumDisplayTimerID !== timerID) return r.record("staleEvent", "Ignored stale minimum display timer");
  if (shown.type === "speaking") {
    if (!shown.finishPending) {
      r.setOutput({ ...shown, minimumDisplayTimerID: undefined, minimumDisplayUntil: undefined });
      return r.record("stateChanged", "Speaking reply minimum display is satisfied");
    }
    if (startNextQueued(r)) return r.record("stateChanged", "Queued voice quick reply started");
    concludeSpeech(r, shown.contextID);
    return r.record("stateChanged", "Speaking reply minimum display completed");
  }
  const { contextID, text } = shown;
  const suppressed = shown.type === "suppressedReply";
  r.goIdle();
  r.state.lastDisplayMessage = { id: contextID, contextID, text, source: suppressed ? "suppressed" : "textReply", updatedAt: r.now };
  r.record("stateChanged", suppressed ? "Suppressed reply minimum display completed" : "Text reply minimum display completed");
}

/** The narration of `contextID` is over: steps without words that never had their turn show now, then its captions and streamed text leave. */
export function concludeProgressiveNarration(r: Reduction, contextID: string): void {
  r.state.finalNarrationSpeechContextIDs = without(r.state.finalNarrationSpeechContextIDs, contextID);
  activateWaitingWordless(r, contextID);
  if (r.state.activeVisualNarrationIdentity?.contextId === contextID) clearActiveVisualNarration(r);
  if (r.state.streamedResponseContextID === contextID) {
    r.state.streamedResponseContextID = undefined;
    r.state.streamedResponseText = undefined;
  }
  r.state.visualNarrationSpeechMarkers = filteredMap(r.state.visualNarrationSpeechMarkers, ({ identity }) => identity.contextId !== contextID);
}

/** Call before something that is not speech replaces a spoken reply: the voice must stop with it. */
export function preemptSpeech(r: Reduction, reason: "superseded" | "userInterrupted" = "superseded"): void {
  const { speaking } = r;
  if (!speaking) return;
  r.emit({ type: "stopSpeech", reason, speechID: speaking.speechID });
  r.removeOverlayReason("speakingResponse");
}
