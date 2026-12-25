/** Draws a theme's image file once into a small PNG. It decodes files nobody checked, so it runs in a worker (image-worker.ts). */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { systemTextFonts } from "../../platform/system-fonts.js";
import type * as Photon from "@silvia-odwyer/photon-node";
import { encodePng, readImageHeader, type Pixels } from "./image-header.js";
import { MAX_STORED_SIDE } from "./stored-image.js";
import { svgRefusal } from "./svg-inspector.js";

/** A file's size says little about its pixels: a plain 5,000 by 5,000 PNG is 110 KB, and 100 MB once decoded. */
export const MAX_SOURCE_SIDE = 4096;

export class ImageProblem extends Error {}
const UNREADABLE = "Not an image Picky can read.";
const { resolve } = createRequire(import.meta.url);

export async function drawnSvg(data: Buffer): Promise<Uint8Array> {
  const refusal = svgRefusal(data);
  if (refusal !== undefined) throw new ImageProblem(refusal);
  const text = data.toString("utf8");
  if (!hasSize(text)) throw new ImageProblem("The SVG has no size. Give it a width and height, or a viewBox.");
  const { initWasm, Resvg } = await import("@resvg/resvg-wasm");
  await initWasm(readFileSync(resolve("@resvg/resvg-wasm/index_bg.wasm")));
  let size: { width: number; height: number };
  try {
    size = new Resvg(text);
  } catch (error) {
    throw new ImageProblem(/invalid size/.test(String(error)) ? "The SVG has no size. Give it a width and height, or a viewBox." : UNREADABLE);
  }
  const { width, height } = size;
  if (Math.round((Math.min(width, height) * MAX_STORED_SIDE) / Math.max(width, height)) < 1) throw new ImageProblem("The SVG is too narrow to draw.");
  const fonts = /<(?:[\w.-]+:)?text[\s>]/.test(text) ? systemTextFonts() : undefined;
  return new Resvg(text, {
    fitTo: { mode: width >= height ? "width" : "height", value: MAX_STORED_SIDE },
    ...(fonts ? { font: { fontBuffers: fonts.files.map((file) => readFileSync(file)), defaultFontFamily: fonts.family, sansSerifFamily: fonts.family, serifFamily: fonts.family } } : {}),
  }).render().asPng();
}

/** Of the root element: without one the renderer would take the size of what is drawn. */
function hasSize(svg: string): boolean {
  const root = /<(?:[\w.-]+:)?svg(?:\s+[^\s=]+\s*=\s*(?:"[^"]*"|'[^']*'))*/.exec(svg)?.[0] ?? "";
  const has = (name: string): boolean => new RegExp(`\\s${name}\\s*=`).test(root);
  return has("viewBox") || (has("width") && has("height"));
}

/** The first frame, upright, with the color profile of its source. */
export function drawnRaster(data: Buffer): Uint8Array {
  const header = readImageHeader(data);
  if (!header) throw new ImageProblem(UNREADABLE);
  // Before any of it is decoded.
  if (Math.max(header.width, header.height) > MAX_SOURCE_SIDE) throw new ImageProblem(`${header.width} by ${header.height} pixels. Use at most ${MAX_SOURCE_SIDE} on a side.`);
  let pixels: Pixels;
  try {
    const { PhotonImage } = createRequire(import.meta.url)("@silvia-odwyer/photon-node") as typeof Photon;
    const image = PhotonImage.new_from_byteslice(data);
    pixels = { width: image.get_width(), height: image.get_height(), data: image.get_raw_pixels() };
  } catch {
    throw new ImageProblem(UNREADABLE);
  }
  return encodePng(upright(reduced(pixels), header.orientation), header.profile);
}

/** Each new pixel is the mean of what it covers, weighted by opacity, so nothing of a clear pixel's color shows at an edge. */
function reduced(source: Pixels): Pixels {
  const scale = MAX_STORED_SIDE / Math.max(source.width, source.height);
  if (scale >= 1) return source;
  const [width, height] = [source.width, source.height].map((side) => Math.max(1, Math.round(side * scale))) as [number, number];
  const columns = covers(source.width, width);
  const rows = covers(source.height, height);
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let [red, green, blue, alpha, area] = [0, 0, 0, 0, 0];
      for (const [row, rowShare] of rows[y]!) {
        for (const [column, columnShare] of columns[x]!) {
          const at = (row * source.width + column) * 4;
          const share = rowShare * columnShare;
          const opacity = share * source.data[at + 3]!;
          red += source.data[at]! * opacity;
          green += source.data[at + 1]! * opacity;
          blue += source.data[at + 2]! * opacity;
          alpha += opacity;
          area += share;
        }
      }
      if (alpha > 0) data.set([red / alpha, green / alpha, blue / alpha, alpha / area].map(Math.round), (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

/** For each new pixel on one axis, the old ones it covers and how much of each. */
function covers(from: number, to: number): [index: number, share: number][][] {
  const step = from / to;
  return Array.from({ length: to }, (_, index) => {
    const [start, end] = [index * step, Math.min(from, (index + 1) * step)];
    const covered: [number, number][] = [];
    for (let at = Math.floor(start); at < end; at += 1) covered.push([at, Math.min(at + 1, end) - Math.max(at, start)]);
    return covered;
  });
}

function upright(source: Pixels, orientation: number): Pixels {
  if (orientation === 1) return source;
  const { width: w, height: h } = source;
  const turns = orientation >= 5;
  const [width, height] = turns ? [h, w] : [w, h];
  const data = new Uint8Array(source.data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [column, row] = ([[x, y], [w - 1 - x, y], [w - 1 - x, h - 1 - y], [x, h - 1 - y], [y, x], [y, h - 1 - x], [w - 1 - y, h - 1 - x], [w - 1 - y, x]] as const)[orientation - 1]!;
      const at = (row * w + column) * 4;
      data.set(source.data.subarray(at, at + 4), (y * width + x) * 4);
    }
  }
  return { width, height, data };
}
