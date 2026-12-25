/** What each input of the composed turn does (turn-composition.ts has the rules they share). */
import { checkRepeatedReply } from "./cursor-voice-policy";
import type { QuickReplyOriginSource } from "./interaction-state";
import { isVoiceOwned } from "./interaction-state";
import { presentsReplyAtCursor, withMember, withoutKey } from "./reduction";
import { sanitizedTextForSpeech } from "./speech-text";
import { presentText, trimmed } from "./text";
import type { TurnPass } from "./turn-composition";
import type { TurnInput, TurnTimer } from "./turn-state";

type InputOf<Type extends TurnInput["type"]> = Extract<TurnInput, { type: Type }>;

function pressVoice(pass: TurnPass, { inputID, target: armed, isQuickInputSending }: InputOf<"voicePressed">): void {
  const { state } = pass;
  state.isKeyHeld = true;
  if (pass.isDictating || isQuickInputSending) return;
  interrupt(pass);
  state.waitingSince = undefined;
  state.promptPreview = undefined;
  const sessionID = presentText(armed?.sessionID);
  // The older input keeps its target: what it already sent may still be under way.
  pass.setTarget(inputID, armed && sessionID !== undefined ? { ...armed, sessionID } : undefined);
  state.inputID = inputID;
  state.utteranceSessionID = sessionID;
  pass.applyVoice({ type: "pttPressed", inputID, targetSessionID: sessionID });
  pass.accept({ type: "agentAnnotationsClearedForUserInput" }, { source: "text" });
  pass.accept({ type: "voicePressed", targetSessionID: sessionID }, { inputID, sessionID, source: "voice" });
  if (state.speech.isEnabled) pass.emit({ type: "warmSpeech" });
  state.workInputID = undefined;
  state.deferredResult = undefined;
  returnPointer(pass, state.pointerID);
  pass.alignVoice();
  pass.emit({ type: "startDictation", inputID });
}

/** Barge-in: for the user the old turn is over now, whatever the daemon answers later. */
function interrupt(pass: TurnPass): void {
  const stop = pass.prepareStop();
  pass.stopSpeech();
  if (stop.cancellation.settlesTurn) pass.settleStoppedTurn();
  pass.state.generation += 1;
  pass.requestStop(stop);
  pass.suppressSpeech(true);
  pass.applyVoice({ type: "abort" });
}

function releaseVoice(pass: TurnPass): void {
  const { state } = pass;
  const { inputID } = state;
  state.isKeyHeld = false;
  if (state.dictation === "recording") state.dictation = "finalizing";
  if (inputID !== undefined) {
    pass.emit({ type: "freezeVoiceContext", inputID }, { type: "stopDictation", inputID });
    pass.accept({ type: "voiceReleased", inputID }, { inputID, source: "voice" });
    pass.applyVoice({ type: "pttReleased", inputID });
  }
  pass.alignVoice();
}

function recognizeTranscript(pass: TurnPass, { text }: InputOf<"transcriptRecognized">): void {
  const { state } = pass;
  state.workInputID = undefined;
  if (state.inputID !== undefined && state.removedTargetInputIDs.has(state.inputID)) {
    pass.retireInput(state.inputID);
    return;
  }
  pass.beginWait(text);
  const inputID = state.inputID ?? pass.env.makeID();
  const sessionID = state.utteranceSessionID;
  if (state.inputID === undefined) {
    state.inputID = inputID;
    pass.setTarget(inputID, undefined);
    pass.accept({ type: "voicePressed", targetSessionID: sessionID }, { inputID, sessionID, source: "voice" });
    pass.accept({ type: "voiceReleased", inputID }, { inputID, source: "voice" });
  }
  pass.accept({ type: "transcriptFinal", text, inputID }, { inputID, sessionID, source: "voice" });
}

