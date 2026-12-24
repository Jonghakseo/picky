/** The user's side of a turn: push-to-talk, typed text, and submissions this client did not type (CLI, guide steps). */
import { clearAgentAnnotationsForUserInput } from "./annotation-reducer";
import type { InteractionContext, InteractionEventOf } from "./interaction-event";
import type { ContextOwner } from "./interaction-state";
import { deviceControlHoldsPointer, hasActiveVoiceInput, pointerTargetOf, voiceInputID } from "./interaction-state";
import type { Reduction } from "./reduction";
import { withEntry, withoutKey } from "./reduction";
import { preemptSpeech } from "./speech-queue";

export function applyVoicePressed(r: Reduction, { targetSessionID }: InteractionEventOf<"voicePressed">): void {
  clearAgentAnnotationsForUserInput(r);
  const inputID = r.envelope.correlation.inputID ?? r.envelope.id;
  r.state.queuedSpeechReplies = [];
  const interrupted = r.speaking?.speechID;
  if (interrupted !== undefined) {
    r.goIdle();
    r.removeOverlayReason("speakingResponse");
  }
  r.state.input = { type: "voiceListening", inputID, targetSessionID };
  r.state.pendingVoiceInputs = withEntry(r.state.pendingVoiceInputs, inputID, { targetSessionID });
  r.addOverlayReason("activeVoiceInput");
  r.emit({ type: "stopSpeech", reason: "userInterrupted", speechID: interrupted });
  // A drawing visit was just asked to fly back; cancelling it here would make it jump.
  if (r.state.activeAnnotationPointerID === undefined && !deviceControlHoldsPointer(r.state)) {
    r.emit({ type: "cancelPointerAnimation", pointerID: pointerTargetOf(r.state.pointer)?.id });
  }
  r.emit({ type: "showOverlay", reason: "activeVoiceInput" }, { type: "startDictation", inputID });
  r.record("stateChanged", "Voice input started");
}

/** Forgets a voice input that failed. False when it was unknown or a newer one took its place, which then stays untouched. */
function retireVoiceInput(r: Reduction, { inputID, message }: { readonly inputID: string; readonly message: string }, what: string): boolean {
  const known = r.state.pendingVoiceInputs.has(inputID);
  r.state.pendingVoiceInputs = withoutKey(r.state.pendingVoiceInputs, inputID);
  if (known && voiceInputID(r.state.input) === inputID) return true;
  r.record("staleEvent", `${known ? "Retired superseded" : "Ignored stale"} ${what} failure: ${message}`);
  return false;
}

export function applyVoiceStartFailed(r: Reduction, event: InteractionEventOf<"voiceStartFailed">): void {
  if (!retireVoiceInput(r, event, "voice start")) return;
  r.state.input = { type: "idle" };
  r.removeOverlayReason("activeVoiceInput");
  r.record("stateChanged", "Voice start failed");
}

export function applyVoiceReleased(r: Reduction, { inputID }: InteractionEventOf<"voiceReleased">): void {
  const { input } = r.state;
  if (input.type !== "voiceListening" || input.inputID !== inputID) return r.record("staleEvent", "Ignored stale voice release");
  r.state.input = { type: "voiceFinalizing", inputID, targetSessionID: input.targetSessionID };
  r.emit({ type: "stopDictation", inputID });
  r.record("stateChanged", "Voice input released");
}

export function applyTranscriptFinal(r: Reduction, { inputID, text }: InteractionEventOf<"transcriptFinal">): void {
  const voice = r.state.pendingVoiceInputs.get(inputID);
  if (!voice) return r.record("staleEvent", "Ignored transcript for unknown voice input");
  const { targetSessionID } = voice;
  r.state.pendingVoiceInputs = withEntry(r.state.pendingVoiceInputs, inputID, { ...voice, transcript: text });
  r.state.input = { type: "voiceSubmitting", inputID, targetSessionID, transcript: text };
  r.setOutput({ type: "waitingForAgent", inputID, promptPreview: text });
  r.addOverlayReason("waitingForVoiceResponse");
  r.emit({ type: "captureVoiceContext", inputID, transcript: text, targetSessionID });
  r.record("stateChanged", "Voice transcript finalized");
}

