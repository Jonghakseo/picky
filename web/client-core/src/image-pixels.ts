/** How large a picture is drawn, from the beginning of its file (`PickyToolImageLoader.readPixelSize`): its row then has its place before the picture is read. */
import { readImageSizeFromBuffer, type ImageSize } from "@src/domain/image-size";

/** What is read of a file for its kind and size. Behind a longer color profile the size stays unknown, and whoever draws it measures it. */
export const IMAGE_HEAD_BYTES = 64 * 1024;

export function imagePixels(head: Buffer): ImageSize | undefined {
  const size = readImageSizeFromBuffer(head) ?? gifSize(head) ?? webpSize(head);
  // A photo taken with the camera on its side is stored lying down.
  return size && jpegOrientation(head) >= 5 ? { width: size.height, height: size.width } : size;
}

function gifSize(head: Buffer): ImageSize | undefined {
  return head.length >= 10 && head.toString("latin1", 0, 4) === "GIF8" ? known(head.readUInt16LE(6), head.readUInt16LE(8)) : undefined;
}

function webpSize(head: Buffer): ImageSize | undefined {
  if (head.length < 30 || head.toString("latin1", 0, 4) !== "RIFF" || head.toString("latin1", 8, 12) !== "WEBP") return undefined;
  switch (head.toString("latin1", 12, 16)) {
    case "VP8X": return known(head.readUIntLE(24, 3) + 1, head.readUIntLE(27, 3) + 1);
    case "VP8L": { const bits = head.readUInt32LE(21); return known((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1); }
    case "VP8 ": return known(head.readUInt16LE(26) & 0x3fff, head.readUInt16LE(28) & 0x3fff);
    default: return undefined;
  }
}

const known = (width: number, height: number): ImageSize | undefined => (width > 0 && height > 0 ? { width, height } : undefined);

/** The EXIF orientation, 1 to 8; 5 and more turn the picture by a quarter. */
function jpegOrientation(head: Buffer): number {
  if (head.length < 4 || head.readUInt16BE(0) !== 0xffd8) return 1;
  for (let at = 2; at + 4 <= head.length && head[at] === 0xff;) {
    const [marker, length] = [head[at + 1]!, head.readUInt16BE(at + 2)];
    if (marker === 0xda || length < 2) return 1;
    if (marker === 0xe1 && head.toString("latin1", at + 4, at + 10) === "Exif\0\0") return exifOrientation(head.subarray(at + 10, at + 2 + length));
    at += 2 + length;
  }
  return 1;
}

function exifOrientation(tiff: Buffer): number {
  if (tiff.length < 8) return 1;
  const isLittle = tiff.toString("latin1", 0, 2) === "II";
  const short = (at: number): number => (at + 2 > tiff.length ? 0 : isLittle ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const first = isLittle ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  for (let entry = 0; entry < short(first); entry += 1) if (short(first + 2 + entry * 12) === 0x0112) return short(first + 2 + entry * 12 + 8) || 1;
  return 1;
}
