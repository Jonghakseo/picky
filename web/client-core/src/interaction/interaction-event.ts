/** What the interaction machine is told, one event at a time (`Picky/Interaction/PickyInteractionEvent.swift`), and what it asks for in return. */
import type {
  AgentAnnotation,
  AnnotationOverlayMode,
  AnnotationSceneIdentity,
  AnnotationSceneMismatchReason,
  ContextOwner,
  InteractionSource,
  NarrationLeadingBreak,
  OverlayReason,
  PointerTarget,
  QuickReplyKind,
  QuickReplyOriginSource,
  ResolvedVisualNarrationVisual,
  VisualNarrationPlaybackMode,
  VisualNarrationSegmentIdentity,
} from "./interaction-state";
import { trimmed } from "./text";

/** The captured context. The machine reads the id and passes the rest through. */
export interface InteractionContext {
  readonly id: string;
}

export interface PermissionSnapshot {
  readonly accessibilityGranted: boolean;
  readonly screenRecordingGranted: boolean;
  readonly microphoneGranted: boolean;
  readonly speechRecognitionGranted: boolean;
}

interface ReplyOrigin {
  readonly contextID: string;
  readonly text: string;
  readonly originSource?: QuickReplyOriginSource;
  readonly replyKind?: QuickReplyKind;
  readonly sessionID?: string;
}

interface InputFailure {
  readonly message: string;
  readonly inputID: string;
}

interface CapturedSubmission<Context> {
  readonly inputID: string;
  readonly text: string;
  readonly context: Context;
}