export function applyTranscriptFailed(r: Reduction, event: InteractionEventOf<"transcriptFailed">): void {
  if (!retireVoiceInput(r, event, "transcript")) return;
  r.state.queuedSpeechReplies = [];
  r.state.input = { type: "idle" };
  preemptSpeech(r);
  r.goIdle();
  r.removeOverlayReason("activeVoiceInput");
  r.removeOverlayReason("waitingForVoiceResponse");
  r.record("stateChanged", "Voice transcript failed");
}

/** Registers who asked, cuts the speech in its way, and waits for the reply of `context`. */
function startWaiting(r: Reduction, inputID: string, context: InteractionContext, promptPreview: string): void {
  r.state.queuedSpeechReplies = [];
  preemptSpeech(r);
  r.setOutput({ type: "waitingForAgent", inputID, contextID: context.id, promptPreview });
}

function recordOwner(r: Reduction, inputID: string, contextID: string, owner: ContextOwner): void {
  r.state.contextOwnership = withEntry(r.state.contextOwnership, contextID, owner);
  r.emit({ type: "recordContextOwnership", inputID, contextID, owner });
}

export function applyVoiceContextCaptured(r: Reduction, event: InteractionEventOf<"voiceContextCaptured">): void {
  const { inputID, transcript, context, targetSessionID } = event;
  const voice = r.state.pendingVoiceInputs.get(inputID);
  if (!voice) return r.record("staleEvent", "Ignored voice context for unknown input");
  r.state.pendingVoiceInputs = withEntry(r.state.pendingVoiceInputs, inputID, { ...voice, contextID: context.id, transcript });
  startWaiting(r, inputID, context, transcript);
  recordOwner(r, inputID, context.id, { type: "voice", inputID });
  if (targetSessionID === undefined) r.emit({ type: "submitMain", inputID, transcript, context });
  else r.emit({ type: "followUpPickle", inputID, sessionID: targetSessionID, transcript, context });
  r.record("stateChanged", "Voice context captured before submit");
}

export function applyTextSubmitted(r: Reduction, { inputID, text }: InteractionEventOf<"textSubmitted">): void {
  clearAgentAnnotationsForUserInput(r);
  const { source } = r.envelope.correlation;
  r.state.queuedSpeechReplies = [];
  r.state.input = { type: "textSubmitting", inputID, text };
  r.state.pendingTextInputs = withEntry(r.state.pendingTextInputs, inputID, { text, source });
  if (source === "quickInput") {
    preemptSpeech(r);
    r.setOutput({ type: "waitingForAgent", inputID, promptPreview: text });
    r.addOverlayReason("waitingForVoiceResponse");
  }
  r.emit({ type: "captureTextContext", inputID, text });
  r.record("stateChanged", "Text input submitted");
}

/** The user moved on: the reply on screen, its queue and its voice end, without waiting for a new reply. */
export function withdrawReply(r: Reduction, reason: string): void {
  clearAgentAnnotationsForUserInput(r);
  r.state.queuedSpeechReplies = [];
  if (!r.speaking) return r.record("accepted", `${reason}; no spoken reply to interrupt`);
  preemptSpeech(r, "userInterrupted");
  r.goIdle();
  r.record("stateChanged", `${reason}; interrupted spoken reply`);
}

export function applyTextContextCaptured(r: Reduction, { inputID, context }: InteractionEventOf<"textContextCaptured">): void {
  const pending = r.state.pendingTextInputs.get(inputID);
  if (!pending) return r.record("staleEvent", "Ignored text context for unknown input");
  const isQuickInput = pending.source === "quickInput";
  r.state.pendingTextInputs = withEntry(r.state.pendingTextInputs, inputID, { ...pending, contextID: context.id });
  startWaiting(r, inputID, context, pending.text);
  if (isQuickInput) r.addOverlayReason("waitingForVoiceResponse");
  recordOwner(r, inputID, context.id, { type: isQuickInput ? "quickInputText" : "text", inputID });
  r.emit({ type: "submitText", inputID, context, text: pending.text });
  r.record("stateChanged", "Text context captured before submit");
}

