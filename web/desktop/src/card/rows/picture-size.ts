/** How large a picture is drawn in the conversation, before it is there. */
import { hudTokens } from "../../tokens";

export interface Size { width: number; height: number }

const { maxWidth, maxHeight, minSide } = hudTokens.toolImageLayout;

/** `PickyToolImageLayout.displaySize`: screens and screenshots have two pixels to a point; never enlarged, and never too small to press. */
export function toolImageSize({ width, height }: Size): Size {
  const scale = Math.min(1, maxWidth / (width / 2), maxHeight / (height / 2));
  return { width: Math.max(minSide, Math.round((width / 2) * scale)), height: Math.max(minSide, Math.round((height / 2) * scale)) };
}

const SINGLE_WIDTH = 132;
const TALLEST = 120;
const LOWEST = 32;

/** `PickyScreenContextThumbnailsView`: narrower when there are several, cut when it is taller than a thumbnail may be. */
export function screenshotSize({ width, height }: Size, count: number): Size {
  const shown = count > 1 ? Math.round(SINGLE_WIDTH * 0.78) : SINGLE_WIDTH;
  return { width: shown, height: Math.max(LOWEST, Math.min(TALLEST, Math.round((shown * height) / width))) };
}