/** Nothing reached the armed Pickle, so it stays armed for the next try. */
function failVoiceInput(pass: TurnPass, { inputID, message }: InputOf<"voiceInputFailed">): void {
  if (inputID === undefined) {
    if (pass.state.inputID === undefined && message !== undefined) pass.finishWait(message, message);
    return;
  }
  const reason = message ?? "Voice input discarded";
  pass.accept({ type: "voiceStartFailed", message: reason, inputID }, { inputID, source: "voice" });
  pass.applyVoice({ type: "sttFailed", inputID, message: reason });
  if (!pass.retireInput(inputID)) return;
  pass.state.utteranceSessionID = undefined;
  if (message === undefined) pass.alignVoice();
  else pass.finishWait(message, message);
}

function takeVoiceContext(pass: TurnPass, { inputID, context }: InputOf<"voiceContextCaptured">): void {
  const { state } = pass;
  if (state.workInputID !== inputID || state.removedTargetInputIDs.has(inputID)) return pass.dropVoiceWork(inputID);
  const voice = state.interaction.pendingVoiceInputs.get(inputID);
  pass.accept(
    { type: "voiceContextCaptured", inputID, transcript: voice?.transcript ?? "", context, targetSessionID: voice?.targetSessionID },
    { inputID, contextID: context.id, source: "voice" },
  );
}

/** The input came to nothing after its words were known. `text` is what Picky says about it. */
function failVoiceWork(pass: TurnPass, inputID: string, reason: string, text: string | undefined): void {
  const target = pass.state.targets.get(inputID);
  pass.accept({ type: "transcriptFailed", message: reason, inputID }, { inputID, source: "agent" });
  if (!pass.retireInput(inputID)) return;
  if (text !== undefined) pass.finishWait(text, text);
  pass.disarm(target);
  pass.state.utteranceSessionID = undefined;
}

function deliverVoice(pass: TurnPass, { inputID, contextID, sessionID, message }: InputOf<"voiceDelivered">): void {
  const { state } = pass;
  if (state.workInputID !== inputID) return pass.dropVoiceWork(inputID);
  const target = state.targets.get(inputID);
  const toPickle = state.interaction.pendingVoiceInputs.get(inputID)?.targetSessionID !== undefined;
  pass.accept({ type: "agentSubmissionAccepted", contextID, sessionID, inputID }, { inputID, contextID, sessionID, source: "agent" });
  const receipt = presentText(message);
  if (receipt !== undefined) pass.finishWait(receipt, receipt);
  else if (toPickle) pass.finishWait(pass.env.notice("sentToPickle"), undefined, state.promptPreview !== undefined, sessionID);
  if (pass.retireInput(inputID)) {
    pass.disarm(target);
    state.utteranceSessionID = undefined;
  }
  if (state.waitingSince !== undefined) return;
  if (state.voice.phase === "loading") pass.applyVoice({ type: "reset" });
  if (pass.cursor === "idle") pass.emit({ type: "offerTransientHide" });
}

function submitText(pass: TurnPass, { inputID, text, isQuickInput }: InputOf<"textSubmitted">): void {
  const message = trimmed(text);
  if (message === "") return;
  pass.beginGeneration();
  pass.state.followUpSessionID = undefined;
  pass.accept({ type: "textSubmitted", text: message, inputID }, { inputID, source: isQuickInput ? "quickInput" : "text" });
}

function failText(pass: TurnPass, { inputID, message }: InputOf<"textFailed">): void {
  pass.accept({ type: "textSubmissionFailed", message, inputID }, { inputID, source: "text" });
  pass.showText(message);
  pass.emit({ type: "textFinished", inputID, isDelivered: false, message });
}

function submitPickleText(pass: TurnPass, { token, sessionID }: InputOf<"pickleTextSubmitted">): void {
  pass.beginGeneration();
  pass.state.dispatch = { token, generation: pass.state.generation, sessionID };
  pass.state.followUpSessionID = sessionID;
  pass.accept({ type: "pickleInputSubmitted", sessionID }, { sessionID, source: "quickInput" });
  pass.emit({ type: "capturePickleTextContext", token });
}

