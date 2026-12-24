/** What is up beside the pointer, and which windows other apps may capture: the conditions of `BlueCursorView`'s body. */
import type { CursorVoiceState } from "@picky/client-core/interaction/voice-machine";
import type { OverlayState } from "@picky/client-core/voice/overlay-state";
import { MASCOT_GAP, POINTER_GAP } from "../geometry/placement";
import type { Size } from "../geometry/rect";
import type { CompanionState } from "./companion";

export interface CompanionPreferences {
  /** "Show Picky Cursor". */
  readonly showsMascot: boolean;
  /** "Recognized speech text" and "Main agent reply text". */
  readonly showsPrompt: boolean;
  readonly showsReply: boolean;
}

/** What the surfaces beside the pointer depend on besides the turn. One display's view. */
export interface CompanionSurroundings {
  readonly isPointerHere: boolean;
  /** Off in full-screen video, games and while typing hides it. */
  readonly isPointerVisible: boolean;
  readonly isQuickInputOpen: boolean;
  readonly isInkActive: boolean;
  /** A Pickle is armed to take the next input. */
  readonly hasInputTarget: boolean;
  /** The mascot flies or points on another display. */
  readonly isPointingElsewhere: boolean;
  /** A device control run keeps the mascot on an element. */
  readonly isHeldByDevice: boolean;
  /** Picky's question panel is on this display. */
  readonly hasQuestionPanel: boolean;
  readonly hasActivity: boolean;
  readonly hasPendingQuestion: boolean;
  /** The words of a drawing step are read before its card has any text. */
  readonly isNarratingWithoutText: boolean;
  /** Reply text is in the card while its sentences still arrive. */
  readonly isReplyStreaming: boolean;
}

export interface CompanionVisibility {
  readonly mascot: boolean;
  readonly prompt: boolean;
  readonly reply: boolean;
  readonly activity: boolean;
  /** The three dots that stand in for a hidden mascot while an answer is due. */
  readonly dots: boolean;
}

export function companionVisibility(
  turn: Pick<OverlayState, "isVisible" | "cursor" | "prompt" | "bubble"> & { readonly isWaiting: boolean },
  mode: CompanionState["mode"],
  preferences: CompanionPreferences,
  around: CompanionSurroundings,
): CompanionVisibility {
  if (!turn.isVisible) return { mascot: false, prompt: false, reply: false, activity: false, dots: false };
  const { isPointerHere, isPointerVisible, isQuickInputOpen, isInkActive, isReplyStreaming } = around;
  const isFollowing = mode === "following";
  const isBeside = isPointerHere && !isQuickInputOpen;
  const isWanted = preferences.showsMascot || isInkActive || around.hasInputTarget || around.isHeldByDevice;
  return {
    mascot: isWanted && !isQuickInputOpen && (!isFollowing || (!around.isPointingElsewhere && isPointerVisible && isPointerHere)),
    prompt: isBeside && preferences.showsPrompt && !isReplyStreaming && turn.prompt !== null,
    reply: isBeside && preferences.showsReply && (turn.cursor === "responding" || isReplyStreaming) && (isReplyStreaming || !around.isNarratingWithoutText) && Boolean(turn.bubble?.text),
    activity: isPointerHere && !around.hasQuestionPanel && (around.hasActivity || around.hasPendingQuestion),
    dots: isBeside && !preferences.showsMascot && turn.isWaiting && isPointerVisible && isFollowing && !isInkActive,
  };
}

/** Without a mascot the bubbles hang on the pointer itself. */
export function hangsOnPointer(mode: CompanionState["mode"], { showsMascot }: CompanionPreferences, { isInkActive, hasInputTarget }: CompanionSurroundings): boolean {
  return !showsMascot && mode === "following" && !isInkActive && !hasInputTarget;
}

export function bubbleGap(isOnPointer: boolean): Size {
  return isOnPointer ? POINTER_GAP : MASCOT_GAP;
}

export function canStartle(cursor: CursorVoiceState, { showsMascot }: CompanionPreferences, { isPointerHere, isQuickInputOpen, isInkActive }: CompanionSurroundings): boolean {
  return showsMascot && cursor === "idle" && isPointerHere && !isQuickInputOpen && !isInkActive;
}

/** `PickyMainCancelPillPolicy.shouldPresent`: a window of Picky's that owns the keyboard uses Escape itself. */
export function showsStopPill(isTurnInFlight: boolean, ownsKeyboard: boolean): boolean {
  return isTurnInFlight && !ownsKeyboard;
}

export type OverlaySurface = "companion" | "bubbles" | "captureBorder" | "ink" | "drawings" | "stopPill" | "guidePill" | "capturePill" | "dismissControl" | "questionPanel" | "quickInput";

export interface CaptureRule {
  /** Whether other apps' screenshots, recordings and screen sharing have it. `setting`: "Show overlay in recordings and sharing", off by default. */
  readonly others: "always" | "setting";
  /** Picky's own screenshots for the model never have any of these, whatever the setting. */
  readonly picky: "never";
}

/** Drawings answer "show me", so they belong in what the user captures. `PickyOverlayScreenRecordingPolicy`, `PickyAgentAnnotationPanel`. */
export const CAPTURE_RULES: Readonly<Record<OverlaySurface, CaptureRule>> = {
  companion: { others: "setting", picky: "never" },
  bubbles: { others: "setting", picky: "never" },
  captureBorder: { others: "setting", picky: "never" },
  ink: { others: "setting", picky: "never" },
  drawings: { others: "always", picky: "never" },
  stopPill: { others: "setting", picky: "never" },
  guidePill: { others: "setting", picky: "never" },
  capturePill: { others: "setting", picky: "never" },
  dismissControl: { others: "setting", picky: "never" },
  questionPanel: { others: "setting", picky: "never" },
  // `QuickInputKeyablePanel` keeps the default sharing type.
  quickInput: { others: "always", picky: "never" },
};

export function othersCapture(surface: OverlaySurface, showsOverlayInRecordings: boolean): boolean {
  return CAPTURE_RULES[surface].others === "always" || showsOverlayInRecordings;
}
