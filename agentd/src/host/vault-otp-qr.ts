import { inflateSync } from "node:zlib";
import { parseVaultTotp, type VaultTotp, type VaultTotpProblem } from "./vault-totp.js";

/**
 * Reads the setup key out of a picture of a QR code (`PickyQRReader`): the PNG file Chrome makes of a tab while an agent registers a
 * one-time code. `noQr`: no QR code in it, or no picture this can open.
 */
export async function readVaultOtpQr(png: Uint8Array): Promise<VaultTotp | VaultTotpProblem | "noQr"> {
  const picture = decodePng(png);
  if (!picture) return "noQr";
  // Loaded for the rare registration only.
  // Read as `unknown` first: whether the types show the inner default depends on who compiles this file.
  const { default: loaded }: { default: unknown } = await import("jsqr");
  const { default: scan } = loaded as { default: (data: Uint8ClampedArray, width: number, height: number) => { data: string } | null };
  // A whole tab on a dense screen holds millions of pixels, and the scan holds the Host up: a smaller copy is tried first.
  for (let shrink = Math.ceil(Math.max(picture.width, picture.height) / FIRST_SCAN_SIDE); shrink >= 1; shrink = Math.floor(shrink / 2)) {
    const { data, width, height } = shrunk(picture, shrink);
    const text = scan(data, width, height)?.data;
    // A word that happens to be Base32 in some other QR code is no key.
    if (text) return text.toLowerCase().startsWith("otpauth") ? parseVaultTotp(text) : "notAKey";
  }
  return "noQr";
}

const FIRST_SCAN_SIDE = 1_200;
const MAX_PIXELS = 64_000_000;

/** RGBA. */
interface Picture {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

function shrunk({ data, width, height }: Picture, by: number): Picture {
  if (by === 1) return { data, width, height };
  const [columns, rows] = [Math.floor(width / by), Math.floor(height / by)];
  const small = new Uint8ClampedArray(columns * rows * 4);
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns * 4; x += 1) {
      const column = Math.floor(x / 4) * by * 4 + (x % 4);
      let sum = 0;
      for (let dy = 0; dy < by; dy += 1) for (let dx = 0; dx < by; dx += 1) sum += data[((y * by + dy) * width + dx) * 4 + column]!;
      small[y * columns * 4 + x] = sum / (by * by);
    }
  }
  return { data: small, width: columns, height: rows };
}

const SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** What Chrome writes: 8 bits a channel, gray or colour, not interlaced. Undefined for any other file. */
function decodePng(bytes: Uint8Array): Picture | undefined {
  const lines = pngLines(bytes);
  if (!lines) return undefined;
  const { raw, width, height, channels } = lines;
  const stride = width * channels;
  const data = new Uint8ClampedArray(width * height * 4);
  let above = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const start = y * (stride + 1);
    const line = unfiltered(raw[start]!, raw.subarray(start + 1, start + 1 + stride), above, channels);
    if (!line) return undefined;
    paint(line, channels, data.subarray(y * width * 4, (y + 1) * width * 4));
    above = line;
  }
  return { data, width, height };
}

/** The unpacked lines of the picture, each behind the number of its filter. */
function pngLines(bytes: Uint8Array): { raw: Buffer; width: number; height: number; channels: number } | undefined {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (file.length < 33 || !file.subarray(0, 8).equals(SIGNATURE)) return undefined;
  const [width, height, depth, interlaced] = [file.readUInt32BE(16), file.readUInt32BE(20), file[24], file[28]];
  const channels = CHANNELS[file[25]!];
  if (!channels || depth !== 8 || interlaced !== 0 || width === 0 || height === 0 || width * height > MAX_PIXELS) return undefined;
  const parts: Buffer[] = [];
  for (let at = 8; at + 12 <= file.length;) {
    const length = file.readUInt32BE(at);
    if (file.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(file.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const size = (width * channels + 1) * height;
  try {
    const raw = inflateSync(Buffer.concat(parts), { maxOutputLength: size });
    return raw.length === size ? { raw, width, height, channels } : undefined;
  } catch {
    return undefined;
  }
}

function paint(line: Uint8Array, channels: number, row: Uint8ClampedArray): void {
  const isGray = channels < 3;
  const hasAlpha = channels % 2 === 0;
  for (let from = 0, to = 0; to < row.length; from += channels, to += 4) {
    const alpha = hasAlpha ? line[from + channels - 1]! : 255;
    // On white, as the page behind a clear pixel most likely is.
    for (let c = 0; c < 3; c += 1) row[to + c] = 255 - ((255 - line[from + (isGray ? 0 : c)]!) * alpha) / 255;
    row[to + 3] = 255;
  }
}

/** One line of the picture with PNG's filter undone. */
function unfiltered(filter: number, line: Uint8Array, above: Uint8Array, channels: number): Uint8Array<ArrayBuffer> | undefined {
  if (filter > 4) return undefined;
  const out = new Uint8Array(line.length);
  for (let x = 0; x < line.length; x += 1) {
    const left = x < channels ? 0 : out[x - channels]!;
    const up = above[x]!;
    const corner = x < channels ? 0 : above[x - channels]!;
    out[x] = line[x]! + (filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, corner));
  }
  return out;
}

function paeth(left: number, up: number, corner: number): number {
  const [toLeft, toUp, toCorner] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
  return toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
}
