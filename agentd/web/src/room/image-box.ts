/**
 * Sizes of conversation images, so a lazily loaded image takes its place before its bytes arrive.
 *
 * Mac screenshots carry their pixel size in the journal. A tool image does not, so its size is remembered here once it
 * has loaded (for the page's life, a bounded number of images): reopening a room then draws every image it already
 * showed at its final height, and the transcript does not jump as images below or above the view come in. An image
 * never seen before shows a placeholder of the HUD's sample proportions until it loads.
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

export function rememberImageBox(src: string, image: { naturalWidth: number; naturalHeight: number }): void {
  if (image.naturalWidth <= 0 || image.naturalHeight <= 0) return;
  remembered.delete(src);
  remembered.set(src, { width: image.naturalWidth, height: image.naturalHeight });
  if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value as string);
}
