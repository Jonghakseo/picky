/**
 * Sizes of conversation images, so a lazily loaded image takes its place before its bytes arrive.
 *
 * Mac screenshots carry their pixel size in the journal. A tool image does not, so its size is remembered here once it
 * has loaded (for the page's life, a bounded number of images): reopening a room then draws every image it already
 * showed at its final height. An image never seen before shows a placeholder of the HUD's sample proportions until it
 * loads, and `image-hold.ts` keeps the reader's place when it then takes its own size.
 */
export interface ImageBox {
  width: number;
  height: number;
}

const MAX_REMEMBERED = 300;
const remembered = new Map<string, ImageBox>();

/** The declared size when the journal has one, else the size this page saw the image load at. */
export function knownImageBox(src: string, declared?: { width?: number; height?: number }): ImageBox | undefined {
  if (declared?.width && declared.height) return { width: declared.width, height: declared.height };
  return remembered.get(src);
}

/** `PickyToolImageLayout` (PickyToolImageBubbleView.swift): the largest box, and the smallest side that is still easy to tap. */
const TOOL_IMAGE_MAX_WIDTH = 280;
const TOOL_IMAGE_MAX_HEIGHT = 220;
const TOOL_IMAGE_MIN_SIDE = 48;

/** `PickyToolImageLayout.displaySize`: a 2x image at point size, fitted into the largest box without enlarging it. */
export function toolImageDisplaySize(pixels: ImageBox): ImageBox {
  const width = pixels.width / 2;
  const height = pixels.height / 2;
  const scale = Math.min(1, TOOL_IMAGE_MAX_WIDTH / width, TOOL_IMAGE_MAX_HEIGHT / height);
  return {
    width: Math.max(TOOL_IMAGE_MIN_SIDE, Math.round(width * scale)),
    height: Math.max(TOOL_IMAGE_MIN_SIDE, Math.round(height * scale)),
  };
}

export function rememberImageBox(src: string, image: { naturalWidth: number; naturalHeight: number }): void {
  if (image.naturalWidth <= 0 || image.naturalHeight <= 0) return;
  remembered.delete(src);
  remembered.set(src, { width: image.naturalWidth, height: image.naturalHeight });
  if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value as string);
}
