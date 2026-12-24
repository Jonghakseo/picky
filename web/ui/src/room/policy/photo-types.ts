/**
 * Camera formats the phone shrinks before sending (upload-image.ts): no transparency to keep, and the size gain is large.
 * Its own module so the service worker can read it (share-target.ts) without the canvas code.
 */
const PHOTO_TYPES = new Set(["image/jpeg", "image/jpg", "image/pjpeg", "image/heic", "image/heif"]);

export function isShrinkablePhoto(mime: string): boolean {
  return PHOTO_TYPES.has(mime.toLowerCase());
}
