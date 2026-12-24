import { describe, expect, it } from "vitest";
import { jpegDisplaySize, planUploadImage, prepareUploadImage, shrunkFileName, UPLOAD_MAX_EDGE, type DecodedImage, type ImageCodec } from "./upload-image";

/** A JPEG header as a camera writes it: SOI, an APP1 Exif block with an orientation, then the SOF0 frame size. */
function jpegHeader(width: number, height: number, orientation?: number, littleEndian = false): Uint8Array {
  const bytes: number[] = [0xff, 0xd8];
  const u16 = (value: number, little = false) => (little ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff]);
  const u32 = (value: number, little = false) => (little ? [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, value >>> 24] : [value >>> 24, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]);
  if (orientation !== undefined) {
    const le = littleEndian;
    const tiff = [...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42, le), ...u32(8, le), ...u16(1, le), ...u16(0x0112, le), ...u16(3, le), ...u32(1, le), ...u16(orientation, le), 0, 0, ...u32(0, le)];
    const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    bytes.push(0xff, 0xe1, ...u16(body.length + 2), ...body);
  }
  bytes.push(0xff, 0xc0, ...u16(17), 8, ...u16(height), ...u16(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  bytes.push(0xff, 0xda, 0, 2);
  return new Uint8Array(bytes);
}

/** A codec that reports a fixed decoded size and encodes to a blob of a fixed size, recording what it did. */
function fakeCodec(size: { width: number; height: number }, encodedBytes: number | "fail" | "null"): ImageCodec & { encoded: Array<{ width: number; height: number }>; closed: number } {
  const codec = {
    encoded: [] as Array<{ width: number; height: number }>,
    closed: 0,
    async decode(): Promise<DecodedImage> {
      return { ...size, close: () => (codec.closed += 1) };
    },
    async encode(_image: DecodedImage, plan: { width: number; height: number }): Promise<Blob | null> {
      codec.encoded.push({ width: plan.width, height: plan.height });
      if (encodedBytes === "fail") throw new Error("canvas is too large");
      if (encodedBytes === "null") return null;
      return new Blob([new Uint8Array(encodedBytes)], { type: "image/jpeg" });
    },
  };
  return codec;
}

function photo(bytes: number, type = "image/jpeg"): Blob {
  return new Blob([new Uint8Array(bytes)], { type });
}

describe("planUploadImage", () => {
  it("shrinks a camera photo to the long side limit, keeping its proportions", () => {
    expect(planUploadImage({ mime: "image/jpeg", width: 4032, height: 3024 })).toEqual({
      kind: "shrink", width: 2048, height: 1536, mime: "image/jpeg", quality: 0.85,
    });
    expect(planUploadImage({ mime: "image/heic", width: 3024, height: 4032 })).toMatchObject({ kind: "shrink", width: 1536, height: 2048 });
  });

  it("leaves a photo at or under the limit alone", () => {
    expect(planUploadImage({ mime: "image/jpeg", width: UPLOAD_MAX_EDGE, height: 1000 })).toEqual({ kind: "keep", reason: "small" });
  });

  it("never touches screenshots, animations, vectors or images that may be transparent", () => {
    for (const mime of ["image/png", "image/gif", "image/svg+xml", "image/webp"]) {
      expect(planUploadImage({ mime, width: 6000, height: 4000 })).toEqual({ kind: "keep", reason: "notPhoto" });
    }
  });
});

describe("prepareUploadImage", () => {
  it("sends the smaller JPEG, renamed, and lets the decoded image go", async () => {
    const codec = fakeCodec({ width: 4032, height: 3024 }, 400_000);
    const prepared = await prepareUploadImage(photo(3_000_000), "IMG_0001.HEIC.jpeg", codec);
    expect(prepared).toMatchObject({ name: "IMG_0001.HEIC.jpg", shrunk: true });
    expect(prepared.blob.size).toBe(400_000);
    expect(codec.encoded).toEqual([{ width: 2048, height: 1536 }]);
    expect(codec.closed).toBe(1);
  });

  it("sends a small photo as it is, without encoding", async () => {
    const codec = fakeCodec({ width: 1200, height: 900 }, 10);
    const original = photo(300_000);
    const prepared = await prepareUploadImage(original, "small.jpg", codec);
    expect(prepared).toEqual({ blob: original, name: "small.jpg", shrunk: false });
    expect(codec.encoded).toEqual([]);
  });

  it("sends a PNG screenshot as it is, without decoding it", async () => {
    const codec = fakeCodec({ width: 1440, height: 3120 }, 10);
    let decoded = false;
    const original = photo(2_000_000, "image/png");
    const prepared = await prepareUploadImage(original, "Screenshot.png", { ...codec, decode: async () => { decoded = true; return codec.decode(); } });
    expect(prepared.blob).toBe(original);
    expect(decoded).toBe(false);
  });

  it("sends the original when shrinking fails, returns nothing, or would not save bytes", async () => {
    const original = photo(1_000_000);
    for (const outcome of ["fail", "null", 1_200_000] as const) {
      const codec = fakeCodec({ width: 5000, height: 4000 }, outcome);
      const prepared = await prepareUploadImage(original, "big.jpg", codec);
      expect(prepared).toEqual({ blob: original, name: "big.jpg", shrunk: false });
      expect(codec.closed).toBe(1);
    }
  });

  it("sends the original where the browser cannot shrink at all", async () => {
    const original = photo(9_000_000);
    expect(await prepareUploadImage(original, "a.jpg", undefined)).toEqual({ blob: original, name: "a.jpg", shrunk: false });
    const broken: ImageCodec = { decode: async () => { throw new Error("no HEIC decoder"); }, encode: async () => null };
    expect(await prepareUploadImage(photo(9_000_000, "image/heic"), "b.heic", broken)).toMatchObject({ name: "b.heic", shrunk: false });
  });
});

describe("shrunkFileName", () => {
  it("names the copy for what it is", () => {
    expect(shrunkFileName("IMG_1234.HEIC")).toBe("IMG_1234.jpg");
    expect(shrunkFileName("photo")).toBe("photo.jpg");
    expect(shrunkFileName(".hidden")).toBe(".hidden.jpg");
  });
});

describe("jpegDisplaySize", () => {
  it("reads the frame size, turned for orientations that rotate a quarter", () => {
    expect(jpegDisplaySize(jpegHeader(4032, 3024))).toEqual({ width: 4032, height: 3024 });
    expect(jpegDisplaySize(jpegHeader(4032, 3024, 1))).toEqual({ width: 4032, height: 3024 });
    expect(jpegDisplaySize(jpegHeader(4032, 3024, 6))).toEqual({ width: 3024, height: 4032 });
    expect(jpegDisplaySize(jpegHeader(4032, 3024, 8, true))).toEqual({ width: 3024, height: 4032 });
    expect(jpegDisplaySize(jpegHeader(4032, 3024, 3, true))).toEqual({ width: 4032, height: 3024 });
  });

  it("gives up on anything that is not a readable JPEG header", () => {
    expect(jpegDisplaySize(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeUndefined();
    expect(jpegDisplaySize(jpegHeader(4032, 3024).slice(0, 8))).toBeUndefined();
  });
});

describe("decoding at the target size", () => {
  it("decodes a large photo straight at the size it is sent at", async () => {
    const sizes: Array<{ width: number; height: number } | undefined> = [];
    const codec: ImageCodec = {
      measure: async () => ({ width: 3024, height: 4032 }),
      decode: async (_file, size) => {
        sizes.push(size);
        return { width: size?.width ?? 3024, height: size?.height ?? 4032, close: () => {} };
      },
      encode: async () => new Blob([new Uint8Array(1_000)], { type: "image/jpeg" }),
    };
    const prepared = await prepareUploadImage(photo(3_000_000), "p.jpg", codec);
    expect(prepared.shrunk).toBe(true);
    expect(sizes).toEqual([{ width: 1536, height: 2048 }]);
  });

  it("does not decode a photo its header shows is small", async () => {
    let decoded = false;
    const codec: ImageCodec = {
      measure: async () => ({ width: 1600, height: 1200 }),
      decode: async () => {
        decoded = true;
        return { width: 1600, height: 1200, close: () => {} };
      },
      encode: async () => null,
    };
    const original = photo(400_000);
    expect((await prepareUploadImage(original, "p.jpg", codec)).blob).toBe(original);
    expect(decoded).toBe(false);
  });
});