export type InteractionEvent<Context extends InteractionContext = InteractionContext> =
  | { readonly type: "appStarted" }
  | { readonly type: "permissionsChanged"; readonly permissions: PermissionSnapshot }
  | { readonly type: "cursorPreferenceChanged"; readonly enabled: boolean }
  /** The input's id is the correlation's, or the envelope's when that has none. */
  | { readonly type: "voicePressed"; readonly targetSessionID?: string }
  | ({ readonly type: "voiceStartFailed" } & InputFailure)
  | { readonly type: "voiceReleased"; readonly inputID: string }
  | { readonly type: "transcriptFinal"; readonly text: string; readonly inputID: string }
  | ({ readonly type: "transcriptFailed" } & InputFailure)
  | { readonly type: "textSubmitted"; readonly text: string; readonly inputID: string }
  | { readonly type: "textContextCaptured"; readonly inputID: string; readonly context: Context }
  | { readonly type: "textSubmissionAccepted"; readonly contextID: string; readonly inputID: string }
  | ({ readonly type: "textSubmissionFailed" } & InputFailure)
  /** Quick Input sent straight to an armed Pickle: it takes the floor from a reply being spoken. */
  | { readonly type: "pickleInputSubmitted"; readonly sessionID: string }
  /** The user did what a guide step asked: its reply must not stay while Picky waits for the screen to settle. */
  | { readonly type: "guideStepCompleted" }
  | { readonly type: "voiceContextCaptured"; readonly inputID: string; readonly transcript: string; readonly context: Context; readonly targetSessionID?: string }
  | ({ readonly type: "externalContextCaptured" } & CapturedSubmission<Context>)
  | ({ readonly type: "guideContextCaptured" } & CapturedSubmission<Context>)
  /** A paired phone's message. It only registers the owner; the reply belongs on the phone. */
  | { readonly type: "remoteContextCaptured"; readonly context: Context }
  | { readonly type: "agentSubmissionAccepted"; readonly contextID?: string; readonly sessionID: string; readonly inputID?: string }
  | ({ readonly type: "quickReply"; readonly inputID?: string } & ReplyOrigin)
  | ({ readonly type: "narrationChunk"; readonly shouldSpeak: boolean; readonly shouldSpeakFinalReply: boolean; readonly leadingBreak: NarrationLeadingBreak } & ReplyOrigin)
  | { readonly type: "visualNarrationSegmentPrepared"; readonly identity: VisualNarrationSegmentIdentity; readonly visual: ResolvedVisualNarrationVisual }
  | ({
      readonly type: "visualNarrationSegmentSentence";
      readonly identity: VisualNarrationSegmentIdentity;
      readonly index: number;
      readonly playbackMode: VisualNarrationPlaybackMode;
    } & Omit<ReplyOrigin, "contextID">)
  | { readonly type: "visualNarrationSegmentCommitted"; readonly identity: VisualNarrationSegmentIdentity; readonly text?: string; readonly sentenceCount: number }
  | ({ readonly type: "streamedQuickReplyFinal"; readonly inputID?: string } & ReplyOrigin)
  | { readonly type: "passiveAgentSummary"; readonly sessionID: string; readonly text: string }
  | { readonly type: "pickleCompleted"; readonly sessionID: string; readonly summary?: string }
  /** The main agent finished without a reply, for example a turn that only draws. */
  | { readonly type: "mainTurnSettled"; readonly contextID: string }
  /** The user closed the reply while its work goes on. Without a context it closes what is presented. */
  | { readonly type: "replyDismissed"; readonly contextID?: string }
  | { readonly type: "mainAgentSessionReset" }
  /** A session ended (cancelled or failed) without a reply. Unknown sessions change nothing. */
  | { readonly type: "sessionTerminated"; readonly sessionID: string }
  | { readonly type: "pointerRequested"; readonly target: PointerTarget }
  | { readonly type: "pointerCancelled"; readonly pointerID: string; readonly reason: "superseded" | "userInput" | "hidden" | "failed" | "unknown" }
  | { readonly type: "pointerAnimationParked"; readonly pointerID: string }
  | { readonly type: "pointerAnimationFinished"; readonly pointerID: string }
  | { readonly type: "agentAnnotationsRequested"; readonly mode: AnnotationOverlayMode; readonly annotations: readonly AgentAnnotation[] }
  | { readonly type: "agentAnnotationScenePrepared"; readonly identity: AnnotationSceneIdentity }
  | { readonly type: "agentAnnotationSceneMatched"; readonly identity: AnnotationSceneIdentity }
  | { readonly type: "agentAnnotationSceneMismatched"; readonly identity: AnnotationSceneIdentity; readonly reason: AnnotationSceneMismatchReason }
  | { readonly type: "agentAnnotationRecoveryExpired"; readonly identity: AnnotationSceneIdentity }
  | { readonly type: "agentAnnotationRevealDue"; readonly id: string }
  | { readonly type: "agentAnnotationsClearedForUserInput" }
  | { readonly type: "speechStarted"; readonly text: string; readonly speechID: string; readonly sourceContextID?: string }
  | { readonly type: "speechFinished"; readonly speechID: string }
  | { readonly type: "speechFailed"; readonly speechID: string }
  | { readonly type: "minimumDisplayTimerFired"; readonly timerID: string; readonly speechID?: string; readonly inputID?: string }
  | { readonly type: "overlayShown"; readonly reason: OverlayReason }
  | { readonly type: "overlayHidden"; readonly reason: OverlayReason }
  | { readonly type: "transientHideTimerFired"; readonly timerID: string };

export type InteractionEventType = InteractionEvent["type"];
export type InteractionEventOf<Type extends InteractionEventType> = Extract<InteractionEvent, { type: Type }>;

export interface InteractionCorrelation {
  readonly inputID?: string;
  readonly contextID?: string;
  readonly speechID?: string;
  readonly pointerID?: string;
  readonly sessionID?: string;
  readonly source: InteractionSource;
}

export interface InteractionEnvelope {
  /** Also the minimum display timer of a reply, and the id of an input or speech the correlation does not name. */
  readonly id: string;
  /** Seconds. The machine never reads a clock. */
  readonly occurredAt: number;
  readonly event: InteractionEvent;
  readonly correlation: InteractionCorrelation;
}

export type SpeechStopReason = "superseded" | "userInterrupted" | "failed" | "unknown";

