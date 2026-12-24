/** Replies of the main agent and news of finished work: shown, spoken, queued, or kept quiet, by who asked and what is going on. */
import { clearActiveVisualNarration, clearAgentAnnotationsForUserInput, invalidateActiveVisualNarrationTurn, markAnnotationTurnSettled } from "./annotation-reducer";
import type { InteractionEvent, InteractionEventOf } from "./interaction-event";
import type { InteractionState, QuickReplyKind } from "./interaction-state";
import { announcesCompletion, hasActiveVoiceInput } from "./interaction-state";
import { narrationWeight } from "./narration-pace";
import type { Reduction } from "./reduction";
import { MINIMUM_DISPLAY_SECONDS, appendedWithin, presentsReplyAtCursor, withMember, without, withoutKey } from "./reduction";
import { appendStreamedResponse, carryTakeoverText, concludeProgressiveNarration, displaySourceOf, enqueueOrSpeakReply, preemptSpeech } from "./speech-queue";
import { trimmed } from "./text";

const MAXIMUM_DISMISSED_REPLIES = 16;

type Reply = Omit<InteractionEventOf<"quickReply">, "type">;

export function applyQuickReply(r: Reduction, reply: Reply): void {
  const { contextID, text, replyKind, inputID } = reply;
  r.forgetPendingRequest(reply.sessionID);
  const owner = r.ownerOf(contextID, reply.originSource);
  const listening = hasActiveVoiceInput(r.state);
  if (listening && announcesCompletion(replyKind, owner)) suppressCompletion(r, reply);
  else if (!listening && presentsReplyAtCursor(owner, replyKind)) enqueueOrSpeakReply(r, { contextID, text, replyKind, owner, inputID, leadingBreak: "space" });
  else showTextReply(r, reply);
  markAnnotationTurnSettled(r);
}

function minimumDisplay(r: Reduction): { minimumDisplayTimerID: string; minimumDisplayUntil: number } {
  return { minimumDisplayTimerID: r.envelope.id, minimumDisplayUntil: r.now + MINIMUM_DISPLAY_SECONDS };
}

/** Finished work announced while the user speaks is shown quietly and never read later. */
function suppressCompletion(r: Reduction, { contextID, text, inputID }: Reply): void {
  r.state.queuedSpeechReplies = [];
  preemptSpeech(r);
  r.setOutput({ type: "suppressedReply", contextID, text, reason: "activeVoiceInput", ...minimumDisplay(r) });
  r.emit({ type: "scheduleMinimumDisplay", timerID: r.envelope.id, inputID, delay: MINIMUM_DISPLAY_SECONDS });
  r.state.lastDisplayMessage = { id: contextID, contextID, text, source: "suppressed", updatedAt: r.now };
  r.record("stateChanged", "Suppressed completion quick reply while voice input is active");
}

function showTextReply(r: Reduction, { contextID, text, replyKind, inputID }: Reply): void {
  if (r.state.contextOwnership.get(contextID)?.type === "remote") return r.record("accepted", "Remote reply stays on the phone, not on this Mac");
  // Its text is in the conversation already; it must not cut the reply being heard.
  if (r.isSpeakingOtherContext(contextID)) return r.record("accepted", "Silent reply for another request left the current speech playing");
  r.state.queuedSpeechReplies = [];
  r.removeOverlayReason("waitingForVoiceResponse");
  preemptSpeech(r);
  r.setOutput({ type: "showingTextReply", contextID, text, ...minimumDisplay(r) });
  r.state.lastDisplayMessage = { id: contextID, contextID, text, source: replyKind === "pickleCompletion" ? "pickleCompletion" : "textReply", updatedAt: r.now };
  r.emit({ type: "scheduleMinimumDisplay", timerID: r.envelope.id, inputID, delay: MINIMUM_DISPLAY_SECONDS });
  r.record("stateChanged", "Text quick reply is visible");
}

