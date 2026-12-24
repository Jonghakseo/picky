/**
 * Sizes of the viewers that no generated token carries: most follow the font, which the Mac measures at run time. Each names
 * its Swift source in Picky/HUD/Review/. Named constants come from web/ui/src/desktop/tokens/.
 */
import { hudTokens } from "../../desktop/tokens/hud";

/** San Francisco's line box and the advance of SF Mono, as shares of the font size (measured with AppKit on macOS 27). */
const LINE_BOX = 1.177734375;
const MONO_ADVANCE = 0.6181640625;

/** `DS.Spacing`, as numbers: CSS has them as `--ds-space-*`. */
const [space1, space2, space4, space6, space8] = [4, 8, 16, 24, 32] as const;

const tokens = hudTokens.review;
/** `PickyComposerToolbarMetrics.controlSize`. */
export const CONTROL_SIZE = 28;

export interface ReviewMetrics {
  readonly fontScale: number;
  readonly codeSize: number;
  /** `PickyReviewMetrics.lineHeight`, `fileHeaderHeight`, `hunkHeight`, `noticeHeight`, `gapHeight`. */
  readonly line: number;
  readonly header: number;
  readonly hunk: number;
  readonly notice: number;
  readonly gap: number;
  /**
   * `numberColumnWidth`: five digits of SF Mono plus 8. The bundled code font is narrower; the Mac's width stays, so the code
   * starts where it does there.
   */
  readonly numberColumn: number;
  /** `PickyReviewDiffGutter.textX`, `PickyReviewSplitGutter.textX`, `PickyReviewFileGutter.textX`. */
  readonly unifiedText: number;
  readonly splitText: number;
  readonly fileText: number;
  /** `PickyReviewDraftCell.height`. */
  readonly draft: number;
}

/** `PickyReviewMetrics.markerWidth`, `trailingInset`, `commentCardMaxWidth`, `PickyReviewFileGutter.markerBarWidth`. */
export const MARKER_WIDTH = tokens.markerWidth;
export const TRAILING_INSET = tokens.trailingInset;
export const CARD_MAX_WIDTH = tokens.commentCardMaxWidth;
export const CHANGE_BAR = hudTokens.reviewFileGutter.markerBarWidth;

export function reviewMetrics(fontScale: number): ReviewMetrics {
  const [codeSize, metaSize] = [12 * fontScale, 10.5 * fontScale];
  const box = Math.ceil(codeSize * LINE_BOX);
  const line = box + space1 + 1;
  const header = box + space4 + 2;
  const numberColumn = 5 * metaSize * MONO_ADVANCE + space2;
  return {
    fontScale, codeSize, line, header,
    hunk: line + space1 - 1,
    notice: header + space1,
    gap: tokens.gapHeight,
    numberColumn,
    unifiedText: numberColumn * 2 + space1 + MARKER_WIDTH,
    splitText: numberColumn + space1 + MARKER_WIDTH,
    fileText: CHANGE_BAR + numberColumn + space1 + space1 + MARKER_WIDTH,
    draft: CONTROL_SIZE * 2 + Math.ceil(metaSize * LINE_BOX) + space8 + space6,
  };
}

/** `PickyReviewCardPlacement`: where a comment card or the editor sits in its row. */
export function cardFrame(at: { layout: "unified" | "split" | "file"; side: "old" | "new"; width: number }, metrics: ReviewMetrics): { x: number; width: number } {
  if (at.layout === "split") {
    const middle = Math.floor(at.width / 2);
    const [start, half] = at.side === "old" ? [0, middle] : [middle, at.width - middle];
    const inset = metrics.splitText - space2;
    return { x: start + inset, width: Math.max(160, Math.min(CARD_MAX_WIDTH, half - inset - TRAILING_INSET)) };
  }
  const x = (at.layout === "file" ? metrics.fileText : metrics.unifiedText) - space2;
  return { x, width: Math.max(280, Math.min(CARD_MAX_WIDTH, at.width - x - TRAILING_INSET)) };
}

/** `PickyReviewCommentLayout.height` without the text: a semibold label, the paddings, and the 8 points around the card. */
export function commentChrome(metrics: ReviewMetrics): number {
  return Math.ceil(metrics.codeSize * LINE_BOX) + 12 * 2 + space2 + space2;
}

export const cssVariables = (metrics: ReviewMetrics): Record<string, string> => ({
  "--rv-line": `${metrics.line}px`,
  "--rv-header": `${metrics.header}px`,
  "--rv-hunk": `${metrics.hunk}px`,
  "--rv-notice": `${metrics.notice}px`,
  "--rv-number": `${metrics.numberColumn}px`,
  "--rv-unified-text": `${metrics.unifiedText}px`,
  "--rv-split-text": `${metrics.splitText}px`,
  "--rv-file-text": `${metrics.fileText}px`,
});