function finishTextInput(r: Reduction, inputID: string): void {
  r.state.pendingTextInputs = withoutKey(r.state.pendingTextInputs, inputID);
  if (r.state.input.type === "textSubmitting" && r.state.input.inputID === inputID) r.state.input = { type: "idle" };
}

export function applyTextSubmissionAccepted(r: Reduction, { inputID }: InteractionEventOf<"textSubmissionAccepted">): void {
  if (!r.state.pendingTextInputs.has(inputID)) return r.record("staleEvent", "Ignored text submission receipt for unknown input");
  finishTextInput(r, inputID);
  r.record("accepted", "Text submission accepted");
}

export function applyTextSubmissionFailed(r: Reduction, { inputID, message }: InteractionEventOf<"textSubmissionFailed">): void {
  const pending = r.state.pendingTextInputs.get(inputID);
  if (!pending) return r.record("staleEvent", `Ignored text submission failure: ${message}`);
  finishTextInput(r, inputID);
  // The error replaces the bubble's text, so no voice may go on under it. Any other output was not this message's to end.
  const wasSpeaking = r.speaking !== undefined;
  const isQuickInput = pending.source === "quickInput";
  r.state.queuedSpeechReplies = [];
  preemptSpeech(r);
  if (isQuickInput || wasSpeaking) r.goIdle();
  if (isQuickInput) r.removeOverlayReason("waitingForVoiceResponse");
  r.record("stateChanged", "Text submission failed");
}

/**
 * A submission from the CLI or a finished guide step. It never cuts in: while the user speaks its reply will be silent, while a
 * reply is spoken its own will queue, and otherwise the cursor waits for it.
 */
export function applyExternalContextCaptured(r: Reduction, event: InteractionEventOf<"externalContextCaptured" | "guideContextCaptured">, owner: "cli" | "guide"): void {
  clearAgentAnnotationsForUserInput(r);
  recordOwner(r, event.inputID, event.context.id, { type: owner });
  if (hasActiveVoiceInput(r.state)) return r.record("stateChanged", "External CLI context captured while voice input is active; ownership only");
  if (r.speaking) return r.record("stateChanged", "External CLI context captured while another reply is speaking; queued behind it");
  startWaiting(r, event.inputID, event.context, event.text);
  r.record("stateChanged", "External CLI context captured before submit");
}

export function applyRemoteContextCaptured(r: Reduction, { context }: InteractionEventOf<"remoteContextCaptured">): void {
  r.state.contextOwnership = withEntry(r.state.contextOwnership, context.id, { type: "remote" });
  r.record("stateChanged", "Remote context registered");
}

export function applyAgentSubmissionAccepted(r: Reduction, { contextID, sessionID, inputID }: InteractionEventOf<"agentSubmissionAccepted">): void {
  const voice = inputID === undefined ? undefined : r.state.pendingVoiceInputs.get(inputID);
  if (contextID !== undefined && inputID !== undefined && !r.state.contextOwnership.has(contextID)) {
    if (voice) r.state.contextOwnership = withEntry(r.state.contextOwnership, contextID, { type: "voice", inputID });
    else if (r.state.pendingTextInputs.has(inputID)) r.state.contextOwnership = withEntry(r.state.contextOwnership, contextID, { type: "text", inputID });
  }
  if (inputID !== undefined && voice) {
    r.state.pendingVoiceInputs = withoutKey(r.state.pendingVoiceInputs, inputID);
    if (voiceInputID(r.state.input) === inputID) r.state.input = { type: "idle" };
    r.removeOverlayReason("activeVoiceInput");
    if (voice.targetSessionID !== undefined) r.removeOverlayReason("waitingForVoiceResponse");
  }
  // Remembered so that a session that ends without a reply still releases the cursor.
  r.state.pendingAgentRequestsBySession = withEntry(r.state.pendingAgentRequestsBySession, sessionID, { inputID, contextID });
  r.record("accepted", `Agent submission accepted for ${sessionID}`);
}