/** The dispatch, unless a stop or a newer turn took its place. Then it is over, and nothing is sent. */
function currentDispatch(pass: TurnPass, token: string): TurnPass["state"]["dispatch"] {
  const { dispatch, generation } = pass.state;
  if (dispatch?.token === token && dispatch.generation === generation) return dispatch;
  pass.emit({ type: "pickleTextFinished", token, isDelivered: false });
  return undefined;
}

function takePickleTextContext(pass: TurnPass, { token, context }: InputOf<"pickleTextContextCaptured">): void {
  const dispatch = currentDispatch(pass, token);
  if (!dispatch) return;
  const { sessionID } = dispatch;
  pass.state.dispatch = { ...dispatch, contextID: context.id };
  pass.emit({ type: "submitPickleText", token, sessionID, canDraw: pass.prepareDrawing(context, sessionID), context });
}

function finishPickleText(pass: TurnPass, { token, message, isDelivered }: InputOf<"pickleTextFinished">): void {
  const dispatch = currentDispatch(pass, token);
  if (!dispatch) return;
  pass.showText(message);
  pass.emit({ type: "disarmTarget", sessionID: dispatch.sessionID }, { type: "pickleTextFinished", token, isDelivered, message });
  // The Pickle owns the work from here. Stopping the main turn no longer stops it.
  pass.state.dispatch = undefined;
  pass.state.followUpSessionID = undefined;
}

function submitExternal(pass: TurnPass, { inputID, text, context, from }: InputOf<"externalSubmitted">): void {
  pass.beginGeneration();
  pass.noteOverlayContext(context);
  pass.accept({ type: from === "cli" ? "externalContextCaptured" : "guideContextCaptured", inputID, text, context }, { inputID, contextID: context.id });
}

/** The origin a reply names, or the one its request had here. */
function originOf(pass: TurnPass, contextID: string, named: QuickReplyOriginSource | undefined): QuickReplyOriginSource | undefined {
  const owner = pass.state.interaction.contextOwnership.get(contextID);
  return named ?? (owner && (isVoiceOwned(owner) ? "voice" : "text"));
}

function endWaitSilently(pass: TurnPass): void {
  const wasLoading = pass.state.voice.phase === "loading";
  pass.releaseWait();
  if (!wasLoading) pass.alignVoice();
}

function takeReply(pass: TurnPass, { type: _, didStreamNarration, ...reply }: InputOf<"quickReply">): void {
  const { state } = pass;
  const { contextID, text, sessionID } = reply;
  const originSource = originOf(pass, contextID, reply.originSource);
  const replyKind = reply.replyKind ?? "main";
  const event = { ...reply, originSource, replyKind };
  const correlation = { contextID, sessionID, source: "agent" } as const;
  if (state.interaction.dismissedReplyContextIDs.includes(contextID)) {
    pass.accept({ type: "quickReply", ...event }, correlation);
    state.followUpSessionID = undefined;
    return endWaitSilently(pass);
  }
  if (didStreamNarration) return pass.accept({ type: "streamedQuickReplyFinal", ...event }, correlation);
  const owner = state.interaction.contextOwnership.get(contextID) ?? { type: "unknown" };
  if (presentsReplyAtCursor(owner, replyKind)) {
    const check = checkRepeatedReply(state.lastSpokenReply, { contextID, replyKind, sessionID, text }, pass.env.now);
    state.lastSpokenReply = check.last;
    if (check.isRepeat) return;
  }
  // Neither the daemon nor this client knows whose it is: shown and said like Picky's own words.
  if (originSource === undefined && reply.replyKind === undefined) return pass.finishWait(text, sanitizedTextForSpeech(text), true);
  pass.accept({ type: "quickReply", ...event }, correlation);
}

