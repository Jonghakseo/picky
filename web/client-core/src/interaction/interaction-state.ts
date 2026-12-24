/**
 * The state of the interaction machine (`Picky/Interaction/PickyInteractionState.swift`): what a turn is doing, what the cursor
 * shows and says, which drawings are up, and who owns each request. Ids are opaque strings compared as they are, times are
 * seconds on one clock the caller chooses, and an absent value is `undefined`.
 */
import type { Point, Rect } from "./geometry";

export type InputPhase =
  | { readonly type: "idle" }
  | { readonly type: "voiceListening"; readonly inputID: string; readonly targetSessionID?: string }
  | { readonly type: "voiceFinalizing"; readonly inputID: string; readonly targetSessionID?: string; readonly transcriptPreview?: string }
  | { readonly type: "voiceSubmitting"; readonly inputID: string; readonly targetSessionID?: string; readonly transcript: string }
  | { readonly type: "textSubmitting"; readonly inputID: string; readonly text: string };

export type ReplySuppressionReason = "activeVoiceInput" | "staleContext" | "pickleCompletionPolicy" | "unknown";

interface MinimumDisplay {
  readonly minimumDisplayTimerID?: string;
  readonly minimumDisplayUntil?: number;
}

export interface SpeakingOutput extends MinimumDisplay {
  readonly type: "speaking";
  readonly contextID?: string;
  readonly speechID: string;
  readonly text: string;
  /** The speech has ended, but the minimum display keeps the reply on screen. */
  readonly finishPending: boolean;
}

export type OutputPhase =
  | { readonly type: "idle" }
  | { readonly type: "waitingForAgent"; readonly inputID?: string; readonly contextID?: string; readonly promptPreview?: string }
  | ({ readonly type: "showingTextReply"; readonly contextID: string; readonly text: string } & MinimumDisplay)
  | SpeakingOutput
  | ({ readonly type: "suppressedReply"; readonly contextID: string; readonly text: string; readonly reason: ReplySuppressionReason } & MinimumDisplay);

/** `deviceControl` holds the mascot against every other source; `deviceControlWaiting` yields to any of them. */
export type PointerSource = "agent" | "system" | "deviceControl" | "deviceControlWaiting";

export interface PointerTarget {
  readonly id: string;
  readonly source: PointerSource;
  readonly screenLocation: Point;
  readonly displayFrame: Rect;
  readonly bubbleText?: string;
  readonly duration: number;
  /** False only for a drawing visit that has another one queued: the buddy hops on instead of returning. */
  readonly returnsToCursor: boolean;
  /** Keeps the last drawing visit hovering until its turn settles. */
  readonly parksAtTarget: boolean;
}

export type PointerPhase = { readonly type: "idle" } | { readonly type: "requested" | "navigating" | "pointing" | "returning"; readonly target: PointerTarget };

export type OverlayReason =
  | "cursorPreferenceEnabled"
  | "activeVoiceInput"
  | "waitingForVoiceResponse"
  | "speakingResponse"
  | "activePointerAnimation"
  | "activeAgentAnnotations"
  | "activeInkCapture"
  | "screenContextTarget"
  | "transientPointerDisplay";

export type OverlayPhase =
  | { readonly type: "hidden" }
  | { readonly type: "visible"; readonly reasons: ReadonlySet<OverlayReason> }
  | { readonly type: "hiding"; readonly timerID: string; readonly reason: OverlayReason };

export type InteractionSource = "voice" | "text" | "quickInput" | "pointer" | "agent" | "system" | "unknown";

export interface TextInputState {
  readonly text: string;
  readonly contextID?: string;
  readonly source: InteractionSource;
}

export interface VoiceInputState {
  readonly transcript?: string;
  readonly targetSessionID?: string;
  readonly contextID?: string;
}

/**
 * Who asked, which decides where the reply goes. `text` is shown in the conversation only; `quickInputText`, `metadataQuickInput`,
 * `cli` and `guide` get the cursor bubble and speech; `voice` and `metadataVoice` are spoken; `remote` stays on the phone.
 */
export type ContextOwner =
  | { readonly type: "text" | "quickInputText" | "voice"; readonly inputID: string }
  | { readonly type: "metadataText" | "metadataVoice" | "metadataQuickInput" | "cli" | "remote" | "guide" | "system" | "unknown" };

export function isVoiceOwned(owner: ContextOwner): boolean {
  return owner.type === "voice" || owner.type === "metadataVoice";
}