/** Commands for the outside, in the order to run them. Delays are seconds. */
export type InteractionEffect<Context extends InteractionContext = InteractionContext> =
  | { readonly type: "startDictation"; readonly inputID: string }
  | { readonly type: "stopDictation"; readonly inputID: string }
  | { readonly type: "captureVoiceContext"; readonly inputID: string; readonly transcript: string; readonly targetSessionID?: string }
  | { readonly type: "recordContextOwnership"; readonly inputID: string; readonly contextID: string; readonly owner: ContextOwner }
  | { readonly type: "submitMain"; readonly inputID: string; readonly transcript: string; readonly context: Context }
  | { readonly type: "followUpPickle"; readonly inputID: string; readonly sessionID: string; readonly transcript: string; readonly context: Context }
  | { readonly type: "captureTextContext"; readonly inputID: string; readonly text: string }
  | { readonly type: "submitText"; readonly inputID: string; readonly context: Context; readonly text: string }
  | { readonly type: "speak"; readonly speechID: string; readonly text: string; readonly contextID?: string }
  /** Prepare the audio of a sentence that waits, so it follows the current one without a gap. */
  | { readonly type: "prefetchSpeech"; readonly text: string }
  /** Whoever runs it reports `speechFailed` for the named speech, so the machine settles even if the player's end races it. */
  | { readonly type: "stopSpeech"; readonly reason: SpeechStopReason; readonly speechID?: string }
  | { readonly type: "scheduleMinimumDisplay"; readonly timerID: string; readonly speechID?: string; readonly inputID?: string; readonly delay: number }
  | { readonly type: "showOverlay"; readonly reason: OverlayReason }
  | { readonly type: "scheduleTransientHide"; readonly timerID: string; readonly delay: number }
  | { readonly type: "cancelTransientHide"; readonly timerID?: string }
  | { readonly type: "startPointerAnimation"; readonly target: PointerTarget }
  | { readonly type: "setPointerReturnsToCursor"; readonly pointerID: string; readonly returnsToCursor: boolean }
  | { readonly type: "setPointerParksAtTarget"; readonly pointerID: string; readonly parksAtTarget: boolean }
  | { readonly type: "advancePointerAnimation"; readonly pointerID: string }
  | { readonly type: "cancelPointerAnimation"; readonly pointerID?: string }
  /** Answered by `agentAnnotationRevealDue` after the delay. */
  | { readonly type: "scheduleAnnotationReveal"; readonly id: string; readonly delay: number }
  /** Answered by `agentAnnotationRecoveryExpired` after the delay. */
  | { readonly type: "scheduleAnnotationRecoveryExpiry"; readonly identity: AnnotationSceneIdentity; readonly delay: number };

/** `PickyInteractionJournalRecord` without its copy of the envelope: what one event did, for diagnostics. */
export interface InteractionJournalRecord {
  readonly kind: "accepted" | "stateChanged" | "staleEvent";
  readonly message: string;
}

const ORIGIN_NAMES = new Map<string, QuickReplyOriginSource>([
  ["voice", "voice"],
  ["text", "text"],
  ["voicefollowup", "voiceFollowUp"],
  ["voice-follow-up", "voiceFollowUp"],
  ["voice_follow_up", "voiceFollowUp"],
  ["textfollowup", "textFollowUp"],
  ["text-follow-up", "textFollowUp"],
  ["text_follow_up", "textFollowUp"],
  ["system", "system"],
  ["cli", "cli"],
]);

const KIND_NAMES = new Map<string, QuickReplyKind>([
  ["main", "main"],
  ["picklecompletion", "pickleCompletion"],
  ["pickle-completion", "pickleCompletion"],
  ["pickle_completion", "pickleCompletion"],
  ["taskcompletion", "taskCompletion"],
  ["task-completion", "taskCompletion"],
  ["task_completion", "taskCompletion"],
  ["router", "router"],
  ["handoffack", "handoffAck"],
  ["handoff-ack", "handoffAck"],
  ["handoff_ack", "handoffAck"],
  ["error", "error"],
]);

/** A reply's origin as the daemon writes it. A name this build does not know is `unknown`, which is neither shown at the cursor nor spoken. */
export function normalizedOriginSource(raw: string | undefined): QuickReplyOriginSource {
  return ORIGIN_NAMES.get(trimmed(raw ?? "").toLowerCase()) ?? "unknown";
}

export function normalizedReplyKind(raw: string | undefined): QuickReplyKind {
  return KIND_NAMES.get(trimmed(raw ?? "").toLowerCase()) ?? "unknown";
}
