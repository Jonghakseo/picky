#!/usr/bin/env node
/**
 * Lays every piece of the Mac's reference boards over the same piece of the harness page and measures how far apart they are.
 *
 *   node web/ui/tools/overlay-harness/compare.mjs --refs DIR --out DIR [board-part ...]
 *
 * DIR holds the pictures of the galleries quick-input-bubble-implemented and -verify. Only what the app draws is compared: the boards
 * of designs that were not chosen, or that later decisions changed, are left out. A picture is cut into its pieces, so a line that is
 * a pixel taller in one piece does not shift the next one. Over another app's window only the card counts, not the text around it.
 *
 * Writes `<out>/sheets/<board>.png` (reference, page, difference) and `<out>/scores.json`. `score` is the mean absolute channel
 * difference in percent of full scale; `far` the share of pixels more than 25% apart; `layout` the score after a blur of 4 points,
 * which leaves places and colors and drops letter shapes; `size` how much wider and taller the page's piece is, in points.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openHarness } from "../review-harness/browser.mjs";
import { serveHarness } from "./build.mjs";

const { values, positionals } = parseArgs({ options: { refs: { type: "string" }, out: { type: "string" } }, allowPositionals: true });
if (!values.refs || !values.out) throw new Error("--refs <gallery folder> and --out <folder outside the repository> are required");
const [refs, out] = [resolve(values.refs), resolve(values.out)];

/** Pieces under each caption, top to bottom. */
const VERIFY = [3, 2, 1, 5, 5, 5];
const BOARDS = [
  ...[["en-100", "en", 1], ["en-130", "en", 1.3], ["ko-130", "ko", 1.3]].map(([scene, lang, scale]) => ({ scene, lang, scale, folder: "quick-input-bubble-verify", sections: VERIFY })),
  { scene: "1-quick-input-current", folder: "quick-input-bubble-implemented", sections: Array(7).fill(1) },
  { scene: "2-stop-pill-current", folder: "quick-input-bubble-implemented", sections: Array(5).fill(1) },
  { scene: "3-overlay-current", folder: "quick-input-bubble-implemented", sections: Array(6).fill(1) },
];

/** Runs in the page. `boxes`: the page's pieces, each with the part that counts. */
const compareInPage = async (reference, dark, page, sections, boxes) => {
  const load = async (base64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    return { canvas, width: bitmap.width, height: bitmap.height, data: context.getImageData(0, 0, bitmap.width, bitmap.height).data };
  };
  // The dark picture has the same places, and its shadows do not run into the next piece.
  const [a, b, d] = [await load(reference), await load(page), await load(dark)];
  const differs = (x, y) => [0, 1, 2].some((channel) => Math.abs(d.data[(y * d.width + x) * 4 + channel] - d.data[channel]) > 4);
  const rows = [];
  for (let y = 0; y < a.height; y += 1) {
    let isDrawn = false;
    for (let x = 41; x < 140 && !isDrawn; x += 1) isDrawn = differs(x, y);
    const last = rows.at(-1);
    if (isDrawn && last && y - last.to <= 6) last.to = y;
    else if (isDrawn) rows.push({ from: y, to: y });
  }
  const pieces = [];
  for (const count of sections) {
    rows.shift();
    pieces.push(...rows.splice(0, count));
  }
  // The desk's wall is nearly the board's own color: what is seen of it begins at the paper, 8 points in.
  if (boxes[0]?.part) for (const piece of pieces) [piece.from, piece.to] = [piece.from - 16, piece.to + 16];
  if (pieces.length !== boxes.length || rows.length > 0) return { problem: `${pieces.length} pieces in the picture and ${rows.length} left, ${boxes.length} on the page` };
  const strips = [];
  const results = boxes.map(({ name, skip, piece, part }, index) => {
    const { from, to } = pieces[index];
    let right = 41;
    for (let x = a.width - 1; x > right; x -= 1) if ([0.3, 0.5, 0.7].some((at) => differs(x, Math.round(from + (to - from) * at)))) right = x;
    const size = [piece.width - (right + 1 - 40) / 2, piece.height - (to + 1 - from) / 2];
    const crop = part ?? { x: 0, y: 0, width: Math.max(piece.width, (right + 1 - 40) / 2), height: Math.max(piece.height, (to + 1 - from) / 2) };
    const [width, height] = [Math.round(crop.width * 2), Math.round(crop.height * 2)];
    const cut = (source, x, y, blur) => {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (blur) context.filter = "blur(8px)";
      context.drawImage(source.canvas, -Math.round(x), -Math.round(y));
      return { canvas, data: context.getImageData(0, 0, width, height).data };
    };
    const places = [[a, 40 + crop.x * 2, from + crop.y * 2], [b, (piece.x + crop.x) * 2, (piece.y + crop.y) * 2]];
    const [first, second] = places.map((place) => cut(...place));
    const measure = (left, right2, image) => {
      let [total, far] = [0, 0];
      for (let i = 0; i < left.length; i += 4) {
        const apart = (Math.abs(left[i] - right2[i]) + Math.abs(left[i + 1] - right2[i + 1]) + Math.abs(left[i + 2] - right2[i + 2])) / 3;
        total += apart;
        if (apart > 64) far += 1;
        image?.data.set([255, 255 - Math.min(255, apart * 2), 255 - Math.min(255, apart * 2), 255], i);
      }
      return [total / (left.length / 4) / 2.55, (far / (left.length / 4)) * 100];
    };
    const difference = new ImageData(width, height);
    const [score, far] = measure(first.data, second.data, difference);
    const [layout] = measure(cut(...places[0], true).data, cut(...places[1], true).data);
    strips.push({ first: first.canvas, second: second.canvas, difference, width, height, label: `${name}   score ${score.toFixed(2)}  far ${far.toFixed(2)}  layout ${layout.toFixed(2)}${part ? "" : `  size ${size.map((value) => value.toFixed(1))}`}${skip ? `   not scored: ${skip}` : ""}` });
    return { name, skip, score, far, layout, size: part ? undefined : size };
  });
  const sheet = new OffscreenCanvas(Math.max(...strips.map(({ width }) => width)) * 3 + 20, strips.reduce((sum, { height }) => sum + height + 30, 0));
  const context = sheet.getContext("2d");
  context.fillStyle = "#777";
  context.fillRect(0, 0, sheet.width, sheet.height);
  context.font = "18px sans-serif";
  context.fillStyle = "#fff";
  let y = 0;
  for (const { first, second, difference, width, height, label } of strips) {
    context.fillText(label, 6, y + 20);
    context.drawImage(first, 0, y + 28);
    context.drawImage(second, width + 10, y + 28);
    context.putImageData(difference, width * 2 + 20, y + 28);
    y += height + 30;
  }
  const bytes = new Uint8Array(await (await sheet.convertToBlob({ type: "image/png" })).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32_768) binary += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return { results, sheet: btoa(binary) };
};

