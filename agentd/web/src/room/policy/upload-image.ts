/**
 * Shrinking a photo before it leaves the phone (docs/remote-pwa-implementation.md 4, "Uploads").
 *
 * A phone camera's photo is 12 to 50 megapixels and 3 to 15 MB, sent over a cellular link and a tunnel for an agent
 * that reads it at far less. A JPEG or HEIC photo whose long side is over `UPLOAD_MAX_EDGE` is drawn smaller and
 * encoded again as JPEG. Everything else goes as it is: a small image, a PNG (screenshots, where JPEG blurs text and
 * loses transparency), a GIF (animation), SVG, WebP (may carry transparency), and any file the browser cannot decode
 * or draw. Encoding again drops the photo's metadata, its location (EXIF GPS) included; the picture keeps its
 * orientation because it is drawn upright. If the smaller copy is not actually smaller, or anything fails, the original
 * goes. There is no "send original" choice.
 */

/** Long side, in pixels, above which a photo is shrunk: more than a model reads, still sharp on a phone screen. */
export const UPLOAD_MAX_EDGE = 2048;
export const UPLOAD_JPEG_QUALITY = 0.85;

/** Camera formats: no transparency to keep, and the size gain is large. */
const PHOTO_TYPES = new Set(["image/jpeg", "image/jpg", "image/pjpeg", "image/heic", "image/heif"]);

export function isShrinkablePhoto(mime: string): boolean {
  return PHOTO_TYPES.has(mime.toLowerCase());
}

export type UploadImagePlan =
  | { kind: "keep"; reason: "notPhoto" | "small" }
  | { kind: "shrink"; width: number; height: number; mime: "image/jpeg"; quality: number };

export function planUploadImage(image: { mime: string; width: number; height: number }): UploadImagePlan {
  if (!isShrinkablePhoto(image.mime)) return { kind: "keep", reason: "notPhoto" };
  const longest = Math.max(image.width, image.height);
  if (longest <= UPLOAD_MAX_EDGE) return { kind: "keep", reason: "small" };
  const scale = UPLOAD_MAX_EDGE / longest;
  return {
    kind: "shrink",
    width: Math.max(1, Math.round(image.width * scale)),
    height: Math.max(1, Math.round(image.height * scale)),
    mime: "image/jpeg",
    quality: UPLOAD_JPEG_QUALITY,
  };
}

/** The name the shrunk copy goes under: same name, `.jpg`, since that is what it now is. */
export function shrunkFileName(name: string): string {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  return `${base || "photo"}.jpg`;
}

export interface DecodedImage {
  width: number;
  height: number;
  close(): void;
}

/** What the browser does: decode upright, draw at a size, encode. Replaced by fakes in tests. */
export interface ImageCodec {
  decode(file: Blob): Promise<DecodedImage>;
  encode(image: DecodedImage, plan: Extract<UploadImagePlan, { kind: "shrink" }>): Promise<Blob | null>;
}

export interface PreparedUpload {
  blob: Blob;
  name: string;
  /** True when the phone sends a smaller copy instead of the original. */
  shrunk: boolean;
}

export async function prepareUploadImage(file: Blob, name: string, codec: ImageCodec | undefined): Promise<PreparedUpload> {
  const original: PreparedUpload = { blob: file, name, shrunk: false };
  // Nothing to decode for a file that is never shrunk.
  if (!codec || !isShrinkablePhoto(file.type)) return original;
  let image: DecodedImage | undefined;
  try {
    image = await codec.decode(file);
    const plan = planUploadImage({ mime: file.type, width: image.width, height: image.height });
    if (plan.kind === "keep") return original;
    const smaller = await codec.encode(image, plan);
    if (!smaller || smaller.size === 0 || smaller.size >= file.size) return original;
    return { blob: smaller, name: shrunkFileName(name), shrunk: true };
  } catch {
    return original;
  } finally {
    image?.close();
  }
}

/**
 * The browser's codec, or undefined where it cannot shrink (no `createImageBitmap`, no canvas). `imageOrientation:
 * "from-image"` draws the photo the way it was taken, since the new file has no orientation tag.
 */
export function browserImageCodec(): ImageCodec | undefined {
  if (typeof createImageBitmap !== "function") return undefined;
  const canOffscreen = typeof OffscreenCanvas === "function";
  if (!canOffscreen && typeof document === "undefined") return undefined;
  return {
    async decode(file) {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    },
    async encode(image, plan) {
      const bitmap = image as ImageBitmap;
      if (canOffscreen) {
        const canvas = new OffscreenCanvas(plan.width, plan.height);
        const context = canvas.getContext("2d");
        if (!context || typeof canvas.convertToBlob !== "function") return null;
        context.imageSmoothingQuality = "high";
        context.drawImage(bitmap, 0, 0, plan.width, plan.height);
        return await canvas.convertToBlob({ type: plan.mime, quality: plan.quality });
      }
      const canvas = document.createElement("canvas");
      canvas.width = plan.width;
      canvas.height = plan.height;
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, plan.width, plan.height);
      return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, plan.mime, plan.quality));
    },
  };
}