function takeNarration(pass: TurnPass, { replyKind = "main", ...chunk }: InputOf<"narrationChunk">): void {
  const { contextID, sessionID } = chunk;
  const { isEnabled, isIncremental } = pass.state.speech;
  const originSource = originOf(pass, contextID, chunk.originSource);
  pass.accept({ ...chunk, originSource, replyKind, shouldSpeak: isEnabled && isIncremental, shouldSpeakFinalReply: isEnabled && !isIncremental }, { contextID, sessionID, source: "agent" });
}

function takeSegmentSentence(pass: TurnPass, { replyKind = "main", ...sentence }: InputOf<"segmentSentence">): void {
  const { contextId: contextID, contextGeneration } = sentence.identity;
  if (!pass.acceptsOverlay(contextID, contextGeneration)) return;
  const { isEnabled, isIncremental } = pass.state.speech;
  const playbackMode = isEnabled ? (isIncremental ? "incremental" : "finalReply") : "silent";
  const originSource = originOf(pass, contextID, sentence.originSource);
  pass.accept({ ...sentence, type: "visualNarrationSegmentSentence", originSource, replyKind, playbackMode }, { contextID, sessionID: sentence.sessionID, source: "agent" });
}

function settleMainTurn(pass: TurnPass, { contextID }: InputOf<"mainTurnSettled">): void {
  const { state } = pass;
  const isOwnDispatch = state.dispatch?.contextID === contextID;
  if (!state.dispatch || isOwnDispatch) {
    state.followUpSessionID = undefined;
    state.dispatch = undefined;
  }
  const { output } = state.interaction;
  const wasWaitedFor = output.type === "waitingForAgent" && output.contextID === contextID;
  pass.accept({ type: "mainTurnSettled", contextID }, { contextID, source: "agent" });
  if (wasWaitedFor) pass.releaseWait();
}

/** A session ended without a reply: only the wait for that session ends. */
function endSession(pass: TurnPass, { sessionID }: InputOf<"sessionEnded">): void {
  const { state } = pass;
  if (state.followUpSessionID === sessionID) state.followUpSessionID = undefined;
  if (state.deferredResult?.sessionID === sessionID) endWaitSilently(pass);
  if (state.utteranceSessionID === sessionID) {
    state.deferredResult = undefined;
    state.waitingSince = undefined;
    state.promptPreview = undefined;
    state.utteranceSessionID = undefined;
    pass.alignVoice();
  }
  pass.accept({ type: "sessionTerminated", sessionID }, { sessionID, source: "agent" });
}

function removeSessions(pass: TurnPass, { sessionIDs }: InputOf<"sessionsRemoved">): void {
  const { state } = pass;
  const message = pass.env.notice("voiceTargetRemoved");
  const inputIDs = [...state.targets].filter(([, target]) => target && sessionIDs.includes(target.sessionID)).map(([inputID]) => inputID);
  for (const inputID of inputIDs) {
    state.targets = withoutKey(state.targets, inputID);
    state.removedTargetInputIDs = withMember(state.removedTargetInputIDs, inputID);
    pass.accept({ type: "transcriptFailed", message, inputID }, { inputID, source: "agent" });
  }
  if (state.utteranceSessionID !== undefined && sessionIDs.includes(state.utteranceSessionID)) state.utteranceSessionID = undefined;
  if (inputIDs.length > 0 && state.inputID !== undefined && state.removedTargetInputIDs.has(state.inputID)) {
    state.workInputID = undefined;
    pass.finishWait(message, undefined);
  }
}

/** The connection or the agent broke in the middle of a reply: nothing of it may stay up. */
function loseAgent(pass: TurnPass, message: string): void {
  pass.finishWait(message, undefined);
  pass.emit({ type: "clearActivity" });
  pass.accept({ type: "mainAgentSessionReset" });
}