export function applyNarrationChunk(r: Reduction, chunk: InteractionEventOf<"narrationChunk">): void {
  const { contextID, leadingBreak } = chunk;
  const text = trimmed(chunk.text);
  if (text === "") return r.record("staleEvent", "Ignored empty narration chunk");
  const owner = r.ownerOf(contextID, chunk.originSource);
  const replyKind: QuickReplyKind = chunk.replyKind ?? "main";
  if (hasActiveVoiceInput(r.state) || !presentsReplyAtCursor(owner, replyKind)) return r.record("accepted", "Narration chunk did not require presentation");
  r.state.annotationNarrationWeight += narrationWeight(text);
  r.forgetPendingRequest(chunk.sessionID);
  // The bubble stays on the reply being heard. One queued behind it shows its text when its own first sentence starts.
  const waits = r.isSpeakingOtherContext(contextID);
  if (!waits) appendStreamedResponse(r, contextID, text, displaySourceOf(replyKind, owner), leadingBreak);
  if (chunk.shouldSpeakFinalReply) r.state.finalNarrationSpeechContextIDs = withMember(r.state.finalNarrationSpeechContextIDs, contextID);
  if (!chunk.shouldSpeak) {
    if (!waits) clearActiveVisualNarration(r);
    return r.record("accepted", "Narration chunk displayed without incremental speech");
  }
  if (r.state.activeVisualNarrationIdentity) r.state.visualNarrationClearSpeechIDs = withMember(r.state.visualNarrationClearSpeechIDs, r.newSpeechID);
  enqueueOrSpeakReply(r, { contextID, text, replyKind, owner, leadingBreak });
  r.state.streamedNarrationContextIDs = withMember(r.state.streamedNarrationContextIDs, contextID);
  r.record("accepted", "Narration chunk queued for speech");
}

/** The final text of a reply whose sentences were already streamed: it replaces them and is not spoken again. */
export function applyStreamedReplyFinal(r: Reduction, reply: Reply): void {
  r.forgetPendingRequest(reply.sessionID);
  if (r.state.streamedNarrationContextIDs.has(reply.contextID)) finishSpokenStream(r, reply);
  else finishUnspokenStream(r, reply);
  invalidateActiveVisualNarrationTurn(r, reply.contextID);
}

function finishUnspokenStream(r: Reduction, reply: Reply): void {
  const { contextID } = reply;
  const speaksFinal = r.state.finalNarrationSpeechContextIDs.has(contextID);
  r.state.finalNarrationSpeechContextIDs = without(r.state.finalNarrationSpeechContextIDs, contextID);
  const wasShown = r.state.streamedResponseContextID === contextID || r.state.activeVisualNarrationIdentity?.contextId === contextID;
  if (speaksFinal || !wasShown) {
    if (speaksFinal) concludeProgressiveNarration(r, contextID);
    return applyQuickReply(r, reply);
  }
  // Speech is off: the reply ends as an ordinary text reply, so neither the waiting cursor nor the growing bubble stays.
  concludeProgressiveNarration(r, contextID);
  showTextReply(r, reply);
  markAnnotationTurnSettled(r);
  r.record("stateChanged", "Final quick reply settled silent streamed narration");
}

function finishSpokenStream(r: Reduction, { contextID, text, originSource, replyKind }: Reply): void {
  if (r.isSpeakingOtherContext(contextID)) {
    // The bubble switches when its first sentence plays, and then shows everything, also what is never read, such as a table.
    carryTakeoverText(r, contextID, text);
    markAnnotationTurnSettled(r);
    return r.record("accepted", "Final quick reply waits behind another reply's speech");
  }
  // While a drawing step still waits to be read, the whole text would jump ahead of the voice and then shrink back to a caption.
  const stepWaits = r.state.queuedSpeechReplies.some((queued) => queued.contextID === contextID && queued.visualNarrationMarker);
  if (!stepWaits) {
    r.state.streamedResponseContextID = contextID;
    r.state.streamedResponseText = text;
  }
  const source = displaySourceOf(replyKind, r.ownerOf(contextID, originSource));
  r.state.lastDisplayMessage = { id: contextID, contextID, text, source, updatedAt: r.now };
  r.removeOverlayReason("waitingForVoiceResponse");
  markAnnotationTurnSettled(r);
  r.record("accepted", "Final quick reply retained streamed narration queue");
}

export function applyPassiveSummary(r: Reduction, { sessionID, text }: InteractionEventOf<"passiveAgentSummary">): void {
  r.state.lastDisplayMessage = { id: sessionID, text, source: "passiveSummary", updatedAt: r.now };
  r.record("stateChanged", "Passive agent summary updated");
}

export function applyPickleCompleted(r: Reduction, { sessionID, summary }: InteractionEventOf<"pickleCompleted">): void {
  if (summary !== undefined) r.state.lastDisplayMessage = { id: sessionID, text: summary, source: "pickleCompletion", updatedAt: r.now };
  r.record("accepted", "Pickle completed");
}

/** Ends the wait for `contextID`. False when the cursor waits for something else or for nothing. */
function releaseWait(r: Reduction, contextID: string): boolean {
  const { output } = r.state;
  if (output.type !== "waitingForAgent" || output.contextID !== contextID) return false;
  r.goIdle();
  r.removeOverlayReason("waitingForVoiceResponse");
  return true;
}