export function usesCursorResponsePresentation(owner: ContextOwner): boolean {
  return owner.type === "quickInputText" || owner.type === "metadataQuickInput" || owner.type === "cli" || owner.type === "guide";
}

export type QuickReplyOriginSource = "voice" | "text" | "voiceFollowUp" | "textFollowUp" | "system" | "cli" | "unknown";
export type QuickReplyKind = "main" | "pickleCompletion" | "taskCompletion" | "router" | "handoffAck" | "error" | "unknown";

/** Completion news is shown at the cursor and spoken whatever surface asked, but a Task's result stays on the phone that asked. */
export function announcesCompletion(kind: QuickReplyKind | undefined, owner: ContextOwner | undefined): boolean {
  return kind === "pickleCompletion" || (kind === "taskCompletion" && owner?.type !== "remote");
}

export type DisplaySource = "textReply" | "voiceReply" | "passiveSummary" | "pickleCompletion" | "suppressed";

export interface DisplayMessage {
  readonly id: string;
  readonly contextID?: string;
  readonly text: string;
  readonly source: DisplaySource;
  readonly updatedAt: number;
}

/** How a narrated sentence joins the text already in the bubble (`PickyNarrationLeadingBreak`). */
export type NarrationLeadingBreak = "paragraph" | "line" | "space" | "none";

export interface VisualNarrationSegmentIdentity {
  readonly contextId: string;
  readonly contextGeneration: number;
  readonly turnToken: string;
  readonly segmentId: string;
  readonly ordinal: number;
}

export function sameSegment(left: VisualNarrationSegmentIdentity | undefined, right: VisualNarrationSegmentIdentity | undefined): boolean {
  if (!left || !right) return left === right;
  return left.segmentId === right.segmentId && left.ordinal === right.ordinal && sameVisualTurn(visualTurnOf(left), visualTurnOf(right));
}

export interface VisualNarrationTurnIdentity {
  readonly contextId: string;
  readonly generation: number;
  readonly turnToken: string;
}

export function visualTurnOf(identity: VisualNarrationSegmentIdentity): VisualNarrationTurnIdentity {
  return { contextId: identity.contextId, generation: identity.contextGeneration, turnToken: identity.turnToken };
}

export function sameVisualTurn(left: VisualNarrationTurnIdentity, right: VisualNarrationTurnIdentity): boolean {
  return left.contextId === right.contextId && left.generation === right.generation && left.turnToken === right.turnToken;
}

export interface VisualNarrationSpeechMarker {
  readonly identity: VisualNarrationSegmentIdentity;
  readonly sentenceIndex: number;
}

export interface QueuedSpeechReply {
  readonly contextID: string;
  readonly text: string;
  readonly timerID: string;
  readonly speechID: string;
  readonly inputID?: string;
  readonly displaySource: DisplaySource;
  readonly visualNarrationMarker?: VisualNarrationSpeechMarker;
  /**
   * What the bubble shows when this sentence takes it over, instead of the narrated sentences alone: the final reply that arrived
   * while another reply was heard, or the text the bubble showed when another reply cut in. Clearing the queue drops it.
   */
  readonly takeoverText?: string;
  readonly leadingBreak: NarrationLeadingBreak;
}

/** `incremental`: spoken sentence by sentence; `finalReply`: shown now, the whole reply is spoken at the end; `silent`: never spoken. */
export type VisualNarrationPlaybackMode = "incremental" | "finalReply" | "silent";

export type ResolvedVisualNarrationVisual =
  | { readonly type: "point"; readonly target: PointerTarget }
  | { readonly type: "annotations"; readonly annotations: readonly AgentAnnotation[] };

export interface VisualNarrationSentence {
  readonly index: number;
  readonly text: string;
  readonly precedingNarrationWeight: number;
  readonly playbackMode: VisualNarrationPlaybackMode;
  readonly originSource?: QuickReplyOriginSource;
  readonly replyKind?: QuickReplyKind;
  readonly sessionID?: string;
}

export interface VisualNarrationSegment {
  readonly identity: VisualNarrationSegmentIdentity;
  readonly visual?: ResolvedVisualNarrationVisual;
  readonly sentences: readonly VisualNarrationSentence[];
  readonly committedText?: string;
  readonly expectedSentenceCount?: number;
}

/** `target`, `hover` and `step` are guide shapes; a `step` draws nothing. */
export type AnnotationShape = "rect" | "line" | "path" | "target" | "hover" | "step";
export type AnnotationOverlayMode = "replace" | "append" | "clear";