/** A stop shows its effect only when the daemon accepted it, so a refused one can be tried again. */
function answerStop(pass: TurnPass, { token, isAccepted }: InputOf<"stopAnswered">): void {
  const { state } = pass;
  const cancellation = state.cancellations.get(token);
  state.cancellations = withoutKey(state.cancellations, token);
  if (!cancellation || !isAccepted || cancellation.generation !== state.generation) return;
  if (cancellation.dispatchToken !== undefined && cancellation.dispatchToken === state.dispatch?.token) state.dispatch = undefined;
  if (cancellation.settlesTurn) pass.settleStoppedTurn();
}

function returnPointer(pass: TurnPass, pointerID: string | undefined): void {
  if (pointerID === undefined || pointerID !== pass.state.pointerID) return;
  pass.clearPointer();
  pass.accept({ type: "pointerAnimationFinished", pointerID }, { pointerID, source: "pointer" });
}

function fireTimer(pass: TurnPass, timer: TurnTimer): void {
  const { state } = pass;
  switch (timer.kind) {
    case "minimumDisplay": {
      const { timerID, speechID, inputID } = timer;
      return pass.accept({ type: "minimumDisplayTimerFired", timerID, speechID, inputID }, { inputID, speechID });
    }
    case "drawingReveal":
      return pass.accept({ type: "agentAnnotationRevealDue", id: timer.id });
    case "drawingRecovery":
      return pass.accept({ type: "agentAnnotationRecoveryExpired", identity: timer.identity });
    case "deferredSpeech":
      if (state.deferredSpeech?.timerID !== timer.timerID) return;
      return pass.startOrDeferSpeech(state.deferredSpeech.speechID, state.deferredSpeech.text, state.deferredSpeech.contextID, state.deferredSpeech.requestedAt);
    case "deferredResult":
      if (state.deferredResult?.timerID === timer.timerID) pass.finishWait(state.deferredResult.visibleText, state.deferredResult.spokenText);
      return;
    case "promptBubble":
      if (state.promptTimerID !== timer.timerID) return;
      state.promptPreview = undefined;
      return pass.applyVoice({ type: "promptBubbleAutoHide" });
    case "speechWatchdog":
      if (state.activeSpeech?.id !== timer.speechID) return;
      pass.emit({ type: "stopSpeaking" });
      return pass.endSpeech(timer.speechID, false);
  }
}

