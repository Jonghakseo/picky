/** The state, inputs and effects of the composed turn (turn-composition.ts): what `CompanionManager` keeps around the two machines. */
import type { InteractionEvent } from "./interaction-event";
import type { AnnotationSceneIdentity, InteractionState, NarrationLeadingBreak, PointerTarget, QuickReplyKind, QuickReplyOriginSource, ResolvedVisualNarrationVisual, VisualNarrationSegmentIdentity } from "./interaction-state";
import { INITIAL_INTERACTION_STATE } from "./interaction-state";
import type { SpokenReplyRecord } from "./cursor-voice-policy";
import type { VoiceState } from "./voice-machine";
import { INITIAL_VOICE_STATE } from "./voice-machine";

/** The captured context as far as a turn cares. The rest travels through untouched. */
export interface TurnContext {
  readonly id: string;
  /** An agent may draw only on screens that were sent. */
  readonly hasScreenshots: boolean;
}

/** The Pickle that was armed when the key went down. Later changes of the selection do not redirect the utterance. */
export interface ArmedTarget {
  readonly sessionID: string;
  readonly isSticky: boolean;
  readonly revision: number;
  readonly mode: "steer" | "followUp";
}

/** The global shortcut's recorder. The composer's own microphone is `isComposerListening`: it silences Picky but is no cursor turn. */
export type DictationPhase = "idle" | "preparing" | "recording" | "finalizing";

/** Sentences Picky says itself. The embedder's catalog writes them. */
export type TurnNotice = "preparingResponse" | "sentToPickle" | "voiceTargetRemoved" | "voiceNotDelivered" | "newConversation" | "disconnected";

export interface SpeechSettings {
  readonly isEnabled: boolean;
  /** The voice can play a reply sentence by sentence. */
  readonly isIncremental: boolean;
  /** The operating system's own voice, which gets a shorter watchdog. */
  readonly isSystemVoice: boolean;
}

/** `reply`: the interaction machine asked for it. `notice`: Picky's own sentence, which that machine knows nothing about. */
export interface ActiveSpeech {
  readonly id: string;
  readonly kind: "reply" | "notice";
  readonly contextID?: string;
}

export interface MainTurnCancellation {
  readonly settlesTurn: boolean;
  readonly generation: number;
  readonly dispatchToken?: string;
}

export interface TurnState {
  readonly interaction: InteractionState;
  readonly voice: VoiceState;
  /** Goes up when a turn begins, so a late answer to a stop never ends a newer one. */
  readonly generation: number;
  readonly isKeyHeld: boolean;
  readonly dictation: DictationPhase;
  readonly isComposerListening: boolean;
  /** Voice input holds the floor: Picky starts no speech. */
  readonly isSpeechSuppressed: boolean;
  readonly speech: SpeechSettings;
  readonly hasLiveActivity: boolean;
  /** The voice input that owns the cursor. Results of any other change nothing on it. */
  readonly inputID?: string;
  /** Kept per input until its own work ends; `undefined` is the main agent. */
  readonly targets: ReadonlyMap<string, ArmedTarget | undefined>;
  /** Inputs whose Pickle was deleted meanwhile. Their words go nowhere, and never to the main agent. */
  readonly removedTargetInputIDs: ReadonlySet<string>;
  /** The input whose capture or delivery is awaited. A new press or transcript gives it up. */
  readonly workInputID?: string;
  readonly utteranceSessionID?: string;
  /** The Pickle a stop would also abort. */
  readonly followUpSessionID?: string;
  /** When the wait for an answer began. Results wait until one second later. */
  readonly waitingSince?: number;
  readonly promptPreview?: string;
  readonly activeSpeech?: ActiveSpeech;
  /** The last utterance the interaction machine was speaking, for the safety net that ends a cursor stuck on it. */
  readonly interactionSpeechID?: string;
  readonly deferredSpeech?: { readonly timerID: string; readonly speechID: string; readonly text: string; readonly contextID?: string; readonly requestedAt: number };
  readonly deferredResult?: { readonly timerID: string; readonly visibleText: string; readonly spokenText?: string; readonly sessionID?: string };
  readonly promptTimerID?: string;
  /** A Quick Input message on its way to an armed Pickle. */
  readonly dispatch?: { readonly token: string; readonly generation: number; readonly sessionID: string; readonly contextID?: string };
  readonly cancellations: ReadonlyMap<string, MainTurnCancellation>;
  /** Drawings are taken only for the newest context and capture. */
  readonly overlayContextID?: string;
  readonly overlayGeneration: number;
  readonly pointerID?: string;
  readonly bubble: { readonly text?: string; readonly identity?: string };
  readonly lastSpokenReply?: SpokenReplyRecord;
}