export type AnnotationPathCommand =
  | { readonly type: "move" | "line"; readonly to: Point }
  | { readonly type: "cubic"; readonly to: Point; readonly control1: Point; readonly control2: Point };

export interface SampleColor {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
}

/** `PickyReplaceTextStyle`: the look of the original text under a translation. */
export interface ReplaceTextStyle {
  readonly background: SampleColor;
  readonly foreground: SampleColor;
  readonly fontSize: number;
  readonly isSemibold: boolean;
  readonly lineCount: number;
  readonly linePitch?: number;
  readonly isCentered: boolean;
  readonly leadingRoom: number;
  readonly trailingRoom: number;
}

export type ReplaceTextAppearance = { readonly type: "pending" } | { readonly type: "sampled"; readonly style: ReplaceTextStyle } | { readonly type: "unavailable" };

export interface AnnotationVisualStyle {
  readonly palette: "signalYellow" | "actionBlue";
  readonly keyline: "light" | "dark";
}

/** A drawing resolved to display points. The machine reads its id, shape and geometry; the rest is for the page that draws it. */
export interface AgentAnnotation {
  readonly id: string;
  readonly shape: AnnotationShape;
  readonly displayFrame: Rect;
  readonly point?: Point;
  readonly endPoint?: Point;
  readonly rect?: Rect;
  readonly pathCommands?: readonly AnnotationPathCommand[];
  readonly spotlight: boolean;
  readonly label?: string;
  readonly step?: string;
  readonly text?: string;
  readonly replaceText?: string;
  readonly replaceAppearance?: ReplaceTextAppearance;
  readonly visualStyle: AnnotationVisualStyle;
}

export interface PendingAgentAnnotation {
  /** A timer token, not the drawing's id, so an old timer cannot reveal a later replacement. */
  readonly id: string;
  readonly annotation: AgentAnnotation;
  readonly precedingNarrationWeight: number;
  readonly silentTurnSequence: number;
}

export interface AnnotationSceneIdentity {
  readonly contextID: string;
  readonly generation: number;
  readonly token: string;
}

export function sameScene(left: AnnotationSceneIdentity | undefined, right: AnnotationSceneIdentity | undefined): boolean {
  if (!left || !right) return left === right;
  return left.contextID === right.contextID && left.generation === right.generation && left.token === right.token;
}

export type AnnotationScenePhase = "inactive" | "validating" | "visible" | "suspended";
export type AnnotationSceneMismatchReason = "application" | "window" | "scroll" | "display" | "visual" | "validationTimeout";

export function presentsAnnotations(phase: AnnotationScenePhase): boolean {
  return phase === "inactive" || phase === "visible";
}

export interface PendingAgentRequest {
  readonly inputID?: string;
  readonly contextID?: string;
}

