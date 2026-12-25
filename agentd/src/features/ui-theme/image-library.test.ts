import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as Photon from "@silvia-odwyer/photon-node";
import type { ThemeDocument } from "../app-settings/shapes.js";
import { ThemeRefusal } from "./document.js";
import { encodePng, readImageHeader } from "./image-header.js";
import { ThemeImageLibrary } from "./image-library.js";
import { readStoredImage } from "./stored-image.js";

const { PhotonImage } = createRequire(import.meta.url)("@silvia-odwyer/photon-node") as typeof Photon;

// Each picture is drawn in a thread of its own, which loads TypeScript first: slow on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

let folder: string;
let library: ThemeImageLibrary;
const copies = (): Promise<string[]> => readdir(path.join(folder, "ThemeImages")).catch(() => []);

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "picky-theme-images-"));
  library = new ThemeImageLibrary(folder);
});
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

type Color = readonly [red: number, green: number, blue: number, alpha: number];
const [RED, GREEN, BLUE, WHITE, CLEAR]: Color[] = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 255, 255], [0, 0, 0, 0]] as Color[];

/** A picture from rows of colors, each a square of `side` pixels. */
function picture(rows: readonly (readonly Color[])[], side = 1): { width: number; height: number; data: Uint8Array } {
  const [width, height] = [rows[0]!.length * side, rows.length * side];
  const data = new Uint8Array(width * height * 4);
  for (let at = 0; at < width * height; at += 1) data.set(rows[Math.floor(Math.floor(at / width) / side)]![Math.floor((at % width) / side)]!, at * 4);
  return { width, height, data };
}
const png = (rows: readonly (readonly Color[])[], side?: number, profile?: Buffer): Buffer => encodePng(picture(rows, side), profile);
const jpeg = (rows: readonly (readonly Color[])[], side: number): Buffer => Buffer.from(PhotonImage.new_from_byteslice(png(rows, side)).get_bytes_jpeg(100));
const svg = (body: string, size = 'width="32" height="16"'): Buffer => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${size}>${body}</svg>`);

/** EXIF with nothing but an orientation. */
function exif(orientation: number): Buffer {
  const data = Buffer.from("MM\0*\0\0\0\b\0\x01\x01\x12\0\x03\0\0\0\x01\0\0\0\0\0\0\0\0", "latin1");
  data.writeUInt16BE(orientation, 18);
  return data;
}
/** With a segment behind the first marker. */
function withSegment(data: Buffer, marker: number, body: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([data.subarray(0, 2), head, body, data.subarray(2)]);
}
/** An RGB color profile, as far as anything here reads one. */
const PROFILE = Buffer.concat([Buffer.alloc(16), Buffer.from("RGB XYZ "), Buffer.alloc(104, 7)]);

async function file(name: string, data: Buffer): Promise<string> {
  const at = path.join(folder, name);
  await writeFile(at, data);
  return at;
}
const theme = (images: ThemeDocument["images"]): ThemeDocument => ({ schemaVersion: 1, colors: {}, images });
const source = (at: string): ThemeDocument["images"][string] => ({ file: at, rendering: "template" });

/** The one image of a theme after it was imported. */
async function imported(at: string): Promise<{ at: string; width: number; height: number; color(x: number, y: number): number[]; data: Buffer }> {
  const { images } = await library.importing(theme({ pickle: source(at) }));
  const copy = images.pickle!.file!;
  const data = await readFile(copy);
  const image = PhotonImage.new_from_byteslice(data);
  const [width, pixels] = [image.get_width(), image.get_raw_pixels()];
  return { at: copy, width, height: image.get_height(), color: (x, y) => [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)], data };
}
async function refusals(images: ThemeDocument["images"]): Promise<Record<string, string>> {
  const error: unknown = await library.importing(theme(images)).then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ThemeRefusal);
  return Object.fromEntries((error as ThemeRefusal).issues.map(({ path: at, message }) => [at, message]));
}

// parity: P26-039, P26-011
it("keeps its own small copy, named by its content, so the theme outlives the source file", async () => {
  const at = await file("source.png", png([[CLEAR, RED]], 8));
  const applied = await library.importing(theme({ pickle: { file: at, rendering: "original" } }));
  const copy = applied.images.pickle!.file!;
  expect(copy).toBe(path.join(folder, "ThemeImages", `${createHash("sha256").update(await readFile(copy)).digest("hex")}.png`));
  expect(applied.images.pickle!.rendering).toBe("original");
  await rm(at);
  const image = PhotonImage.new_from_byteslice(await readFile(copy));
  expect([image.get_width(), image.get_height()]).toEqual([16, 8]);
  // The clear half stays clear, so a template still has its shape.
  expect([3, 63].map((offset) => image.get_raw_pixels()[offset])).toEqual([0, 255]);

  // What `picky ui-theme-show` printed, applied again, keeps the copy instead of copying the copy.
  expect(await library.importing(applied)).toEqual(applied);
  await library.removeUnreferenced(applied);
  expect(await copies()).toEqual([path.basename(copy)]);
});

// parity: P26-044
it("removes the copies a theme does not use, and nothing else", async () => {
  const first = await library.importing(theme({ pickle: source(await file("a.png", png([[RED]], 8))) }));
  const second = await library.importing(theme({ pickle: source(await file("b.png", png([[BLUE]], 8))) }));
  await mkdir(path.join(folder, "ThemeImages", "a folder"));
  await library.removeUnreferenced(second);
  expect((await copies()).sort()).toEqual([path.basename(second.images.pickle!.file!), "a folder"].sort());
  expect(readStoredImage(first.images.pickle!.file!)).toBeUndefined();
  await library.removeUnreferenced(null);
  expect(await copies()).toEqual(["a folder"]);
  await new ThemeImageLibrary(path.join(folder, "never used")).removeUnreferenced(null);
});

// parity: P26-039
it("draws a large picture at 512 pixels on its longer side, without the color of clear pixels at an edge", async () => {
  const large = await imported(await file("large.png", png([[RED, CLEAR], [RED, CLEAR], [RED, BLUE]], 341)));
  expect([large.width, large.height]).toEqual([341, 512]);
  expect([large.color(2, 2), large.color(338, 509)]).toEqual([[...RED], [...BLUE]]);
  for (let x = 160; x < 180; x += 1) {
    const [red, green, blue, alpha] = large.color(x, 100);
    if (alpha! > 0) expect([red, green, blue]).toEqual([255, 0, 0]);
  }
});

// parity: P26-037
it("reads JPEG, TIFF and GIF", async () => {
  expect((await imported(await file("photo.JPG", jpeg([[RED]], 16)))).color(8, 8)[0]).toBeGreaterThan(250);
  // Two by one pixels, red and blue, in one strip after the directory.
  const tags = [[256, 4, 1, 2], [257, 4, 1, 1], [258, 3, 1, 8 << 16], [259, 3, 1, 1 << 16], [262, 3, 1, 2 << 16], [273, 4, 1, 122], [277, 3, 1, 3 << 16], [278, 4, 1, 1], [279, 4, 1, 6]];
  const tiff = Buffer.concat([Buffer.from("MM\0*\0\0\0\b", "latin1"), Buffer.from([0, tags.length]), ...tags.map(([tag, type, count, value]) => { const entry = Buffer.alloc(12); entry.writeUInt16BE(tag!, 0); entry.writeUInt16BE(type!, 2); entry.writeUInt32BE(count!, 4); entry.writeUInt32BE(value!, 8); return entry; }), Buffer.alloc(4), Buffer.from([255, 0, 0, 0, 0, 255])]);
  tiff.writeUInt32BE(tiff.length - 6, 8 + 2 + 5 * 12 + 8);
  const scan = await imported(await file("scan.tiff", tiff));
  expect([scan.color(0, 0), scan.color(1, 0)]).toEqual([[...RED], [...BLUE]]);
  // One white pixel, then a second frame.
  const gif = await imported(await file("wave.gif", Buffer.from("R0lGODlhAQABAPAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAIfkEAAAAAAAsAAAAAAEAAQAAAgJMAQA7", "base64")));
  expect([gif.width, gif.height, gif.color(0, 0)]).toEqual([1, 1, [...WHITE]]);
});

// parity: P26-039
it.each<[number, string]>([[1, "RGB"], [2, "GRW"], [3, "WBG"], [4, "BWR"], [5, "RBG"], [6, "BRW"], [7, "WGB"], [8, "GWR"]])("turns a photo with orientation %i upright", async (orientation, corners) => {
  const photo = withSegment(jpeg([[RED, GREEN], [BLUE, WHITE]], 32), 0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), exif(orientation)]));
  const image = await imported(await file("photo.jpeg", photo));
  const letter = (x: number, y: number): string => { const [red, green, blue] = image.color(x, y).map((value) => value > 128); return red && green && blue ? "W" : red ? "R" : green ? "G" : "B"; };
  // Top left, top right, bottom left.
  expect(letter(16, 16) + letter(48, 16) + letter(16, 48)).toBe(corners);
});

// parity: P26-039
it("keeps the color profile of its source, and none that is not for color", async () => {
  const profileOf = (data: Buffer): Buffer | undefined => { const { profile } = readImageHeader(data) ?? {}; return profile && inflateSync(profile.subarray(profile.indexOf(0) + 2)); };
  const kept = Buffer.concat([Buffer.from("Display P3\0\0", "latin1"), deflateSync(PROFILE)]);
  expect(profileOf((await imported(await file("wide.png", png([[RED]], 4, kept)))).data)).toEqual(PROFILE);
  const chunk = (profile: Buffer): Buffer => Buffer.concat([Buffer.from("ICC_PROFILE\0\x01\x01", "latin1"), profile]);
  expect(profileOf((await imported(await file("wide.jpg", withSegment(jpeg([[RED]], 8), 0xe2, chunk(PROFILE))))).data)).toEqual(PROFILE);
  const gray = Buffer.from(PROFILE);
  gray.write("GRAY", 16);
  expect(profileOf((await imported(await file("gray.jpg", withSegment(jpeg([[WHITE]], 8), 0xe2, chunk(gray))))).data)).toBeUndefined();
});

// parity: P26-040
it("draws an SVG once at 512 pixels, from its own parts", async () => {
  const wide = await imported(await file("cat.svg", svg('<defs><clipPath id="c"><rect width="16" height="16"/></clipPath><rect id="r" width="32" height="16" fill="red"/></defs><use href="#r" clip-path="url(#c)"/>')));
  expect([wide.width, wide.height, wide.color(100, 128), wide.color(400, 128)]).toEqual([512, 256, [...RED], [...CLEAR]]);
  const tall = await imported(await file("tall.svg", svg('<rect width="10" height="40" fill="blue"/>', 'viewBox="0 0 10 40"')));
  expect([tall.width, tall.height]).toEqual([128, 512]);
});

// parity: P26-040, P26-041
it("refuses an SVG without a size, one that is too narrow, and one that reaches outside itself", async () => {
  expect(await refusals({
    pickle: source(await file("none.svg", svg('<rect width="9" height="9"/>', ""))),
    "pickle.waiting": source(await file("narrow.svg", svg("", 'viewBox="0 0 2000 1"'))),
    "pickle.failed": source(await file("link.svg", svg('<image href="https://example.com/a.png"/>'))),
    "pickle.blocked": source(await file("zero.svg", svg("", 'width="0" height="4"'))),
  })).toEqual({
    "images.pickle": `${path.join(folder, "none.svg")}: The SVG has no size. Give it a width and height, or a viewBox.`,
    "images.pickle.waiting": `${path.join(folder, "narrow.svg")}: The SVG is too narrow to draw.`,
    "images.pickle.failed": `${path.join(folder, "link.svg")}: An SVG in a theme may only use its own elements. Remove the href that points outside the file (only "#id" is allowed).`,
    "images.pickle.blocked": `${path.join(folder, "zero.svg")}: The SVG has no size. Give it a width and height, or a viewBox.`,
  });
});

/** The header of a picture nobody has to store to test with. */
function wideHeader(width: number, height: number): Buffer {
  const data = Buffer.from(png([[RED]]));
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  data.writeUInt32BE(crc32(data.subarray(12, 29)), 29);
  return data;
}

// parity: P26-037, P26-042
it("names every image that cannot be used, and stores nothing then", async () => {
  await mkdir(path.join(folder, "folder.png"));
  const images = {
    "cursor.normal": source(await file("good.png", png([[RED]], 8))),
    "cursor.blink": source(path.join(folder, "missing.png")),
    "cursor.happy": source(path.join(folder, "folder.png")),
    "cursor.wink": source(await file("vector.pdf", Buffer.from("%PDF-1.4"))),
    "cursor.startled": source(await file("photo.heic", Buffer.from("heic"))),
    pickle: source(await file("junk.png", Buffer.from("not an image"))),
    "pickle.waiting": source(await file("large.png", Buffer.alloc(4 * 1024 * 1024 + 1))),
    "pickle.failed": source(await file("wide.png", wideHeader(4097, 1))),
    "pickle.blocked": source(await file("cut.png", png([[RED, BLUE]], 40).subarray(0, 60))),
    "logo.menuBar": { symbol: "picky.invalid.symbol", rendering: "template" as const },
    "logo.hub": { symbol: "trash", rendering: "template" as const },
  };
  const at = (name: string): string => path.join(folder, name);
  expect(await refusals(images)).toEqual({
    "images.cursor.blink": `${at("missing.png")}: No such file.`,
    "images.cursor.happy": `${at("folder.png")}: Not a regular file.`,
    "images.cursor.wink": `${at("vector.pdf")}: Unsupported type. Use PNG, JPEG, TIFF, GIF, or SVG.`,
    "images.cursor.startled": `${at("photo.heic")}: Picky cannot read HEIC on this computer. Save it as PNG or JPEG.`,
    "images.pickle": `${at("junk.png")}: Not an image Picky can read.`,
    "images.pickle.waiting": `${at("large.png")}: Larger than 4 MB.`,
    "images.pickle.failed": `${at("wide.png")}: 4097 by 1 pixels. Use at most 4096 on a side.`,
    "images.pickle.blocked": `${at("cut.png")}: Not an image Picky can read.`,
    "images.logo.menuBar": "Unknown SF Symbol: picky.invalid.symbol",
  });
  expect(await copies()).toEqual([]);
});

// parity: P26-038
it("refuses a symbolic link, also one to a copy of its own", async ({ skip }) => {
  const at = await file("good.png", png([[RED]], 8));
  const { images } = await library.importing(theme({ pickle: source(at) }));
  const [link, inside] = [path.join(folder, "link.png"), path.join(folder, "ThemeImages", "link.png")];
  // Windows lets only some accounts make one.
  if (!(await symlink(at, link).then(() => true, () => false))) skip();
  await symlink(images.pickle!.file!, inside);
  expect(await refusals({ pickle: source(link), "pickle.waiting": source(inside) })).toEqual({
    "images.pickle": `${link}: Not a regular file.`, "images.pickle.waiting": `${inside}: Not a regular file.`,
  });
});

// parity: P26-043
it("draws from nothing but a PNG as small as its own", async () => {
  const small = png([[RED]], 512);
  expect(readStoredImage(await file("small.png", small))).toEqual(small);
  expect(readStoredImage(await file("large.png", png([[RED]], 513)))).toBeUndefined();
  expect(readStoredImage(await file("icon.svg", svg("")))).toBeUndefined();
  expect(readStoredImage(await file("cut.png", small.subarray(0, -12)))).toBeUndefined();
  expect(readStoredImage(path.join(folder, "gone.png"))).toBeUndefined();
  expect((await stat(folder)).isDirectory()).toBe(true);
  expect(readStoredImage(folder)).toBeUndefined();
});