export function applyMainTurnSettled(r: Reduction, { contextID }: InteractionEventOf<"mainTurnSettled">): void {
  invalidateActiveVisualNarrationTurn(r, contextID);
  markAnnotationTurnSettled(r);
  if (releaseWait(r, contextID)) r.record("stateChanged", `Main turn settled; released cursor waitingForAgent for ${contextID}`);
  else r.record("accepted", `Main turn settled; cursor output already moved on for ${contextID}`);
}

/** The context of an event that would show or say something. Settling and ending events are absent: they always run. */
export function presentedContextID(event: InteractionEvent): string | undefined {
  if (event.type === "quickReply" || event.type === "narrationChunk" || event.type === "streamedQuickReplyFinal") return event.contextID;
  const isSegment = event.type === "visualNarrationSegmentPrepared" || event.type === "visualNarrationSegmentSentence" || event.type === "visualNarrationSegmentCommitted";
  return isSegment ? event.identity.contextId : undefined;
}

/** A closed reply shows nothing, but its arrival still ends the wait: a turn that answers never reports `mainTurnSettled`. */
export function absorbDismissedReplyEvent(r: Reduction, contextID: string): void {
  const { event } = r.envelope;
  if (event.type !== "quickReply" && event.type !== "streamedQuickReplyFinal") return r.record("accepted", "Reply event for a dismissed reply presented nothing");
  r.forgetPendingRequest(event.sessionID);
  releaseWait(r, contextID);
  r.record("stateChanged", "Reply for a dismissed reply released the wait and presented nothing");
}

function presentedReplyContextID(state: InteractionState): string | undefined {
  const shown = state.output.type === "idle" ? undefined : state.output.contextID;
  return shown ?? state.streamedResponseContextID ?? state.activeVisualNarrationIdentity?.contextId ?? state.lastDisplayMessage?.contextID;
}

/** Closes the reply and leaves the turn running, so a wait stays. The rest of that reply is silent and hidden. */
export function applyReplyDismissed(r: Reduction, event: InteractionEventOf<"replyDismissed">): void {
  const target = event.contextID ?? presentedReplyContextID(r.state);
  if (target === undefined) return r.record("staleEvent", "Reply dismissal had no reply to close");
  if (!r.state.dismissedReplyContextIDs.includes(target)) {
    r.state.dismissedReplyContextIDs = appendedWithin(r.state.dismissedReplyContextIDs, target, MAXIMUM_DISMISSED_REPLIES);
  }
  clearAgentAnnotationsForUserInput(r);
  r.state.queuedSpeechReplies = [];
  preemptSpeech(r, "userInterrupted");
  if (r.state.output.type !== "waitingForAgent") r.goIdle();
  if (r.state.lastDisplayMessage?.contextID === target) r.state.lastDisplayMessage = undefined;
  r.record("stateChanged", "Reply dismissed; its work keeps running");
}

export function applySessionReset(r: Reduction): void {
  clearAgentAnnotationsForUserInput(r);
  r.state.queuedSpeechReplies = [];
  preemptSpeech(r);
  r.goIdle();
  r.removeOverlayReason("waitingForVoiceResponse");
  r.removeOverlayReason("speakingResponse");
  r.record("stateChanged", "Main agent session reset locally");
}

export function applySessionTerminated(r: Reduction, { sessionID }: InteractionEventOf<"sessionTerminated">): void {
  const pending = r.state.pendingAgentRequestsBySession.get(sessionID);
  if (!pending) return r.record("staleEvent", `Ignored sessionTerminated for unknown session ${sessionID}`);
  r.forgetPendingRequest(sessionID);
  if (pending.inputID !== undefined) {
    r.state.pendingTextInputs = withoutKey(r.state.pendingTextInputs, pending.inputID);
    r.state.pendingVoiceInputs = withoutKey(r.state.pendingVoiceInputs, pending.inputID);
  }
  // Only this request's own wait ends. A reply already shown, or a newer request's wait, stays.
  const { output } = r.state;
  const isItsWait = output.type === "waitingForAgent" && output.contextID === pending.contextID && (pending.inputID === undefined || output.inputID === pending.inputID);
  if (!isItsWait) return r.record("accepted", `Session terminated; cursor output already moved on for ${sessionID}`);
  r.goIdle();
  r.removeOverlayReason("waitingForVoiceResponse");
  r.record("stateChanged", `Session terminated; released cursor waitingForAgent for ${sessionID}`);
}