export function initialTurnState(speech: SpeechSettings): TurnState {
  return {
    interaction: INITIAL_INTERACTION_STATE,
    voice: INITIAL_VOICE_STATE,
    generation: 0,
    isKeyHeld: false,
    dictation: "idle",
    isComposerListening: false,
    isSpeechSuppressed: false,
    speech,
    hasLiveActivity: false,
    targets: new Map(),
    removedTargetInputIDs: new Set(),
    cancellations: new Map(),
    overlayGeneration: 0,
    bubble: {},
  };
}

/** What a timer means when it fires. Late ones are recognized by their ids, so nothing needs to be cancelled. */
export type TurnTimer =
  | { readonly kind: "minimumDisplay"; readonly timerID: string; readonly speechID?: string; readonly inputID?: string }
  | { readonly kind: "drawingReveal"; readonly id: string }
  | { readonly kind: "drawingRecovery"; readonly identity: AnnotationSceneIdentity }
  | { readonly kind: "deferredSpeech"; readonly timerID: string }
  | { readonly kind: "deferredResult"; readonly timerID: string }
  | { readonly kind: "promptBubble"; readonly timerID: string }
  | { readonly kind: "speechWatchdog"; readonly speechID: string };

interface AgentText {
  readonly contextID: string;
  readonly text: string;
  readonly originSource?: QuickReplyOriginSource;
  readonly replyKind?: QuickReplyKind;
  readonly sessionID?: string;
}

export type TurnInput =
  // The user's voice.
  | { readonly type: "voicePressed"; readonly inputID: string; readonly target?: ArmedTarget; readonly isQuickInputSending?: boolean }
  | { readonly type: "voiceReleased" }
  | { readonly type: "dictationChanged"; readonly phase: DictationPhase; readonly isComposerListening: boolean }
  | { readonly type: "transcriptRecognized"; readonly text: string }
  /** `message` is absent for a press that was thrown away without a word, such as one too short. */
  | { readonly type: "voiceInputFailed"; readonly inputID?: string; readonly message?: string }
  | { readonly type: "voiceContextCaptured"; readonly inputID: string; readonly context: TurnContext }
  | { readonly type: "voiceContextFailed"; readonly inputID: string; readonly message?: string }
  /** The capture was called off before it ended, for example by a new press. */
  | { readonly type: "voiceContextDropped"; readonly inputID: string }
  | { readonly type: "voiceDelivered"; readonly inputID: string; readonly contextID: string; readonly sessionID: string; readonly message: string }
  | { readonly type: "voiceDeliveryFailed"; readonly inputID: string; readonly message: string }
  // Typed text, and requests from elsewhere.
  | { readonly type: "textSubmitted"; readonly inputID: string; readonly text: string; readonly isQuickInput: boolean }
  | { readonly type: "textContextCaptured"; readonly inputID: string; readonly context: TurnContext }
  | { readonly type: "textDelivered"; readonly inputID: string; readonly contextID: string }
  | { readonly type: "textFailed"; readonly inputID: string; readonly message: string }
  | { readonly type: "pickleTextSubmitted"; readonly token: string; readonly sessionID: string }
  | { readonly type: "pickleTextContextCaptured"; readonly token: string; readonly context: TurnContext }
  | { readonly type: "pickleTextFinished"; readonly token: string; readonly message: string; readonly isDelivered: boolean }
  | { readonly type: "externalSubmitted"; readonly inputID: string; readonly text: string; readonly context: TurnContext; readonly from: "cli" | "guide" }
  | { readonly type: "remoteSubmitted"; readonly context: TurnContext }
  | { readonly type: "externalAccepted"; readonly contextID?: string; readonly sessionID: string }
  // The agent.
  | ({ readonly type: "quickReply"; readonly inputID?: string; readonly didStreamNarration?: boolean } & AgentText)
  | ({ readonly type: "narrationChunk"; readonly leadingBreak: NarrationLeadingBreak } & AgentText)
  | { readonly type: "segmentPrepared"; readonly identity: VisualNarrationSegmentIdentity; readonly visual: ResolvedVisualNarrationVisual }
  | ({ readonly type: "segmentSentence"; readonly identity: VisualNarrationSegmentIdentity; readonly index: number } & Omit<AgentText, "contextID">)
  | { readonly type: "segmentCommitted"; readonly identity: VisualNarrationSegmentIdentity; readonly text?: string; readonly sentenceCount: number }
  /**
   * A point or drawings already resolved to the screen; without an `event` they could not be. `text` is what the bubble says about it.
   * Without a generation they come from a time before captures were numbered.
   */
  | { readonly type: "overlayRequested"; readonly contextID?: string; readonly generation?: number; readonly text?: string; readonly event?: Extract<InteractionEvent, { type: "pointerRequested" | "agentAnnotationsRequested" }> }
  | { readonly type: "mainTurnSettled"; readonly contextID: string }
  | { readonly type: "activityChanged"; readonly isLive: boolean }
  | { readonly type: "sessionEnded"; readonly sessionID: string }
  | { readonly type: "sessionsRemoved"; readonly sessionIDs: readonly string[] }
  /** News of a Pickle. A reply that is being read keeps the bubble. */
  | { readonly type: "summaryChanged"; readonly text: string }
  /** Something the user has to see now, whatever is in the bubble. */
  | { readonly type: "noticeShown"; readonly text: string }
  /** Picky's own words that belong to no request: shown, and said when replies are read. */
  | { readonly type: "announced"; readonly text: string }
  | { readonly type: "agentFailed"; readonly message: string }
  | { readonly type: "disconnected" }
  // The voice that reads.
  | { readonly type: "speechStarted"; readonly speechID: string }
  /** It played to its end, or it could not start or broke off. */
  | { readonly type: "speechEnded"; readonly speechID: string; readonly didFinish: boolean }
  | { readonly type: "speechSettingsChanged"; readonly speech: SpeechSettings }
  /** Something else takes the loudspeaker, for example a virtual meeting. The turn goes on. */
  | { readonly type: "speechTaken" }
  // The user's controls.
  | { readonly type: "stopRequested" }
  | { readonly type: "stopAnswered"; readonly token: string; readonly isAccepted: boolean }
  | { readonly type: "replyDismissed" }
  | { readonly type: "conversationReset" }
  | { readonly type: "pointerParked"; readonly pointerID: string }
  | { readonly type: "pointerReturned"; readonly pointerID: string }
  /** What only the interaction machine cares about: the scene watcher, the overlay's own reasons, a finished guide step. */
  | { readonly type: "interaction"; readonly event: InteractionEvent }
  | { readonly type: "timerFired"; readonly timer: TurnTimer };

