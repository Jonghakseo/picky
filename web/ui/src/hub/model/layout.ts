/** Widths that decide the Hub's layout (`PickyHubGridPolicy`, `PickyHubSettingsLayout`). */
import { hubTokens } from "../../desktop/tokens/hub";

const { layout, settingsLayout } = hubTokens;

/** The main column inside a page area of this width. */
export const contentWidth = (viewportWidth: number): number =>
  Math.max(0, Math.min(layout.contentMaxWidth, viewportWidth - layout.contentHorizontalPadding * 2));

/** Whether a settings row puts its control under the label. */
export const stacksRows = (width: number, fontScale: number): boolean => width < settingsLayout.stackedRowMinimumWidth * fontScale;

export interface ColumnOptions {
  maximum?: number;
  minimumCardWidth?: number;
  spacing?: number;
  /** For a fixed set of cards: fewer columns when they fill the same number of rows, so 4 cards are 2 + 2 and not 3 + 1. */
  itemCount?: number;
}

export function columnCount(width: number, { maximum = 3, minimumCardWidth = 0, spacing = 0, itemCount }: ColumnOptions = {}): number {
  const byWidth = width >= layout.threeColumnMinWidth ? 3 : width >= layout.twoColumnMinWidth ? 2 : 1;
  const fitting = minimumCardWidth > 0 ? Math.max(1, Math.floor((Math.max(0, width) + spacing) / (minimumCardWidth + spacing))) : byWidth;
  const widest = Math.max(1, Math.min(byWidth, maximum, fitting));
  if (itemCount === undefined || itemCount <= 0) return widest;
  return Math.ceil(itemCount / Math.ceil(itemCount / widest));
}