export const TURN_INPUTS: { readonly [Type in TurnInput["type"]]: (pass: TurnPass, input: InputOf<Type>) => void } = {
  voicePressed: pressVoice,
  voiceReleased: releaseVoice,
  dictationChanged: (pass, { phase, isComposerListening }) => {
    pass.state.dictation = phase;
    pass.state.isComposerListening = isComposerListening;
    pass.alignVoice();
  },
  transcriptRecognized: recognizeTranscript,
  voiceInputFailed: failVoiceInput,
  voiceContextCaptured: takeVoiceContext,
  voiceContextFailed: (pass, { inputID, message }) => failVoiceWork(pass, inputID, message ?? "Context capture returned no packet.", message),
  voiceContextDropped: (pass, { inputID }) => pass.dropVoiceWork(inputID),
  voiceDelivered: deliverVoice,
  voiceDeliveryFailed: (pass, { inputID, message }) => failVoiceWork(pass, inputID, message, pass.env.notice("voiceNotDelivered")),
  textSubmitted: submitText,
  textContextCaptured: (pass, { inputID, context }) => pass.accept({ type: "textContextCaptured", inputID, context }, { inputID, contextID: context.id, source: "text" }),
  textDelivered: (pass, { inputID, contextID }) => {
    pass.accept({ type: "textSubmissionAccepted", contextID, inputID }, { inputID, contextID, source: "agent" });
    pass.emit({ type: "textFinished", inputID, isDelivered: true });
  },
  textFailed: failText,
  pickleTextSubmitted: submitPickleText,
  pickleTextContextCaptured: takePickleTextContext,
  pickleTextFinished: finishPickleText,
  externalSubmitted: submitExternal,
  remoteSubmitted: (pass, { context }) => pass.accept({ type: "remoteContextCaptured", context }, { contextID: context.id }),
  externalAccepted: (pass, { contextID, sessionID }) => pass.accept({ type: "agentSubmissionAccepted", contextID, sessionID }, { contextID, sessionID, source: "agent" }),
  quickReply: takeReply,
  narrationChunk: takeNarration,
  segmentPrepared: (pass, { identity, visual }) => {
    const { contextId: contextID, contextGeneration } = identity;
    if (pass.acceptsOverlay(contextID, contextGeneration)) pass.accept({ type: "visualNarrationSegmentPrepared", identity, visual }, { contextID, source: "agent" });
  },
  segmentSentence: takeSegmentSentence,
  segmentCommitted: (pass, { identity, text, sentenceCount }) => {
    const { contextId: contextID, contextGeneration } = identity;
    if (pass.acceptsOverlay(contextID, contextGeneration)) pass.accept({ type: "visualNarrationSegmentCommitted", identity, text, sentenceCount }, { contextID, source: "agent" });
  },
  overlayRequested: (pass, { contextID, generation, text, event }) => {
    const clears = event?.type === "agentAnnotationsRequested" && event.mode === "clear";
    if (!clears && !pass.acceptsOverlay(contextID, generation)) return;
    if (text !== undefined) pass.showText(text);
    if (event) pass.accept(event, { contextID, source: "agent" });
  },
  mainTurnSettled: settleMainTurn,
  activityChanged: (pass, { isLive }) => {
    pass.state.hasLiveActivity = isLive;
  },
  sessionEnded: endSession,
  sessionsRemoved: removeSessions,
  summaryChanged: (pass, { text }) => {
    if (pass.cursor !== "responding") pass.showText(text);
  },
  noticeShown: (pass, { text }) => pass.showText(text),
  announced: (pass, { text }) => pass.finishWait(text, pass.state.speech.isEnabled ? sanitizedTextForSpeech(text) : undefined),
  agentFailed: (pass, { message }) => loseAgent(pass, message),
  disconnected: (pass) => {
    // The answer to a stop under way decides about that turn.
    if (pass.state.cancellations.size === 0) loseAgent(pass, pass.env.notice("disconnected"));
  },
  speechStarted: (pass, { speechID }) => {
    const active = pass.state.activeSpeech;
    if (active?.id === speechID && active.kind === "reply") pass.accept({ type: "speechStarted", text: "", speechID, sourceContextID: active.contextID }, { contextID: active.contextID, speechID });
  },
  speechEnded: (pass, { speechID, didFinish }) => pass.endSpeech(speechID, didFinish),
  speechSettingsChanged: (pass, { speech }) => {
    pass.state.speech = speech;
    if (pass.state.activeSpeech) pass.silence();
  },
  speechTaken: (pass) => pass.silence(),
  stopRequested: (pass) => {
    const stop = pass.prepareStop();
    pass.stopSpeech();
    pass.requestStop(stop);
  },
  stopAnswered: answerStop,
  replyDismissed: (pass) => {
    const { overlayContextID: contextID } = pass.state;
    pass.accept({ type: "replyDismissed", contextID }, { contextID });
    // Notices speak without the interaction machine.
    pass.stopSpeech();
  },
  conversationReset: (pass) => {
    pass.emit({ type: "clearActivity" });
    // In the reset's turn: a reply still queued ahead of it would write its text back.
    pass.accept({ type: "mainAgentSessionReset" }, {}, () => pass.showText(pass.env.notice("newConversation")));
  },
  pointerParked: (pass, { pointerID }) => {
    if (pointerID === pass.state.pointerID) pass.accept({ type: "pointerAnimationParked", pointerID }, { pointerID, source: "pointer" });
  },
  pointerReturned: (pass, { pointerID }) => returnPointer(pass, pointerID),
  interaction: (pass, { event }) => pass.accept(event),
  timerFired: (pass, { timer }) => fireTimer(pass, timer),
};
