/**
 * Values of the overlay that the generated tokens (`src/styles`, `src/desktop/tokens`) do not carry yet, each with its Swift source.
 * Swift's shadow radius is half of a CSS blur; these are CSS blurs.
 */

/** `PickyCursorStyle` in Picky/Overlay/BlueCursorView.swift. */
export const MASCOT = {
  colors: { idle: "#3380FF", listening: "#F0B440", processing: "#FFB224", responding: "#3380FF" },
  /** `.animation(.easeInOut(duration: 0.45), value: voiceState)`. */
  moodSeconds: 0.45,
  frame: 39,
  size: 25,
  glowSize: 14,
  glowOpacity: 0.3,
  glowBlur: 0.3,
  glowScale: 1.18,
  highlightOpacity: 0.12,
  highlightOffset: -0.4,
  shadowOpacity: 0.6,
  shadowBlur: 8,
  /** Of blur for each unit the mascot is larger than itself. */
  shadowFlightBlur: 90,
  /** `PickleTargetCursorMascotView.targetIcon`. */
  pickleSize: 21.5,
  pickleGlowSize: 18.5,
  pickleGlowBlur: 1.8,
  pickleGlowScale: 1.26,
} as const;

/** Seconds, from Picky/Overlay/BlueCursorView.swift unless named otherwise. */
export const TIMES = {
  /** `triggerShakeReaction`. */
  startled: 1.35,
  /** `PickyPointerOverlayResolver.defaultDuration`. */
  pointing: 1,
  /** `DS.Animation.fast`. */
  labelFade: 0.15,
  /** `streamNavigationBubbleCharacter`. */
  shortestCharacter: 0.03,
  longestCharacter: 0.06,
  promptBubble: 0.2,
  /** `PickyRoughStrokeView`: `DS.Animation.slow`. */
  strokes: 0.4,
  /** `CursorWaitingIndicatorView`. */
  dotHalfPeriod: 0.58,
  dotStagger: 0.13,
  /** `PickyInkOverlayView`. */
  inkFeedback: 0.42,
  inkTrail: 0.45,
  /** `PickyMainActivityChipView`: `pickyRepeatingPulse(halfPeriod:)` and `PickyMainActivityElapsedTime.threshold`. */
  activityPulse: 0.75,
  activityElapsedAfter: 10,
  /** `PickyGuidePillProgressDots`. */
  guideDot: 0.3,
  /** `PickyMainCancelPillPolicy`. */
  escapeWindow: 0.8,
  stopConfirmation: 1.2,
} as const;

/** `PickyInkCaptureController` and `PickyInkMarkKind`. */
export const INK = { minimumStep: 3, width: 8, opacity: 0.34, dotScale: 2.5, trailStep: 1.5 } as const;

/** `PickyCursorResponseBubbleLayout.Metrics`, `PickyMarkdownRhythm.lineHeightMultiple`, `PickyMarkdownBlockSpacing.bubble`. */
export const REPLY = { maxLines: 8, referenceSize: 11, textWidth: 302, paddingX: 10, paddingY: 7, headerStep: 2, lineHeight: 1.3, paragraphGap: 10, bodySize: 13 } as const;

/** `VoicePromptCursorBubbleView`. */
export const PROMPT = { size: 11, weight: 600, measuredWeight: 500, maxWidth: 282, maxLines: 4 } as const;

/** Seconds in and out. What is not listed comes and goes at once. */
export const FADES = {
  /** The mascot, its bubbles and the drawings together: `OverlayWindowManager.fadeOutAndHideOverlay`. */
  overlay: { in: 0, out: 0.4 },
  /** `BlueCursorView`: `.animation(.easeInOut(duration: 0.3), value: showsCaptureContextBorder)`. */
  captureBorder: { in: 0.3, out: 0.3 },
  /** `PickyMainCancelPillPanelManager.dismiss`. */
  stopPill: { in: 0, out: 0.25 },
  /** `PickyGuideStepPillPanelManager`. */
  guidePill: { in: 0.15, out: 0.2 },
} as const;
