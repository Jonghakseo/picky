import { describe, expect, it } from "vitest";
import { imagePixels } from "./image-pixels";

const bytes = (...parts: Array<string | number[]>): Buffer => Buffer.concat([...parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part))), Buffer.alloc(24)]);
/** 640 wide and 480 high as it is stored. */
const FRAME = [0xff, 0xc0, 0, 11, 8, 1, 0xe0, 2, 0x80, 1, 0, 0, 0];
const exif = (orientation: number): number[] => [0xff, 0xe1, 0, 34, ...Buffer.from("Exif\0\0MM\0*\0\0\0\x08", "latin1"), 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];

describe("the size a picture's file begins with", () => {
  // parity: P01-185
  it.each<[string, Buffer, [number, number] | undefined]>([
    ["PNG", bytes([0x89], "PNG\r\n\x1a\n", [0, 0, 0, 13], "IHDR", [0, 0, 4, 0x60, 0, 0, 2, 0xbc]), [1120, 700]],
    ["GIF", bytes("GIF89a", [0x2c, 1, 0xc8, 0]), [300, 200]],
    ["WebP with a header of its own", bytes("RIFF\0\0\0\0WEBPVP8X", [10, 0, 0, 0, 0, 0, 0, 0, 0x2b, 1, 0, 0xc7, 0, 0]), [300, 200]],
    ["lossless WebP", bytes("RIFF\0\0\0\0WEBPVP8L", [0, 0, 0, 0, 0x2f, 0x2b, 0xc1, 0x31, 0]), [300, 200]],
    ["lossy WebP", bytes("RIFF\0\0\0\0WEBPVP8 ", [0, 0, 0, 0, 0, 0, 0, 0x9d, 1, 0x2a, 0x2c, 1, 0xc8, 0]), [300, 200]],
    ["JPEG", bytes([0xff, 0xd8], FRAME), [640, 480]],
    ["a photo taken upside down", bytes([0xff, 0xd8], exif(3), FRAME), [640, 480]],
    ["a photo taken on its side", bytes([0xff, 0xd8], exif(6), FRAME), [480, 640]],
    ["no picture", bytes("hello"), undefined],
  ])("is read from %s", (_name, head, size) => {
    expect(imagePixels(head)).toEqual(size && { width: size[0], height: size[1] });
  });
});
