/** What an image file says of itself before its picture is decoded: size, orientation and color profile. */
import { crc32, deflateSync } from "node:zlib";

export interface ImageHeader {
  width: number;
  height: number;
  /** EXIF's 1 to 8: how the stored picture has to be turned to be upright. */
  orientation: number;
  /** An RGB color profile as a PNG keeps it (the data of an `iCCP` chunk). */
  profile?: Buffer;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Undefined for anything but a readable PNG, JPEG, TIFF or GIF. */
export function readImageHeader(data: Buffer): ImageHeader | undefined {
  try {
    const header = data.subarray(0, 8).equals(PNG_SIGNATURE) ? readPng(data)
      : data.readUInt16BE(0) === 0xffd8 ? readJpeg(data)
        : /^GIF8[79]a/.test(data.toString("latin1", 0, 6)) ? { width: data.readUInt16LE(6), height: data.readUInt16LE(8), orientation: 1 }
          : readTiff(data);
    return header && header.width > 0 && header.height > 0 ? header : undefined;
  } catch {
    // It ends before what it announces.
    return undefined;
  }
}

function pngChunks(data: Buffer): { type: string; body: Buffer }[] {
  const chunks: { type: string; body: Buffer }[] = [];
  for (let at = PNG_SIGNATURE.length; at + 8 <= data.length;) {
    const length = data.readUInt32BE(at);
    chunks.push({ type: data.toString("latin1", at + 4, at + 8), body: data.subarray(at + 8, at + 8 + length) });
    at += length + 12;
  }
  return chunks;
}

function readPng(data: Buffer): ImageHeader | undefined {
  const chunks = pngChunks(data);
  const body = (type: string): Buffer | undefined => chunks.find((chunk) => chunk.type === type)?.body;
  const size = body("IHDR");
  if (!size) return undefined;
  const [exif, profile] = [body("eXIf"), body("iCCP")];
  // A gray picture's profile does not fit the RGB copy.
  const isColor = (size[9]! & 2) !== 0;
  return { width: size.readUInt32BE(0), height: size.readUInt32BE(4), orientation: exif ? orientationOf(exif) : 1, ...(profile && isColor ? { profile } : {}) };
}

function readJpeg(data: Buffer): ImageHeader | undefined {
  let orientation = 1;
  const profileParts: Buffer[] = [];
  for (let at = 2; at + 4 <= data.length;) {
    if (data[at] !== 0xff) return undefined;
    const marker = data[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const body = data.subarray(at + 4, at + 2 + data.readUInt16BE(at + 2));
    if (marker === 0xe1 && body.toString("latin1", 0, 6) === "Exif\0\0") orientation = orientationOf(body.subarray(6));
    if (marker === 0xe2 && body.toString("latin1", 0, 12) === "ICC_PROFILE\0") profileParts[body[12]!] = body.subarray(14);
    // A start of frame; C4, C8 and CC are something else.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: body.readUInt16BE(3), height: body.readUInt16BE(1), orientation, ...profileOf(Buffer.concat(profileParts.filter(Boolean))) };
    }
    at += 4 + body.length;
  }
  return undefined;
}

const TIFF_TAGS = { width: 256, height: 257, orientation: 274, profile: 34_675 } as const;

/** The first directory of a TIFF, which is also how EXIF is written. */
function tiffTags(data: Buffer): Map<number, { value: number; bytes: Buffer }> | undefined {
  const order = data.toString("latin1", 0, 2);
  if (order !== "II" && order !== "MM") return undefined;
  const isLittle = order === "II";
  const u16 = (at: number): number => (isLittle ? data.readUInt16LE(at) : data.readUInt16BE(at));
  const u32 = (at: number): number => (isLittle ? data.readUInt32LE(at) : data.readUInt32BE(at));
  if (u16(2) !== 42) return undefined;
  const start = u32(4);
  const tags = new Map<number, { value: number; bytes: Buffer }>();
  for (let index = 0; index < u16(start); index += 1) {
    const at = start + 2 + index * 12;
    const [type, count] = [u16(at + 2), u32(at + 4)];
    tags.set(u16(at), { value: type === 3 ? u16(at + 8) : u32(at + 8), bytes: count > 4 ? data.subarray(u32(at + 8), u32(at + 8) + count) : data.subarray(at + 8, at + 8 + count) });
  }
  return tags;
}

function readTiff(data: Buffer): ImageHeader | undefined {
  const tags = tiffTags(data);
  const [width, height] = [tags?.get(TIFF_TAGS.width)?.value, tags?.get(TIFF_TAGS.height)?.value];
  if (!tags || width === undefined || height === undefined) return undefined;
  return { width, height, orientation: validOrientation(tags.get(TIFF_TAGS.orientation)?.value), ...profileOf(tags.get(TIFF_TAGS.profile)?.bytes) };
}

function orientationOf(exif: Buffer): number {
  try {
    return validOrientation(tiffTags(exif)?.get(TIFF_TAGS.orientation)?.value);
  } catch {
    return 1;
  }
}
const validOrientation = (value: number | undefined): number => (value !== undefined && value >= 1 && value <= 8 ? value : 1);

function profileOf(profile: Buffer | undefined): { profile?: Buffer } {
  if (!profile || profile.toString("latin1", 16, 20) !== "RGB ") return {};
  return { profile: Buffer.concat([Buffer.from("ICC Profile\0\0", "latin1"), deflateSync(profile)]) };
}

export interface Pixels {
  width: number;
  height: number;
  /** Red, green, blue, alpha, a byte each, not multiplied. */
  data: Uint8Array;
}

export function encodePng({ width, height, data }: Pixels, profile?: Buffer): Buffer {
  const chunk = (type: string, body: Buffer): Buffer => {
    const named = Buffer.concat([Buffer.from(type, "latin1"), body]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(body.length);
    sum.writeUInt32BE(crc32(named));
    return Buffer.concat([length, named, sum]);
  };
  const size = Buffer.alloc(13);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  // 8 bits, red green blue alpha.
  size.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) rows.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return Buffer.concat([PNG_SIGNATURE, chunk("IHDR", size), ...(profile ? [chunk("iCCP", profile)] : []), chunk("IDAT", deflateSync(rows, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** Whether a file is one the image library wrote, or could have: a whole PNG of at most `most` pixels on a side. */
export function isWholePng(data: Buffer, most: number): boolean {
  if (!data.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
  const header = readImageHeader(data);
  return header !== undefined && Math.max(header.width, header.height) <= most && pngChunks(data).at(-1)?.type === "IEND";
}
