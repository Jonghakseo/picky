/** Sizes of the reply bubble beside the cursor (`PickyCursorResponseBubbleLayout.Metrics`). They do not follow the app's font scale. */

export const BUBBLE_SIZES = ["small", "standard", "large", "extraLarge"] as const;
export type BubbleSize = (typeof BUBBLE_SIZES)[number];
const FONT_SIZE: Record<BubbleSize, number> = { small: 12, standard: 13, large: 15, extraLarge: 17 };
/** The bubble of 11 points that the others are scaled from. */
const REFERENCE = { fontSize: 11, textWidth: 302, horizontalPadding: 10, verticalPadding: 7 };
/** `PickyMarkdownInlineTextView.bubbleLineHeightMultiple`, `PickyMarkdownBlockSpacing.bubble.paragraph` at 13 points. */
const LINE_MULTIPLE = 1.3;
const PARAGRAPH = 10;

export function bubbleMetrics(size: BubbleSize) {
  const fontSize = FONT_SIZE[size];
  const scale = fontSize / REFERENCE.fontSize;
  const natural = Math.ceil(fontSize * 1.1934);
  const verticalPadding = Math.round(REFERENCE.verticalPadding * scale);
  return {
    fontSize, verticalPadding, horizontalPadding: Math.round(REFERENCE.horizontalPadding * scale), maxTextWidth: Math.round(REFERENCE.textWidth * scale),
    headerFontSize: fontSize - 2, headerSpacing: Math.round(verticalPadding / 2), lineHeight: natural * LINE_MULTIPLE,
    /** SwiftUI puts it between lines only, not above the first and under the last. */
    lineGap: natural * (LINE_MULTIPLE - 1), paragraphSpacing: (PARAGRAPH * fontSize) / 13,
  };
}

/** A blank line parts paragraphs; a single break stays inside one. */
export const bubbleParagraphs = (text: string): string[] => text.split(/\n\s*\n/).filter((part) => part.trim() !== "");
