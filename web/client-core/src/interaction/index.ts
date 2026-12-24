/**
 * The machines that decide what a turn shows and says, ported from `Picky/Interaction/` and proven against it
 * (`contracts/voice/README.md`). Pure: no DOM, no Node, no clock and no timers. Times are seconds on one clock of the caller, timers
 * go out as effects and come back as events, ids are opaque strings, and points are global desktop points with y growing upward
 * (geometry.ts).
 *
 * | Swift | here |
 * |---|---|
 * | `PickyInteractionState` and its phases, `PickyContextOwner`, `PickyAgentAnnotation`, `PickyPointerTarget` | interaction-state.ts |
 * | `PickyInteractionEvent`, `Envelope`, `Correlation`, `Effect`, `JournalRecord` | interaction-event.ts |
 * | `PickyInteractionReducer` | interaction-reducer.ts, with input-, reply- and pointer-reducer.ts, speech-queue.ts |
 * | `PickyInteractionAnnotationReducer`, `PickyAnnotationPointerTarget` | annotation-reducer.ts |
 * | `PickyInteractionVisualNarrationReducer` | visual-narration-reducer.ts |
 * | `PickyInteractionReducing` (one pass) | reduction.ts |
 * | `PickyInteractionProjection`, `PickyResponseReadingPosition` | interaction-projection.ts |
 * | `PickyInteractionRuntime`, `PickyInteractionCoordinator` | interaction-coordinator.ts, for a caller without the composed turn |
 * | `PickyInteractionTimerScheduler` | none: the embedder runs the timers of the effects |
 * | `PickyVoiceInteractionMachine`, `CompanionVoicePresentationState` | voice-machine.ts |
 * | `PickyCursorVoiceStatePolicy`, `PickyQuickReplyTTSDeduplicator`, `CompanionVoicePromptBubbleState.displayText` | cursor-voice-policy.ts |
 * | `PickyNarrationPaceModel` | narration-pace.ts |
 * | `sanitizedTextForSpeech`, Foundation's inline Markdown | speech-text.ts, inline-markdown.ts |
 * | `PickyGuideSessionMachine`, `PickyGuideFollowUpComposer`, `PickyGuidePillPresentation` | guide-session.ts |
 * | `PickyGuideScreenSettleTracker` | guide-screen-settle.ts |
 * | `PickyAnnotationSceneVisualPolicy`, `StabilityTracker`, `PollingPolicy`, `Fingerprint` | annotation-scene-policy.ts |
 * | `PickyAnnotationPathGeometry`, `PickyGuideTargetGeometry` | geometry.ts |
 * | the wiring in `CompanionManager` and its extensions | turn-composition.ts, turn-inputs.ts, turn-effects.ts, turn-state.ts |
 *
 * `scenario/` plays and generates the proofs; no client code needs it.
 */
export { evaluateScene, ignoringPickyChrome, NO_SCENE_SAMPLES, observeSceneStability, sceneFingerprint, scenePollingDelay } from "./annotation-scene-policy";
export { promptBubbleDisplayText } from "./cursor-voice-policy";
export { INITIAL_GUIDE_SETTLE_STATE, observeGuideSettle } from "./guide-screen-settle";
export { firstGuideTarget, guideFollowUpInstruction, guidePillOf, INITIAL_GUIDE_STATE, leavesDrawing, nextGuideWakeup, reduceGuide, watchedGuideTarget } from "./guide-session";
export { normalizedOriginSource, normalizedReplyKind } from "./interaction-event";
export { composeTurn, viewTurn } from "./turn-composition";
export type { TurnEnvironment, TurnTransition, TurnView } from "./turn-composition";
export { initialTurnState } from "./turn-state";
export type { ArmedTarget, TurnContext, TurnEffect, TurnInput, TurnNotice, TurnState, TurnTimer } from "./turn-state";
