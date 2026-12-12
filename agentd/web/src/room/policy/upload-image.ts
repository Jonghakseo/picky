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
 *
 * A JPEG's size and orientation are read from its header first, so the browser can decode it straight at the target
 * size (`createImageBitmap`'s `resizeWidth`/`resizeHeight`): a 48-megapixel photo decoded whole needs about 190 MB, which
 * a phone may refuse. A HEIC, or a JPEG whose header this cannot read, is decoded whole as before; a browser that
 * ignores the resize options hands back the whole picture, which the canvas then draws smaller.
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

/**
 * Width and height of a JPEG as it is meant to be seen (EXIF orientations 5 to 8 turn it a quarter, swapping the two),
 * from its header: the first SOF marker and the APP1 Exif orientation. Undefined for anything else or a header this
 * cannot read.
 */
export function jpegDisplaySize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let orientation = 1;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return undefined;
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return undefined;
    const length = view.getUint16(offset + 2);
    const segment = offset + 4;
    if (length < 2 || segment + length - 2 > bytes.length) return undefined;
    if (marker === 0xe1) orientation = exifOrientation(view, segment, length - 2) ?? orientation;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame && length >= 7) {
      const height = view.getUint16(segment + 1);
      const width = view.getUint16(segment + 3);
      if (width === 0 || height === 0) return undefined;
      return orientation >= 5 && orientation <= 8 ? { width: height, height: width } : { width, height };
    }
    offset = segment + length - 2;
  }
  return undefined;
}

function exifOrientation(view: DataView, start: number, length: number): number | undefined {
  // "Exif\0\0", then a TIFF header: byte order, 42, offset of IFD0.
  if (length < 14 || view.getUint32(start) !== 0x45786966 || view.getUint16(start + 4) !== 0) return undefined;
  const tiff = start + 6;
  const little = view.getUint16(tiff) === 0x4949;
  const end = start + length;
  const read16 = (at: number) => view.getUint16(at, little);
  if (read16(tiff + 2) !== 42) return undefined;
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > end) return undefined;
  const entries = read16(ifd);
  for (let index = 0; index < entries; index += 1) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > end) return undefined;
    if (read16(entry) === 0x0112) return read16(entry + 8);
  }
  return undefined;
}

export interface DecodedImage {
  width: number;
  height: number;
  close(): void;
}

/** What the browser does: read the size, decode upright (at a size when given), draw at a size, encode. Replaced by fakes in tests. */
export interface ImageCodec {
  /** The upright size without decoding the picture, when the header tells it. */
  measure?(file: Blob): Promise<{ width: number; height: number } | undefined>;
  decode(file: Blob, size?: { width: number; height: number }): Promise<DecodedImage>;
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
    const measured = await codec.measure?.(file).catch(() => undefined);
    let plan: UploadImagePlan;
    if (measured) {
      plan = planUploadImage({ mime: file.type, ...measured });
      if (plan.kind === "keep") return original;
      image = await codec.decode(file, { width: plan.width, height: plan.height });
    } else {
      image = await codec.decode(file);
      plan = planUploadImage({ mime: file.type, width: image.width, height: image.height });
      if (plan.kind === "keep") return original;
    }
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
    async measure(file) {
      if (!/jpe?g/i.test(file.type)) return undefined;
      // The header and an Exif block fit well inside the first 256 KB.
      return jpegDisplaySize(new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()));
    },
    async decode(file, size) {
      return await createImageBitmap(file, {
        imageOrientation: "from-image",
        ...(size ? { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: "high" as const } : {}),
      });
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