export type TurnEffect =
  | { readonly type: "startDictation"; readonly inputID: string }
  | { readonly type: "stopDictation"; readonly inputID: string }
  /** Take the screens now, as they are at the key's release; `captureVoiceContext` asks for the packet later. */
  | { readonly type: "freezeVoiceContext"; readonly inputID: string }
  | { readonly type: "captureVoiceContext"; readonly inputID: string; readonly transcript: string; readonly sessionID?: string }
  | { readonly type: "submitVoice"; readonly inputID: string; readonly transcript: string; readonly context: TurnContext }
  /** `mode` of a target armed at the press. `canDraw`: the Pickle may answer with drawings. */
  | { readonly type: "submitVoiceToPickle"; readonly inputID: string; readonly sessionID: string; readonly mode: ArmedTarget["mode"]; readonly canDraw: boolean; readonly transcript: string; readonly context: TurnContext }
  | { readonly type: "captureTextContext"; readonly inputID: string; readonly text: string }
  | { readonly type: "submitText"; readonly inputID: string; readonly text: string; readonly context: TurnContext }
  | { readonly type: "textFinished"; readonly inputID: string; readonly isDelivered: boolean; readonly message?: string }
  | { readonly type: "capturePickleTextContext"; readonly token: string }
  | { readonly type: "submitPickleText"; readonly token: string; readonly sessionID: string; readonly canDraw: boolean; readonly context: TurnContext }
  /** Without a `message` a stop or a newer turn took its place. */
  | { readonly type: "pickleTextFinished"; readonly token: string; readonly isDelivered: boolean; readonly message?: string }
  /** Disarm the Pickle, unless it is sticky or was armed again since `revision`. */
  | { readonly type: "disarmTarget"; readonly sessionID: string; readonly revision?: number }
  /** Abort the main agent, and the Pickle if one is named. Answer with `stopAnswered`. */
  | { readonly type: "abortTurn"; readonly token: string; readonly sessionID?: string }
  | { readonly type: "clearActivity" }
  /** Answer with `speechStarted` when the voice accepts it, and `speechEnded` in any case. */
  | { readonly type: "speak"; readonly speechID: string; readonly text: string; readonly contextID?: string }
  | { readonly type: "prefetchSpeech"; readonly text: string }
  /** Also throws away what was prefetched. */
  | { readonly type: "stopSpeaking" }
  /** A reply is likely soon: open the voice's connection. */
  | { readonly type: "warmSpeech" }
  | { readonly type: "startTimer"; readonly timer: TurnTimer; readonly delay: number }
  | { readonly type: "startPointer"; readonly target: PointerTarget }
  | { readonly type: "changePointer"; readonly pointerID: string; readonly returnsToCursor?: boolean; readonly parksAtTarget?: boolean }
  | { readonly type: "clearPointer" }
  /** Nothing holds the cursor any more. The overlay's owner hides it if the user keeps Picky's cursor off. */
  | { readonly type: "offerTransientHide" };