const BOXES = `[...document.querySelectorAll(".piece")].map((node) => {
  const box = (one) => { const { x, y, width, height } = one.getBoundingClientRect(); return { x: x + scrollX, y: y + scrollY, width, height }; };
  const { name, skip, stage } = node.dataset;
  const surface = node.querySelector(".ov-surface:not(.ov-stop-caption)");
  const isCard = stage === "plain" && surface && !node.querySelector(".qi, .pill-frame");
  const piece = box(isCard ? surface : node);
  const inner = node.querySelector(".qi-card") ?? surface;
  const part = stage === "desk" ? box(inner) : undefined;
  return { name, skip, piece, part: part && { ...part, x: part.x - piece.x, y: part.y - piece.y } };
})`;

const site = await serveHarness();
const page = await openHarness(site.origin);
const scores = {};
try {
  mkdirSync(join(out, "sheets"), { recursive: true });
  for (const { scene, folder, sections, lang = "ko", scale = 1 } of BOARDS) {
    for (const theme of ["light", "dark"]) {
      const name = `${scene}-${theme}`;
      if (positionals.length > 0 && !positionals.some((part) => name.includes(part))) continue;
      await page.size(560, 2600, 2);
      await page.open({ scene, theme, lang, scale });
      await page.evaluate('document.head.append(Object.assign(document.createElement("style"), { textContent: "* { animation: none !important; transition: none !important; caret-color: transparent !important }" }))');
      await page.evaluate('document.querySelectorAll("[data-hover-dismiss] .ov-stop-dismiss").forEach((node) => node.setAttribute("data-hover", ""))');
      await page.settle();
      const picture = (file) => JSON.stringify(readFileSync(join(refs, folder, `${file}.png`)).toString("base64"));
      const result = await page.evaluate(`(${compareInPage})(${picture(name)}, ${picture(`${scene}-dark`)}, ${JSON.stringify((await page.screenshot()).toString("base64"))}, ${JSON.stringify(sections)}, ${BOXES})`);
      if (result.problem) throw new Error(`${name}: ${result.problem}`);
      writeFileSync(join(out, "sheets", `${name}.png`), Buffer.from(result.sheet, "base64"));
      scores[name] = result.results;
    }
  }
  writeFileSync(join(out, "scores.json"), `${JSON.stringify(scores, null, 1)}\n`);
} finally {
  await page.close();
  await site.close();
}
for (const [board, pieces] of Object.entries(scores)) {
  console.log(board);
  for (const { name, skip, score, far, layout, size } of pieces) console.log(`  ${name.padEnd(34)} score ${score.toFixed(2).padStart(5)}  far ${far.toFixed(2).padStart(5)}  layout ${layout.toFixed(2).padStart(5)}  ${size ? `size ${size.map((value) => value.toFixed(1)).join(", ")}` : ""}${skip ? "  (not scored)" : ""}`);
}
const counted = Object.values(scores).flat().filter(({ skip }) => !skip);
for (const key of ["score", "far", "layout"]) {
  const list = counted.map((piece) => piece[key]).sort((x, y) => x - y);
  console.log(`${key.padEnd(6)} median ${list[Math.floor(list.length / 2)]?.toFixed(2)}%  max ${list.at(-1)?.toFixed(2)}%`);
}
console.log(`${counted.length} pieces of ${Object.keys(scores).length} pictures, sheets in ${join(out, "sheets")}`);