export interface InteractionState {
  readonly input: InputPhase;
  readonly output: OutputPhase;
  readonly pointer: PointerPhase;
  /** Drawing visits still to make, first come first served. The next starts only when the active flight reports its end. */
  readonly pendingAnnotationPointerTargets: readonly PointerTarget[];
  readonly activeAnnotationPointerID?: string;
  readonly activeAnnotationPointerReturnsToCursor: boolean;
  /** The turn may still add drawings, so its last visit parks instead of returning. */
  readonly annotationPointerTurnActive: boolean;
  readonly annotationPointerIsParked: boolean;
  readonly activeAnnotationPointerParksAtTarget: boolean;
  /** Kept while the captured scene is away; the projection hides them until it is back. */
  readonly agentAnnotations: readonly AgentAnnotation[];
  readonly annotationSceneIdentity?: AnnotationSceneIdentity;
  readonly annotationScenePhase: AnnotationScenePhase;
  /** Off once narration has ended: the next mismatch then clears the drawings for good. */
  readonly annotationSceneRecoveryAllowed: boolean;
  readonly agentAnnotationsDismissible: boolean;
  readonly overlay: OverlayPhase;
  readonly pendingTextInputs: ReadonlyMap<string, TextInputState>;
  readonly pendingVoiceInputs: ReadonlyMap<string, VoiceInputState>;
  readonly contextOwnership: ReadonlyMap<string, ContextOwner>;
  readonly queuedSpeechReplies: readonly QueuedSpeechReply[];
  /** The narrated text shown so far, independent of playback. */
  readonly streamedResponseContextID?: string;
  readonly streamedResponseText?: string;
  /** Contexts whose voice cannot play sentences, so the final reply is spoken whole. */
  readonly finalNarrationSpeechContextIDs: ReadonlySet<string>;
  readonly visualNarrationSegments: ReadonlyMap<string, VisualNarrationSegment>;
  readonly visualNarrationOrder: readonly string[];
  /** The only visual turn that may change segments. Ended turns move to the bounded list below, so late events draw nothing. */
  readonly activeVisualNarrationTurnIdentity?: VisualNarrationTurnIdentity;
  readonly invalidatedVisualNarrationTurnIdentities: readonly VisualNarrationTurnIdentity[];
  readonly activeVisualNarrationIdentity?: VisualNarrationSegmentIdentity;
  readonly activeVisualNarrationSentenceCount: number;
  readonly visualNarrationSpeechMarkers: ReadonlyMap<string, VisualNarrationSpeechMarker>;
  /** Plain sentences after a drawing step: the step's caption leaves when exactly this utterance starts. */
  readonly visualNarrationClearSpeechIDs: ReadonlySet<string>;
  readonly pendingVisualOnlyNarrationIdentities: readonly VisualNarrationSegmentIdentity[];
  /** Contexts whose sentences entered the speech queue, so the final reply is not spoken again. */
  readonly streamedNarrationContextIDs: ReadonlySet<string>;
  /** Drawings waiting for the narration to reach them. */
  readonly pendingAgentAnnotations: readonly PendingAgentAnnotation[];
  /** Fired reveal timers, held until every earlier drawing is due too. */
  readonly dueAgentAnnotationIDs: ReadonlySet<string>;
  readonly annotationNarrationWeight: number;
  /** When the turn's first speech started. Reveal times count from here. */
  readonly annotationSpeechAnchor?: number;
  readonly annotationTurnSettled: boolean;
  readonly annotationArrivalSequence: number;
  readonly lastDisplayMessage?: DisplayMessage;
  /** The request behind each accepted session, so a session that ends without a reply still releases the cursor. */
  readonly pendingAgentRequestsBySession: ReadonlyMap<string, PendingAgentRequest>;
  /** Contexts whose reply the user closed, oldest first and bounded. Their reply events present nothing. */
  readonly dismissedReplyContextIDs: readonly string[];
}

export const INITIAL_INTERACTION_STATE: InteractionState = {
  input: { type: "idle" },
  output: { type: "idle" },
  pointer: { type: "idle" },
  pendingAnnotationPointerTargets: [],
  activeAnnotationPointerReturnsToCursor: true,
  annotationPointerTurnActive: false,
  annotationPointerIsParked: false,
  activeAnnotationPointerParksAtTarget: false,
  agentAnnotations: [],
  annotationScenePhase: "inactive",
  annotationSceneRecoveryAllowed: false,
  agentAnnotationsDismissible: false,
  overlay: { type: "hidden" },
  pendingTextInputs: new Map(),
  pendingVoiceInputs: new Map(),
  contextOwnership: new Map(),
  queuedSpeechReplies: [],
  finalNarrationSpeechContextIDs: new Set(),
  visualNarrationSegments: new Map(),
  visualNarrationOrder: [],
  invalidatedVisualNarrationTurnIdentities: [],
  activeVisualNarrationSentenceCount: 0,
  visualNarrationSpeechMarkers: new Map(),
  visualNarrationClearSpeechIDs: new Set(),
  pendingVisualOnlyNarrationIdentities: [],
  streamedNarrationContextIDs: new Set(),
  pendingAgentAnnotations: [],
  dueAgentAnnotationIDs: new Set(),
  annotationNarrationWeight: 0,
  annotationTurnSettled: false,
  annotationArrivalSequence: 0,
  pendingAgentRequestsBySession: new Map(),
  dismissedReplyContextIDs: [],
};

export function pointerTargetOf(phase: PointerPhase): PointerTarget | undefined {
  return phase.type === "idle" ? undefined : phase.target;
}

/** A device control run owns the mascot: drawings still appear, but no visit starts. */
export function deviceControlHoldsPointer(state: InteractionState): boolean {
  return pointerTargetOf(state.pointer)?.source === "deviceControl";
}

export function hasActiveVoiceInput(state: InteractionState): boolean {
  return voiceInputID(state.input) !== undefined;
}

export function voiceInputID(input: InputPhase): string | undefined {
  return input.type === "idle" || input.type === "textSubmitting" ? undefined : input.inputID;
}

/** A guide step has nothing on screen to watch or to dismiss. */
export function drawsOnScreen(annotation: AgentAnnotation): boolean {
  return annotation.shape !== "step";
}
